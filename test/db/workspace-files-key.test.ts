import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropLogin, provisionLogin } from "../../src/db/logins.ts";
import { addKeyVersion, createKeyFile, KeyFileError, readKeyRing } from "../../src/workspace/file-crypto.ts";
import { WorkspaceFiles } from "../../src/workspace/files.ts";
import { createMasterKey, pruneMasterKey, rotateMasterKey } from "../../src/workspace/key-admin.ts";
import { newToken, tokenHash } from "../../src/workspace/store.ts";
import { adminConfig, freshDb, tcpTarget, type TestDb } from "./helpers.ts";
import { calls } from "./workspace-helpers.ts";

/** The master key against a real database: create, rotate, prune, and the wrong key (ADR-0043). */
const dir = mkdtempSync(join(tmpdir(), "wf-key-db-"));
const path = join(dir, "master.key");
let db: TestDb;
const sessions = new Map<string, { session: string; file: string }>();

beforeAll(async () => {
  db = await freshDb();
  await createMasterKey(db.pool, path);
  const api = calls(db.pool);
  const files = new WorkspaceFiles(db.pool, path);
  for (const id of ["acme", "beta"]) {
    const boss = await api.company(id);
    const session = newToken();
    await db.pool.query(`UPDATE wf.ws_sessions SET token_hash = $2 WHERE token_hash = $1`, [boss.token, tokenHash(session)]);
    sessions.set(id, { session, file: await files.add(session, "it", "a.txt", Buffer.from(`secret of ${id}`)) });
  }
});
afterAll(async () => {
  await db?.drop();
  rmSync(dir, { recursive: true, force: true });
});

const files = () => new WorkspaceFiles(db.pool, path);
const openAll = async (f = files()) => Promise.all([...sessions].map(async ([, s]) => (await f.open(s.session, s.file)).data.toString()));
const keys = async () => (await db.pool.query(`SELECT company, wrapped, master_version FROM wf.ws_file_keys ORDER BY company`)).rows;

