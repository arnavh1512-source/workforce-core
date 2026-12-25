import { execFile, spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chmod, mkdir, readdir, readFile, rm, stat, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClientRegistry } from "../../domains/shopify-bi/src/clients.ts";
import { hashPassword } from "../../domains/shopify-bi/src/console/auth.ts";
import { buildHost } from "../../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer } from "../../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../../domains/shopify-bi/src/console/test-runs.ts";
import { ConsoleClient } from "../../domains/shopify-bi/test/db/console-helpers.ts";
import { domainPages } from "../../apps/pages.ts";
import { runDrill } from "../../src/backup/drill.ts";
import { openEnvelope } from "../../src/backup/envelope.ts";
import { sealKeys } from "../../src/backup/keys.ts";
import { provisionBackupLogin } from "../../src/backup/login.ts";
import { makeBackup, type MakeOptions } from "../../src/backup/make.ts";
import { listBackups, readStatus, sha256File, updateStatus } from "../../src/backup/places.ts";
import { syncRemovals } from "../../src/backup/removals.ts";
import { restoreBackup, restoreReport, verifyBackup, type RestoreOptions } from "../../src/backup/restore.ts";
import { timerRound } from "../../src/backup/timer.ts";
import { watchBackups } from "../../src/backup/watch.ts";
import { migrateUp, loadMigrations } from "../../src/db/migrate.ts";
import { databaseExists, dbName, drillDatabases, makeDb, openDb, PASSPHRASE, target, testCompanyWithFile, world, type Db, type World } from "./backup-helpers.ts";
import { adminConfig, adminQuery, asRole, createObjective, createTask, MIGRATIONS, migrateDownThrough, pgCode, tcpTarget } from "./helpers.ts";
import { makers } from "./outcome-helpers.ts";
import { calls } from "./workspace-helpers.ts";

/** Backups and the practised restore (ADR-0058), against real PostgreSQL and its own programs. */
let db: Db, w: World, made: string, boss: { token: string; id: string; company: string }, privateKey: string;
const restored: Db[] = [];

beforeAll(async () => {
  db = await makeDb();
  w = await world();
  privateKey = await w.privateKey();
  ({ boss } = await testCompanyWithFile(db, w.master));
});
afterAll(async () => {
  for (const d of restored) await d.drop();
  await db?.drop();
  if (w) await rm(w.root, { recursive: true, force: true });
});

const dir = () => w.env.WF_BACKUP_DIR!;
const backup = (o: MakeOptions = {}) => makeBackup({ env: w.env, database: target(db.name), ...o });
const files = async (d = dir()) => (await readdir(d).catch(() => [] as string[])).filter((f) => f.startsWith("wf-backup-")).sort();
const fresh = async () => { await rm(dir(), { recursive: true, force: true }); };
const restore = (o: Partial<RestoreOptions> & { file: string }) =>
  restoreBackup({ env: w.env, privateKey, into: dbName(), admin: target("postgres"), confirm: async () => true, ...o });
const restoredAs = async (file: string, o: Partial<RestoreOptions> = {}) => {
  const into = o.into ?? dbName();
  const result = await restore({ file, ...o, into });
  const d = openDb(into);
  restored.push(d);
  return { d, result };
};
const one = async <T = any>(d: Db, sql: string, args: unknown[] = []) => (await d.pool.query(sql, args)).rows[0] as T;
const n = async (d: Db, sql: string) => Number((await one<{ n: string }>(d, `SELECT count(*) AS n FROM ${sql}`)).n);

