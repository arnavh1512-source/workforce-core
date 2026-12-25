import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openEnvelope, sealEnvelope, type KeysInside } from "../../src/backup/envelope.ts";
import { CHUNK, decrypt, encrypt, newBackupKeys } from "../../src/backup/format.ts";
import { checkEnvelopePlace, writeKeysBack } from "../../src/backup/keys.ts";
import { childEnv, targetFromEnv } from "../../src/backup/pg.ts";
import { checkBackupDir, FolderPlace, listBackups, secondPlace, toRemove, type Label, type Status } from "../../src/backup/places.ts";
import { merge, parseRemovals, type Removal } from "../../src/backup/removals.ts";
import { backupDue } from "../../src/backup/timer.ts";
import { dueAlerts } from "../../src/backup/watch.ts";

/** Backups without a database (ADR-0058). */
let dir: string;
beforeAll(async () => { dir = await mkdtemp(join(tmpdir(), "wf-bk-unit-")); });
afterAll(async () => rm(dir, { recursive: true, force: true }));

const all = async (g: AsyncIterable<Buffer>) => { const out: Buffer[] = []; for await (const c of g) out.push(c); return Buffer.concat(out); };
const keys = newBackupKeys();
const seal = (plain: Buffer) => all(encrypt(keys.publicKey, [plain]));
const open = (file: Buffer, key = keys.privateKey) => all(decrypt(key, [file]));

describe("the backup file", () => {
  it("opens to exactly what went in, at every size around a chunk", async () => {
    for (const n of [0, 1, CHUNK - 1, CHUNK, CHUNK + 1, 3 * CHUNK, 3 * CHUNK + 5]) {
      const plain = randomBytes(n);
      const file = await seal(plain);
      expect((await open(file)).equals(plain), `size ${n}`).toBe(true);
    }
  });
  it("does not hold the plain text", async () => {
    const file = await seal(Buffer.from("Demo Traders ".repeat(2000)));
    expect(file.includes("Demo Traders")).toBe(false);
  });
  it("refuses a changed byte anywhere, a cut, an addition, and chunks moved or dropped", async () => {
    const file = await seal(randomBytes(3 * CHUNK));
    const start = 8 + file.readUInt16BE(6);
    for (const at of [0, 10, start, start + 4, start + 100, file.length - 1]) {
      const bad = Buffer.from(file);
      bad[at] = bad[at]! ^ 1;
      await expect(open(bad), `byte ${at}`).rejects.toThrow(/backup/);
    }
    const chunk = 4 + CHUNK + 16;
    for (const cut of [5, start, start + chunk, start + 2 * chunk, file.length - 1]) await expect(open(file.subarray(0, cut)), `cut at ${cut}`).rejects.toThrow(/cut off/);
    await expect(open(Buffer.concat([file, Buffer.from("x")]))).rejects.toThrow(/after its end/);
    const one = file.subarray(start, start + chunk), two = file.subarray(start + chunk, start + 2 * chunk), rest = file.subarray(start + 2 * chunk);
    await expect(open(Buffer.concat([file.subarray(0, start), two, one, rest]))).rejects.toThrow(/damaged/);
    await expect(open(Buffer.concat([file.subarray(0, start), one, rest]))).rejects.toThrow(/damaged/);
  });
  it("a file cut off neatly, with its new last chunk marked as the end, does not pass for a whole one", async () => {
    const file = await seal(randomBytes(3 * CHUNK));
    const start = 8 + file.readUInt16BE(6);
    const cut = Buffer.from(file.subarray(0, start + 4 + CHUNK + 16));
    cut[start] = cut[start]! | 0x80; // "this is the last chunk"
    await expect(open(cut)).rejects.toThrow(/damaged/);
  });
  it("opens with its own private key only", async () => {
    await expect(open(await seal(Buffer.from("x")), newBackupKeys().privateKey)).rejects.toThrow(/another backup key/);
  });
});

