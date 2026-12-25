/**
 * The public front (decisions 50, 52): its addresses, its stylesheet, and what "/" is for
 * someone who is not signed in. It reads no database and no cookie.
 */
import { readFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import { FRONT, frontDocument, hopDocument, type FrontSettings } from "./front-pages.ts";
import { momentAt } from "./look/seasons.ts";

export type FrontSend = { html(body: string): void };
const CSS = readFileSync(new URL("./look/front.css", import.meta.url), "utf8");
export const frontStyle = { path: /^\/static\/front\.css$/, type: "text/css; charset=utf-8", body: CSS };

/** Every public page but "/", which the site decides by whether someone is signed in. */
export function frontRoutes(on: (path: RegExp, page: () => string) => void, settings: FrontSettings, now: () => Date): void {
  for (const page of FRONT.filter((p) => p.path !== "/")) on(new RegExp(`^${page.path}$`), () => frontDocument(page, settings, momentAt(now())));
}

/** "/" without a sign-in cookie: the public home, after one step of our own if the visitor came from elsewhere. */
export function frontHome(req: IncomingMessage, url: URL, settings: FrontSettings, now: Date): string {
  if (req.headers["sec-fetch-site"] === "cross-site" && !url.searchParams.has("hop")) return hopDocument(settings);
  return frontDocument(FRONT[0]!, settings, momentAt(now));
}