describe("one backup", () => {
  it("is one encrypted file with a small label that names nobody, both private, and the status says so", async () => {
    await fresh();
    const r = await backup();
    const path = join(dir(), r.label.file);
    made = path;
    expect(await files()).toEqual([r.label.file.replace(/wfb$/, "json"), r.label.file]);
    const bytes = await readFile(path);
    for (const secret of ["acme", "Company", "made-up.txt", "Boss"]) expect(bytes.includes(secret), secret).toBe(false);
    const text = await readFile(path.replace(/wfb$/, "json"), "utf8");
    for (const secret of ["acme", "boss", "Company"]) expect(text).not.toContain(secret);
    expect(JSON.parse(text)).toMatchObject({ bytes: bytes.length, migration: (await loadMigrations(MIGRATIONS)).length });
    for (const f of await files()) expect((await stat(join(dir(), f))).mode & 0o077).toBe(0);
    expect((await readStatus(dir()))!.lastGood).toMatchObject({ file: r.label.file, bytes: bytes.length });
    const inside = await verifyBackup(path, privateKey);
    expect(inside.counts["wf.ws_companies"]).toBe(1);
    expect(inside.clients).toHaveProperty("demo.json");
    expect(JSON.stringify(inside)).not.toContain(w.master.toString("base64"));
    expect(JSON.stringify(inside)).not.toContain("made-up-contact-key");
  });
  it("names every role the database grants anything to, so a new computer can make them first", async () => {
    const inside = await verifyBackup(made, privateKey);
    const granted = (await db.pool.query<{ r: string }>(
      `SELECT DISTINCT pg_get_userbyid(a.grantee) AS r FROM (
         SELECT (aclexplode(relacl)).grantee FROM pg_class UNION ALL SELECT (aclexplode(proacl)).grantee FROM pg_proc UNION ALL SELECT (aclexplode(nspacl)).grantee FROM pg_namespace
         UNION ALL SELECT (aclexplode(attacl)).grantee FROM pg_attribute) a WHERE a.grantee <> 0`)).rows.map((x) => x.r).filter((r) => r.startsWith("wf_"));
    // No grant of its own, but a guard names it (pg_has_role), which fails if the role is missing.
    expect(inside.roles).toContain("wf_paysync");
    for (const r of granted) expect([...inside.roles, inside.ownerRole]).toContain(r);
  });
  it("refuses when there is no key yet, and when the disk is nearly full, leaving nothing", async () => {
    await fresh();
    await expect(backup({ env: { ...w.env, HOME: join(w.root, "nobody") } })).rejects.toThrow(/backup:keys/);
    await expect(backup({ freeBytes: async () => 1000 })).rejects.toThrow(/nearly full/);
    expect(await files()).toEqual([]);
    expect((await readStatus(dir()))!.lastError!.message).toMatch(/nearly full/);
  });
  it("leaves nothing that looks whole when the disk fills or pg_dump fails part way", async () => {
    await fresh();
    await expect(backup({ step: (s) => { if (s === "dumping") throw Object.assign(new Error("no space"), { code: "ENOSPC" }); } })).rejects.toThrow(/filled up/);
    await expect(backup({ step: (s) => { if (s === "written") throw new Error("power"); } })).rejects.toThrow(/power/);
    const bin = join(w.root, "bin");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "pg_dump"), `#!/bin/sh\n[ "$1" = --version ] && { echo "pg_dump (PostgreSQL) 99.0"; exit 0; }\necho half a dump\necho "pg_dump: error: lost" >&2\nexit 1\n`);
    await chmod(join(bin, "pg_dump"), 0o700);
    await expect(backup({ env: { ...w.env, WF_PG_BIN: bin } })).rejects.toThrow(/pg_dump failed.*lost/);
    expect(await files()).toEqual([]);
  });
  it("clears what a killed backup left behind", async () => {
    await mkdir(dir(), { recursive: true });
    await writeFile(join(dir(), "wf-backup-20260101T000000Z-aaaaaa.wfb.partial"), "half");
    await backup();
    expect((await files()).filter((f) => f.endsWith(".partial"))).toEqual([]);
  });
  it("refuses a second one while one is running, and that is not a failure", async () => {
    await fresh();
    let release!: () => void, reached!: () => void;
    const held = new Promise<void>((r) => { release = r; });
    const there = new Promise<void>((r) => { reached = r; });
    const first = backup({ step: async (s) => { if (s === "dumping") { reached(); await held; } } });
    await there;
    await expect(backup()).rejects.toThrow(/another backup/);
    release();
    await first;
    expect((await listBackups(dir())).length).toBe(1);
    expect((await readStatus(dir()))!.lastError).toBeUndefined();
  });
  it("is one consistent moment while the database is being written hard", async () => {
    await fresh();
    let writing = true, written = 0;
    const writer = async () => {
      while (writing) {
        await db.pool.query(`INSERT INTO wf.audit_log (actor, action) VALUES ('load', 'load') `);
        written++;
      }
    };
    const writers = [writer(), writer(), writer()];
    let r;
    try {
      r = await backup();
    } finally {
      writing = false;
      await Promise.all(writers);
    }
    expect(written).toBeGreaterThan(5);
    // The restore itself refuses a database whose row counts differ from those noted with the dump.
    const { d } = await restoredAs(join(dir(), r.label.file));
    expect(await n(d, "wf.audit_log WHERE action = 'load'")).toBeLessThanOrEqual(written);
  });
  it("is made by a login that can read everything and change nothing", async () => {
    await fresh();
    const login = `wf_bk_login_${randomBytes(4).toString("hex")}`;
    const password = randomBytes(12).toString("hex");
    try {
      await provisionBackupLogin(db.pool, login, password);
      const at = await tcpTarget();
      const as = { ...at, user: login, password, database: db.name };
      const r = await backup({ database: as });
      expect(r.label.bytes).toBeGreaterThan(1000);
      const c = new pg.Client(as);
      await c.connect();
      try {
        expect(await pgCode(c.query(`INSERT INTO wf.audit_log (actor, action) VALUES ('x', 'x')`))).toBe("42501");
        expect(await pgCode(c.query(`DELETE FROM wf.ws_files`))).toBe("42501");
      } finally {
        await c.end();
      }
    } finally {
      await db.pool.query(`REVOKE pg_read_all_data FROM ${login}; DROP ROLE IF EXISTS ${login}`).catch(() => {});
    }
  });
  it("never turns a login with more rights into the backup login", async () => {
    const login = `wf_bk_admin_${randomBytes(4).toString("hex")}`;
    await db.pool.query(`CREATE ROLE ${login} NOLOGIN CREATEDB`);
    try {
      await expect(provisionBackupLogin(db.pool, login, "x".repeat(20))).rejects.toThrow(/more rights/);
      expect((await one(db, `SELECT rolcreatedb AS c FROM pg_roles WHERE rolname = $1`, [login])).c).toBe(true);
    } finally {
      await db.pool.query(`DROP ROLE ${login}`);
    }
  });
});

