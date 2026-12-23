import { randomBytes } from "node:crypto";
import os from "node:os";
import { resolve } from "node:path";
import pg from "pg";
import { loadMigrations, migrateDown } from "../../src/db/migrate.ts";

export const MIGRATIONS = resolve(import.meta.dirname, "../../migrations");
/** WF_TEST_TEMPLATE lets separate test runs work side by side on one server. */
export const TEMPLATE_DB = /^wf_test_[a-z0-9_]{1,40}$/.test(process.env.WF_TEST_TEMPLATE ?? "") ? process.env.WF_TEST_TEMPLATE! : "wf_test_template";

/**
 * Admin connection for tests, following libpq conventions: PGHOST, PGPORT,
 * PGUSER and PGPASSWORD (or DATABASE_URL's host/user/port/password). With no
 * PGUSER the OS user is used, as libpq does. Nothing is assumed about the user
 * name, host or port. The admin user must be able to create databases and roles.
 */
export function adminConfig(): pg.ClientConfig {
  if (process.env.DATABASE_URL) {
    const u = new URL(process.env.DATABASE_URL);
    return { host: u.hostname, port: u.port ? Number(u.port) : undefined, user: decodeURIComponent(u.username), password: u.password ? decodeURIComponent(u.password) : undefined };
  }
  return {
    host: process.env.PGHOST, // undefined -> node-postgres defaults (localhost)
    port: process.env.PGPORT ? Number(process.env.PGPORT) : undefined,
    user: process.env.PGUSER ?? os.userInfo().username,
    password: process.env.PGPASSWORD,
  };
}
export const baseConfig = (): pg.PoolConfig => adminConfig();

/** The user name the admin connection is known as (for expected actor strings). */
export const ADMIN_USER = adminConfig().user!;

/**
 * Where to reach the server over TCP (login and proxy tests need TCP and
 * password authentication). The port is asked of the server itself; the host
 * is PGHOST when that is a host name, otherwise loopback; WF_TEST_PG_TCP_HOST
 * overrides it.
 */
export async function tcpTarget(): Promise<{ host: string; port: number }> {
  const c = new pg.Client({ ...adminConfig(), database: "postgres" });
  await c.connect();
  try {
    const port = Number((await c.query<{ port: string }>(`SHOW port`)).rows[0]!.port);
    const envHost = process.env.WF_TEST_PG_TCP_HOST ?? (process.env.PGHOST && !process.env.PGHOST.startsWith("/") ? process.env.PGHOST : undefined);
    return { host: envHost ?? "127.0.0.1", port };
  } finally {
    await c.end();
  }
}

export async function adminQuery(sql: string): Promise<void> {
  const c = new pg.Client({ ...baseConfig(), database: "postgres" });
  await c.connect();
  try {
    await c.query(sql);
  } finally {
    await c.end();
  }
}

export type TestDb = { name: string; pool: pg.Pool; drop: () => Promise<void> };

/** A private database per test file, cloned from the migrated template. */
export async function freshDb(opts: { fromTemplate?: boolean } = {}): Promise<TestDb> {
  const name = `wf_t_${randomBytes(6).toString("hex")}`;
  const template = opts.fromTemplate === false ? "template0" : TEMPLATE_DB;
  await adminQuery(`CREATE DATABASE ${name} TEMPLATE ${template}`);
  const pool = new pg.Pool({ ...baseConfig(), database: name, max: 8 });
  // Teardown drops the database WITH (FORCE), which terminates connections still
  // open (57P01). Like production pools (createPool), test pools must listen.
  pool.on("error", () => {});
  return {
    name,
    pool,
    drop: async () => {
      await pool.end();
      await adminQuery(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    },
  };
}

/** Run fn as a given database role inside a transaction that is rolled back. */
export async function asRole<T>(pool: pg.Pool, role: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`SET LOCAL ROLE ${role}`);
    return await fn(c);
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    c.release();
  }
}

/** Run fn as a role and COMMIT, for multi-step scenarios across roles. */
export async function asRoleCommit<T>(pool: pg.Pool, role: string, fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    await c.query(`SET LOCAL ROLE ${role}`);
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

export async function pgCode(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    return (err as { code?: string }).code ?? `no-code: ${(err as Error).message}`;
  }
  return "no-error";
}

// ---- domain helpers -------------------------------------------------------

export type Status = "PENDING" | "READY" | "CLAIMED" | "IN_PROGRESS" | "BLOCKED" | "REVIEW" | "COMPLETED" | "FAILED" | "CANCELLED";
export const STATUSES: Status[] = ["PENDING", "READY", "CLAIMED", "IN_PROGRESS", "BLOCKED", "REVIEW", "COMPLETED", "FAILED", "CANCELLED"];
export const TERMINAL: Status[] = ["COMPLETED", "FAILED", "CANCELLED"];

/** Test objectives allow many tasks (the cap itself is tested separately). */
export async function createObjective(
  q: pg.Pool | pg.PoolClient,
  project = "proj-a",
  opts: { maxTasks?: number; maxCostUsd?: number; deadlineSeconds?: number } = {},
): Promise<string> {
  const r = await q.query<{ id: string }>(
    `INSERT INTO wf.objectives (project_id, statement, hard_constraints, max_cost_usd, max_tasks, deadline)
     VALUES ($1, 'test objective', '["stay within scope"]', $2, $3,
             CASE WHEN $4::numeric IS NULL THEN NULL ELSE clock_timestamp() + make_interval(secs => $4::numeric) END)
     RETURNING id`,
    [project, opts.maxCostUsd ?? 1, opts.maxTasks ?? 10000, opts.deadlineSeconds ?? null],
  );
  return r.rows[0]!.id;
}

