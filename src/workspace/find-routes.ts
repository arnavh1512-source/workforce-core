import { createHash } from "node:crypto";
import type { ServerResponse } from "node:http";
import type { Pool } from "pg";
import { BadRequest, first } from "../console/body.ts";
import { callFn } from "../console/db.ts";
import { html, type Safe } from "../console/html.ts";
import { indiaDay } from "../core/india.ts";
import type { Result } from "../find-money/figures.ts";
import { uploadForm } from "./agent-pages.ts";
import { casePage, findPage, type FindHome, type FindPage, type OneCase } from "./find-pages.ts";
import { UUID, uuidOr } from "./file-routes.ts";
import type { WorkspaceFiles } from "./files.ts";
import { findInThread } from "./read-file.ts";
import { tokenHash, type Me } from "./store.ts";

/**
 * "Find my money" (ADR-0095). The figures are made when an admin opens the page and
 * something is new: a list was added, taken away or left out, or a new week has begun.
 * Sign-in, origin and the form token are checked before these run; the database says who may.
 */
export type FindCtx = { res: ServerResponse; url: URL; params: string[]; me: Me; session: string; form: Map<string, string[]> };
export type FindSite = {
  files: WorkspaceFiles | null;
  on(method: "GET" | "POST", path: RegExp, handler: (c: FindCtx) => Promise<void>): void;
  show(c: FindCtx, title: string, body: Safe, status?: number): Promise<void>;
  redirect(res: ServerResponse, to: string): void;
};
type Listed = { mark: string | null; week: string | null; files: Array<{ id: string; name: string; kind: "csv" | "xlsx"; department: string; size: number; addedAt: string; skipped: boolean }> };

/** Change it when a rule changes: then every company's figures of the week are made again. */
const RULES_VERSION = 1;
/** Together, newest first. More would not fit the thread that reads them. */
const MOST_BYTES = 40 * 1024 * 1024;

export const findStore = (pool: Pool) => {
  const call = <T>(fn: string, session: string, ...args: unknown[]) => callFn<T>(pool, fn, [tokenHash(session), ...args]);
  return {
    sources: (s: string) => call<Listed>("ws_find_sources", s),
    skip: (s: string, file: string, skip: boolean) => call<void>("ws_find_skip", s, file, skip),
    save: (s: string, mark: string, r: Result) => call<void>("ws_find_save", s, mark, JSON.stringify(r.figures), JSON.stringify(r.sources), JSON.stringify(r.asOf), JSON.stringify(r.cases)),
    page: (s: string) => call<FindPage>("ws_find_page", s),
    one: (s: string, id: string) => call<OneCase>("ws_find_case", s, id),
    give: (s: string, id: string, user: string | null, due: string | null) => call<void>("ws_find_give", s, id, user, due),
    say: (s: string, id: string, outcome: string, on: string | null, note: string) => call<void>("ws_find_say", s, id, outcome, on, note),
    undo: (s: string, log: number) => call<string>("ws_find_undo", s, log),
    home: (s: string) => call<FindHome>("ws_find_home", s),
  };
};

const REFUSED: Record<string, [status: number, text: string]> = {
  WF153: [400, "Check what you entered: choose what came of it, and for a promise a day that has not passed. Nothing was changed."],
  WF157: [409, "Cannot undo: something was said after it. Nothing was changed."],
  WF158: [409, "Nothing was done: it is like that already."],
};
/** The Monday of a day. */
export const mondayOf = (day: string): string => { const d = new Date(`${day}T00:00:00Z`); d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); return d.toISOString().slice(0, 10); };
const aDay = (s: string | undefined): string | null => {
  if (!s) return null;
  if (!/^\d{4}-\d\d-\d\d$/.test(s) || Number.isNaN(Date.parse(s)) || !new Date(s).toISOString().startsWith(s)) throw Object.assign(new Error("not a day"), { code: "WF153" });
  return s;
};

