import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from "node:crypto";
import { BackupError, fingerprint } from "./format.ts";

/**
 * The keys envelope (ADR-0058): everything that is deliberately not in the
 * database, so not in a backup, sealed with a passphrase the owner types.
 * scrypt (N = 2^17, about 128 MB per guess), then AES-256-GCM.
 */
export type KeysInside = {
  made: string;
  backupKeys: { publicKey: string; privateKey: string };
  /** File name to base64 content: the key files and the operator file. */
  files: Record<string, string>;
  /** Settings that live in the environment, secret keys among them. */
  settings: Record<string, string>;
};

const N = 2 ** 17;
const R = 8;
const P = 1;
const AAD = Buffer.from("wf-keys-envelope-v1");
export const MIN_PASSPHRASE = 16;

export function checkPassphrase(p: string): void {
  if (p.length < MIN_PASSPHRASE) throw new BackupError(`the passphrase needs at least ${MIN_PASSPHRASE} characters; four or five words you can write down work well`);
  if (new Set(p).size < 6) throw new BackupError("the passphrase repeats too few characters; use several words");
}

const derive = (passphrase: string, salt: Buffer) => scryptSync(passphrase.normalize("NFKC"), salt, 32, { N, r: R, p: P, maxmem: 256 * 1024 * 1024 });

export function sealEnvelope(passphrase: string, inside: KeysInside): string {
  checkPassphrase(passphrase);
  const salt = randomBytes(16);
  const nonce = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", derive(passphrase, salt), nonce, { authTagLength: 16 });
  c.setAAD(AAD);
  const data = Buffer.concat([c.update(JSON.stringify(inside)), c.final()]);
  return `${JSON.stringify({
    kind: "wf-keys-envelope", version: 1, made: inside.made, backupKey: fingerprint(inside.backupKeys.publicKey),
    scrypt: { N, r: R, p: P, salt: salt.toString("base64") }, nonce: nonce.toString("base64"), tag: c.getAuthTag().toString("base64"), data: data.toString("base64"),
  })}\n`;
}

export function openEnvelope(passphrase: string, text: string): KeysInside {
  let e: { kind: string; version: number; scrypt: { N: number; r: number; p: number; salt: string }; nonce: string; tag: string; data: string };
  try {
    e = JSON.parse(text);
    if (e.kind !== "wf-keys-envelope" || e.version !== 1 || e.scrypt.N !== N || e.scrypt.r !== R || e.scrypt.p !== P) throw new Error("kind");
  } catch {
    throw new BackupError("this is not a keys envelope, or it is damaged");
  }
  try {
    const d = createDecipheriv("aes-256-gcm", derive(passphrase, Buffer.from(e.scrypt.salt, "base64")), Buffer.from(e.nonce, "base64"), { authTagLength: 16 });
    d.setAAD(AAD);
    d.setAuthTag(Buffer.from(e.tag, "base64"));
    return JSON.parse(Buffer.concat([d.update(Buffer.from(e.data, "base64")), d.final()]).toString("utf8")) as KeysInside;
  } catch {
    throw new BackupError("wrong passphrase, or the envelope is damaged");
  }
}

export const digest = (b: Buffer) => createHash("sha256").update(b).digest("hex");