let seq = 0;
export async function createTask(
  q: pg.Pool | pg.PoolClient,
  objectiveId: string,
  opts: { project?: string; method?: string; maxTaskAttempts?: number; maxUnstarted?: number; maxCorrections?: number; deps?: string[] } = {},
): Promise<string> {
  const r = await q.query<{ id: string }>(
    `INSERT INTO wf.tasks (objective_id, project_id, idempotency_key, description, agent_definition_id, verification_method,
                           max_task_attempts, max_unstarted_expiries, max_correction_rounds)
     VALUES ($1, $2, $3, 'do a thing', 'worker', $4, $5, $6, $7) RETURNING id`,
    [objectiveId, opts.project ?? "proj-a", `k-${++seq}-${randomBytes(3).toString("hex")}`, opts.method ?? "schema",
     opts.maxTaskAttempts ?? 3, opts.maxUnstarted ?? 3, opts.maxCorrections ?? 3],
  );
  const id = r.rows[0]!.id;
  for (const d of opts.deps ?? []) await q.query(`INSERT INTO wf.task_dependencies (task_id, depends_on) VALUES ($1, $2)`, [id, d]);
  return id;
}

export async function status(q: pg.Pool | pg.PoolClient, id: string): Promise<Status> {
  return (await q.query<{ status: Status }>(`SELECT status FROM wf.tasks WHERE id = $1`, [id])).rows[0]!.status;
}

/** Column assignments that satisfy the table constraints for entering a status. */
export function entryPatch(to: Status, opts: { leaseSeconds?: number; owner?: string } = {}): string {
  const lease = `lease_owner = '${opts.owner ?? "w1"}', lease_expires_at = clock_timestamp() + interval '${opts.leaseSeconds ?? 60} seconds'`;
  const noLease = `lease_owner = NULL, lease_expires_at = NULL`;
  switch (to) {
    case "PENDING":
    case "READY":
    case "REVIEW":
      return `status = '${to}', ${noLease}`;
    case "CLAIMED":
      return `status = 'CLAIMED', ${lease}, fence_token = nextval('wf.fence_token_seq'), provider_attempt = 0`;
    case "IN_PROGRESS":
      return `status = 'IN_PROGRESS'`;
    case "BLOCKED":
      return `status = 'BLOCKED', ${noLease}, blocked_reason = 'provider_unavailable'`;
    case "COMPLETED":
      return `status = 'COMPLETED', ${noLease}, completion_kind = 'verified'`;
    case "FAILED":
      return `status = 'FAILED', ${noLease}, failure = '{"reason":"test"}'`;
    case "CANCELLED":
      return `status = 'CANCELLED', ${noLease}, cancel_reason = 'test'`;
  }
}

export async function setStatus(q: pg.Pool | pg.PoolClient, id: string, to: Status, extra = "", opts: { leaseSeconds?: number; owner?: string } = {}): Promise<void> {
  await q.query(`UPDATE wf.tasks SET ${entryPatch(to, opts)}${extra ? ", " + extra : ""} WHERE id = $1`, [id]);
}

/** Drive a fresh task into the requested state through legal transitions. */
export async function driveTo(q: pg.Pool | pg.PoolClient, objectiveId: string, target: Status): Promise<string> {
  const id = await createTask(q, objectiveId);
  const paths: Record<Status, Status[]> = {
    PENDING: [],
    READY: ["READY"],
    CLAIMED: ["READY", "CLAIMED"],
    IN_PROGRESS: ["READY", "CLAIMED", "IN_PROGRESS"],
    REVIEW: ["READY", "CLAIMED", "IN_PROGRESS", "REVIEW"],
    BLOCKED: ["READY", "CLAIMED", "IN_PROGRESS", "BLOCKED"],
    COMPLETED: ["READY", "CLAIMED", "IN_PROGRESS", "REVIEW", "COMPLETED"],
    FAILED: ["FAILED"],
    CANCELLED: ["CANCELLED"],
  };
  for (const s of paths[target]) await setStatus(q, id, s);
  return id;
}

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Short real leases: claim with a 0.15 s lease, then wait past it. No trigger is bypassed. */
export const SHORT_LEASE = 0.15;
export async function waitPastShortLease(q: pg.Pool | pg.PoolClient, id: string) {
  // The trigger uses PostgreSQL time. A JavaScript timer alone cannot establish expiry.
  for (let attempt = 0; attempt < 50; attempt++) {
    const { rows } = await q.query("SELECT lease_expires_at < clock_timestamp() AS expired FROM wf.tasks WHERE id = $1", [id]);
    if (rows[0]?.expired) return;
    await sleep(20);
  }
  throw new Error(`short lease for ${id} did not expire`);
}

/** Rolls back the migration of this name and everything after it, wherever it stands in the order. */
export async function migrateDownThrough(pool: pg.Pool, name: string): Promise<void> {
  const mine = (await loadMigrations(MIGRATIONS)).find((m) => m.name === name);
  if (!mine) throw new Error(`no migration named ${name}`);
  const newest = Number((await pool.query(`SELECT max(version) AS v FROM public.wf_schema_migrations`)).rows[0].v);
  await migrateDown(pool, MIGRATIONS, newest - mine.version + 1);
}