export function findRoutes(site: FindSite, pool: Pool): void {
  const store = findStore(pool);

  /** Makes this week's figures if anything is new. Returns what to say when they could not be made. */
  const refresh = async (c: FindCtx): Promise<{ skipped: Array<{ id: string; name: string }>; notice?: Safe }> => {
    const listed = await store.sources(c.session);
    const skipped = listed.files.filter((f) => f.skipped).map(({ id, name }) => ({ id, name }));
    let bytes = 0;
    const use = listed.files.filter((f) => !f.skipped && (bytes += f.size) <= MOST_BYTES);
    const mark = createHash("sha256").update(JSON.stringify([RULES_VERSION, use.map((f) => [f.id, f.name, f.department])])).digest("hex");
    if (!site.files || (listed.mark === null && !use.length) || (listed.mark === mark && listed.week === mondayOf(indiaDay()))) return { skipped };
    const lists = [];
    for (const f of use) lists.push({ id: f.id, name: f.name, kind: f.kind, department: f.department, day: indiaDay(f.addedAt), data: new Uint8Array((await site.files.openForFigures(c.session, f.id)).data) });
    const made = await findInThread<Result>({ lists });
    if (!made) return { skipped, notice: html`<p class="warn">Your lists are too large to be worked out at once, so what stands here is not new. Leave out files that are not needed, or split them by year.</p>` };
    await store.save(c.session, mark, made);
    return { skipped };
  };
  const page = async (c: FindCtx, notice?: Safe, status?: number) => {
    const r = c.me.isAdmin ? await refresh(c) : { skipped: [] };
    const to = c.me.departments.find((d) => d.slug === "finance") ?? c.me.departments[0];
    const upload = to && c.me.isAdmin && site.files ? html`${uploadForm(c.me, `/d/${to.slug}/files?find=1`, "Add these lists")}<p class="quiet-line">They are kept with ${to.name}. A list that is in another department already is found there.</p>` : html``;
    await site.show(c, "Find my money", findPage(c.me, await store.page(c.session), upload, r.skipped, html`${notice ?? ""}${"notice" in r ? r.notice : ""}`), status);
  };
  const one = async (c: FindCtx, id: string, notice?: Safe, status?: number) => {
    const o = await store.one(c.session, id);
    await site.show(c, o.case.title, casePage(c.me, o, notice), status);
  };
  const on = (method: "GET" | "POST", path: string, handler: (c: FindCtx) => Promise<void>, back?: (c: FindCtx, notice: Safe, status: number) => Promise<void>) =>
    site.on(method, new RegExp(`^${path}$`), async (c) => {
      try {
        await handler(c);
      } catch (err) {
        const known = REFUSED[(err as { code?: string }).code ?? ""];
        if (!known || !back) throw err;
        await back(c, html`<p class="warn">${known[1]}</p>`, known[0]);
      }
    });
  const CASE = `/find-money/(${UUID})`;
  const backToCase = (c: FindCtx, notice: Safe, status: number) => one(c, c.params[0]!, notice, status);

  on("GET", "/find-money", (c) => page(c));
  on("POST", "/find-money/lists", async (c) => {
    const file = uuidOr(first(c.form, "file") ?? null);
    if (!file) throw new BadRequest("choose a file");
    await store.skip(c.session, file, first(c.form, "skip") === "yes");
    site.redirect(c.res, "/find-money#lists");
  });
  on("GET", CASE, (c) => one(c, c.params[0]!));
  on("POST", `${CASE}/give`, async (c) => {
    await store.give(c.session, c.params[0]!, uuidOr(first(c.form, "user") ?? null), aDay(first(c.form, "due")));
    site.redirect(c.res, `/find-money/${c.params[0]}`);
  }, backToCase);
  on("POST", `${CASE}/say`, async (c) => {
    await store.say(c.session, c.params[0]!, first(c.form, "outcome") ?? "", aDay(first(c.form, "on")), first(c.form, "note") ?? "");
    site.redirect(c.res, `/find-money/${c.params[0]}`);
  }, backToCase);
  on("POST", `/find-money/said/(\\d{1,15})/undo`, async (c) => {
    site.redirect(c.res, `/find-money/${await store.undo(c.session, Number(c.params[0]))}`);
  }, (c, notice, status) => page(c, notice, status));
}
