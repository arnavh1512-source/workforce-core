import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropLogin, provisionLogin, type BaseRole } from "../../src/db/logins.ts";
import { provisionBackupLogin } from "../../src/backup/login.ts";
import { Queue } from "../../src/queue/queue.ts";
import { migrateUp } from "../../src/db/migrate.ts";
import { adminConfig, asRole, freshDb, MIGRATIONS, pgCode, tcpTarget, type TestDb } from "./helpers.ts";
import { plan } from "./queue-helpers.ts";

/**
 * Permission tests through SEPARATE LOGINS over TCP with passwords: no
 * superuser session and no SET ROLE anywhere on these connections.
 */
let db: TestDb;
const suffix = randomBytes(3).toString("hex");
const logins = new Map<BaseRole, { name: string; pool: pg.Pool; config: pg.ClientConfig }>();

beforeAll(async () => {
  // Migrated from scratch, not cloned: role settings made with ALTER ROLE ... IN DATABASE
  // are stored per database and are NOT carried over by CREATE DATABASE ... TEMPLATE.
  db = await freshDb({ fromTemplate: false });
  await migrateUp(db.pool, MIGRATIONS);
  const tcp = await tcpTarget();
  for (const role of ["wf_worker", "wf_orchestrator", "wf_human", "wf_verifier"] as BaseRole[]) {
    const name = `${role.replace("wf_", "login_")}_${suffix}`;
    const password = randomBytes(24).toString("base64url"); // per run, never logged
    await provisionLogin(db.pool, { name, memberOf: role, password });
    const config = { ...tcp, database: db.name, user: name, password };
    const pool = new pg.Pool({ ...config, max: 4 });
    pool.on("error", () => {}); // the database is dropped WITH (FORCE) at teardown
    logins.set(role, { name, config, pool });
  }
});
afterAll(async () => {
  for (const { pool } of logins.values()) await pool.end();
  await db?.drop(); // drop the database first: it holds the logins' grants
  const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
  await admin.connect();
  for (const { name } of logins.values()) await dropLogin(admin, name);
  await admin.end();
});

const L = (r: BaseRole) => logins.get(r)!;

