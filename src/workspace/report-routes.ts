import type { ServerResponse } from "node:http";
import type { Pool } from "pg";
import { BadRequest, first } from "../console/body.ts";
import { callFn } from "../console/db.ts";
import { html, type Safe } from "../console/html.ts";
import { UUID } from "./file-routes.ts";
import { chosenWords, reportsPage, type Reports } from "./report-pages.ts";
import { tokenHash, type Me } from "./store.ts";

/** Ambrose's regular report (ADR-0076). Sign-in, origin and the form token are checked before these run; the database says who is an admin. */
export type ReportCtx = { res: ServerResponse; url: URL; params: string[]; me: Me; session: string; form: Map<string, string[]> };
export type ReportSite = {
  on(method: "GET" | "POST", path: RegExp, handler: (c: ReportCtx) => Promise<void>): void;
  show(c: ReportCtx, title: string, body: Safe, status?: number): Promise<void>;
  redirect(res: ServerResponse, to: string): void;
};

export const reportStore = (pool: Pool) => {
  const call = <T>(fn: string, session: string, ...args: unknown[]) => callFn<T>(pool, fn, [tokenHash(session), ...args]);
  return {
    list: (session: string) => call<Reports>("ws_advisor_schedules", session),
    set: (session: string, question: string, every: string, day: number) => call<string>("ws_schedule_set_advisor", session, question, every, day),
    stop: (session: string, id: string) => call<void>("ws_schedule_end", session, id),
  };
};

const REFUSED: Record<string, [status: number, text: string]> = {
  WF151: [404, "That report is not set any more."],
  WF153: [400, "Check what you entered: something is missing or too long. Nothing was set."],
  WF254: [409, "Ten regular requests are kept with Reports already. Stop one first. Nothing was set."],
};

export function reportRoutes(site: ReportSite, pool: Pool): void {
  const store = reportStore(pool);
  const page = async (c: ReportCtx, status = 200, notice?: Safe) => site.show(c, "Regular reports", reportsPage(c.me, await store.list(c.session), notice), status);
  const on = (method: "GET" | "POST", path: string, handler: (c: ReportCtx) => Promise<void>) =>
    site.on(method, new RegExp(`^${path}$`), async (c) => {
      try {
        await handler(c);
      } catch (err) {
        const known = REFUSED[(err as { code?: string }).code ?? ""];
        if (!known) throw err;
        await page(c, known[0], html`<p class="warn">${known[1]}</p>`);
      }
    });

  on("GET", "/reports", (c) => page(c));
  on("POST", "/reports", async (c) => {
    const at = /^(day|week|month):(\d{1,2})$/.exec(first(c.form, "when") ?? "");
    if (!at) throw new BadRequest("choose how often");
    const every = at[1] as "day" | "week" | "month";
    await store.set(c.session, chosenWords(first(c.form, "question") ?? "", every), every, Number(at[2]));
    site.redirect(c.res, "/reports");
  });
  on("POST", `/reports/(${UUID})/stop`, async (c) => {
    await store.stop(c.session, c.params[0]!);
    site.redirect(c.res, "/reports");
  });
}
