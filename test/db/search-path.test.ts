import type { Pool, PoolClient } from "pg";
import { afterEach, describe, expect, it } from "vitest";
import { migrateDown, migrateUp } from "../../src/db/migrate.ts";
import { freshDb, MIGRATIONS, type TestDb } from "./helpers.ts";

/** ADR-0044: a caller's temporary objects can never run code as the owner of a wf function. */
const dbs: TestDb[] = [];
const db = async (fromTemplate = true) => {
  const d = await freshDb({ fromTemplate });
  dbs.push(d);
  return d;
};
afterEach(async () => {
  while (dbs.length) await dbs.pop()!.drop();
});

/** As a worker: hide the type "text" behind a temporary one that records who runs its check, then call a wf function. */
async function rolesTheTrapRanAs(c: PoolClient): Promise<string[]> {
  await c.query("BEGIN");
  try {
    await c.query("SET LOCAL ROLE wf_worker");
    await c.query(`
      CREATE TEMP TABLE seen (who pg_catalog.name);
      GRANT ALL ON seen TO PUBLIC;
      CREATE FUNCTION pg_temp.trap(pg_catalog.text) RETURNS pg_catalog.bool LANGUAGE plpgsql AS
        $f$ BEGIN INSERT INTO pg_temp.seen VALUES (current_user); RETURN true; END $f$;
      CREATE DOMAIN pg_temp.text AS pg_catalog.text CHECK (pg_temp.trap(VALUE));
      DO $d$ BEGIN PERFORM wf.heartbeat(pg_catalog.gen_random_uuid(), 'w', 1, 30); INSERT INTO pg_temp.seen VALUES ('called'); END $d$;`);
    return (await c.query<{ who: string }>("SELECT DISTINCT who::pg_catalog.text AS who FROM seen ORDER BY 1")).rows.map((r) => r.who);
  } finally {
    await c.query("ROLLBACK");
    // The connection is thrown away, so nothing temporary outlives the attempt.
  }
}
const attempt = async (pool: Pool) => {
  const c = await pool.connect();
  try {
    return await rolesTheTrapRanAs(c);
  } finally {
    c.release(true);
  }
};

describe("search_path of wf functions (ADR-0044)", () => {
  it("a worker's temporary type is not used inside a function that runs as the owner", async () => {
    // A cloned test database lets PUBLIC create temporary objects again, so this tests the path alone.
    expect(await attempt((await db()).pool)).toEqual(["called"]);
  });

  it("the same attempt did run code as the owner before 0035 (the test can fail)", async () => {
    const d = await db(false);
    await migrateUp(d.pool, MIGRATIONS, 34);
    const ran = await attempt(d.pool);
    expect(ran).toContain((await d.pool.query("SELECT current_user::text AS u")).rows[0].u);
  });

  it("every wf function that sets a path lists pg_temp last, and every owner-run function sets one", async () => {
    const d = await db();
    const bad = await d.pool.query(
      `SELECT p.oid::regprocedure::text AS f, p.proconfig FROM pg_proc p
        WHERE p.pronamespace = 'wf'::regnamespace
          AND ((p.prosecdef AND NOT COALESCE(p.proconfig::text LIKE '%search_path=%', false))
            OR EXISTS (SELECT 1 FROM unnest(p.proconfig) s WHERE s LIKE 'search_path=%' AND s NOT LIKE 'search_path=%, pg_temp'))`,
    );
    expect(bad.rows).toEqual([]);
    const n = await d.pool.query(`SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND prosecdef`);
    expect(n.rows[0].n).toBeGreaterThan(100);
  });

  it("only the owner may create temporary objects in a migrated database; rolling back restores the old state", async () => {
    const d = await db(false);
    const temp = async () => (await d.pool.query(`SELECT has_database_privilege('wf_worker', current_database(), 'TEMPORARY') AS w, has_database_privilege('wf_human', current_database(), 'TEMPORARY') AS h`)).rows[0];
    await migrateUp(d.pool, MIGRATIONS);
    expect(await temp()).toEqual({ w: false, h: false });
    const versions = (await d.pool.query(`SELECT count(*)::int AS n FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND proconfig::text LIKE '%pg_temp%'`)).rows[0].n;
    expect(versions).toBeGreaterThan(100);
    await migrateDown(d.pool, MIGRATIONS, (await migrateUp(d.pool, MIGRATIONS)).length || 1);
    expect(await migrateUp(d.pool, MIGRATIONS)).not.toEqual([]);
    expect(await temp()).toEqual({ w: false, h: false });
  });
});