describe("a damaged, cut or foreign file", () => {
  let file: string;
  beforeAll(async () => { await fresh(); file = join(dir(), (await backup()).label.file); });
  const refused = async (change: () => Promise<void>, why: RegExp) => {
    const whole = await readFile(file);
    const into = dbName();
    try {
      await change();
      await expect(restore({ file, into })).rejects.toThrow(why);
      expect(await databaseExists(into)).toBe(false);
    } finally {
      await writeFile(file, whole);
    }
  };
  it("is refused before any database is made", async () => {
    await refused(async () => { const b = await readFile(file); b[b.length >> 1] = b[b.length >> 1]! ^ 1; await writeFile(file, b); }, /checksum/);
    await refused(async () => truncate(file, (await stat(file)).size - 1000), /checksum/);
    // The label rewritten to match: the encryption still refuses it.
    const json = file.replace(/wfb$/, "json");
    const label = await readFile(json, "utf8");
    try {
      await refused(async () => {
        await truncate(file, (await stat(file)).size - 1000);
        await writeFile(json, JSON.stringify({ ...JSON.parse(label), sha256: await sha256File(file) }));
      }, /cut off|damaged/);
    } finally {
      await writeFile(json, label);
    }
  });
  it("cannot be opened with another envelope's key, and a wrong passphrase opens none", async () => {
    const other = await world();
    try {
      await expect(restore({ file, privateKey: await other.privateKey() })).rejects.toThrow(/another backup key/);
    } finally {
      await rm(other.root, { recursive: true, force: true });
    }
    await expect(runDrill({ env: w.env, envelope: w.envelope, passphrase: "not the passphrase at all", prefix: "wf_bk_drill_", admin: target("postgres") })).rejects.toThrow(/wrong passphrase/);
    expect((await readStatus(dir()))!.drill).toBeUndefined();
  });
  it("leaves no database behind when loading it fails", async () => {
    const bin = join(w.root, "bad-restore");
    await mkdir(bin, { recursive: true });
    await writeFile(join(bin, "pg_restore"), `#!/bin/sh\n[ "$1" = --version ] && { echo "pg_restore (PostgreSQL) 99.0"; exit 0; }\ncat >/dev/null\necho "pg_restore: error: no" >&2\nexit 1\n`);
    await chmod(join(bin, "pg_restore"), 0o700);
    const into = dbName();
    await expect(restore({ file, into, env: { ...w.env, WF_PG_BIN: bin } })).rejects.toThrow(/pg_restore failed/);
    expect(await databaseExists(into)).toBe(false);
  });
});

