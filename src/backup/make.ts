import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createWriteStream, existsSync } from "node:fs";
import { mkdir, open, readdir, readFile, rename, rm, stat, statfs } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import pg from "pg";
import { digest } from "./envelope.ts";
import { BackupError, encrypt, fingerprint } from "./format.ts";
import { childEnv, pgProgram, targetFromEnv, type Target } from "./pg.ts";
import { backupDir, clientsPath, keyFiles, listBackups, NAME, recipientPath, secondPlace, SETTINGS, sha256File, toRemove, updateStatus, writeAtomic, type Env, type Label, type SecondPlace } from "./places.ts";
import { syncRemovals } from "./removals.ts";

/** One backup (`pnpm backup`, ADR-0058): a consistent copy of the database, compressed and encrypted on its way to disk. */
export type Recipient = { publicKey: string; envelopeMade: string; keyFiles: Record<string, string> };
/** The first thing inside an encrypted backup, before the database itself. */
export type Inside = {
  made: string; ownerRole: string; roles: string[]; roleSettings: Array<{ role: string; setting: string }>; noTemporary: boolean;
  migrations: Array<{ version: number; name: string }>; counts: Record<string, number>; triggers: string[]; clients: Record<string, string>;
};

export async function readRecipient(env: Env = process.env): Promise<Recipient> {
  try {
    return JSON.parse(await readFile(recipientPath(env), "utf8")) as Recipient;
  } catch {
    throw new BackupError("there is no backup key yet. First make the keys envelope: pnpm backup:keys <file for the envelope>");
  }
}

/** A mark that changes when a key file is made, rotated or replaced since the envelope was sealed. */
export async function changedKeys(env: Env, r: Recipient): Promise<string | null> {
  const now: string[] = [];
  let changed = false;
  const look = (name: string, d: string) => {
    now.push(d);
    if (r.keyFiles[name] !== d) changed = true;
  };
  for (const [name, path] of Object.entries(keyFiles(env))) {
    if (existsSync(path)) look(name, digest(await readFile(path)));
  }
  // A setting that this process does not have says nothing: the timer's shell may not hold it.
  for (const name of SETTINGS) if (env[name]) look(name, digest(Buffer.from(env[name]!)));
  return changed ? digest(Buffer.from(now.join())).slice(0, 16) : null;
}

export const tableCounts = async (c: pg.ClientBase): Promise<Record<string, number>> => {
  const tables = (await c.query<{ t: string }>(
    `SELECT format('%I.%I', n.nspname, c.relname) AS t FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r' AND n.nspname IN ('wf', 'public') ORDER BY 1`)).rows;
  const out: Record<string, number> = {};
  for (const { t } of tables) out[t] = Number((await c.query(`SELECT count(*) AS n FROM ${t}`)).rows[0].n);
  return out;
};
export const triggerNames = async (c: pg.ClientBase): Promise<string[]> =>
  (await c.query<{ t: string }>(
    `SELECT format('%s.%s %s', r.relname, t.tgname, t.tgenabled) AS t FROM pg_trigger t JOIN pg_class r ON r.oid = t.tgrelid JOIN pg_namespace n ON n.oid = r.relnamespace
      WHERE NOT t.tgisinternal AND n.nspname IN ('wf', 'public') ORDER BY 1`)).rows.map((x) => x.t);

async function clientFiles(env: Env): Promise<Record<string, string>> {
  const dir = clientsPath(env);
  const out: Record<string, string> = {};
  for (const f of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (f.isFile()) out[f.name] = (await readFile(join(dir, f.name))).toString("base64");
  }
  return out;
}

async function describe(c: pg.ClientBase, env: Env, made: string): Promise<Inside> {
  const migrations = (await c.query<{ version: number; name: string }>(`SELECT version, name FROM public.wf_schema_migrations ORDER BY version`)).rows;
  const who = (await c.query<{ owner: string; temp: boolean }>(
    `SELECT pg_get_userbyid(n.nspowner) AS owner, NOT has_database_privilege('public', current_database(), 'TEMPORARY') AS temp FROM pg_namespace n WHERE n.nspname = 'wf'`)).rows[0];
  if (!who) throw new BackupError("this database has no wf schema: it is not the product's database");
  const roles = (await c.query<{ r: string }>(`SELECT rolname AS r FROM pg_roles WHERE rolname ~ '^wf_' AND NOT rolcanlogin ORDER BY 1`)).rows.map((x) => x.r);
  const roleSettings = (await c.query<{ role: string; setting: string }>(
    `SELECT r.rolname AS role, unnest(s.setconfig) AS setting FROM pg_db_role_setting s JOIN pg_roles r ON r.oid = s.setrole
      WHERE r.rolname = ANY ($1) AND s.setdatabase = (SELECT oid FROM pg_database WHERE datname = current_database())`, [roles])).rows;
  return {
    made, ownerRole: who.owner, roles, roleSettings, noTemporary: who.temp, migrations,
    counts: await tableCounts(c), triggers: await triggerNames(c), clients: await clientFiles(env),
  };
}

