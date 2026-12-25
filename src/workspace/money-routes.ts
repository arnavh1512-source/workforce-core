import type { ServerResponse } from "node:http";
import { BadRequest, first } from "../console/body.ts";
import { html, type Safe } from "../console/html.ts";
import { ownerName } from "../console/owner-name.ts";
import { xlsx } from "./export/xlsx.ts";
import { attachment } from "./file-routes.ts";
import { moneyDocument, moneyPage } from "./money-pages.ts";
import { hundredths } from "./money-words.ts";
import type { Me, WorkspaceStore } from "./store.ts";

/** The AI money routes (ADR-0059). Sign-in, origin and the form token are checked before these run; the database decides who sees what. */
export type MoneyCtx = { res: ServerResponse; url: URL; me: Me; session: string; form: Map<string, string[]> };
export type MoneySite = {
  store: WorkspaceStore;
  realAi: boolean;
  on(method: "GET" | "POST", path: RegExp, handler: (c: MoneyCtx) => Promise<void>): void;
  show(c: MoneyCtx, title: string, body: Safe, status?: number): Promise<void>;
  redirect(res: ServerResponse, to: string): void;
  bytes(res: ServerResponse, headers: Record<string, string>, data: Buffer): void;
};

const refused = (code: string): [number, string] | undefined =>
  ({
    WF285: [400, "Check the amount and the date: nothing was saved."],
    WF286: [409, "There is nothing to undo."],
    WF287: [409, `That is above the limit ${ownerName()} allows your company. Nothing was saved. Ask ${ownerName()} to raise it.`],
  } as Record<string, [number, string]>)[code];

export function moneyRoutes(site: MoneySite): void {
  const { store } = site;
  const month = (c: MoneyCtx) => {
    const m = c.url.searchParams.get("month");
    return m && /^20\d\d-(0[1-9]|1[0-2])$/.test(m) ? m : null;
  };
  const page = async (c: MoneyCtx, notice?: Safe, status?: number) => {
    const m = await store.money(c.session, month(c));
    const keySet = c.me.isAdmin ? (await store.aiKey(c.session)).set : false;
    await site.show(c, "AI money", moneyPage(c.me, m, site.realAi, keySet, notice), status);
  };
  const on = (method: "GET" | "POST", path: string, handler: (c: MoneyCtx) => Promise<void>) =>
    site.on(method, new RegExp(`^${path}$`), async (c) => {
      try {
        await handler(c);
      } catch (err) {
        const why = refused((err as { code?: string }).code ?? "");
        if (!why) throw err;
        await page(c, html`<p class="warn">${why[1]}</p>`, why[0]);
      }
    });
  const admin = (c: MoneyCtx) => {
    // The database refuses anyone else too; this is so that they are told so whatever they sent.
    if (!c.me.isAdmin) throw Object.assign(new Error("admins only"), { code: "WF152" });
  };

  on("GET", "/ai-money", (c) => page(c));
  on("GET", "/ai-money/excel", async (c) => {
    const m = await store.money(c.session, month(c));
    site.bytes(c.res, {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": attachment(`AI money ${m.month}.xlsx`), "Content-Security-Policy": "default-src 'none'; sandbox",
    }, xlsx(moneyDocument(m, c.me.companyName)));
  });
  on("POST", "/ai-money/set", async (c) => {
    admin(c);
    const what = first(c.form, "what") ?? "";
    const n = hundredths(first(c.form, "amount") ?? "");
    if (n === null) throw Object.assign(new Error("not an amount"), { code: "WF285" });
    const day = first(c.form, "day");
    if (day && !(/^\d{4}-\d{2}-\d{2}$/.test(day) && !Number.isNaN(Date.parse(day)) && new Date(day).toISOString().startsWith(day))) throw new BadRequest("choose a day");
    // Rupees are kept as paise; dollars as millionths.
    await store.moneySet(c.session, what, what === "rate" ? n : n * 10_000, what === "credit_loaded" || what === "rate" ? (day ?? null) : null);
    site.redirect(c.res, "/ai-money");
  });
  on("POST", "/ai-money/undo", async (c) => {
    admin(c);
    await store.moneyUndo(c.session, first(c.form, "what") ?? "");
    site.redirect(c.res, "/ai-money");
  });
}
