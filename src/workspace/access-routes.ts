/**
 * /ask-for-access (decision 52). A token and the same origin, as the sign-in form; limits per address here and
 * per day in the database. Every request that is taken gets the same answer, also a robot's that is dropped.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Safe } from "../console/html.ts";
import { askForm, busyPage, readAsk, thanksPage } from "./access-pages.ts";
import { AttemptLimiter } from "./limits.ts";
import type { WorkspaceStore } from "./store.ts";

type Ctx = { req: IncomingMessage; res: ServerResponse; url: URL; params: string[] };
export type AccessSite = {
  store: Pick<WorkspaceStore, "accessAsk">;
  contact: string;
  open: (method: string, path: RegExp, handler: (c: Ctx) => Promise<void>) => void;
  /** A page with a form token, as the sign-in page. */
  formPage: (res: ServerResponse, status: number, title: string, body: (token: string) => Safe) => void;
  /** The form, or null when its token or origin is wrong (already answered). */
  openForm: (c: Ctx) => Promise<Map<string, string[]> | null>;
  page: (res: ServerResponse, status: number, title: string, body: Safe, headers?: Record<string, string>) => void;
  redirect: (res: ServerResponse, to: string, headers?: Record<string, string>) => void;
  cookie: (name: string, value: string, maxAge: number | null) => string;
  address: (req: IncomingMessage) => string;
};

/** From one address: 3 in 15 minutes and 5 in a day. */
const SHORT = 3;
const DAILY = 5;
const TITLE = "Ask for access";

export function accessRoutes(site: AccessSite): void {
  const short = new AttemptLimiter();
  const daily = new AttemptLimiter({ windowMs: 24 * 3_600_000 });
  const busy = (res: ServerResponse) => site.page(res, 429, TITLE, busyPage(site.contact), { "Retry-After": "86400" });
  const thanks = (res: ServerResponse) => site.redirect(res, "/ask-for-access?sent=1", { "Set-Cookie": site.cookie("wfw_form", "", 0) });

  site.open("GET", /^\/ask-for-access$/, async (c) => {
    if (c.url.searchParams.has("sent")) return site.page(c.res, 200, "Request received", thanksPage());
    site.formPage(c.res, 200, TITLE, (t) => askForm(t));
  });

  site.open("POST", /^\/ask-for-access$/, async (c) => {
    const f = await site.openForm(c);
    if (!f) return;
    const asked = readAsk(f);
    if (!asked.ok) return site.formPage(c.res, 400, TITLE, (t) => askForm(t, asked.value, asked.problem));
    const key = `access ${site.address(c.req)}`;
    if (!short.take([[key, SHORT]]) || !daily.take([[key, DAILY]])) return busy(c.res);
    if (f.get("website")?.[0]) return thanks(c.res); // only a program fills the field nobody sees
    try {
      await site.store.accessAsk(asked.value);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "WF340") return busy(c.res);
      if (code === "WF153") return site.formPage(c.res, 400, TITLE, (t) => askForm(t, asked.value, "Check what you entered."));
      throw err;
    }
    thanks(c.res);
  });
}
