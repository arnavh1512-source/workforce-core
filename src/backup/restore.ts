import { spawn } from "node:child_process";
import { createReadStream } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import pg from "pg";
import { loadMigrations, migrateUp } from "../db/migrate.ts";
import { BackupError, decrypt } from "./format.ts";
import { applyRemovals, holdAfterRestore, type Applied, type Held } from "./hold.ts";
import { tableCounts, triggerNames, type Inside } from "./make.ts";
import { childEnv, pgProgram, targetFromEnv, type Target } from "./pg.ts";
import { secondPlace, sha256File, type Env, type Label, type SecondPlace } from "./places.ts";
import { readRemovals } from "./removals.ts";
import { readFile } from "node:fs/promises";
import { indiaTime } from "../core/india.ts";

/**
 * Putting a backup into an empty database (ADR-0058). Never over a database
 * that holds anything. Needs the database owner's connection, as migrations do.
 */
const MIGRATIONS = resolve(import.meta.dirname, "../../migrations");

/** The database's parts, opened: what was noted about it, and the dump as a stream. */
async function open(path: string, privateKey: string): Promise<{ inside: Inside; dump: AsyncGenerator<Buffer> }> {
  const plain = decrypt(privateKey, createReadStream(path) as AsyncIterable<Buffer>);
  let buffered: Buffer = Buffer.alloc(0);
  const need = async (n: number) => {
    while (buffered.length < n) {
      const next = await plain.next();
      if (next.done) throw new BackupError("the backup file is damaged: it ends too early");
      buffered = Buffer.concat([buffered, next.value]);
    }
    const out = buffered.subarray(0, n);
    buffered = buffered.subarray(n);
    return out;
  };
  const length = (await need(4)).readUInt32BE(0);
  if (length > 64 * 1024 * 1024) throw new BackupError("the backup file is damaged");
  const inside = JSON.parse((await need(length)).toString("utf8")) as Inside;
  const dump = (async function* () {
    if (buffered.length) yield buffered;
    yield* plain;
  })();
  return { inside, dump };
}

/** Reads the whole file: its checksum, and that every part of it opens. Nothing is written. */
export async function verifyBackup(path: string, privateKey: string): Promise<Inside> {
  let label: Label;
  try {
    label = JSON.parse(await readFile(path.replace(/wfb$/, "json"), "utf8")) as Label;
  } catch {
    throw new BackupError(`the label next to ${path} is missing or damaged`);
  }
  if ((await sha256File(path)) !== label.sha256) throw new BackupError("the backup file does not match its checksum: it is damaged or cut off. Take an older one or the second copy");
  const { inside, dump } = await open(path, privateKey);
  for await (const _ of dump) void _;
  return inside;
}

export type RestoreOptions = {
  env?: Env;
  file: string;
  privateKey: string;
  into: string;
  admin?: Target;
  copy?: SecondPlace | null;
  by?: string;
  /** Shown what will happen; false stops before anything is made. */
  confirm: (plan: { made: string; into: string; exists: boolean; migrations: number; rows: number; removals: number }) => Promise<boolean>;
  /** The drill looks at the database before anything is changed in it. */
  look?: (db: pg.Client, inside: Inside) => Promise<void>;
};
export type Restored = { inside: Inside; migrated: number[]; ended: Record<string, number>; held: Held[]; applied: Applied; removals: number };

const NAME = /^[a-z_][a-z0-9_]{0,62}$/;
const ident = (s: string) => `"${s.replace(/"/g, '""')}"`;
const literal = (s: string) => `'${s.replace(/'/g, "''")}'`;