export type MakeOptions = {
  env?: Env;
  database?: Target;
  now?: Date;
  copy?: SecondPlace | null;
  /** Tests: how much room the folder's disk has. */
  freeBytes?: (dir: string) => Promise<number>;
  /** Tests: fail or wait between two steps. */
  step?: (name: "dumping" | "written") => void | Promise<void>;
};
export type Made = { label: Label; removed: string[]; copied: boolean | null; keysChanged: boolean };

const freeOn = async (dir: string) => {
  const s = await statfs(dir);
  return s.bavail * s.bsize;
};

export async function makeBackup(o: MakeOptions = {}): Promise<Made> {
  const env = o.env ?? process.env;
  const now = o.now ?? new Date();
  const dir = backupDir(env);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const target = o.database ?? targetFromEnv(env);
  const c = new pg.Client(target);
  c.on("error", () => {});
  let locked = false;
  try {
    await c.connect();
    // One at a time. The lock goes with the connection, so a killed backup never leaves it behind.
    locked = (await c.query(`SELECT pg_try_advisory_lock(727002) AS ok`)).rows[0].ok as boolean;
    if (!locked) throw new BackupError("another backup of this database is running");
    await updateStatus(dir, (s) => { s.lastAttempt = now.toISOString(); }, now);
    const made = await write(c, dir, target, env, now, o);
    const copy = o.copy !== undefined ? o.copy : secondPlace(env);
    const changed = await changedKeys(env, await readRecipient(env));
    let copied: boolean | null = null;
    let copyProblem = "";
    if (copy) {
      try {
        await copy.put(join(dir, made.file), made.file);
        await copy.put(join(dir, made.file.replace(/wfb$/, "json")), made.file.replace(/wfb$/, "json"));
        copied = true;
      } catch (err) {
        copied = false;
        copyProblem = (err as Error).message.slice(0, 200);
      }
    }
    try {
      await syncRemovals(c, dir, copy);
    } catch (err) {
      if (!copy) throw err;
      copied = false;
      copyProblem = (err as Error).message.slice(0, 200);
      await syncRemovals(c, dir, null);
    }
    // Old ones go only now that a new one is whole. The last one that passed a drill stays too.
    const all = await listBackups(dir);
    const spare = new Set<string>();
    const status = await updateStatus(dir, (s) => {
      s.lastGood = { file: made.file, at: made.made, bytes: made.bytes };
      delete s.lastError;
      if (copy) s.copy = { at: now.toISOString(), ok: copied === true, place: copy.name, ...(copyProblem ? { message: copyProblem } : {}) };
      else delete s.copy;
      if (changed) s.keysChanged = { at: now.toISOString(), mark: changed };
      else delete s.keysChanged;
    }, now);
    if (status.lastGoodDrill) spare.add(status.lastGoodDrill.file);
    const removed = toRemove(all, now, spare);
    for (const file of removed) {
      for (const f of [file, file.replace(/wfb$/, "json")]) await rm(join(dir, f), { force: true });
    }
    // The second place is pruned by what it holds itself: a disk that was away when a file
    // here got old still loses it later, so nothing deleted stays there for good.
    if (copy && copied) {
      await copy.list().then(async (there) => {
        for (const file of toRemove(there, now, spare)) {
          await copy.remove(file);
          await copy.remove(file.replace(/wfb$/, "json"));
        }
      }).catch(() => {});
    }
    return { label: made, removed, copied, keysChanged: changed !== null };
  } catch (err) {
    // A second run that only found the first one running is not a failed backup.
    if (locked) {
      await updateStatus(dir, (s) => { s.lastError = { at: now.toISOString(), message: (err as Error).message.slice(0, 300) }; }, now).catch(() => {});
    }
    throw err;
  } finally {
    await c.end().catch(() => {});
  }
}

