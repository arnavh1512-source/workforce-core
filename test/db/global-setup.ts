import pg from "pg";
import { migrateUp } from "../../src/db/migrate.ts";
import { adminQuery, baseConfig, MIGRATIONS, TEMPLATE_DB } from "./helpers.ts";

/** Builds one migrated template database; each test file clones it. */
/** Login roles created by tests (see logins.test.ts and chaos/harness.ts); never production names. */
const TEST_LOGIN = /^(login_(worker|orchestrator|verifier|human)|chaos_worker)_[0-9a-f]{6}$/;

/** Drop test logins left behind by an aborted earlier run. Runs before any test starts. */
async function sweepStaleTestLogins(): Promise<void> {
  const c = new pg.Client({ ...baseConfig(), database: "postgres" });
  await c.connect();
  try {
    const r = await c.query<{ rolname: string }>(`SELECT rolname FROM pg_roles WHERE rolname ~ '^(login_|chaos_worker_)'`);
    for (const { rolname } of r.rows) if (TEST_LOGIN.test(rolname)) await c.query(`DROP ROLE IF EXISTS ${rolname}`).catch(() => {});
  } finally {
    await c.end();
  }
}

async function build(): Promise<void> {
  // A side run (WF_TEST_TEMPLATE) must not touch logins the main run may be using.
  if (!process.env.WF_TEST_TEMPLATE) await sweepStaleTestLogins();
  await adminQuery(`DROP DATABASE IF EXISTS ${TEMPLATE_DB} WITH (FORCE)`);
  await adminQuery(`CREATE DATABASE ${TEMPLATE_DB} TEMPLATE template0`);
  const pool = new pg.Pool({ ...baseConfig(), database: TEMPLATE_DB });
  pool.on("error", () => {});
  try {
    await migrateUp(pool, MIGRATIONS);
  } finally {
    await pool.end();
  }
}

/**
 * The db and chaos projects each run this setup in the same process. Building twice dropped the
 * template while the other project's tests were cloning it, so it is built once, shared, and
 * dropped by the last project to finish. globalThis, because each project loads its own copy of this file.
 */
type Shared = { ready: Promise<void>; users: number };
const KEY = Symbol.for(`wf.test.template.${TEMPLATE_DB}`);
const store = globalThis as unknown as Record<symbol, Shared | undefined>;

export default async function setup(): Promise<() => Promise<void>> {
  const shared = (store[KEY] ??= { ready: build(), users: 0 });
  shared.users++;
  await shared.ready;
  return async () => {
    if (--shared.users > 0) return;
    store[KEY] = undefined;
    await adminQuery(`DROP DATABASE IF EXISTS ${TEMPLATE_DB} WITH (FORCE)`);
  };
}
