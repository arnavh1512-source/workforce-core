import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";

/**
 * A page that draws a 3D scene in the browser (ADR-0083): its own files, the typefaces and the one policy it
 * runs under. Any server here may use it: the app that starts the server names the folders and the files,
 * they are read once, and nothing is ever read from a path in an address.
 */

/** For that one page: scripts, styles, pictures, typefaces and requests of this server only, nothing inline. */
export const SCENE_CSP = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

/** Files of one folder under one address. Without `names`, every file there that has a known type, as of the start. */
export type SceneFolder = { at: string; folder: string | URL; names?: readonly string[] };

const TYPES: Record<string, string> = { ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".woff2": "font/woff2", ".webp": "image/webp" };
const THREE = "vendor/three.module.min.js";

export type SceneReply = { status: 200 | 304; type: string; body: Buffer; headers: Record<string, string> };
export type Scene = { /** every address it answers */ paths: readonly string[]; reply(path: string, request: { "if-none-match"?: string | undefined; "accept-encoding"?: string | string[] | undefined }): SceneReply | null };

/** `prefix`: where on the server the files are, e.g. "/town". */
export function loadScene(prefix: string, folders: readonly SceneFolder[]): Scene {
  const found = folders.flatMap((f) => {
    const dir = f.folder instanceof URL ? fileURLToPath(f.folder) : f.folder;
    return (f.names ?? readdirSync(dir).filter((n) => Object.hasOwn(TYPES, extname(n))).sort()).map((name) => ({ at: `${f.at}${name}`, file: join(dir, name) }));
  });
  const hasThree = found.some((f) => f.at === THREE);
  const files = new Map(found.map(({ at, file }) => {
    const ext = extname(at);
    const type = TYPES[ext];
    if (!type) throw new Error(`no content type for ${at}`);
    let plain = readFileSync(file);
    // A browser cannot find "three" by its name without an inline import map, which the policy forbids.
    if (ext === ".js" && hasThree) plain = Buffer.from(plain.toString("utf8").replace(/(\bfrom\s*|\bimport\s*\(\s*)(['"])three\2/g, `$1'${prefix}/${THREE}'`));
    const packed = ext === ".woff2" || ext === ".webp" ? null : gzipSync(plain, { level: 9 });
    const age = at.startsWith("vendor/") || ext === ".woff2" ? 86_400 : 300;
    const headers = { "Cache-Control": `public, max-age=${age}`, ETag: `"${createHash("sha256").update(plain).digest("base64url").slice(0, 24)}"`, Vary: "Accept-Encoding" };
    return [`${prefix}/${at}` as string, { type, plain, packed, headers }] as const;
  }));
  return {
    paths: [...files.keys()],
    reply(path, request) {
      const f = files.get(path);
      if (!f) return null;
      if (request["if-none-match"] === f.headers.ETag) return { status: 304, type: f.type, body: Buffer.alloc(0), headers: f.headers };
      const gz = f.packed && /\bgzip\b/.test(String(request["accept-encoding"] ?? ""));
      return { status: 200, type: f.type, body: gz ? f.packed! : f.plain, headers: { ...f.headers, ...(gz ? { "Content-Encoding": "gzip" } : {}) } };
    },
  };
}
