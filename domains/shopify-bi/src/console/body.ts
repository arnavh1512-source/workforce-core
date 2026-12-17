import type { IncomingMessage } from "node:http";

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
