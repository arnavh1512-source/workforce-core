import { createHash, randomBytes } from "node:crypto";
import { closeSync, createReadStream, existsSync, openSync, readdirSync, readSync, realpathSync } from "node:fs";
import { copyFile, mkdir, open, readdir, readFile, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import { helpKeyPath } from "../help/attachment.ts";
import { masterKeyPath } from "../workspace/file-crypto.ts";
import { BackupError } from "./format.ts";

/** Where backups and keys live, what is kept, and the small status file the console reads (ADR-0058). */
export type Env = Record<string, string | undefined>;
export const home = (env: Env) => env.HOME || homedir();
export const recipientPath = (env: Env = process.env) => env.WF_BACKUP_RECIPIENT || join(home(env), ".workforce", "backup-recipient.json");
export const clientsPath = (env: Env = process.env) => env.WF_CONSOLE_CLIENTS_DIR || join(home(env), ".workforce", "clients");

/** The files that are never in a backup: they go into the keys envelope. */
export const keyFiles = (env: Env = process.env): Record<string, string> => ({
  "workspace-master.key": masterKeyPath(env),
  "help-attachments.key": helpKeyPath(env),
  "console-operator.json": env.WF_CONSOLE_OPERATOR_FILE || join(home(env), ".workforce", "console-operator.json"),
});
/** Settings kept in the environment. The first two are secret keys. */
export const SETTINGS = ["WF_BI_CUSTOMER_KEY", "WF_SALES_CONTACT_KEY", "WF_WORKSPACE_RP_ID", "WF_WORKSPACE_URL", "WF_CONSOLE_RP_ID", "WF_CONSOLE_URL"] as const;

const REPO = resolve(import.meta.dirname, "../..");
export function real(path: string): string {
  const full = resolve(path);
  try {
    return realpathSync(full);
  } catch {
    const parent = dirname(full);
    return parent === full ? full : join(real(parent), basename(full));
  }
}
export const inside = (path: string, dir: string) => real(path) === real(dir) || real(path).startsWith(real(dir) + sep);

function isEnvelope(path: string): boolean {
  const start = Buffer.alloc(40);
  try {
    const fd = openSync(path, "r");
    try {
      readSync(fd, start, 0, start.length, 0);
    } finally {
      closeSync(fd);
    }
  } catch {
    return false;
  }
  return start.toString("utf8").startsWith('{"kind":"wf-keys-envelope"');
}

/** A folder for backups: outside the repository, and with no key or envelope in it. */
export function checkBackupDir(dir: string, env: Env = process.env): string {
  if (inside(dir, REPO)) throw new BackupError(`backups must be kept outside the repository, not at ${real(dir)}`);
  for (const [name, path] of Object.entries(keyFiles(env))) {
    if (existsSync(path) && inside(path, dir)) throw new BackupError(`${name} is inside the backup folder ${dir}; keys must never be kept with the backups. Move one of them`);
  }
  if (existsSync(dir)) {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      if (f.isFile() && isEnvelope(join(dir, f.name))) throw new BackupError(`${join(dir, f.name)} is a keys envelope; it must never be kept with the backups. Move it away`);
    }
  }
  return real(dir);
}

export function backupDir(env: Env = process.env): string {
  if (!env.WF_BACKUP_DIR) throw new BackupError("say where backups go: set WF_BACKUP_DIR to a folder outside the repository, best on another disk");
  return checkBackupDir(env.WF_BACKUP_DIR, env);
}

/** Written beside and renamed over: there is the old file or the new one, never half of one. */
export async function writeAtomic(path: string, content: string | Buffer, mode = 0o600): Promise<void> {
  const tmp = `${path}.${randomBytes(4).toString("hex")}.partial`;
  try {
    const f = await open(tmp, "wx", mode);
    try {
      await f.writeFile(content);
      await f.sync();
    } finally {
      await f.close();
    }
    await rename(tmp, path);
  } catch (err) {
    await rm(tmp, { force: true });
    throw err;
  }
}

export async function sha256File(path: string): Promise<string> {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(path)) h.update(chunk as Buffer);
  return h.digest("hex");
}

// ---- labels ----
export const NAME = /^wf-backup-\d{8}T\d{6}Z-[0-9a-f]{6}\.wfb$/;
export type Label = {
  madeBy: "workforce-backup"; file: string; made: string; appVersion: string; migration: number;
  bytes: number; databaseBytes: number; sha256: string; backupKey: string;
};

/** Backups this tool made and finished, newest first. A file without its label is not one. */
export async function listBackups(dir: string): Promise<Label[]> {
  const out: Label[] = [];
  for (const f of await readdir(dir)) {
    if (!NAME.test(f)) continue;
    try {
      const label = JSON.parse(await readFile(join(dir, f.replace(/wfb$/, "json")), "utf8")) as Label;
      if (label.madeBy === "workforce-backup" && label.file === f && (await stat(join(dir, f))).size === label.bytes) out.push(label);
    } catch {
      // No label, or one that cannot be read: not a whole backup.
    }
  }
  return out.sort((a, b) => b.made.localeCompare(a.made) || b.file.localeCompare(a.file));
}