describe("the master key and the database", () => {
  it("opens what was added, each company with its own key", async () => {
    expect(await openAll()).toEqual(["secret of acme", "secret of beta"]);
    expect((await keys()).map((r) => r.master_version)).toEqual([1, 1]);
  });

  it("is never made anew while wrapped keys exist, even if the file is gone", async () => {
    const lost = join(dir, "lost.key");
    await expect(createMasterKey(db.pool, lost)).rejects.toThrow(/restore the key file from your backup/);
    expect(existsSync(lost)).toBe(false);
    const gone = new WorkspaceFiles(db.pool, lost);
    await expect(openAll(gone)).rejects.toThrow(KeyFileError);
    await expect(gone.add(sessions.get("acme")!.session, "it", "b.txt", Buffer.from("x"))).rejects.toThrow(KeyFileError);
    expect(existsSync(lost)).toBe(false);
  });

  it("rotation wraps every company key again; files still open; nothing is encrypted anew", async () => {
    const before = await keys();
    const blobs = async () => JSON.stringify((await db.pool.query(`SELECT id, content, nonce FROM wf.ws_blobs ORDER BY id`)).rows);
    const stored = await blobs();
    const running = files(); // a site that was started before the rotation
    expect(await rotateMasterKey(db.pool, path)).toEqual({ version: 2, rewrapped: 2 });
    const after = await keys();
    expect(after.map((r) => r.master_version)).toEqual([2, 2]);
    expect(after[0].wrapped.equals(before[0].wrapped)).toBe(false);
    expect(await blobs()).toBe(stored);
    expect(await openAll(running)).toEqual(["secret of acme", "secret of beta"]);
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.audit_log WHERE action = 'workspace_key_rotated'`)).rows[0].n).toBe(1);
  });

  it("pruning removes only versions nothing uses", async () => {
    expect([...readKeyRing(path).keys.keys()]).toEqual([1, 2]);
    expect(await pruneMasterKey(db.pool, path)).toEqual([1]);
    expect([...readKeyRing(path).keys.keys()]).toEqual([2]);
    expect(await pruneMasterKey(db.pool, path)).toEqual([]);
    expect(await openAll()).toEqual(["secret of acme", "secret of beta"]);
  });

  it("with the wrong key file, rotation and pruning change nothing", async () => {
    const other = join(dir, "other.key");
    createKeyFile(other);
    addKeyVersion(other); // same version numbers, different keys
    const bytes = readFileSync(other);
    const before = JSON.stringify(await keys());
    await expect(rotateMasterKey(db.pool, other)).rejects.toThrow(KeyFileError);
    await expect(pruneMasterKey(db.pool, other)).rejects.toThrow(KeyFileError);
    expect(JSON.stringify(await keys())).toBe(before);
    expect(readFileSync(other)).toEqual(bytes);
  });

  it("a rotation that fails half way leaves every key openable", async () => {
    await db.pool.query(`CREATE FUNCTION wf.test_fail() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.company = 'beta' THEN RAISE 'stop'; END IF; RETURN NEW; END $$`);
    await db.pool.query(`CREATE TRIGGER test_fail BEFORE UPDATE ON wf.ws_file_keys FOR EACH ROW EXECUTE FUNCTION wf.test_fail()`);
    try {
      await expect(rotateMasterKey(db.pool, path)).rejects.toThrow("stop");
      expect((await keys()).map((r) => r.master_version)).toEqual([2, 2]);
      expect(await openAll()).toEqual(["secret of acme", "secret of beta"]);
    } finally {
      await db.pool.query(`DROP TRIGGER test_fail ON wf.ws_file_keys; DROP FUNCTION wf.test_fail()`);
    }
    expect((await rotateMasterKey(db.pool, path)).rewrapped).toBe(2);
    expect(await openAll()).toEqual(["secret of acme", "secret of beta"]);
  });
});

function program(script: string, args: string[], env: Record<string, string>) {
  const a = adminConfig();
  const full: Record<string, string> = { PATH: process.env.PATH!, PGDATABASE: db.name, ...env };
  for (const [k, v] of Object.entries({ PGHOST: a.host, PGPORT: a.port, PGUSER: a.user, PGPASSWORD: a.password })) if (v) full[k] ??= String(v);
  const child = spawn(process.execPath, ["--experimental-strip-types", "--no-warnings", resolve(import.meta.dirname, "../..", script), ...args], { env: full });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  return new Promise<{ code: number | null; out: string }>((r) => child.on("exit", (code) => r({ code, out })));
}

describe("the programs", () => {
  it("pnpm workspace:key creates once, never prints the key, and refuses what it must", async () => {
    const empty = await freshDb();
    const file = join(dir, randomUUID(), "k");
    const env = { PGDATABASE: empty.name, WF_WORKSPACE_MASTER_KEY: file };
    try {
      const made = await program("src/cli/workspace-key.ts", ["create"], env);
      expect([made.code, statSync(file).mode & 0o777]).toEqual([0, 0o600]);
      const key = readFileSync(file).subarray(4);
      for (const enc of ["hex", "base64", "base64url"] as const) expect(made.out).not.toContain(key.toString(enc));
      expect((await program("src/cli/workspace-key.ts", ["create"], env)).code).toBe(2);
      expect(readFileSync(file).subarray(4)).toEqual(key);
      expect((await program("src/cli/workspace-key.ts", ["rotate"], env)).code).toBe(0);
      expect((await program("src/cli/workspace-key.ts", ["nonsense"], env)).code).toBe(2);
      // This file's database has company keys already.
      const lost = await program("src/cli/workspace-key.ts", ["create"], { WF_WORKSPACE_MASTER_KEY: join(dir, "nothing.key") });
      expect([lost.code, lost.out.includes("restore")]).toEqual([2, true]);
    } finally {
      await empty.drop();
    }
  });

  it("the site does not start without a private key of the right size, and makes none", async () => {
    const name = `wskey_${randomBytes(3).toString("hex")}`;
    const password = randomBytes(24).toString("base64url");
    await provisionLogin(db.pool, { name, memberOf: "wf_member", password });
    try {
      const tcp = await tcpTarget();
      const start = (file: string) => program("apps/workspace.ts", [], { PGHOST: tcp.host, PGPORT: String(tcp.port), PGUSER: name, PGPASSWORD: password, WF_WORKSPACE_PORT: "0", WF_WORKSPACE_MASTER_KEY: file });
      const missing = join(dir, "absent.key");
      const r = await start(missing);
      expect([r.code, r.out.includes("will not start"), existsSync(missing)]).toEqual([2, true, false]);
      chmodSync(path, 0o644);
      const open = await start(path);
      chmodSync(path, 0o600);
      expect([open.code, open.out.includes("0600")]).toEqual([2, true]);
      const inside = await start(resolve(import.meta.dirname, "../../package.json"));
      expect([inside.code, inside.out.includes("outside the repository")]).toEqual([2, true]);
    } finally {
      await dropLogin(db.pool, name);
    }
  });
});
