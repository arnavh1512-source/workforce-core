import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { createKeyFile, KeyFileError, openBlob, readKeyRing, sealBlob } from "../workspace/file-crypto.ts";

/**
 * Help attachments (ADR-0053): encrypted like company files, with a key file of
 * their own. So the owner's console can open what was sent to the owner without
 * ever holding the master key of the companies' files.
 */
export const MAX_ATTACHMENT = 10 * 1024 * 1024;

export const helpKeyPath = (env: Record<string, string | undefined> = process.env): string =>
  env.WF_HELP_KEY || join(env.HOME || homedir(), ".workforce", "help-attachments.key");

/** Makes the key the first time. True if there is a key that can be read. */
export function ensureHelpKey(path: string): boolean {
  try {
    createKeyFile(path);
  } catch (err) {
    if (!(err instanceof KeyFileError)) throw err;
  }
  readKeyRing(path);
  return true;
}

export function sealAttachment(keyFile: string, company: string, data: Buffer) {
  const ring = readKeyRing(keyFile);
  const id = randomUUID();
  return { id, version: ring.current, ...sealBlob(ring.keys.get(ring.current)!, company, id, ring.current, data) };
}

export function openAttachment(keyFile: string, f: { company: string; id: string; key_version: number; nonce: Buffer; content: Buffer }): Buffer {
  const key = readKeyRing(keyFile).keys.get(f.key_version);
  if (!key) throw new KeyFileError(`the help key file has no version ${f.key_version}`);
  return openBlob(key, f.company, f.id, f.key_version, f.nonce, f.content);
}