describe("a restore", () => {
  it("goes only into an empty database, and only after a yes", async () => {
    await fresh();
    const file = join(dir(), (await backup()).label.file);
    const full = await makeDb();
    restored.push(full);
    await full.pool.query(`CREATE TABLE public.mine (x int); INSERT INTO public.mine VALUES (1)`);
    await expect(restore({ file, into: full.name })).rejects.toThrow(/not empty/);
    expect(await n(full, "public.mine")).toBe(1);
    const into = dbName();
    let shown: Record<string, unknown> = {};
    await expect(restore({ file, into, confirm: async (p) => { shown = p; return false; } })).rejects.toThrow(/not confirmed/);
    expect(shown).toMatchObject({ into, exists: false });
    expect(await databaseExists(into)).toBe(false);
    const empty = dbName();
    await adminQuery(`CREATE DATABASE ${empty} TEMPLATE template0`);
    const { d } = await restoredAs(file, { into: empty });
    expect(await n(d, "wf.ws_companies")).toBe(1);
  });

  it("signs everyone out, stops the agents, and runs nothing again", async () => {
    const api = calls(db.pool);
    // Work that is waiting at the moment of the backup.
    const invite = "b".repeat(63) + "2";
    await api.member("ws_invite_user", boss.token, "new@acme.test", "New", ["sales"], false, invite);
    const asked = await api.member("ws_ask", boss.token, "sales", "Who should we call first?");
    const later = await api.member("ws_ask", boss.token, "hr", "Make a checklist");
    await db.pool.query(`INSERT INTO wf.ws_schedules (company, department, question, every, day, made_by, created_at)
      VALUES ('acme', 'finance', 'Monthly summary', 'month', 1, $1, now() - interval '70 days')`, [boss.id]);
    const objective = await createObjective(db.pool, "acme");
    await createTask(db.pool, objective, { project: "acme" });
    await db.pool.query(`INSERT INTO wf.ws_challenges (challenge_hash, site, purpose, binding) VALUES ($1, 'company', 'login', $1)`, ["c".repeat(64)]);
    await fresh();
    const file = join(dir(), (await backup()).label.file);

    const { d, result } = await restoredAs(file);
    expect(await n(d, "wf.ws_sessions WHERE revoked_at IS NULL")).toBe(0);
    expect(await n(d, "wf.ws_challenges WHERE spent_at IS NULL")).toBe(0);
    expect(await n(d, "wf.ws_invites WHERE used_at IS NULL AND revoked_at IS NULL")).toBe(0);
    expect(await pgCode(calls(d.pool).member("ws_me", boss.token))).toBe("WF150");
    expect(await n(d, "wf.stops WHERE ended_at IS NULL AND project_id IS NULL AND level = 'owner'")).toBe(1);
    expect(await n(d, "wf.ws_asks WHERE state IN ('asked', 'working')")).toBe(0);
    expect(await n(d, "wf.ws_jobs WHERE state IN ('waiting', 'working')")).toBe(0);
    expect((await one(d, `SELECT status FROM wf.objectives WHERE id = $1`, [objective])).status).toBe("CANCELLED");
    const report = restoreReport(result);
    for (const id of [asked, later, objective]) expect(report).toContain(id);
    expect(report).toMatch(/regular work, this round skipped: acme/);

    // The owner presses start: nothing of the lost hours is picked up, and the regular work of this round is not made again.
    await d.pool.query(`SELECT wf.stop_lift(NULL, 'owner', 'checked', 'owner')`);
    expect(await makers(d.pool).dash.schedules()).toBe(0);
    expect(await asRole(d.pool, "wf_runner", async (c) => (await c.query(`SELECT wf.wr_claim('w', 60, false) AS v`)).rows[0].v)).toBeNull();
    expect((await one(d, `SELECT wf.wa_ask_claim('w', 60) AS v`)).v).toBeNull();
    // The database that was backed up is as it was.
    expect(await n(db, "wf.stops WHERE ended_at IS NULL")).toBe(0);
    expect(await n(db, "wf.ws_asks WHERE state = 'asked'")).toBe(2);
  });

  it("does not bring back what was deleted after the backup, from a list kept outside it", async () => {
    const m = makers(db.pool);
    const { lead } = await m.draft("acme", { business: "Forget Me Cafe" });
    await db.pool.query(`UPDATE wf.sales_leads SET email_hash = $2, email_domain = 'forget.example' WHERE id = $1`, [lead, "d".repeat(64)]);
    await m.diagnosis("acme");
    await fresh();
    const file = join(dir(), (await backup()).label.file);
    // After the backup: the person asks to be erased, someone says no, and a client is erased.
    await db.pool.query(`SELECT wf._sales_erase('acme', ARRAY[$1]::uuid[], clock_timestamp(), 'owner', true)`, [lead]);
    await db.pool.query(`SELECT wf.sales_dnc_add('acme', 'domain', 'no-thanks.example', 'asked', 'owner')`);
    await db.pool.query(`SELECT wf.diag_erase_client('acme', 'owner', 'asked for it', 'acme')`);
    await syncRemovals(db.pool, dir(), null);
    const text = await readFile(join(dir(), "removals.jsonl"), "utf8");
    expect(text).toContain(lead);
    expect(text).not.toContain("Forget Me");

    const { d, result } = await restoredAs(file);
    expect(await n(d, "wf.sales_leads")).toBe(0);
    expect(await n(d, "wf.sales_do_not_contact WHERE kind = 'email'")).toBe(1);
    expect(await n(d, "wf.sales_do_not_contact WHERE value_norm = 'no-thanks.example'")).toBe(1);
    expect(await n(d, "wf.diag_records")).toBe(0);
    expect(result.applied).toMatchObject({ leads: 1, diagnosisClients: 1 });

    // An older backup that never held the client's data restores all the same.
    await fresh();
    const empty = join(dir(), (await backup()).label.file);
    await writeFile(join(dir(), "removals.jsonl"), `${JSON.stringify({ at: new Date().toISOString(), kind: "diag_client", project: "acme", ref: "" })}\n`);
    await expect(restoredAs(empty)).resolves.toMatchObject({ result: { applied: { diagnosisClients: 0 } } });
  });

  it("brings an older backup up to date", async () => {
    const all = await loadMigrations(MIGRATIONS);
    const before = all.find((x) => x.name === "company_keys_and_runner")!.version - 1;
    const old = await makeDb("template0");
    restored.push(old);
    await migrateUp(old.pool, MIGRATIONS, before);
    await fresh();
    const r = await backup({ database: target(old.name) });
    expect(r.label.migration).toBe(before);
    const { d, result } = await restoredAs(join(dir(), r.label.file));
    expect(result.migrated).toEqual(all.filter((x) => x.version > before).map((x) => x.version));
    expect(await n(d, "wf.removals")).toBe(0);
    expect(await n(d, "wf.stops WHERE ended_at IS NULL")).toBe(1);
  });
});

