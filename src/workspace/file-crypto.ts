import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";

/**
 * Encryption of company files (ADR-0043). AES-256-GCM everywhere.
 *   master key  in a file outside the repository and the database, mode 0600.
 *               The file holds one record per version: 4 bytes of version and
 *               32 key bytes. Rotating adds a record; the newest one wraps.
 *   data key    random, one per company, stored only wrapped by the master key.
 *   content     sealed with the data key and bound to company, blob id and key
 *               version, so bytes moved to another row or company do not open.
 * Nothing here logs, and no error carries key or content bytes.
 */
export class KeyFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "KeyFileError";
  }
}

export type KeyRing = { current: number; keys: Map<number, Buffer> };

const KEY = 32;
const RECORD = 4 + KEY;
const NONCE = 12;
const TAG = 16;
const REPO = resolve(import.meta.dirname, "../..");

export const masterKeyPath = (env: Record<string, string | undefined> = process.env): string =>
  env.WF_WORKSPACE_MASTER_KEY || join(env.HOME || homedir(), ".workforce", "workspace-master.key");

/** The path with links in it followed, as far as it exists. */
function real(path: string): string {
  const full = resolve(path);
  try {
    return realpathSync(full);
  } catch {
    const parent = dirname(full);
    return parent === full ? full : join(real(parent), basename(full));
  }
}
function outsideRepository(path: string): string {
  const at = real(path);
  if (at === REPO || at.startsWith(REPO + sep)) throw new KeyFileError(`the master key must be kept outside the repository, not at ${at}`);
  return at;
}

const record = (version: number, key: Buffer) => {
  const out = Buffer.alloc(RECORD);
  out.writeUInt32BE(version);
  key.copy(out, 4);
  return out;
};

export function readKeyRing(path: string): KeyRing {
  const at = outsideRepository(path);
  let fd: number;
  try {
    fd = openSync(at, constants.O_RDONLY | constants.O_NONBLOCK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    throw new KeyFileError(code === "ENOENT" ? `the master key file ${path} does not exist; create it with: pnpm workspace:key create` : `the master key file ${path} cannot be read (${code})`);
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new KeyFileError(`${path} is not a file`);
    if (st.mode & 0o077) throw new KeyFileError(`others can read or change the master key file ${path}; its permissions must be 0600 (chmod 600)`);
    if (process.getuid && st.uid !== process.getuid()) throw new KeyFileError(`the master key file ${path} belongs to another user`);
    if (st.size === 0 || st.size % RECORD !== 0 || st.size > 1000 * RECORD) throw new KeyFileError(`the master key file ${path} has the wrong size`);
    return keyRingFrom(readFileSync(fd), path);
  } finally {
    closeSync(fd);
  }
}

/** The records of a key file, already read (the backup drill holds one in memory only, ADR-0058). */
export function keyRingFrom(bytes: Buffer, path: string): KeyRing {
  if (bytes.length === 0 || bytes.length % RECORD !== 0) throw new KeyFileError(`the master key file ${path} has the wrong size`);
  const keys = new Map<number, Buffer>();
  let current = 0;
  for (let i = 0; i + RECORD <= bytes.length; i += RECORD) {
    const version = bytes.readUInt32BE(i);
    if (version <= current || version > 0x7fffffff) throw new KeyFileError(`the master key file ${path} is damaged`);
    current = version;
    keys.set(version, Buffer.from(bytes.subarray(i + 4, i + RECORD)));
  }
  return { current, keys };
}

function writeNew(path: string, bytes: Buffer): void {
  const fd = openSync(path, "wx", 0o600); // fails if anything is there
  try {
    writeSync(fd, bytes);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** Makes a new key file. It never replaces one that is there. */
export function createKeyFile(path: string): void {
  const at = outsideRepository(path);
  mkdirSync(dirname(at), { recursive: true, mode: 0o700 });
  try {
    writeNew(at, record(1, randomBytes(KEY)));
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "EEXIST") throw new KeyFileError(`there is already a file at ${path}; it was not touched`);
    throw err;
  }
}

/** Written beside and renamed over, so a crash leaves the old file or the new one, never half of one. */
function replace(path: string, ring: KeyRing): void {
  const at = real(path);
  const next = `${at}.new-${process.pid}-${randomBytes(4).toString("hex")}`;
  writeNew(next, Buffer.concat([...ring.keys].sort(([a], [b]) => a - b).map(([v, k]) => record(v, k))));
  try {
    renameSync(next, at);
  } catch (err) {
    unlinkSync(next);
    throw err;
  }
}

export function addKeyVersion(path: string): number {
  const ring = readKeyRing(path);
  const version = ring.current + 1;
  ring.keys.set(version, randomBytes(KEY));
  replace(path, ring);
  return version;
}

export function removeKeyVersions(path: string, versions: number[]): number[] {
  const ring = readKeyRing(path);
  if (versions.includes(ring.current)) throw new KeyFileError("the current key version cannot be removed");
  const gone = versions.filter((v) => ring.keys.delete(v));
  if (gone.length) replace(path, ring);
  return gone;
}

function seal(key: Buffer, aad: string, plain: Buffer): { nonce: Buffer; content: Buffer } {
  const nonce = randomBytes(NONCE);
  const c = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG });
  c.setAAD(Buffer.from(aad));
  return { nonce, content: Buffer.concat([c.update(plain), c.final(), c.getAuthTag()]) };
}
function unseal(key: Buffer, aad: string, nonce: Buffer, content: Buffer): Buffer {
  if (nonce.length !== NONCE || content.length < TAG) throw new Error("this data is damaged");
  const d = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: TAG });
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(content.subarray(content.length - TAG));
  return Buffer.concat([d.update(content.subarray(0, content.length - TAG)), d.final()]);
}

