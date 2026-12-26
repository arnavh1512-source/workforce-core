import type { ServerResponse } from "node:http";
import type { Pool } from "pg";
import { first } from "../console/body.ts";
import { callFn } from "../console/db.ts";
import type { Safe } from "../console/html.ts";
import { newsPage, type NewsList, type NewsPrefs } from "./news-pages.ts";
import { tokenHash, type Me } from "./store.ts";

/** What's new (ADR-0075). Sign-in, origin and the form token are checked before these run. */
export type NewsCtx = { res: ServerResponse; url: URL; params: string[]; me: Me; session: string; form: Map<string, string[]> };
export type NewsSite = {
  on(method: "GET" | "POST", path: RegExp, handler: (c: NewsCtx) => Promise<void>): void;
  /** `refresh`: the page asks to be read again after a minute. */
  show(c: NewsCtx, title: string, body: Safe, status?: number, refresh?: string): Promise<void>;
  redirect(res: ServerResponse, to: string): void;
};

export const newsStore = (pool: Pool) => {
  const call = <T>(fn: string, session: string, ...args: unknown[]) => callFn<T>(pool, fn, [tokenHash(session), ...args]);
  return {
    // What led to the Agent Maker's pages, which are gone (ADR-0088), is not listed.
    list: async (session: string): Promise<NewsList> => {
      const all = await call<NewsList>("ws_news", session);
      const still = (n: NewsList["new"][number]) => n.kind !== "agent_news";
      return { new: all.new.filter(still), read: all.read.filter(still) };
    },
    read: (session: string, id: number) => call<void>("ws_news_read", session, id),
    readAll: (session: string) => call<number>("ws_news_read_all", session),
    prefs: (session: string) => call<NewsPrefs>("ws_news_prefs", session),
    prefsSet: (session: string, p: NewsPrefs) => call<void>("ws_news_prefs_set", session, p.files, p.parcels, p.work),
  };
};

/**
 * Reading the page again counts as using the site, so it stops after this many times: a
 * screen left alone is still signed out, half an hour after the last one.
 */
export const REFRESHES = 15;
export const REFRESH_SECONDS = 60;

export function newsRoutes(site: NewsSite, pool: Pool): void {
  const store = newsStore(pool);
  const on = (method: "GET" | "POST", path: string, handler: (c: NewsCtx) => Promise<void>) => site.on(method, new RegExp(`^${path}$`), handler);

  on("GET", "/news", async (c) => {
    const n = c.url.searchParams.get("r") ?? "0";
    const times = /^\d{1,3}$/.test(n) ? Number(n) : REFRESHES;
    await site.show(c, "What's new", newsPage(c.me, await store.list(c.session)), 200, times < REFRESHES ? `/news?r=${times + 1}` : undefined);
  });
  on("POST", "/notices/(\\d{1,15})/dismiss", async (c) => {
    await store.read(c.session, Number(c.params[0]));
    site.redirect(c.res, first(c.form, "from") === "news" ? "/news" : "/");
  });
  on("POST", "/news/read-all", async (c) => {
    await store.readAll(c.session);
    site.redirect(c.res, "/news");
  });
  on("POST", "/news/choices", async (c) => {
    const yes = (name: string) => first(c.form, name) === "yes";
    await store.prefsSet(c.session, { files: yes("files"), parcels: yes("parcels"), work: yes("work") });
    site.redirect(c.res, "/account?saved=1");
  });
}
