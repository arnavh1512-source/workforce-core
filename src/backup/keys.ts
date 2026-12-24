import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { digest, openEnvelope, sealEnvelope, type KeysInside } from "./envelope.ts";
import { BackupError, newBackupKeys } from "./format.ts";
import type { Recipient } from "./make.ts";
import { clientsPath, inside, keyFiles, recipientPath, SETTINGS, writeAtomic, type Env } from "./places.ts";

/** `pnpm backup:keys`: seals what is not in the database. The first time it also makes the backup key pair. */
export type SealOptions = { env?: Env; to: string; passphrase: string; from?: { path: string; passphrase: string } };
export type Sealed = { included: string[]; missing: string[]; newBackupKey: boolean };

export function checkEnvelopePlace(to: string, env: Env = process.env): string {
  const at = resolve(to);
  for (const dir of [env.WF_BACKUP_DIR, env.WF_BACKUP_COPY_DIR]) {
    if (dir && (inside(at, dir) || inside(dir, dirname(at)))) throw new BackupError("the envelope must not be kept in or next to the backup folder. Choose another place, for example a USB stick");
  }
  if (inside(at, resolve(import.meta.dirname, "../.."))) throw new BackupError("the envelope must be kept outside the repository");
  if (existsSync(at)) throw new BackupError(`there is already a file at ${at}; choose a new name`);
  return at;
}

export async function sealKeys(o: SealOptions): Promise<Sealed> {
  const env = o.env ?? process.env;
  const to = checkEnvelopePlace(o.to, env);
  const old = o.from ? openEnvelope(o.from.passphrase, await readFile(o.from.path, "utf8")) : null;
  const backupKeys = old?.backupKeys ?? newBackupKeys();
  const inner: KeysInside = { made: new Date().toISOString(), backupKeys, files: {}, settings: {} };
  const marks: Record<string, string> = {};
  const included: string[] = [];
  const missing: string[] = [];
  for (const [name, path] of Object.entries(keyFiles(env))) {
    if (!existsSync(path)) {
      missing.push(name);
      continue;
    }
    const bytes = await readFile(path);
    inner.files[name] = bytes.toString("base64");
    marks[name] = digest(bytes);
    included.push(name);
  }
  for (const name of SETTINGS) {
    const v = env[name];
    if (v) {
      inner.settings[name] = v;
      included.push(name);
    } else missing.push(name);
  }
  await mkdir(dirname(to), { recursive: true, mode: 0o700 });
  const text = sealEnvelope(o.passphrase, inner);
  await writeFile(to, text, { flag: "wx", mode: 0o600 });
  // Opened again before anything relies on it.
  openEnvelope(o.passphrase, await readFile(to, "utf8"));
  const recipient: Recipient = { publicKey: backupKeys.publicKey, envelopeMade: inner.made, keyFiles: marks };
  await mkdir(dirname(recipientPath(env)), { recursive: true, mode: 0o700 });
  await writeAtomic(recipientPath(env), `${JSON.stringify(recipient, null, 2)}\n`);
  return { included, missing, newBackupKey: !old };
}

/**
 * Puts the key files back on a new computer. A file that is there is never
 * replaced. Returns what was written and what was left alone.
 */
export async function writeKeysBack(inner: KeysInside, clients: Record<string, string>, env: Env = process.env): Promise<{ written: string[]; kept: string[] }> {
  const written: string[] = [];
  const kept: string[] = [];
  const put = async (path: string, bytes: Buffer) => {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    try {
      await writeFile(path, bytes, { flag: "wx", mode: 0o600 });
      written.push(path);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      kept.push(path);
    }
  };
  for (const [name, path] of Object.entries(keyFiles(env))) {
    if (inner.files[name]) await put(path, Buffer.from(inner.files[name]!, "base64"));
  }
  const settings = Object.entries(inner.settings).map(([k, v]) => `${k}='${v.replace(/'/g, "'\\''")}'\n`).join("");
  if (settings) await put(join(dirname(recipientPath(env)), "restored-settings.env"), Buffer.from(settings));
  for (const [name, content] of Object.entries(clients)) {
    if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name)) await put(join(clientsPath(env), name), Buffer.from(content, "base64"));
  }
  return { written, kept };
}
