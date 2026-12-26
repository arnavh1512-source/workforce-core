import { once } from "node:events";
import type { Writable } from "node:stream";
import { crc32, deflateRawSync } from "node:zlib";

/**
 * A zip that is written while it is made, one file at a time, so that a company's whole data never
 * stands in memory (ADR-0099). No zip64: what would not fit is refused before it begins (`fits`).
 */
export const MOST_BYTES = 3_900_000_000, MOST_FILES = 60_000;
export const fits = (files: number, bytes: number): boolean => files <= MOST_FILES && bytes <= MOST_BYTES;

/** Already packed inside; packing again only costs time. */
const PACKED = /\.(xlsx|docx|pdf|png|jpe?g)$/i;

/** DOS time, of India: seconds in twos, years from 1980. */
function dos(at: Date): { time: number; date: number } {
  const d = new Date(at.getTime() + 5.5 * 3_600_000), year = Math.min(2107, Math.max(1980, d.getUTCFullYear()));
  return { time: (d.getUTCHours() << 11) | (d.getUTCMinutes() << 5) | (d.getUTCSeconds() >> 1), date: ((year - 1980) << 9) | ((d.getUTCMonth() + 1) << 5) | d.getUTCDate() };
}

export class ZipStream {
  private readonly to: Writable;
  private readonly directory: Buffer[] = [];
  private offset = 0;
  private count = 0;
  constructor(to: Writable) { this.to = to; }

  private async write(b: Buffer): Promise<void> {
    if (this.to.destroyed) throw new Error("the one who asked for it is gone");
    this.offset += b.length;
    if (this.offset > 0xffff_ffff) throw new Error("the copy is too large for one zip file");
    if (!this.to.write(b)) await Promise.race([once(this.to, "drain"), once(this.to, "close")]);
  }

  async add(name: string, raw: Buffer, at: Date): Promise<void> {
    if (++this.count > 0xffff) throw new Error("too many files for one zip file");
    const store = PACKED.test(name), data = store ? raw : deflateRawSync(raw), file = Buffer.from(name, "utf8"), when = dos(at);
    const head = Buffer.alloc(30);
    head.writeUInt32LE(0x04034b50, 0);
    head.writeUInt16LE(20, 4);
    head.writeUInt16LE(0x0800, 6); // names are UTF-8
    head.writeUInt16LE(store ? 0 : 8, 8);
    head.writeUInt16LE(when.time, 10);
    head.writeUInt16LE(when.date, 12);
    head.writeUInt32LE(crc32(raw), 14);
    head.writeUInt32LE(data.length, 18);
    head.writeUInt32LE(raw.length, 22);
    head.writeUInt16LE(file.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    head.copy(entry, 6, 4, 30);
    entry.writeUInt32LE(this.offset, 42);
    this.directory.push(entry, file);
    await this.write(Buffer.concat([head, file]));
    if (data.length) await this.write(data);
  }

  async end(): Promise<void> {
    const start = this.offset, central = Buffer.concat(this.directory), end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.count, 8);
    end.writeUInt16LE(this.count, 10);
    end.writeUInt32LE(central.length, 12);
    end.writeUInt32LE(start, 16);
    await this.write(Buffer.concat([central, end]));
    this.to.end();
  }
}