export const newDataKey = (): Buffer => randomBytes(KEY);

const keyAad = (company: string, masterVersion: number) => JSON.stringify(["wf-workspace-data-key", company, masterVersion]);
const blobAad = (company: string, blobId: string, keyVersion: number) => JSON.stringify(["wf-workspace-file", company, blobId, keyVersion]);

export function wrapDataKey(ring: KeyRing, company: string, dataKey: Buffer): { wrapped: Buffer; masterVersion: number } {
  const s = seal(ring.keys.get(ring.current)!, keyAad(company, ring.current), dataKey);
  return { wrapped: Buffer.concat([s.nonce, s.content]), masterVersion: ring.current };
}

export function unwrapDataKey(ring: KeyRing, company: string, wrapped: Buffer, masterVersion: number): Buffer {
  const master = ring.keys.get(masterVersion);
  if (!master) throw new KeyFileError(`the master key file has no version ${masterVersion}`);
  try {
    return unseal(master, keyAad(company, masterVersion), wrapped.subarray(0, NONCE), wrapped.subarray(NONCE));
  } catch {
    throw new KeyFileError(`the master key does not open the data key of company ${company}`);
  }
}

export const sealBlob = (dataKey: Buffer, company: string, blobId: string, keyVersion: number, plain: Buffer) => seal(dataKey, blobAad(company, blobId, keyVersion), plain);
export const openBlob = (dataKey: Buffer, company: string, blobId: string, keyVersion: number, nonce: Buffer, content: Buffer) => unseal(dataKey, blobAad(company, blobId, keyVersion), nonce, content);

/** A company's AI key (ADR-0057): the company's data key, a purpose of its own, bound to the company. */
const aiKeyAad = (company: string, keyVersion: number) => JSON.stringify(["wf-workspace-ai-key", company, keyVersion]);
export const sealAiKey = (dataKey: Buffer, company: string, keyVersion: number, plain: Buffer) => seal(dataKey, aiKeyAad(company, keyVersion), plain);
export const openAiKey = (dataKey: Buffer, company: string, keyVersion: number, nonce: Buffer, sealed: Buffer) => unseal(dataKey, aiKeyAad(company, keyVersion), nonce, sealed);

/** A connected tool's key (ADR-0069): like the AI key, and bound to the tool as well. */
const toolKeyAad = (company: string, tool: string, keyVersion: number) => JSON.stringify(["wf-workspace-tool-key", company, tool, keyVersion]);
export const sealToolKey = (dataKey: Buffer, company: string, tool: string, keyVersion: number, plain: Buffer) => seal(dataKey, toolKeyAad(company, tool, keyVersion), plain);
export const openToolKey = (dataKey: Buffer, company: string, tool: string, keyVersion: number, nonce: Buffer, sealed: Buffer) => unseal(dataKey, toolKeyAad(company, tool, keyVersion), nonce, sealed);

/** For comparing files (ADR-0076): what is kept of a file's rows means nothing without the company's data key. */
export const rowSketchKey = (dataKey: Buffer) => createHmac("sha256", dataKey).update("wf-workspace-file-check").digest();