describe("the practised restore", () => {
  const drill = (o: Partial<Parameters<typeof runDrill>[0]> = {}) => runDrill({ env: w.env, envelope: w.envelope, passphrase: PASSPHRASE, prefix: "wf_bk_drill_", admin: target("postgres"), ...o });
  it("restores the newest backup into a throwaway database, checks it, removes it and reports", async () => {
    await fresh();
    const r0 = await backup();
    const r = await drill();
    expect(r).toMatchObject({ ok: true, file: r0.label.file, note: "" });
    expect(r.database).toMatch(/^wf_bk_drill_[0-9a-f]{12}$/);
    const said = r.checks.join("\n");
    for (const part of [/rows match/, /triggers/, /migrations 1 to/, /audit log refuses/, /no sign-in/, /opens all 1 company keys/, /a file of the test company acme opened \(33 bytes\)/]) expect(said).toMatch(part);
    expect(await drillDatabases()).toEqual([]);
    const s = (await readStatus(dir()))!;
    expect(s.drill).toMatchObject({ ok: true, file: r0.label.file });
    expect(s.lastGoodDrill!.file).toBe(r0.label.file);
  });
  it("fails, and says so, when the envelope does not open the companies' files or the backup is damaged", async () => {
    const bare = join(w.root, "stick", "no-master.envelope");
    await sealKeys({ env: { ...w.env, WF_WORKSPACE_MASTER_KEY: join(w.root, "none"), HOME: w.env.HOME }, to: bare, passphrase: PASSPHRASE, from: { path: w.envelope, passphrase: PASSPHRASE } });
    const r = await drill({ envelope: bare });
    expect(r.ok).toBe(false);
    expect(r.note).toMatch(/no master key/);
    await sealKeys({ env: w.env, to: join(w.root, "stick", "again.envelope"), passphrase: PASSPHRASE, from: { path: w.envelope, passphrase: PASSPHRASE } });
    const [newest] = await listBackups(dir());
    const path = join(dir(), newest!.file);
    const b = await readFile(path);
    b[200] = b[200]! ^ 1;
    await writeFile(path, b);
    const damaged = await drill();
    expect(damaged.ok).toBe(false);
    expect((await readStatus(dir()))!.drill).toMatchObject({ ok: false });
    expect(await drillDatabases()).toEqual([]);
  });
});