describe("separate login roles (no superuser, no SET ROLE)", () => {
  it("each login is a plain member of its group role, not a superuser, with the group's timeouts", async () => {
    for (const [role, { name, pool }] of logins) {
      const r = await pool.query(`SELECT current_user, session_user, current_setting('is_superuser') AS su,
                                         (SELECT rolsuper OR rolcreaterole OR rolcreatedb OR rolbypassrls FROM pg_roles WHERE rolname = current_user) AS powerful,
                                         pg_has_role(current_user, $1, 'MEMBER') AS member,
                                         current_setting('statement_timeout') AS st`, [role]);
      expect(r.rows[0]).toEqual({ current_user: name, session_user: name, su: "off", powerful: false, member: true, st: role === "wf_orchestrator" ? "10s" : role === "wf_human" ? "30s" : "5s" });
    }
  });

  it("no login can write tasks or acceptance criteria directly; only the orchestrator can insert plans", async () => {
    const o = (await L("wf_orchestrator").pool.query(`INSERT INTO wf.objectives (project_id, statement, max_cost_usd) VALUES ('login-p', 's', 1) RETURNING id`)).rows[0].id;
    const t = (await L("wf_orchestrator").pool.query(
      `INSERT INTO wf.tasks (objective_id, project_id, idempotency_key, description, agent_definition_id, verification_method) VALUES ($1, 'login-p', 'k1', 'd', 'worker', 'none') RETURNING id`, [o])).rows[0].id;
    await L("wf_orchestrator").pool.query(`INSERT INTO wf.acceptance_criteria (task_id, criteria) VALUES ($1, '["c"]')`, [t]);
    for (const role of ["wf_worker", "wf_verifier", "wf_human", "wf_orchestrator"] as BaseRole[]) {
      const p = L(role).pool;
      expect(await pgCode(p.query(`UPDATE wf.tasks SET status = 'READY' WHERE id = $1`, [t])), role).toBe("42501");
      expect(await pgCode(p.query(`DELETE FROM wf.tasks WHERE id = $1`, [t])), role).toBe("42501");
      expect(await pgCode(p.query(`UPDATE wf.acceptance_criteria SET criteria = '["weaker"]' WHERE task_id = $1`, [t])), role).toBe("42501");
      expect(await pgCode(p.query(`DELETE FROM wf.acceptance_criteria WHERE task_id = $1`, [t])), role).toBe("42501");
    }
    for (const role of ["wf_worker", "wf_verifier", "wf_human"] as BaseRole[]) {
      expect(await pgCode(L(role).pool.query(
        `INSERT INTO wf.tasks (objective_id, project_id, idempotency_key, description, agent_definition_id, verification_method) VALUES ($1, 'login-p', $2, 'd', 'worker', 'none')`, [o, `k-${role}`])), role).toBe("42501");
      expect(await pgCode(L(role).pool.query(`INSERT INTO wf.acceptance_criteria (task_id, criteria) VALUES ($1, '["x"]')`, [t])), role).toBe("42501");
    }
  });

  it("the SECURITY DEFINER boundary: each login can call exactly its own functions", async () => {
    const z = "00000000-0000-0000-0000-000000000000";
    const denied = async (role: BaseRole, sql: string) => expect(await pgCode(L(role).pool.query(sql)), `${role}: ${sql}`).toBe("42501");
    await denied("wf_worker", `SELECT wf.review_task('${z}', 'pass', 'none', '[]')`);
    await denied("wf_worker", `SELECT wf.resolve_blocked('${z}', 'retry', 'x')`);
    await denied("wf_worker", `SELECT * FROM wf.reap_expired(1)`);
    await denied("wf_worker", `SELECT wf._fenced('${z}', 'w', 1, ARRAY['READY']::wf.task_status[])`);
    await denied("wf_worker", `SELECT wf._cancel_objective('${z}', 'x')`);
    await denied("wf_orchestrator", `SELECT * FROM wf.claim_task('o', 10)`);
    await denied("wf_orchestrator", `SELECT wf.submit_output('${z}', 'o', 1, '{}', 'trusted')`);
    await denied("wf_orchestrator", `SELECT wf.resolve_blocked('${z}', 'retry', 'x')`);
    await denied("wf_human", `SELECT * FROM wf.claim_task('h', 10)`);
    await denied("wf_human", `SELECT wf.review_task('${z}', 'pass', 'none', '[]')`);
    await denied("wf_verifier", `SELECT * FROM wf.claim_task('v', 10)`);
    await denied("wf_verifier", `SELECT wf.review_task('${z}', 'pass', 'none', '[]')`);
  });

  it("a full lifecycle runs through the logins alone, and history names the login", async () => {
    const orch = new Queue(L("wf_orchestrator").pool);
    const worker = new Queue(L("wf_worker").pool);
    const human = new Queue(L("wf_human").pool);
    const o = await orch.createObjective({ projectId: "login-q", statement: "s", hardConstraints: [], maxCostUsd: 1 });
    const ids = await orch.persistPlan(o, plan({ only: [] }));
    const c = (await worker.claim("w-login", 30, { project: "login-q" }))!;
    await worker.start(c, "w-login");
    await worker.submitOutput(c, "w-login", { status: "completed", result: "" }, "trusted");
    for (let i = 0; i < 4; i++) {
      const s = await orch.review(ids.get("only")!, "fail", "acceptance_checks", ["empty"]);
      if (s === "BLOCKED") break;
      const again = (await worker.claim("w-login", 30, { project: "login-q" }))!;
      await worker.start(again, "w-login");
      await worker.submitOutput(again, "w-login", { status: "completed", result: "" }, "trusted");
    }
    expect(await human.resolveBlocked(ids.get("only")!, "cancel", "decided by a person")).toBe("CANCELLED");
    const actors = await db.pool.query(`SELECT DISTINCT split_part(actor, '/', 1) AS who FROM wf.task_events WHERE task_id = $1`, [ids.get("only")]);
    expect(actors.rows.map((r) => r.who).sort()).toEqual([L("wf_human").name, L("wf_orchestrator").name, L("wf_worker").name].sort());
  });
});

