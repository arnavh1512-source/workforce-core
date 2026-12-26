import { inflateRawSync } from "node:zlib";

/**
 * A small, capped zip reader for uploaded office files (ADR-0036; xlsx is a
 * zip). Read-only, no paths written, no network. Refuses anything that looks
 * like a zip bomb: too many entries, too large when unpacked, or a
 * compression ratio no ordinary spreadsheet has. Only "stored" and
 * "deflate" entries are read.
 */
export const ZIP_LIMITS = { maxEntries: 500, maxTotalBytes: 25 * 1024 * 1024, maxEntryBytes: 20 * 1024 * 1024, maxRatio: 200 };

export class ZipError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZipError";
  }
}

export type ZipEntry = { name: string; method: number; compressedSize: number; size: number; offset: number };

/** `limits`: the caps for uploads unless the file is one this program just wrote (ADR-0092). */
export function zipEntries(buf: Buffer, limits: typeof ZIP_LIMITS = ZIP_LIMITS): ZipEntry[] {
  // End of central directory: the last 22+ bytes, signature 0x06054b50.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new ZipError("not a zip file");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count > limits.maxEntries) throw new ZipError(`too many entries (${count})`);
  const out: ZipEntry[] = [];
  let total = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new ZipError("broken central directory");
    const method = buf.readUInt16LE(p + 10);
    const compressedSize = buf.readUInt32LE(p + 20);
    const size = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const offset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString("utf8");
    if (size > limits.maxEntryBytes) throw new ZipError(`entry ${name} is too large`);
    if (compressedSize > 0 && size / compressedSize > limits.maxRatio) throw new ZipError(`entry ${name} unpacks too much (zip bomb?)`);
    total += size;
    if (total > limits.maxTotalBytes) throw new ZipError("the file unpacks too large");
    out.push({ name, method, compressedSize, size, offset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return out;
}

/** The bytes of one entry, or null if it is not there. */
export function zipRead(buf: Buffer, name: string, entries = zipEntries(buf), limits: typeof ZIP_LIMITS = ZIP_LIMITS): Buffer | null {
  const e = entries.find((x) => x.name === name);
  if (!e) return null;
  if (e.offset + 30 > buf.length || buf.readUInt32LE(e.offset) !== 0x04034b50) throw new ZipError(`broken entry ${name}`);
  const start = e.offset + 30 + buf.readUInt16LE(e.offset + 26) + buf.readUInt16LE(e.offset + 28);
  const data = buf.subarray(start, start + e.compressedSize);
  if (e.method === 0) return Buffer.from(data);
  if (e.method !== 8) throw new ZipError(`entry ${name} uses an unsupported compression`);
  const out = inflateRawSync(data, { maxOutputLength: Math.min(limits.maxEntryBytes, Math.max(1, e.size) + 1024) });
  if (out.length !== e.size) throw new ZipError(`entry ${name} has the wrong size`);
  return out;
}