describe("keeping, copying, telling", () => {
  it("removes old ones in both places, only its own, also when the other disk was away at the time", async () => {
    await fresh();
    const usb = join(w.root, "usb");
    await mkdir(usb, { recursive: true });
    const env = { ...w.env, WF_BACKUP_COPY_DIR: usb };
    const at = (day: number) => new Date(Date.UTC(2026, 11, day, 3));
    await backup({ env, now: at(1) });
    await writeFile(join(usb, "photos.zip"), "mine");
    await writeFile(join(dir(), "notes.txt"), "mine");
    // The disk is away while the local folder passes its limits.
    await rm(usb + ".away", { recursive: true, force: true });
    await (await import("node:fs/promises")).rename(usb, usb + ".away");
    for (let d = 2; d <= 20; d++) {
      const r = await backup({ env, now: at(d) });
      expect(r.copied).toBe(false);
    }
    expect((await readStatus(dir()))!.copy).toMatchObject({ ok: false });
    expect(existsSync(usb)).toBe(false);
    expect((await readStatus(dir()))!.lastError).toBeUndefined();
    await (await import("node:fs/promises")).rename(usb + ".away", usb);
    for (let d = 21; d <= 30; d++) await backup({ env, now: at(d) });
    const local = (await listBackups(dir())).map((l) => l.made.slice(8, 10));
    expect(local.slice(0, 7)).toEqual(["30", "29", "28", "27", "26", "25", "24"]);
    expect(local.length).toBeLessThan(13);
    expect((await readdir(usb)).filter((f) => f.endsWith(".wfb")).length).toBeLessThan(13);
    expect(existsSync(join(usb, "photos.zip")) && existsSync(join(dir(), "notes.txt"))).toBe(true);
    expect(existsSync(join(usb, "removals.jsonl"))).toBe(true);
    // The first one is only on the other disk now (it was removed here while that disk was away).
    expect(local).not.toContain("01");
    expect((await readdir(usb)).some((f) => f.includes("20261201T"))).toBe(true);
    // More than a year on, it goes there too: nothing deleted stays in a backup for good.
    await backup({ env, now: new Date(Date.UTC(2028, 5, 1)) });
    expect((await readdir(usb)).filter((f) => f.endsWith(".wfb"))).toHaveLength(1);
    expect((await listBackups(dir())).length).toBe(1);
  }, 90_000); // 31 real backups: 8 seconds alone, more than 30 when the whole suite runs beside it
  it("the timer backs up once a day", async () => {
    await fresh();
    const lines: string[] = [];
    const env = { ...w.env, PGDATABASE: db.name };
    await timerRound(env, new Date(), (l) => lines.push(l));
    await timerRound(env, new Date(), (l) => lines.push(l));
    expect(lines).toHaveLength(1);
    expect((await listBackups(dir())).length).toBe(1);
    expect((await readStatus(dir()))!.nextAt).toBeDefined();
  });
  it("tells the owner's message box once, and shows the Backups page to the owner only", async () => {
    await fresh();
    await updateStatus(dir(), (s) => { s.lastError = { at: "2026-12-24T00:00:00.000Z", message: "<script>x</script>" }; }, new Date("2026-01-01T00:00:00Z"));
    expect((await watchBackups(db.pool, "owner", dir())).length).toBeGreaterThan(0);
    await watchBackups(db.pool, "owner", dir());
    expect(await n(db, "wf.ws_help_alerts WHERE kind = 'backup_failed'")).toBe(1);
    const subjects = await n(db, "wf.ws_help_alert_subjects WHERE kind = 'backup_failed'");
    await watchBackups(db.pool, "owner", dir());
    expect(await n(db, "wf.ws_help_alert_subjects WHERE kind = 'backup_failed'")).toBe(subjects);

    const clients = new ClientRegistry();
    const demo = JSON.parse(await readFile(join(import.meta.dirname, "../../domains/shopify-bi/clients/demo.json"), "utf8"));
    clients.add({ ...demo, id: "owner-biz", name: "Owner" });
    const host = await buildHost(db.pool, clients);
    const runner = new TestRunner({ pool: db.pool, host, clients });
    const password = "correct horse battery staple";
    const server = new ConsoleServer({ pool: db.pool, clients, clientsDir: w.root, operator: { username: "owner", passwordHash: await hashPassword(password) }, host, testRunner: runner, pages: domainPages(db.pool, { backupDir: dir() }) });
    try {
      const base = `http://127.0.0.1:${await server.listen(0)}`;
      expect((await new ConsoleClient(base).get("/backups")).status).toBe(303);
      const c = new ConsoleClient(base);
      await c.login("owner", password);
      const page = await c.get("/backups");
      expect(page.status).toBe(200);
      for (const part of ["Last backup", "Last practised restore", "Where", "Size", "Next backup", "the last backup failed", '<a href="/backups" aria-current="page">Backups</a>']) expect(page.text).toContain(part);
      expect(page.text).not.toContain("<script>x");
    } finally {
      await runner.stop();
      await server.close();
    }
  });
});