describe("the keys envelope", () => {
  const inner: KeysInside = { made: "2026-12-24T00:00:00.000Z", backupKeys: keys, files: { "workspace-master.key": "TUFTVEVS" }, settings: { WF_SALES_CONTACT_KEY: "made-up-contact-key" } };
  it("opens with its passphrase only, and shows nothing of what is inside", () => {
    const text = sealEnvelope("correct horse battery staple", inner);
    expect(openEnvelope("correct horse battery staple", text)).toEqual(inner);
    expect(() => openEnvelope("correct horse battery stapla", text)).toThrow(/wrong passphrase/);
    for (const secret of [keys.privateKey, "made-up-contact-key", "TUFTVEVS"]) expect(text).not.toContain(secret);
    expect(JSON.parse(text).scrypt.N).toBeGreaterThanOrEqual(2 ** 17);
  });
  it("refuses a short or poor passphrase, and a weakened or changed envelope", () => {
    expect(() => sealEnvelope("short one", inner)).toThrow(/16 characters/);
    expect(() => sealEnvelope("aaaaaaaaaaaaaaaaaaaa", inner)).toThrow(/repeats/);
    const e = JSON.parse(sealEnvelope("correct horse battery staple", inner));
    expect(() => openEnvelope("correct horse battery staple", JSON.stringify({ ...e, scrypt: { ...e.scrypt, N: 1024 } }))).toThrow(/not a keys envelope/);
    expect(() => openEnvelope("correct horse battery staple", JSON.stringify({ ...e, data: `AAAA${e.data.slice(4)}` }))).toThrow(/damaged/);
  });
  it("puts the keys back without replacing a file, and lets backups go on with the same backup key", async () => {
    const home = join(dir, "home");
    await mkdir(join(home, ".workforce"), { recursive: true });
    await writeFile(join(home, ".workforce", "console-operator.json"), "already here");
    const r = await writeKeysBack({ ...inner, files: { "workspace-master.key": Buffer.from("MASTER").toString("base64"), "console-operator.json": "eA==" } }, { "demo.json": "e30=", "../escape": "e30=" }, { HOME: home });
    expect(await readFile(join(home, ".workforce", "workspace-master.key"), "utf8")).toBe("MASTER");
    expect(await readFile(join(home, ".workforce", "console-operator.json"), "utf8")).toBe("already here");
    expect(r.kept).toEqual([join(home, ".workforce", "console-operator.json")]);
    expect(existsSync(join(home, ".workforce", "clients", "demo.json"))).toBe(true);
    expect(existsSync(join(home, ".workforce", "escape"))).toBe(false);
    expect(JSON.parse(await readFile(join(home, ".workforce", "backup-recipient.json"), "utf8")).publicKey).toBe(keys.publicKey);
  });
});

describe("where things may be", () => {
  it("never in the repository, never with a key or an envelope", async () => {
    expect(() => checkBackupDir(join(import.meta.dirname, "../../backups"), {})).toThrow(/outside the repository/);
    const withKey = join(dir, "with-key");
    await mkdir(withKey);
    await writeFile(join(withKey, "workspace-master.key"), "k");
    expect(() => checkBackupDir(withKey, { WF_WORKSPACE_MASTER_KEY: join(withKey, "workspace-master.key") })).toThrow(/never be kept with/);
    const withEnvelope = join(dir, "with-envelope");
    await mkdir(withEnvelope);
    await writeFile(join(withEnvelope, "my-keys"), sealEnvelope("correct horse battery staple", { made: "x", backupKeys: keys, files: {}, settings: {} }));
    expect(() => checkBackupDir(withEnvelope, { HOME: dir })).toThrow(/envelope/);
  });
  it("the second place is another folder", () => {
    expect(() => secondPlace({ HOME: dir, WF_BACKUP_DIR: join(dir, "same"), WF_BACKUP_COPY_DIR: join(dir, "same") })).toThrow(/another folder/);
  });
  it("the envelope is not in or next to the backups, even when the shell does not name the folder", async () => {
    const b = join(dir, "disk", "backups");
    await mkdir(b, { recursive: true });
    for (const at of [join(b, "env"), join(dir, "disk", "env")]) expect(() => checkEnvelopePlace(at, { WF_BACKUP_DIR: b })).toThrow(/next to/);
    await writeFile(join(b, "wf-backup-20261224T000000Z-abcdef.wfb"), "x");
    expect(() => checkEnvelopePlace(join(b, "env"), {})).toThrow(/next to/);
    expect(checkEnvelopePlace(join(dir, "stick", "env"), { WF_BACKUP_DIR: b })).toBe(join(dir, "stick", "env"));
  });
  it("passwords go to PostgreSQL's programs by environment only, with the TLS settings", () => {
    const env = childEnv(targetFromEnv({ DATABASE_URL: "postgres://u:p%40ss@db.example:5433/wf" }), { PATH: "/bin", PGSSLMODE: "verify-full", PGSSLROOTCERT: "/ca", WF_SALES_CONTACT_KEY: "secret" });
    expect(env).toMatchObject({ PGPASSWORD: "p@ss", PGHOST: "db.example", PGPORT: "5433", PGUSER: "u", PGSSLMODE: "verify-full", PGSSLROOTCERT: "/ca" });
    expect(env.WF_SALES_CONTACT_KEY).toBeUndefined();
  });
});

const label = (made: Date): Label => ({ madeBy: "workforce-backup", file: `wf-backup-${made.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z-abcdef.wfb`, made: made.toISOString(), appVersion: "0", migration: 1, bytes: 1, databaseBytes: 1, sha256: "x", backupKey: "k" });
const NOW = new Date("2026-12-24T10:00:00Z");
const ago = (days: number) => new Date(NOW.getTime() - days * 86_400_000);

