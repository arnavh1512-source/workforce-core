import { createCipheriv, createDecipheriv, createHash, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, hkdfSync, randomBytes, type KeyObject } from "node:crypto";

/**
 * The backup file (ADR-0058). Encrypted to a public key, so the server that
 * makes backups cannot read them: the private key is only in the keys envelope.
 *
 *   "WFBK1\n" | u16 length | {"to","eph","salt"} | chunks
 *   chunk: u32 word (top bit: last chunk; rest: length) | ciphertext | 16 byte tag
 *
 * AES-256-GCM per chunk. The key is HKDF of X25519(one-time key, public key).
 * The nonce counts chunks, and the header and the word are authenticated, so a
 * changed, moved, missing or cut-off chunk does not open.
 */
export class BackupError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BackupError";
  }
}

const MAGIC = Buffer.from("WFBK1\n");
export const CHUNK = 64 * 1024;
const LAST = 0x80000000;
const TAG = 16;

export type BackupKeys = { publicKey: string; privateKey: string };
const spki = (k: KeyObject) => k.export({ type: "spki", format: "der" }).toString("base64");
const pub = (b64: string) => createPublicKey({ key: Buffer.from(b64, "base64"), type: "spki", format: "der" });
export const fingerprint = (publicKey: string) => createHash("sha256").update(publicKey).digest("hex").slice(0, 16);

export function newBackupKeys(): BackupKeys {
  const k = generateKeyPairSync("x25519");
  return { publicKey: spki(k.publicKey), privateKey: k.privateKey.export({ type: "pkcs8", format: "der" }).toString("base64") };
}

const chunkKey = (shared: Buffer, salt: Buffer) => Buffer.from(hkdfSync("sha256", shared, salt, "wf-backup-v1", 32));
const nonceOf = (n: number) => {
  const out = Buffer.alloc(12);
  out.writeBigUInt64BE(BigInt(n), 4);
  return out;
};
const word = (length: number, last: boolean) => {
  const out = Buffer.alloc(4);
  out.writeUInt32BE((length | (last ? LAST : 0)) >>> 0);
  return out;
};

/** Plain bytes in, the backup file out. */
export async function* encrypt(publicKey: string, plain: AsyncIterable<Buffer> | Iterable<Buffer>): AsyncGenerator<Buffer> {
  const eph = generateKeyPairSync("x25519");
  const salt = randomBytes(16);
  const header = Buffer.from(JSON.stringify({ to: fingerprint(publicKey), eph: spki(eph.publicKey), salt: salt.toString("base64") }));
  const len = Buffer.alloc(2);
  len.writeUInt16BE(header.length);
  const prefix = Buffer.concat([MAGIC, len, header]);
  const bound = createHash("sha256").update(prefix).digest();
  const key = chunkKey(diffieHellman({ privateKey: eph.privateKey, publicKey: pub(publicKey) }), salt);
  yield prefix;
  let n = 0;
  const seal = (data: Buffer, last: boolean) => {
    const w = word(data.length, last);
    const c = createCipheriv("aes-256-gcm", key, nonceOf(n++), { authTagLength: TAG });
    c.setAAD(Buffer.concat([bound, w]));
    return Buffer.concat([w, c.update(data), c.final(), c.getAuthTag()]);
  };
  let held: Buffer[] = [];
  let size = 0;
  for await (const piece of plain) {
    held.push(piece);
    size += piece.length;
    if (size <= CHUNK) continue;
    let all = Buffer.concat(held);
    // One byte is always held back, so the chunk marked last is the true last one.
    while (all.length > CHUNK) {
      yield seal(all.subarray(0, CHUNK), false);
      all = all.subarray(CHUNK);
    }
    held = [all];
    size = all.length;
  }
  yield seal(Buffer.concat(held), true);
}

/** The backup file in, the plain bytes out. Throws on anything that is not exactly what was written. */
export async function* decrypt(privateKey: string, file: AsyncIterable<Buffer> | Iterable<Buffer>): AsyncGenerator<Buffer> {
  const source = (async function* () { yield* file; })();
  let buffered: Buffer = Buffer.alloc(0);
  const need = async (n: number): Promise<Buffer> => {
    const pieces = [buffered];
    let have = buffered.length;
    while (have < n) {
      const next = await source.next();
      if (next.done) throw new BackupError("the backup file is cut off: it is shorter than what was written");
      pieces.push(next.value);
      have += next.value.length;
    }
    const all = Buffer.concat(pieces);
    buffered = all.subarray(n);
    return all.subarray(0, n);
  };
  const start = await need(8);
  if (!start.subarray(0, 6).equals(MAGIC)) throw new BackupError("this is not a backup file");
  const header = await need(start.readUInt16BE(6));
  const bound = createHash("sha256").update(start).update(header).digest();
  let key: Buffer;
  try {
    const h = JSON.parse(header.toString("utf8")) as { to: string; eph: string; salt: string };
    const mine = createPrivateKey({ key: Buffer.from(privateKey, "base64"), type: "pkcs8", format: "der" });
    if (h.to !== fingerprint(spki(createPublicKey(mine)))) throw new BackupError("this backup was made for another backup key: use the keys envelope that was made with it");
    key = chunkKey(diffieHellman({ privateKey: mine, publicKey: pub(h.eph) }), Buffer.from(h.salt, "base64"));
  } catch (err) {
    if (err instanceof BackupError) throw err;
    throw new BackupError("the backup file is damaged (its start cannot be read)");
  }
  for (let n = 0; ; n++) {
    const w = await need(4);
    const value = w.readUInt32BE(0);
    const last = value >= LAST;
    const length = value % LAST;
    if (length > CHUNK) throw new BackupError("the backup file is damaged");
    const body = await need(length + TAG);
    const d = createDecipheriv("aes-256-gcm", key, nonceOf(n), { authTagLength: TAG });
    d.setAAD(Buffer.concat([bound, w]));
    d.setAuthTag(body.subarray(length));
    let out: Buffer;
    try {
      out = Buffer.concat([d.update(body.subarray(0, length)), d.final()]);
    } catch {
      throw new BackupError("the backup file is damaged: a part of it does not match what was written");
    }
    if (out.length) yield out;
    if (last) {
      if (buffered.length || !(await source.next()).done) throw new BackupError("the backup file is damaged: there is something after its end");
      return;
    }
  }
}