describe("the commands", () => {
  const cli = (args: string[], env = w.env) =>
    promisify(execFile)(process.execPath, ["--experimental-strip-types", "--no-warnings", join(import.meta.dirname, "../../src/cli/backup.ts"), ...args], { env: { ...env, PGDATABASE: db.name } as NodeJS.ProcessEnv })
      .then((r) => ({ code: 0, out: r.stdout + r.stderr }), (e) => ({ code: e.code as number, out: `${e.stdout}${e.stderr}` }));
  it("backup makes one; a passphrase is taken from a keyboard only; wrong use says how", async () => {
    await fresh();
    expect(await cli([])).toMatchObject({ code: 0, out: expect.stringContaining("backup made:") });
    const keys = await cli(["keys", join(w.root, "stick", "cli.envelope")]);
    expect(keys).toMatchObject({ code: 1, out: expect.stringContaining("keyboard") });
    expect(existsSync(join(w.root, "stick", "cli.envelope"))).toBe(false);
    expect(await cli(["drill", w.envelope])).toMatchObject({ code: 1, out: expect.stringContaining("keyboard") });
    expect(await cli(["restore"])).toMatchObject({ code: 2 });
    expect(await cli(["nonsense"])).toMatchObject({ code: 2 });
    expect(await cli([], { ...w.env, WF_BACKUP_DIR: undefined })).toMatchObject({ code: 1, out: expect.stringContaining("WF_BACKUP_DIR") });
  });
});

/** A command at a keyboard of its own (util-linux `script`), answering each question when it is asked. */
function typed(args: string[], env: Record<string, string | undefined>, answers: Array<[RegExp, string]>): Promise<{ code: number | null; out: string }> {
  const cmd = [process.execPath, "--experimental-strip-types", "--no-warnings", join(import.meta.dirname, "../../src/cli/backup.ts"), ...args].map((a) => `'${a}'`).join(" ");
  const child = spawn("script", ["-qec", cmd, "/dev/null"], { env: env as NodeJS.ProcessEnv });
  let out = "", seen = 0;
  const todo = [...answers];
  const read = (b: Buffer) => {
    out += b.toString();
    const next = todo[0];
    const found = next && next[0].exec(out.slice(seen));
    if (next && found) {
      seen += found.index + found[0].length;
      todo.shift();
      setTimeout(() => child.stdin.write(`${next[1]}\r`), 100);
    }
  };
  child.stdout.on("data", read);
  child.stderr.on("data", read);
  return new Promise((done) => child.on("close", (code) => done({ code, out })));
}

