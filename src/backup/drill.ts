import { randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import pg from "pg";
import { keyRingFrom, openBlob, unwrapDataKey } from "../workspace/file-crypto.ts";
import { openEnvelope, type KeysInside } from "./envelope.ts";
import { BackupError } from "./format.ts";
import { restoreBackup } from "./restore.ts";
import { targetFromEnv, type Target } from "./pg.ts";
import { backupDir, listBackups, updateStatus, type Env, type SecondPlace } from "./places.ts";

/**
 * The practised restore (`pnpm backup:drill`, ADR-0058): the newest backup into
 * a throwaway database, checked, then removed.
 */
export type DrillOptions = {
  env?: Env;
  envelope: string;
  passphrase: string;
  admin?: Target;
  copy?: SecondPlace | null;
  /** The throwaway database's name starts with this. */
  prefix?: string;
  now?: Date;
};
export type DrillResult = { ok: boolean; seconds: number; file: string; database: string; checks: string[]; note: string };

async function checkKeys(c: pg.Client, keys: KeysInside, checks: string[]): Promise<string> {
  const wrapped = (await c.query<{ company: string; version: number; wrapped: Buffer; master_version: number }>(`SELECT company, version, wrapped, master_version FROM wf.ws_file_keys`)).rows;
  if (!wrapped.length) return "No company has a data key yet, so no file key was tried.";
  const master = keys.files["workspace-master.key"];
  if (!master) throw new BackupError("companies have encrypted files, but the envelope holds no master key. Make a new envelope: pnpm backup:keys");
  const ring = keyRingFrom(Buffer.from(master, "base64"), "in the envelope");
  const data = new Map(wrapped.map((w) => [`${w.company} ${w.version}`, unwrapDataKey(ring, w.company, w.wrapped, w.master_version)]));
  checks.push(`the envelope's master key opens all ${data.size} company keys`);
  // Only a made-up company's file is read: one the owner made as their own test company.
  const file = (await c.query<{ id: string; company: string; key_version: number; nonce: Buffer; content: Buffer; size: number }>(
    `SELECT b.id, b.company, b.key_version, b.nonce, b.content, b.size FROM wf.ws_blobs b JOIN wf.ws_companies co ON co.project_id = b.company
      WHERE co.own_test ORDER BY b.created_at DESC, b.id LIMIT 1`)).rows[0];
  if (!file) return "No file was opened: no test company of your own holds one. Make one and add a made-up file.";
  const plain = openBlob(data.get(`${file.company} ${file.key_version}`)!, file.company, file.id, file.key_version, file.nonce, file.content);
  if (plain.length !== file.size) throw new BackupError("the test company's file did not open whole");
  checks.push(`a file of the test company ${file.company} opened (${plain.length} bytes)`);
  return "";
}

/** Append-only records must still refuse to be changed. */
async function checkAppendOnly(c: pg.Client): Promise<void> {
  await c.query("BEGIN");
  try {
    await c.query(`INSERT INTO wf.audit_log (actor, action) VALUES ('drill', 'drill_probe')`);
    const changed = await c.query(`UPDATE wf.audit_log SET actor = 'changed' WHERE action = 'drill_probe'`).then(() => true, () => false);
    if (changed) throw new BackupError("the audit log of the restored database can be changed");
  } finally {
    await c.query("ROLLBACK");
  }
}

export async function runDrill(o: DrillOptions): Promise<DrillResult> {
  const env = o.env ?? process.env;
  const started = Date.now();
  const at = () => (o.now ?? new Date()).toISOString();
  const dir = backupDir(env);
  // A wrong passphrase says nothing about the backups, so it is not recorded as a failed drill.
  const keys = openEnvelope(o.passphrase, await readFile(o.envelope, "utf8"));
  const prefix = o.prefix ?? "wf_drill_";
  if (!/^[a-z_]{1,30}$/.test(prefix)) throw new BackupError("a database name prefix is lowercase letters and _");
  const database = `${prefix}${randomBytes(6).toString("hex")}`;
  const base = o.admin ?? targetFromEnv(env);
  const checks: string[] = [];
  let note = "";
  let file = "";
  let failure: Error | null = null;
  try {
    const newest = (await listBackups(dir))[0];
    if (!newest) throw new BackupError(`there is no backup in ${dir}`);
    file = newest.file;
    const r = await restoreBackup({
      env, file: join(dir, file), privateKey: keys.backupKeys.privateKey, into: database, admin: base, by: "drill", ...(o.copy !== undefined ? { copy: o.copy } : {}),
      confirm: async () => true,
      look: async (c, inside) => {
        checks.push(`rows match in all ${Object.keys(inside.counts).length} tables`, `guards (triggers) match, ${inside.triggers.length} of them`);
        const versions = (await c.query(`SELECT count(*)::int AS n, max(version) AS v FROM public.wf_schema_migrations`)).rows[0];
        if (versions.n !== inside.migrations.length || versions.v !== inside.migrations.at(-1)?.version) throw new BackupError("the migrations do not match");
        checks.push(`migrations 1 to ${versions.v}`);
      },
    });
    if (r.migrated.length) checks.push(`brought up to date with migrations ${r.migrated.join(", ")}`);
    const c = new pg.Client({ ...base, database });
    c.on("error", () => {});
    await c.connect();
    try {
      await checkAppendOnly(c);
      checks.push("the audit log refuses changes");
      const live = (await c.query(
        `SELECT (SELECT count(*) FROM wf.ws_sessions WHERE revoked_at IS NULL) + (SELECT count(*) FROM wf.ws_challenges WHERE spent_at IS NULL)
              + (SELECT count(*) FROM wf.ws_invites WHERE used_at IS NULL AND revoked_at IS NULL) AS n,
                (SELECT count(*) FROM wf.stops WHERE ended_at IS NULL AND project_id IS NULL) AS stopped`)).rows[0];
      if (Number(live.n) !== 0) throw new BackupError("a sign-in from before the backup would still work");
      if (Number(live.stopped) === 0) throw new BackupError("agents would not be stopped");
      checks.push("no sign-in from before is valid, and agents are stopped");
      note = await checkKeys(c, keys, checks);
    } finally {
      await c.end();
    }
  } catch (err) {
    failure = err as Error;
  } finally {
    // The throwaway database goes, whatever happened. Its name was made here, so nothing else can be hit.
    const c = new pg.Client({ ...base, database: "postgres" });
    c.on("error", () => {});
    await c.connect();
    try {
      await c.query(`DROP DATABASE IF EXISTS "${database}" WITH (FORCE)`);
    } finally {
      await c.end();
    }
  }
  const result: DrillResult = { ok: !failure, seconds: (Date.now() - started) / 1000, file, database, checks, note: failure ? failure.message.slice(0, 300) : note };
  await updateStatus(dir, (s) => {
    s.drill = { at: at(), ok: result.ok, seconds: result.seconds, file, note: result.note };
    if (result.ok) s.lastGoodDrill = { at: at(), file };
  });
  return result;
}
