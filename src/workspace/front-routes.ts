/**
 * The public site (decisions 50, 52; ADR-0086): its addresses, the old ones that moved, its files (from the
 * folders the app names, never from a path in an address), and what "/" is for someone who is not signed in.
 * It reads no database and no cookie.
 */
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { loadScene, SCENE_CSP, type SceneFolder } from "../console/scene.ts";
import { FRONT, frontDocument, hopDocument, MOVED, type FrontSettings } from "./front-pages.ts";

/** The sign-in page's doorway is styled by this one, as before. */
const CSS = readFileSync(new URL("./look/front.css", import.meta.url), "utf8");
export const frontStyle = { path: /^\/static\/front\.css$/, type: "text/css; charset=utf-8", body: CSS };

export type FrontSite = {
  open(path: RegExp, handler: (c: { req: IncomingMessage; res: ServerResponse }) => void): void;
  /** With the site's security headers; what is given here replaces them. */
  send(res: ServerResponse, status: number, type: string, body: string | Buffer, headers?: Record<string, string>): void;
};

/** A public page's policy: with the public files, scripts, pictures, fonts and requests of this site only. */
export const frontPolicy = (files: boolean): Record<string, string> => (files ? { "Content-Security-Policy": SCENE_CSP } : {});

/** Every public page but "/", which the site decides by whether someone is signed in. */
export function frontRoutes(site: FrontSite, settings: FrontSettings, files: readonly SceneFolder[] | undefined): void {
  for (const page of FRONT.filter((p) => p.path !== "/")) {
    site.open(new RegExp(`^${page.path}$`), ({ res }) => site.send(res, 200, "text/html; charset=utf-8", frontDocument(page, settings, !!files), frontPolicy(!!files)));
  }
  for (const [from, to, status] of MOVED) {
    site.open(new RegExp(`^${from}$`), ({ res }) => site.send(res, status, "text/plain; charset=utf-8", "", { Location: to }));
  }
  if (!files) return;
  const scene = loadScene("/front", files);
  for (const path of scene.paths) {
    site.open(new RegExp(`^${path.replaceAll(".", "\\.")}$`), ({ req, res }) => {
      const r = scene.reply(path, req.headers)!;
      // the same policy as the pages: a worker goes by the one sent with its own script
      site.send(res, r.status, r.type, r.body, { ...r.headers, ...frontPolicy(true) });
    });
  }
}

/** "/" without a sign-in cookie: the public home, after one step of our own if the visitor came from elsewhere. */
export function frontHome(req: IncomingMessage, url: URL, settings: FrontSettings, files: boolean): { body: string; headers: Record<string, string> } {
  if (req.headers["sec-fetch-site"] === "cross-site" && !url.searchParams.has("hop")) return { body: hopDocument(settings), headers: {} };
  return { body: frontDocument(FRONT[0]!, settings, files), headers: frontPolicy(files) };
}