describe("the owner's four commands, typed", () => {
  it("seals the keys, backs up, practises, and restores onto a new computer; a passphrase is never shown", async () => {
    const owner = await world({ seal: false });
    const newHome = join(owner.root, "new-computer");
    const envelope = owner.envelope;
    const env = { ...owner.env, PGDATABASE: db.name, USER: "owner" };
    const into = dbName();
    try {
      // The master key that the company's files were sealed with.
      await writeFile(join(owner.env.HOME!, ".workforce", "workspace-master.key"), w.master, { mode: 0o600 });
      const keys = await typed(["keys", envelope], env, [[/New passphrase: /, PASSPHRASE], [/same again: /, PASSPHRASE]]);
      expect(keys).toMatchObject({ code: 0, out: expect.stringContaining("TWO places") });
      expect(await typed(["keys", join(owner.root, "stick", "two")], env, [[/New passphrase: /, PASSPHRASE], [/same again: /, `${PASSPHRASE}x`]])).toMatchObject({ code: 2 });
      expect((await typed([], env, [])).code).toBe(0);
      const drilled = await typed(["drill", envelope, "--prefix", "wf_bk_drill_"], env, [[/keys envelope: /, PASSPHRASE]]);
      expect(drilled).toMatchObject({ code: 0, out: expect.stringContaining("The restore works") });
      const there = { ...env, HOME: newHome };
      const no = await typed(["restore", envelope, "--into", into], there, [[/keys envelope: /, PASSPHRASE], [/to go on: /, "no"]]);
      expect(no).toMatchObject({ code: 1, out: expect.stringContaining("not confirmed") });
      expect(await databaseExists(into)).toBe(false);
      const yes = await typed(["restore", envelope, "--into", into], there, [[/keys envelope: /, PASSPHRASE], [/to go on: /, "yes"]]);
      expect(yes).toMatchObject({ code: 0, out: expect.stringContaining("All agents are stopped") });
      restored.push(openDb(into));
      expect((await readFile(join(newHome, ".workforce", "workspace-master.key"))).equals(w.master)).toBe(true);
      expect(await readFile(join(newHome, ".workforce", "restored-settings.env"), "utf8")).toContain("made-up-contact-key-for-tests");
      expect((await readdir(owner.env.WF_BACKUP_DIR!)).some((f) => f.startsWith("restore-report-"))).toBe(true);
      // A key file that was lost or damaged comes back from the envelope, without any database.
      const master = join(newHome, ".workforce", "workspace-master.key");
      await rm(master);
      const back = await typed(["keys-back", envelope], there, [[/keys envelope: /, PASSPHRASE]]);
      expect(back).toMatchObject({ code: 0, out: expect.stringContaining(`written: ${master}`) });
      expect((await readFile(master)).equals(w.master)).toBe(true);
      expect(back.out).not.toContain(PASSPHRASE);
      // The new computer can back up at once, with the same backup key.
      expect((await typed([], { ...there, PGDATABASE: into }, [])).code).toBe(0);
      for (const r of [keys, drilled, no, yes]) expect(r.out).not.toContain(PASSPHRASE);
    } finally {
      await rm(owner.root, { recursive: true, force: true });
    }
  });
});

describe("the migration", () => {
  it("goes down and up again, and no site role reaches the list of removals", async () => {
    const d = await makeDb();
    restored.push(d);
    for (const role of ["wf_member", "wf_worker", "wf_human", "wf_orchestrator", "wf_runner", "wf_carrier", "wf_agent", "wf_verifier"]) {
      expect(await pgCode(asRole(d.pool, role, (c) => c.query(`SELECT * FROM wf.removals`))), role).toBe("42501");
    }
    expect(await pgCode(d.pool.query(`INSERT INTO wf.removals (kind, project_id) VALUES ('diag_client', 'p'); UPDATE wf.removals SET ref = 'x'`))).toBeTruthy();
    await migrateDownThrough(d.pool, "backup");
    expect((await one(d, `SELECT to_regclass('wf.removals') AS t`)).t).toBeNull();
    expect(await n(d, "pg_trigger WHERE tgname = 'backup_removal'")).toBe(0);
    await migrateUp(d.pool, MIGRATIONS);
    expect(await n(d, "pg_trigger WHERE tgname = 'backup_removal'")).toBe(3);
  });
});
