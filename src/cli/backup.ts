import { randomBytes } from "node:crypto";
import { mkdir, readFile } from "node:fs/promises";
import pg from "pg";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createPool } from "../db/pool.ts";
import { runDrill } from "../backup/drill.ts";
import { openEnvelope } from "../backup/envelope.ts";
import { BackupError } from "../backup/format.ts";
import { sealKeys, writeKeysBack } from "../backup/keys.ts";
import { provisionBackupLogin } from "../backup/login.ts";
import { makeBackup } from "../backup/make.ts";
import { targetFromEnv } from "../backup/pg.ts";
import { backupDir, listBackups, secondPlace, writeAtomic } from "../backup/places.ts";
import { syncRemovals } from "../backup/removals.ts";
import { ask, askHidden } from "../backup/prompt.ts";
import { restoreBackup, restoreReport } from "../backup/restore.ts";
import { timerRound } from "../backup/timer.ts";
import { indiaTime } from "../core/india.ts";

/**
 * Backups (ADR-0058, docs/when-it-breaks.md). WF_BACKUP_DIR says where;
 * WF_BACKUP_COPY_DIR names a second folder (a USB disk); PG* or DATABASE_URL
 * say which database.
 *   pnpm backup                       one backup now
 *   pnpm backup:keys <envelope>       seal the keys into a new envelope file (--from <old> to keep the same backup key)
 *   pnpm backup:keys-back <envelope>  put lost key files back from the envelope (never replaces one)
 *   pnpm backup:drill <envelope>      practise a restore of the newest backup, then remove it
 *   pnpm backup:restore <envelope> --into <new database> [--file <backup>]
 *   pnpm backup:timer                 a backup a day, while it runs
 *   pnpm backup:login [name]          the database login for the timer (default wf_backup)
 * Passphrases are typed at the keyboard, never given as arguments.
 */
const [what = "run", ...rest] = process.argv.slice(2);
const flag = (name: string) => {
  const at = rest.indexOf(`--${name}`);
  return at < 0 ? undefined : rest.splice(at, 2)[1];
};
const usage = (line: string): never => {
  console.error(line);
  process.exit(2);
};

/** If the database in use can still be read, what was deleted since the last backup is noted too. */
async function lastRemovals(dir: string): Promise<void> {
  const c = new pg.Client({ ...targetFromEnv(), connectionTimeoutMillis: 5000 });
  c.on("error", () => {});
  try {
    await c.connect();
    await syncRemovals(c, dir, secondPlace());
  } catch (err) {
    console.log(`note: the current database could not be read for the newest deletions (${(err as Error).message.slice(0, 200)}). The list kept beside the backups is used.`);
  } finally {
    await c.end().catch(() => {});
  }
}