describe("what is kept", () => {
  it("7 daily, 5 weekly, 12 monthly, and nothing older than a year but the newest", () => {
    const labels = Array.from({ length: 500 }, (_, i) => label(ago(i)));
    const gone = new Set(toRemove(labels, NOW));
    const kept = labels.filter((l) => !gone.has(l.file));
    for (let i = 0; i < 7; i++) expect(gone.has(labels[i]!.file)).toBe(false);
    expect(new Set(kept.map((l) => l.made.slice(0, 7))).size).toBe(12);
    expect(kept.length).toBeGreaterThanOrEqual(7 + 3 + 10);
    expect(kept.length).toBeLessThanOrEqual(7 + 5 + 12);
    expect(kept.every((l) => NOW.getTime() - Date.parse(l.made) <= 366 * 86_400_000)).toBe(true);
    const old = [label(ago(800)), label(ago(900))];
    expect(toRemove(old, NOW)).toEqual([old[1]!.file]);
    expect(toRemove(old, NOW, new Set([old[1]!.file]))).toEqual([]);
    expect(toRemove([label(ago(0)), old[0]!], NOW)).toEqual([old[0]!.file]);
  });
  it("lists only whole backups it made itself", async () => {
    const d = join(dir, "list");
    await mkdir(d);
    const put = async (l: Label, o: { data?: string; label?: object | null } = {}) => {
      await writeFile(join(d, l.file), o.data ?? "x");
      if (o.label !== null) await writeFile(join(d, l.file.replace(/wfb$/, "json")), JSON.stringify(o.label ?? l));
    };
    await put(label(ago(0)));
    await put(label(ago(1)), { data: "longer than the label says" });
    await put(label(ago(2)), { label: null });
    await put(label(ago(3)), { label: { ...label(ago(3)), madeBy: "someone-else" } });
    await writeFile(join(d, "holiday.wfb"), "x");
    expect((await listBackups(d)).map((l) => l.made)).toEqual([ago(0).toISOString()]);
    expect((await new FolderPlace(d).list()).length).toBe(1);
  });
});

describe("when the owner is told", () => {
  const good: Status = { configuredAt: ago(100).toISOString(), lastGood: { file: "f", at: ago(0.5).toISOString(), bytes: 1 }, lastGoodDrill: { at: ago(5).toISOString(), file: "f" } };
  const why = (s: Status | null) => dueAlerts(s, NOW).map((d) => d.why).join("; ");
  it("says nothing when all is well, and speaks when it is not", () => {
    expect(why(good)).toBe("");
    expect(why(null)).toMatch(/no backup/);
    expect(why({ ...good, lastError: { at: NOW.toISOString(), message: "m" } })).toMatch(/failed/);
    expect(why({ ...good, lastGood: { ...good.lastGood!, at: ago(27 / 24).toISOString() } })).toMatch(/26 hours/);
    expect(why({ ...good, lastGood: { ...good.lastGood!, at: ago(25 / 24).toISOString() } })).toBe("");
    expect(why({ ...good, lastGoodDrill: { at: ago(36).toISOString(), file: "f" } })).toMatch(/35 days/);
    expect(why({ ...good, lastGoodDrill: { at: ago(31).toISOString(), file: "f" } })).toMatch(/monthly practised restore is due/);
    expect(why({ ...good, drill: { at: NOW.toISOString(), ok: false, seconds: 1, file: "f", note: "" } })).toMatch(/practised restore failed/);
    expect(why({ ...good, copy: { at: NOW.toISOString(), ok: false, place: "p" } })).toMatch(/second copy/);
    expect(why({ ...good, keysChanged: { at: NOW.toISOString(), mark: "m" } })).toMatch(/keys envelope/);
  });
  it("the timer makes one a day, and tries a failed one again after an hour", () => {
    expect(backupDue(null, NOW)).toBe(true);
    expect(backupDue(good, NOW)).toBe(false);
    expect(backupDue({ ...good, lastGood: { ...good.lastGood!, at: ago(1).toISOString() } }, NOW)).toBe(true);
    const failed = { ...good, lastError: { at: NOW.toISOString(), message: "m" }, lastAttempt: ago(0.5 / 24).toISOString() };
    expect(backupDue(failed, NOW)).toBe(false);
    expect(backupDue({ ...failed, lastAttempt: ago(1.5 / 24).toISOString() }, NOW)).toBe(true);
  });
});

describe("the list of removals", () => {
  it("only grows, drops broken lines and does not repeat", () => {
    const a: Removal = { at: "2026-01-02T00:00:00.000Z", kind: "lead", project: "p", ref: "1" };
    const b: Removal = { at: "2026-01-01T00:00:00.000Z", kind: "diag_client", project: "p", ref: "" };
    expect(parseRemovals(`${JSON.stringify(a)}\n{half\n\n${JSON.stringify(b)}\n`)).toEqual([a, b]);
    expect(merge([a, b], [{ ...a, at: "2026-02-01T00:00:00.000Z" }])).toEqual([b, a]);
  });
});
