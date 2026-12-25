import type { IncomingMessage } from "node:http";

/** The one pattern for an id in an address or a form. */
export const UUID_PATTERN = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

/** A request body over its limit. The connection is answered 413 and the rest is not read. */
export class TooLarge extends Error {
  constructor(limit: number) {
    super(`request body over ${limit} bytes`);
    this.name = "TooLarge";
  }
}
export class BadRequest extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BadRequest";
  }
}

export async function readBody(req: IncomingMessage, limit: number): Promise<Buffer> {
  const declared = Number(req.headers["content-length"] ?? "0");
  if (declared > limit) throw new TooLarge(limit);
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new TooLarge(limit);
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

export async function readForm(req: IncomingMessage, limit = 64 * 1024): Promise<Map<string, string[]>> {
  const type = String(req.headers["content-type"] ?? "");
  if (!type.startsWith("application/x-www-form-urlencoded")) throw new BadRequest("expected a form submission");
  const params = new URLSearchParams((await readBody(req, limit)).toString("utf8"));
  const out = new Map<string, string[]>();
  for (const [k, v] of params) out.set(k, [...(out.get(k) ?? []), v]);
  return out;
}

export type Upload = { fields: Map<string, string>; file: { fileName: string; contentType: string; data: Buffer } | null };

/**
 * multipart/form-data with text fields and at most one file. The file name
 * is kept only as text to display (escaped); it is never used as a path.
 */
export async function readMultipart(req: IncomingMessage, limit: number): Promise<Upload> {
  const type = String(req.headers["content-type"] ?? "");
  const m = /^multipart\/form-data;\s*boundary=(?:"([^"]+)"|([^\s;]+))$/i.exec(type);
  if (!m) throw new BadRequest("expected a multipart form upload");
  const boundary = Buffer.from(`--${m[1] ?? m[2]}`);
  const body = await readBody(req, limit);
  const fields = new Map<string, string>();
  let file: Upload["file"] = null;
  let pos = body.indexOf(boundary);
  if (pos < 0) throw new BadRequest("malformed upload");
  for (;;) {
    pos += boundary.length;
    if (body.subarray(pos, pos + 2).toString() === "--") break;
    if (body.subarray(pos, pos + 2).toString() !== "\r\n") throw new BadRequest("malformed upload");
    pos += 2;
    const headerEnd = body.indexOf("\r\n\r\n", pos);
    if (headerEnd < 0) throw new BadRequest("malformed upload");
    const headers = body.subarray(pos, headerEnd).toString("utf8");
    const next = body.indexOf(Buffer.concat([Buffer.from("\r\n"), boundary]), headerEnd + 4);
    if (next < 0) throw new BadRequest("malformed upload");
    const content = body.subarray(headerEnd + 4, next);
    const disp = /content-disposition:\s*form-data;\s*name="([^"]{1,64})"(?:;\s*filename="([^"]{0,255})")?/i.exec(headers);
    if (!disp) throw new BadRequest("malformed upload part");
    const ctype = /content-type:\s*([^\r\n]+)/i.exec(headers)?.[1]?.trim() ?? "application/octet-stream";
    if (disp[2] !== undefined) {
      if (file) throw new BadRequest("upload one file at a time");
      file = { fileName: disp[2], contentType: ctype.toLowerCase(), data: Buffer.from(content) };
    } else {
      fields.set(disp[1]!, content.toString("utf8"));
    }
    pos = next + 2;
  }
  return { fields, file };
}

export function first(form: Map<string, string[]>, key: string): string | undefined {
  return form.get(key)?.[0];
}

export type UploadedFile = { fileName: string; /** null: over the size one file may have; it was read past, not kept. */ data: Buffer | null };

/**
 * multipart/form-data with many files, one in memory at a time: each is handed
 * to `onFile` as it arrives, with the text fields that came before it. The
 * request is left open on an error, so an answer can still be sent.
 */
export async function readUploads(
  req: IncomingMessage,
  limits: { perFile: number; total: number; parts: number },
  onFile: (file: UploadedFile, fields: Map<string, string>) => Promise<void>,
): Promise<Map<string, string>> {
  const type = String(req.headers["content-type"] ?? "");
  const m = /^multipart\/form-data;\s*boundary=(?:"([^"]{1,200})"|([^\s;]{1,200}))$/i.exec(type);
  if (!m) throw new BadRequest("expected a multipart form upload");
  if (Number(req.headers["content-length"] ?? "0") > limits.total) throw new TooLarge(limits.total);
  const chunks = req[Symbol.asyncIterator]();
  const boundary = Buffer.from(`\r\n--${m[1] ?? m[2]}`);
  let buf: Buffer = Buffer.from("\r\n"); // so that the first boundary is found like every other
  let total = 0;
  const more = async () => {
    const next = await chunks.next();
    if (next.done) throw new BadRequest("malformed upload");
    total += (next.value as Buffer).length;
    if (total > limits.total) throw new TooLarge(limits.total);
    buf = Buffer.concat([buf, next.value as Buffer]);
  };
  /** Everything up to the marker; null when that is more than `max` bytes. */
  const until = async (marker: Buffer, max: number): Promise<Buffer | null> => {
    let kept: Buffer[] | null = [];
    let size = 0;
    const keep = (piece: Buffer) => {
      size += piece.length;
      if (size > max) kept = null;
      else kept?.push(piece);
    };
    for (let at = buf.indexOf(marker); ; at = buf.indexOf(marker)) {
      if (at >= 0) {
        keep(buf.subarray(0, at));
        buf = buf.subarray(at + marker.length);
        return kept && Buffer.concat(kept);
      }
      const safe = buf.length - marker.length + 1;
      if (safe > 0) {
        keep(buf.subarray(0, safe));
        buf = Buffer.from(buf.subarray(safe));
      }
      await more();
    }
  };
  const fields = new Map<string, string>();
  await until(boundary, 1024);
  for (let parts = 0; ; parts++) {
    while (buf.length < 2) await more();
    const after = buf.subarray(0, 2).toString();
    if (after === "--") break;
    if (after !== "\r\n" || parts >= limits.parts) throw new BadRequest("malformed upload");
    buf = buf.subarray(2);
    const headers = (await until(Buffer.from("\r\n\r\n"), 8 * 1024))?.toString("utf8");
    const disp = /content-disposition:\s*form-data;\s*name="([^"]{1,64})"(?:;\s*filename="([^"]{0,1024})")?/i.exec(headers ?? "");
    if (!disp) throw new BadRequest("malformed upload part");
    if (disp[2] !== undefined) await onFile({ fileName: disp[2], data: await until(boundary, limits.perFile) }, fields);
    else {
      const value = await until(boundary, 64 * 1024);
      if (!value) throw new BadRequest("malformed upload part");
      fields.set(disp[1]!, value.toString("utf8"));
    }
  }
  for (let next = await chunks.next(); !next.done; next = await chunks.next()) {
    total += (next.value as Buffer).length;
    if (total > limits.total) throw new TooLarge(limits.total);
  }
  return fields;
}