async function withClient<T>(t: Target, fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client(t);
  c.on("error", () => {});
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

export async function restoreBackup(o: RestoreOptions): Promise<Restored> {
  const env = o.env ?? process.env;
  if (!NAME.test(o.into)) throw new BackupError("a database name is lowercase letters, digits and _");
  const base = o.admin ?? targetFromEnv(env);
  const admin: Target = { ...base, database: "postgres" };
  const target: Target = { ...base, database: o.into };
  const inside = await verifyBackup(o.file, o.privateKey);

  const known = await loadMigrations(MIGRATIONS);
  for (const m of inside.migrations) {
    if (known[m.version - 1]?.name !== m.name) throw new BackupError(`this backup has migration ${m.version}_${m.name}, which this copy of the program does not. Restore with the program of the same or a newer version`);
  }

  const major = await withClient(admin, async (c) => Math.floor(Number((await c.query(`SHOW server_version_num`)).rows[0].server_version_num) / 10000));
  const program = await pgProgram("pg_restore", major, env);
  const exists = await withClient(admin, async (c) => Boolean((await c.query(`SELECT 1 FROM pg_database WHERE datname = $1`, [o.into])).rowCount));
  if (exists) {
    const things = await withClient(target, async (c) => Number((await c.query(
      `SELECT (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname NOT LIKE 'pg\\_%' AND n.nspname <> 'information_schema')
            + (SELECT count(*) FROM pg_namespace WHERE nspname NOT LIKE 'pg\\_%' AND nspname NOT IN ('information_schema', 'public'))
            + (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'public') AS n`)).rows[0].n));
    if (things) throw new BackupError(`the database ${o.into} is not empty. A backup is only put into an empty database; nothing was touched. Give a new name`);
  }
  const copy = o.copy !== undefined ? o.copy : secondPlace(env);
  const removals = await readRemovals(env.WF_BACKUP_DIR ?? dirname(o.file), copy);
  const rows = Object.values(inside.counts).reduce((a, b) => a + b, 0);
  if (!(await o.confirm({ made: inside.made, into: o.into, exists, migrations: inside.migrations.length, rows, removals: removals.length }))) {
    throw new BackupError("not confirmed: nothing was done");
  }

  // Roles belong to the whole server, not to one database, so a new computer has none yet.
  await withClient(admin, async (c) => {
    for (const role of new Set([...inside.roles, inside.ownerRole])) {
      if (!NAME.test(role)) throw new BackupError("the backup names a role that cannot be made");
      if (!(await c.query(`SELECT 1 FROM pg_roles WHERE rolname = $1`, [role])).rowCount) {
        await c.query(`CREATE ROLE ${ident(role)} NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT`);
      }
    }
    if (!exists) await c.query(`CREATE DATABASE ${ident(o.into)} TEMPLATE template0`);
  });

  try {
    await load(program, target, o, env);
    const migrated = await withClient(target, async (c) => {
      for (const { role, setting } of inside.roleSettings) {
        const eq = setting.indexOf("=");
        const key = setting.slice(0, eq);
        if (inside.roles.includes(role) && /^[a-z_]+$/.test(key)) await c.query(`ALTER ROLE ${ident(role)} IN DATABASE ${ident(o.into)} SET ${key} = ${literal(setting.slice(eq + 1))}`);
      }
      if (inside.noTemporary) await c.query(`REVOKE TEMPORARY ON DATABASE ${ident(o.into)} FROM PUBLIC`);
      await c.query(`ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC`);
      const counts = await tableCounts(c);
      const wrong = [...new Set([...Object.keys(counts), ...Object.keys(inside.counts)])].filter((t) => counts[t] !== inside.counts[t]);
      if (wrong.length) throw new BackupError(`the restored database does not match the backup: rows differ in ${wrong.join(", ")}`);
      const triggers = await triggerNames(c);
      if (triggers.join("\n") !== inside.triggers.join("\n")) throw new BackupError("the restored database does not have the same guards (triggers) as the one backed up");
      await o.look?.(c, inside);
      const pool = new pg.Pool({ ...target, max: 2 });
      pool.on("error", () => {});
      try {
        return await migrateUp(pool, MIGRATIONS);
      } finally {
        await pool.end();
      }
    });
    const after = await withClient(target, async (c) => {
      await c.query("BEGIN");
      const held = await holdAfterRestore(c, inside.made, o.by ?? "restore");
      const applied = await applyRemovals(c, removals, inside.made);
      await c.query("COMMIT");
      return { ...held, applied };
    });
    return { inside, migrated, ...after, removals: removals.length };
  } catch (err) {
    // A half restored database must not be mistaken for a whole one. One that was there before is left, and named.
    if (!exists) await withClient(admin, (c) => c.query(`DROP DATABASE IF EXISTS ${ident(o.into)} WITH (FORCE)`));
    else if (err instanceof Error) err.message = `${err.message}. The database ${o.into} is not fit for use: drop it before trying again`;
    throw err;
  }
}

async function load(program: string, target: Target, o: RestoreOptions, env: Env): Promise<void> {
  const { dump } = await open(o.file, o.privateKey);
  const child = spawn(program, ["--no-owner", "--exit-on-error", "--single-transaction", "--no-password", `--dbname=${target.database}`], { env: childEnv(target, env), stdio: ["pipe", "ignore", "pipe"] });
  let said = "";
  child.stderr.on("data", (d: Buffer) => { said = (said + d.toString()).slice(-600); });
  const ended = new Promise<number | null>((done) => { child.on("close", done); child.on("error", () => done(-1)); });
  let fed: unknown;
  await pipeline(Readable.from(dump, { objectMode: false }), child.stdin).catch((err) => { fed = err; child.kill("SIGKILL"); });
  const code = await ended;
  if (code !== 0 && said) throw new BackupError(`pg_restore failed: ${said.trim().split("\n").slice(0, 2).join(" ")}`);
  if (fed) throw fed;
  if (code !== 0) throw new BackupError(`pg_restore failed (${code})`);
}

export const restoreReport = (r: Restored): string => [
  `Restored the backup made ${indiaTime(r.inside.made)} (India time).`,
  r.migrated.length ? `Then brought up to date: migrations ${r.migrated.join(", ")}.` : "No migration was needed.",
  `Ended: ${Object.entries(r.ended).map(([k, v]) => `${v} ${k}`).join(", ")}.`,
  `Deleted again: ${r.applied.leads} leads, ${r.applied.diagnosisClients} diagnosis clients; do-not-contact entries put back: ${r.applied.doNotContact}.`,
  ...(r.applied.runRetentionAgain.length ? [`Run the Diagnosis retention again for: ${r.applied.runRetentionAgain.join(", ")}.`] : []),
  "All agents are stopped. Nothing below was run or sent; check each, then press start on the console's Stop page.",
  ...(r.held.length ? r.held.map((h) => `  ${h.what}: ${h.company} ${h.id}`) : ["  (nothing was waiting)"]),
  "Lost: everything done after the backup was made. Passwords, passkeys, backup codes and disabled users are as they were then.",
  "",
].join("\n");
