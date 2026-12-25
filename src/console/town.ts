import { momentAt } from "../workspace/look/seasons.ts";
import { gzipSync } from "node:zlib";
import type { Pool } from "pg";
import { csrfField, html, type Safe } from "./html.ts";
import type { DomainPages, DomainRoute, PageContext } from "./pages.ts";
import { loadScene, SCENE_CSP, type SceneFolder } from "./scene.ts";
import { stopBanner } from "./stop-pages.ts";
import { ownerTownFeed, type TownSources } from "./town-feed.ts";

/**
 * The owner's town in the console (ADR-0084): its page, the one feed it reads and its files. It only reads:
 * everything is changed on the console's own pages. Its page alone may run scripts (console/scene.ts), and
 * the folders of its files are named by the app that starts the console.
 */
export type TownOptions = TownSources & { files: readonly SceneFolder[] };

/** `notices`: the stop banner as every page shows it; the town redraws it at each reading. */
function page(csrf: string, notices: Safe | null): string {
  const day = momentAt(new Date());
  return html`<!DOCTYPE html><html lang="en" data-town="owner" data-season="${day.season}"${day.festival ? html` data-festival="${day.festival}"` : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="noindex"><title>Your town · Workforce console</title><noscript><meta http-equiv="refresh" content="0; url=/simple?why=noscript"></noscript><link rel="stylesheet" href="/town/town/town.css"><link rel="stylesheet" href="/town/town/live.css"><link rel="stylesheet" href="/town/owner-town/owner.css"><link rel="stylesheet" href="/town/owner-town/live.css"></head>
<body><main id="stage" aria-label="Your town"><canvas id="view" tabindex="0" aria-label="Map of your town. Arrow keys move, plus and minus zoom, Q and E turn. The buttons below open the houses and your companies; the simple page has the same."></canvas><div id="over" aria-hidden="true"></div></main>
<header class="site card"><h1>Your town</h1><nav aria-label="Console"><a class="btn go add-co" href="/companies#add">Add company</a><a class="btn" href="/simple">Simple page</a><form method="post" action="/logout">${csrfField(csrf)}<button class="btn">Sign out</button></form></nav></header>
<div id="notices">${notices}</div>
<div id="ui"></div>
<div id="hello"><div class="hello-card"><p class="hello-title">Your town</p><p id="hello-text">Waking the town up.</p><div class="hello-bar" id="hello-bar"><i></i></div></div></div>
<noscript><p class="nojs">The town needs scripts. <a href="/simple?why=noscript">Open the simple page</a>.</p></noscript>
<script type="module" src="/town/owner-town/js/boot.js"></script></body></html>`.value;
}

export function townPages(pool: Pool, o: TownOptions): DomainPages {
  const scene = loadScene("/town", o.files);
  const get = (path: string, handler: (c: PageContext) => Promise<void>): DomainRoute => ({ method: "GET", path: new RegExp(`^${path.replaceAll("/", "\\/").replaceAll(".", "\\.")}$`), handler });
  const send = (c: PageContext, status: number, type: string, body: string | Buffer, headers: Record<string, string> = {}) =>
    c.respond!(status, { "Content-Type": type, ...headers }, body);
  return {
    domain: "town",
    // no line in the menu: every page has the "The town / Simple page" switch
    nav: [],
    routes: [
      get("/town", async (c) => send(c, 200, "text/html; charset=utf-8", page(c.csrf, await stopBanner(pool)), { "Content-Security-Policy": SCENE_CSP })),
      // A GET of this site only. The console's session is asked for as on every page, and this one does not extend it.
      get("/town/feed", async (c) => {
        const from = c.headers?.["sec-fetch-site"];
        const json = (status: number, body: unknown) => send(c, status, "application/json; charset=utf-8", JSON.stringify(body));
        if (from !== undefined && from !== "same-origin" && from !== "none") return json(403, { refused: true });
        // asked every few seconds: packed, it is a tenth of the size
        if (!/\bgzip\b/.test(String(c.headers?.["accept-encoding"] ?? ""))) return json(200, await ownerTownFeed(pool, o));
        send(c, 200, "application/json; charset=utf-8", gzipSync(JSON.stringify(await ownerTownFeed(pool, o))), { "Content-Encoding": "gzip", Vary: "Accept-Encoding" });
      }),
      // The files, each by its own address. Signed in only, so kept by this browser and no other.
      ...scene.paths.map((path) => get(path, async (c) => {
        const r = scene.reply(path, c.headers ?? {})!;
        c.respond!(r.status, { "Content-Type": r.type, ...r.headers, "Cache-Control": r.headers["Cache-Control"]!.replace("public", "private") }, r.body);
      })),
    ],
  };
}