// ---- how long ----
export const KEEP = { daily: 7, weekly: 5, monthly: 12, maxDays: 366 } as const;
const week = (d: Date) => {
  const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - ((d.getUTCDay() + 6) % 7) * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
};
/**
 * The files to remove: not the newest of one of the last 7 days, 5 weeks or 12
 * months that have a backup, or older than a year. The newest one, and any in
 * `spare`, always stay.
 */
export function toRemove(labels: Label[], now: Date, spare: ReadonlySet<string> = new Set()): string[] {
  const sorted = [...labels].sort((a, b) => b.made.localeCompare(a.made) || b.file.localeCompare(a.file));
  const keep = new Set<string>(spare);
  if (sorted[0]) keep.add(sorted[0].file);
  const young = sorted.filter((l) => now.getTime() - Date.parse(l.made) <= KEEP.maxDays * 86_400_000);
  for (const [count, period] of [
    [KEEP.daily, (l: Label) => l.made.slice(0, 10)],
    [KEEP.weekly, (l: Label) => week(new Date(l.made))],
    [KEEP.monthly, (l: Label) => l.made.slice(0, 7)],
  ] as const) {
    const seen = new Set<string>();
    for (const l of young) {
      const p = period(l);
      if (seen.has(p) || seen.size >= count) continue;
      seen.add(p);
      keep.add(l.file);
    }
  }
  return sorted.filter((l) => !keep.has(l.file)).map((l) => l.file);
}

// ---- the second place ----
/** A second home for the files. No cloud account is chosen yet: the only one is a folder (a USB disk will do). */
export interface SecondPlace {
  readonly name: string;
  put(path: string, as: string): Promise<void>;
  remove(as: string): Promise<void>;
  /** The whole backups held there. */
  list(): Promise<Label[]>;
  read(as: string): Promise<Buffer | null>;
}
export class FolderPlace implements SecondPlace {
  readonly name: string;
  private readonly dir: string;
  constructor(dir: string) {
    this.dir = dir;
    this.name = dir;
  }
  async put(path: string, as: string): Promise<void> {
    // The folder is not made here: a disk that is not plugged in must fail, not fill the system disk.
    const tmp = join(this.dir, `${as}.${randomBytes(4).toString("hex")}.partial`);
    try {
      await copyFile(path, tmp);
      if ((await sha256File(tmp)) !== (await sha256File(path))) throw new BackupError("the copy does not match the original");
      await rename(tmp, join(this.dir, as));
    } catch (err) {
      await rm(tmp, { force: true });
      throw err;
    }
  }
  async list(): Promise<Label[]> {
    // Half copies left by a run that was killed.
    for (const f of await readdir(this.dir)) if (f.startsWith("wf-backup-") && f.endsWith(".partial")) await rm(join(this.dir, f), { force: true });
    return listBackups(this.dir);
  }
  async remove(as: string): Promise<void> {
    await rm(join(this.dir, as), { force: true });
  }
  async read(as: string): Promise<Buffer | null> {
    return readFile(join(this.dir, as)).catch((err: NodeJS.ErrnoException) => {
      if (err.code === "ENOENT") return null;
      throw err;
    });
  }
}
export function secondPlace(env: Env = process.env): SecondPlace | null {
  if (!env.WF_BACKUP_COPY_DIR) return null;
  if (env.WF_BACKUP_DIR && real(env.WF_BACKUP_DIR) === real(env.WF_BACKUP_COPY_DIR)) throw new BackupError("WF_BACKUP_COPY_DIR must be another folder than WF_BACKUP_DIR, best on another disk");
  return new FolderPlace(checkBackupDir(env.WF_BACKUP_COPY_DIR, env));
}

// ---- status ----
export type Status = {
  configuredAt: string;
  lastAttempt?: string;
  lastError?: { at: string; message: string };
  lastGood?: { file: string; at: string; bytes: number };
  drill?: { at: string; ok: boolean; seconds: number; file: string; note: string };
  lastGoodDrill?: { at: string; file: string };
  copy?: { at: string; ok: boolean; place: string; message?: string };
  keysChanged?: { at: string; mark: string };
  nextAt?: string;
};
export async function readStatus(dir: string): Promise<Status | null> {
  try {
    return JSON.parse(await readFile(join(dir, "status.json"), "utf8")) as Status;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw err;
  }
}
export async function updateStatus(dir: string, change: (s: Status) => void, now = new Date()): Promise<Status> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const s = (await readStatus(dir).catch(() => null)) ?? { configuredAt: now.toISOString() };
  change(s);
  await writeAtomic(join(dir, "status.json"), `${JSON.stringify(s, null, 2)}\n`);
  return s;
}
