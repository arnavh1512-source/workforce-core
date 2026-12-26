import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import { BadRequest, first } from "../console/body.ts";
import { html } from "../console/html.ts";
import { loadScene, SCENE_CSP, type SceneFolder } from "../console/scene.ts";
import { lookStore } from "./look-routes.ts";
import { momentAt } from "./look/seasons.ts";
import { newsStore } from "./news-routes.ts";
import { repeatStore } from "./repeat-store.ts";
import { planOf } from "./repeat-words.ts";
import { securityNotices } from "./news-pages.ts";
import { stopBanner } from "./pages.ts";
import type { Me, WorkspaceStore } from "./store.ts";
import { townFeed } from "./town-feed.ts";
import { townPage, type StartAt } from "./town-pages.ts";

/**
 * The town on the company site (ADR-0083): its page and the one feed it reads. Its files are served by the
 * scene module (console/scene.ts), from the folders the app that starts the site names.
 */
export type TownFiles = readonly SceneFolder[];

type Open = { req: IncomingMessage; res: ServerResponse; url: URL };
export type TownCtx = Open & { me: Me; session: string; form: Map<string, string[]> };
export type TownSite = {
  pool: Pool;
  store: WorkspaceStore;
  open(method: "GET", path: RegExp, handler: (c: Open) => Promise<void>): void;
  on(method: "GET" | "POST", path: RegExp, handler: (c: TownCtx) => Promise<void>): void;
  /** With the site's security headers; what is given here replaces them. */
  send(res: ServerResponse, status: number, type: string, body: string | Buffer, headers?: Record<string, string>): void;
  redirect(res: ServerResponse, to: string, headers?: Record<string, string>): void;
  cookies(req: IncomingMessage): Map<string, string>;
  cookie(name: string, value: string, maxAge: number | null): string;
  /** The clock the seasons go by. */
  now(): Date;
};

/**
 * Where this person starts, in this browser: at the simple desk, unless they chose the town (ADR-0098). Another
 * person's choice on a shared computer is not theirs.
 */
export const startOf = (cookies: Map<string, string>, userId: string): StartAt => (cookies.get("wfw_start") === `${userId}.town` ? "town" : "desk");

export function townRoutes(site: TownSite, files: TownFiles): void {
  const scene = loadScene("/town", files);
  for (const path of scene.paths) {
    site.open("GET", new RegExp(`^${path.replaceAll(".", "\\.")}$`), async ({ req, res }) => {
      const r = scene.reply(path, req.headers)!;
      site.send(res, r.status, r.type, r.body, r.headers);
    });
  }

  // Its own route, not a page's: a browser that is signed out is told so in JSON, not sent to a form.
  site.open("GET", /^\/town\/feed$/, async ({ req, res }) => {
    const json = (status: number, body: unknown) => site.send(res, status, "application/json; charset=utf-8", JSON.stringify(body));
    const from = req.headers["sec-fetch-site"];
    if (from !== undefined && from !== "same-origin" && from !== "none") return json(403, { refused: true });
    const session = site.cookies(req).get("wfw_session") ?? "";
    if (!session) return json(401, { signedOut: true });
    try {
      // The one card an agent brings to this person (ADR-0087): its one line, never the words of the requests.
      const repeats = repeatStore(site.pool);
      await repeats.notice(session);
      const card = await repeats.plan(session);
      json(200, { ...(await townFeed(site.pool, session)), plan: card ? { id: card.id, department: card.department, line: planOf(card).speech } : null });
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "WF150" || code === "WF243") return json(401, { signedOut: true });
      throw err;
    }
  });

  site.on("GET", /^\/town$/, async (c) => {
    const news = (await newsStore(site.pool).list(c.session)).new;
    // Just signed in: the chosen start, and a warning about the account before anything else.
    if (c.url.searchParams.has("start")) {
      if (startOf(site.cookies(c.req), c.me.userId) === "desk") return site.redirect(c.res, "/");
      if (news.some((n) => n.security)) return site.redirect(c.res, "/?why=notice");
    }
    const stop = await site.store.stopStatus(c.session).catch(() => null);
    const notices = html`${stopBanner(c.me, stop)}${securityNotices(c.me, news)}`;
    const day = momentAt(site.now());
    const look = (await lookStore(site.pool).get(c.session)).choice === "on" ? { season: day.season, festival: day.festival } : null;
    site.send(c.res, 200, "text/html; charset=utf-8", townPage(c.me, notices, (await site.store.helpStatus(c.session)).outage, look), { "Content-Security-Policy": SCENE_CSP });
  });

  site.on("POST", /^\/town\/start$/, async (c) => {
    const start = first(c.form, "start");
    if (start !== "town" && start !== "desk") throw new BadRequest("say where to start");
    site.redirect(c.res, "/account?saved=1", { "Set-Cookie": site.cookie("wfw_start", `${c.me.userId}.${start}`, 365 * 86_400) });
  });
}
