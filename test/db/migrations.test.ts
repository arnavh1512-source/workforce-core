import { cp, mkdtemp, rm, writeFile, appendFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadMigrations, migrateDown, migrateUp, migrationStatus } from "../../src/db/migrate.ts";
import { freshDb, MIGRATIONS, type TestDb } from "./helpers.ts";

const ALL = (await loadMigrations(MIGRATIONS)).map((m) => m.version);
const dbs: TestDb[] = [];
const empty = async () => {
  const d = await freshDb({ fromTemplate: false });
  dbs.push(d);
  return d;
};
afterEach(async () => {
  while (dbs.length) await dbs.pop()!.drop();
});

async function catalog(db: TestDb) {
  const r = await db.pool.query(`
    SELECT (SELECT count(*) FROM pg_namespace WHERE nspname = 'wf')::int AS schemas,
           (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'wf')::int AS relations,
           (SELECT count(*) FROM pg_db_role_setting s JOIN pg_database d ON d.oid = s.setdatabase
             WHERE d.datname = current_database())::int AS role_settings`);
  return r.rows[0];
}

describe("migration runner", () => {
  it("applies, rolls back completely, and re-applies", async () => {
    const db = await empty();
    expect(await migrateUp(db.pool, MIGRATIONS)).toEqual(ALL);
    const up = await catalog(db);
    expect(up.schemas).toBe(1);
    expect(up.relations).toBeGreaterThan(5);
    expect(up.role_settings).toBe(4);
    expect(await migrateUp(db.pool, MIGRATIONS)).toEqual([]); // idempotent
    expect(await migrateDown(db.pool, MIGRATIONS, ALL.length - 2)).toEqual(ALL.slice(2).reverse());
    expect(await migrateDown(db.pool, MIGRATIONS, 1)).toEqual([2]);
    expect((await catalog(db)).role_settings).toBe(0);
    expect(await migrateDown(db.pool, MIGRATIONS, 5)).toEqual([1]);
    expect(await catalog(db)).toEqual({ schemas: 0, relations: 0, role_settings: 0 });
    expect(await migrateUp(db.pool, MIGRATIONS)).toEqual(ALL);
    expect((await migrationStatus(db.pool, MIGRATIONS)).every((m) => m.applied)).toBe(true);
  });

  // Every migration after 0002 must roll back to exactly the previous state.
  for (const n of ALL.filter((v) => v >= 3)) {
    it(`rolling back ${String(n).padStart(4, "0")} restores exactly the functions, privileges, columns and triggers of ${n - 1}`, async () => {
      const before = await empty();
      const after = await empty();
      await migrateUp(before.pool, MIGRATIONS, n - 1);
      await migrateUp(after.pool, MIGRATIONS, n);
      await migrateDown(after.pool, MIGRATIONS, 1);
      const shape = async (d: TestDb) =>
        (
          await d.pool.query(`
            SELECT 'fn:' || p.proname || ':' || md5(pg_get_functiondef(p.oid)) || ':' || p.prosecdef || ':' || coalesce(p.proacl::text, '') AS k
              FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'wf'
            UNION ALL
            SELECT 'col:' || table_name || '.' || column_name || ':' || data_type FROM information_schema.columns WHERE table_schema = 'wf'
            UNION ALL
            SELECT 'trg:' || tgname FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'wf' AND NOT t.tgisinternal
            UNION ALL
            SELECT 'acl:' || c.relname || ':' || coalesce(c.relacl::text, '') FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
             WHERE n.nspname = 'wf'
            ORDER BY 1`)
        ).rows.map((r) => r.k);
      expect(await shape(after)).toEqual(await shape(before));
    });
  }

  it("refuses to continue when an applied migration was edited", async () => {
    const db = await empty();
    const dir = await mkdtemp(join(tmpdir(), "mig-"));
    await cp(MIGRATIONS, dir, { recursive: true });
    await migrateUp(db.pool, dir);
    await appendFile(join(dir, "0001_core_schema.up.sql"), "\n-- edited\n");
    await expect(migrateUp(db.pool, dir)).rejects.toThrow(/edited after it was applied/);
    await rm(dir, { recursive: true });
  });

  it("requires a down file for every up file and contiguous versions", async () => {
    const dir = await mkdtemp(join(tmpdir(), "mig-"));
    await writeFile(join(dir, "0001_a.up.sql"), "SELECT 1;");
    await expect(loadMigrations(dir)).rejects.toThrow(/no down file/);
    await writeFile(join(dir, "0001_a.down.sql"), "SELECT 1;");
    await writeFile(join(dir, "0003_c.up.sql"), "SELECT 1;");
    await writeFile(join(dir, "0003_c.down.sql"), "SELECT 1;");
    await expect(loadMigrations(dir)).rejects.toThrow(/contiguous/);
    await rm(dir, { recursive: true });
  });

  it("a failing migration is rolled back as a whole and not recorded", async () => {
    const db = await empty();
    const dir = await mkdtemp(join(tmpdir(), "mig-"));
    await cp(MIGRATIONS, dir, { recursive: true });
    await writeFile(join(dir, `${String(ALL.length + 1).padStart(4, "0")}_broken.up.sql`), "CREATE TABLE wf.half_done (x int);\nSELECT * FROM no_such_table;");
    await writeFile(join(dir, `${String(ALL.length + 1).padStart(4, "0")}_broken.down.sql`), "DROP TABLE wf.half_done;");
    await expect(migrateUp(db.pool, dir)).rejects.toThrow(/_broken \(up\) failed/);
    const st = await migrationStatus(db.pool, dir);
    expect(st.map((m) => m.applied)).toEqual([...ALL.map(() => true), false]);
    const t = await db.pool.query(`SELECT to_regclass('wf.half_done') AS t`);
    expect(t.rows[0].t).toBeNull();
    await rm(dir, { recursive: true });
  });

  it("concurrent runners serialise on the advisory lock; each migration applies once", async () => {
    const db = await empty();
    const [a, b] = await Promise.all([migrateUp(db.pool, MIGRATIONS), migrateUp(db.pool, MIGRATIONS)]);
    expect([...a, ...b].sort((x, y) => x - y)).toEqual(ALL);
    const n = await db.pool.query(`SELECT count(*)::int AS n FROM public.wf_schema_migrations`);
    expect(n.rows[0].n).toBe(ALL.length);
  });
});