async function write(c: pg.Client, dir: string, target: Target, env: Env, now: Date, o: MakeOptions): Promise<Label> {
  const recipient = await readRecipient(env);
  // Left by a backup that was killed. We hold the lock, so nobody is writing them.
  for (const f of await readdir(dir)) if (f.startsWith("wf-backup-") && f.endsWith(".partial")) await rm(join(dir, f), { force: true });

  const size = Number((await c.query(`SELECT pg_database_size(current_database()) AS n`)).rows[0].n);
  const last = (await listBackups(dir))[0];
  const need = Number(env.WF_BACKUP_MIN_FREE_MB ?? 500) * 1024 * 1024 + (last ? 2 * last.bytes : size);
  const free = await (o.freeBytes ?? freeOn)(dir);
  if (free < need) throw new BackupError(`the disk of ${dir} is nearly full: ${Math.floor(free / 1048576)} MB free, ${Math.ceil(need / 1048576)} MB wanted. No backup was made; free some room`);

  const file = `wf-backup-${now.toISOString().slice(0, 19).replace(/[-:]/g, "")}Z-${randomBytes(3).toString("hex")}.wfb`;
  if (!NAME.test(file)) throw new BackupError("bad backup name");
  const path = join(dir, file);
  const partial = `${path}.partial`;
  await c.query("SET idle_in_transaction_session_timeout = 0; SET statement_timeout = 0; BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
  try {
    // The counts and pg_dump look at the same moment, however much is being written.
    const snapshot = (await c.query<{ s: string }>(`SELECT pg_export_snapshot() AS s`)).rows[0]!.s;
    const inside = await describe(c, env, now.toISOString());
    const head = Buffer.from(JSON.stringify(inside));
    const length = Buffer.alloc(4);
    length.writeUInt32BE(head.length);
    const major = Number((await c.query(`SHOW server_version_num`)).rows[0].server_version_num) / 10000;
    const program = await pgProgram("pg_dump", Math.floor(major), env);
    const dump = spawn(program, ["--format=custom", "--no-password", `--snapshot=${snapshot}`, `--dbname=${target.database}`], { env: childEnv(target, env), stdio: ["ignore", "pipe", "pipe"] });
    let said = "";
    dump.stderr.on("data", (d: Buffer) => { said = (said + d.toString()).slice(-600); });
    const ended = new Promise<number | null>((resolve) => { dump.on("close", resolve); dump.on("error", () => resolve(-1)); });
    const hash = createHash("sha256");
    let bytes = 0;
    try {
      await pipeline(
        Readable.from((async function* () {
          for await (const chunk of encrypt(recipient.publicKey, (async function* () {
            yield length;
            yield head;
            await o.step?.("dumping");
            yield* dump.stdout as AsyncIterable<Buffer>;
          })())) {
            hash.update(chunk);
            bytes += chunk.length;
            yield chunk;
          }
        })(), { objectMode: false }),
        createWriteStream(partial, { flags: "wx", mode: 0o600 }),
      );
      const code = await ended;
      if (code !== 0) throw new BackupError(`pg_dump failed (${code}): ${said.trim().split("\n").pop() ?? ""}`);
      const f = await open(partial, "r+");
      try {
        await f.sync();
      } finally {
        await f.close();
      }
      await o.step?.("written");
      const sha256 = hash.digest("hex");
      // Read back what is on the disk before calling it a backup.
      if ((await stat(partial)).size !== bytes || (await sha256File(partial)) !== sha256) throw new BackupError("what is on the disk is not what was written");
      const label: Label = {
        madeBy: "workforce-backup", file, made: now.toISOString(), appVersion: await appVersion(), migration: inside.migrations.at(-1)?.version ?? 0,
        bytes, databaseBytes: size, sha256, backupKey: fingerprint(recipient.publicKey),
      };
      // The label last: without it the file is not a backup.
      await rename(partial, path);
      await writeAtomic(path.replace(/wfb$/, "json"), `${JSON.stringify(label, null, 2)}\n`);
      const d = await open(dir, "r");
      try {
        await d.sync();
      } finally {
        await d.close();
      }
      return label;
    } catch (err) {
      dump.kill("SIGKILL");
      await rm(partial, { force: true });
      await rm(path, { force: true });
      throw (err as NodeJS.ErrnoException).code === "ENOSPC" ? new BackupError(`the disk of ${dir} filled up; nothing was kept of this backup`) : err;
    }
  } finally {
    await c.query("ROLLBACK").catch(() => {});
  }
}

const appVersion = async () => (JSON.parse(await readFile(join(import.meta.dirname, "../../package.json"), "utf8")) as { version: string }).version;