async function main(): Promise<void> {
  if (what === "run") {
    const r = await makeBackup();
    console.log(`backup made: ${join(backupDir(), r.label.file)} (${r.label.bytes} bytes, migration ${r.label.migration})`);
    if (r.copied === false) console.error("WARNING: the second copy failed. Is the other disk connected?");
    if (r.keysChanged) console.error("WARNING: a key file changed since the keys envelope was made. Run pnpm backup:keys again.");
    if (r.removed.length) console.log(`removed ${r.removed.length} old backup(s)`);
    if (r.copied === false) process.exitCode = 1;
  } else if (what === "keys") {
    const from = flag("from");
    const to = rest[0] ?? usage("usage: pnpm backup:keys <new envelope file> [--from <old envelope>]");
    const old = from ? { path: from, passphrase: await askHidden("Passphrase of the OLD envelope: ") } : undefined;
    console.log("Choose a long passphrase (four or five words). Write it on paper. Without it the backups cannot be read by anyone.");
    const passphrase = await askHidden("New passphrase: ");
    if ((await askHidden("The same again: ")) !== passphrase) usage("The two did not match. Nothing was written.");
    const r = await sealKeys({ to, passphrase, ...(old ? { from: old } : {}) });
    console.log(`\nThe keys envelope is at ${resolve(to)}\n  inside: a backup key${r.included.length ? `, ${r.included.join(", ")}` : ""}`);
    if (r.missing.length) console.log(`  NOT inside (not found in this shell): ${r.missing.join(", ")}`);
    console.log(`
PRINT THIS AND KEEP IT:
  1. Keep the envelope file in TWO places, both away from the backups: for
     example a USB stick in a locked drawer at home, and a second one with a
     person you trust.
  2. Keep the passphrase on paper, not in the same place as either stick.
  3. Never put it in the backup folder, in e-mail or in a chat.
  4. Make a new envelope after you add or change a key (pnpm will warn you).
${r.newBackupKey ? "  This envelope has a NEW backup key. Older backups need the older envelope: keep it until they are gone (12 months).\n" : ""}`);
  } else if (what === "keys-back") {
    const envelope = rest[0] ?? usage("usage: pnpm backup:keys-back <envelope file>");
    const keys = openEnvelope(await askHidden("Passphrase of the keys envelope: "), await readFile(envelope, "utf8"));
    const back = await writeKeysBack(keys, {});
    for (const f of back.written) console.log(`written: ${f}`);
    for (const f of back.kept) console.log(`already there, not replaced (move it away first if it is the damaged one): ${f}`);
  } else if (what === "drill") {
    const prefix = flag("prefix"); // what the throwaway database's name starts with
    const envelope = rest[0] ?? usage("usage: pnpm backup:drill <envelope file>");
    const r = await runDrill({ envelope, passphrase: await askHidden("Passphrase of the keys envelope: "), ...(prefix ? { prefix } : {}) });
    for (const line of r.checks) console.log(`ok: ${line}`);
    if (r.note) console.log(`${r.ok ? "note" : "FAILED"}: ${r.note}`);
    console.log(`${r.ok ? "The restore works" : "THE RESTORE DID NOT WORK"} (${r.file || "no backup"}, ${r.seconds.toFixed(1)} s). The throwaway database was removed.`);
    if (!r.ok) process.exitCode = 1;
  } else if (what === "restore") {
    const into = flag("into");
    let file = flag("file");
    const envelope = rest[0];
    if (!envelope || !into) usage("usage: pnpm backup:restore <envelope file> --into <new database name> [--file <backup file>]");
    if (!file) {
      const all = await listBackups(backupDir());
      if (!all.length) usage(`there is no backup in ${backupDir()}`);
      console.log(all.slice(0, 10).map((l) => `  ${indiaTime(l.made)}  ${l.file}  (${l.bytes} bytes)`).join("\n"));
      file = join(backupDir(), all[0]!.file);
    }
    const keys = openEnvelope(await askHidden("Passphrase of the keys envelope: "), await readFile(envelope!, "utf8"));
    const dir = process.env.WF_BACKUP_DIR ?? dirname(resolve(file!));
    await lastRemovals(dir);
    const r = await restoreBackup({
      file: resolve(file!), privateKey: keys.backupKeys.privateKey, into: into!, by: process.env.USER ?? "owner",
      confirm: async (p) => {
        console.log(`
This will put the backup made ${indiaTime(p.made)} (India time) into the ${p.exists ? "empty" : "new"} database ${p.into} (${p.rows} rows).
Then: everyone is signed out, all agents stay stopped, waiting work is listed and not run,
and ${p.removals} recorded deletions are applied again. Everything done after then is lost.
No existing database is changed.`);
        return (await ask('Type "yes" to go on: ')) === "yes";
      },
    });
    const report = restoreReport(r);
    console.log(report);
    const clients = r.inside.clients;
    const back = await writeKeysBack(keys, clients);
    for (const f of back.written) console.log(`written: ${f}`);
    for (const f of back.kept) console.log(`already there, not replaced: ${f}`);
    await writeAtomic(join(dir, `restore-report-${new Date().toISOString().slice(0, 19).replace(/[-:]/g, "")}.txt`), report);
    console.log(`\nNext: start the programs with PGDATABASE=${into}, after making their logins again (pnpm workspace:login, console:login, backup:login).`);
  } else if (what === "timer") {
    let ending = false;
    for (const s of ["SIGINT", "SIGTERM"] as const) process.on(s, () => { ending = true; process.exit(0); });
    while (!ending) {
      // A failure is written to the status file and told in the console; the timer goes on.
      await timerRound().catch((err: Error) => console.error(`backup timer: ${err.message.slice(0, 300)}`));
      await new Promise((r) => setTimeout(r, 10 * 60_000));
    }
  } else if (what === "login") {
    const name = rest[0] ?? "wf_backup";
    const file = join(homedir(), ".workforce", "backup.pgpass");
    const admin = createPool();
    try {
      const password = randomBytes(24).toString("base64url");
      await provisionBackupLogin(admin, name, password);
      const db = (await admin.query<{ d: string }>(`SELECT current_database() AS d`)).rows[0]!.d;
      const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/:/g, "\\:");
      await mkdir(dirname(file), { recursive: true, mode: 0o700 });
      await writeAtomic(file, `*:*:${esc(db)}:${esc(name)}:${esc(password)}\n`);
      console.log(`backup login ${name} is ready (it can only read). Start the timer with PGUSER=${name} PGPASSFILE=${file} pnpm backup:timer`);
    } finally {
      await admin.end();
    }
  } else usage("usage: pnpm backup | backup:keys | backup:keys-back | backup:drill | backup:restore | backup:timer | backup:login");
}

await main().catch((err: Error) => {
  console.error(err instanceof BackupError ? err.message : `failed: ${err.message.slice(0, 600)}`);
  process.exitCode = 1;
});