describe("SET ROLE really drops superuser rights (so SET ROLE tests are valid)", () => {
  for (const role of ["wf_worker", "wf_orchestrator", "wf_verifier", "wf_human"]) {
    it(`${role}: not superuser; superuser-only actions are denied`, async () => {
      await asRole(db.pool, role, async (c) => {
        expect((await c.query(`SELECT current_setting('is_superuser') AS su`)).rows[0].su).toBe("off");
        await c.query("SAVEPOINT s");
        expect(await pgCode(c.query(`SELECT pg_read_file('/etc/hostname')`))).toBe("42501");
        await c.query("ROLLBACK TO SAVEPOINT s");
        expect(await pgCode(c.query(`CREATE ROLE should_not_exist`))).toBe("42501");
      });
    });
  }
});

describe("audit log on fresh connections", () => {
  it("a worker login can write an audit event on a brand-new connection (no wf.actor setting yet)", async () => {
    const fresh = new pg.Client(L("wf_worker").config);
    await fresh.connect();
    try {
      await fresh.query(`SELECT wf.audit_event('fresh_connection_probe', 'x', '{}')`);
      const r = await db.pool.query(`SELECT actor FROM wf.audit_log WHERE action = 'fresh_connection_probe'`);
      expect(r.rows[0].actor).toBe(`${L("wf_worker").name}/audit_event`);
    } finally {
      await fresh.end();
    }
  });
});

describe("an owner that is no superuser (a hosted database such as Supabase)", () => {
  it("makes a login, renews its password, and never leaves it extra rights", async () => {
    const owner = `hosted_owner_${suffix}`, site = `hosted_site_${suffix}`, back = `hosted_back_${suffix}`, strong = `hosted_strong_${suffix}`;
    const pass = () => randomBytes(24).toString("base64url");
    const tcp = await tcpTarget(), ownerPass = pass();
    const attrs = async (n: string) => (await db.pool.query(`SELECT rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls AS more, rolinherit, rolcanlogin FROM pg_roles WHERE rolname = $1`, [n])).rows[0];
    await db.pool.query(`CREATE ROLE ${owner} LOGIN CREATEROLE CREATEDB BYPASSRLS REPLICATION PASSWORD '${ownerPass}'`);
    await db.pool.query(`GRANT wf_member, pg_read_all_data TO ${owner} WITH ADMIN OPTION`);
    const pool = new pg.Pool({ ...tcp, database: db.name, user: owner, password: ownerPass, max: 2 });
    pool.on("error", () => {});
    try {
      for (const password of [pass(), pass()]) {
        await provisionLogin(pool, { name: site, memberOf: "wf_member", password });
        const c = new pg.Client({ ...tcp, database: db.name, user: site, password });
        await c.connect();
        expect((await c.query("SELECT current_user AS u")).rows[0].u).toBe(site);
        await c.end();
        await provisionBackupLogin(pool, back, password);
      }
      expect(await attrs(site)).toEqual({ more: false, rolinherit: true, rolcanlogin: true });
      expect(await attrs(back)).toEqual({ more: false, rolinherit: true, rolcanlogin: true });
      // A login that has more: an administrator takes it away; an owner who may not is refused, not obeyed by half.
      await db.pool.query(`CREATE ROLE ${strong} LOGIN SUPERUSER`);
      await expect(provisionLogin(pool, { name: strong, memberOf: "wf_member", password: pass() })).rejects.toThrow(/permission denied/);
      await provisionLogin(db.pool, { name: strong, memberOf: "wf_member", password: pass() });
      expect((await attrs(strong)).more).toBe(false);
    } finally {
      for (const n of [site, back]) await dropLogin(pool, n).catch(() => {});
      await pool.end();
      await db.pool.query(`DROP OWNED BY ${owner} CASCADE`).catch(() => {});
      for (const n of [strong, owner]) await dropLogin(db.pool, n);
    }
  });
});
