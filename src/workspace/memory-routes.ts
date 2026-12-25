import type { ServerResponse } from "node:http";
import type { Pool } from "pg";
import { BadRequest, first } from "../console/body.ts";
import { callFn } from "../console/db.ts";
import { html, type Safe } from "../console/html.ts";
import { SLUG, UUID } from "./file-routes.ts";
import { howToPage, type HowTo, type Kept } from "./memory-pages.ts";
import { tokenHash, type Me } from "./store.ts";

/** "How we do it" and kept answers (ADR-0077). Sign-in, origin and the form token are checked before these run; the database decides who may. */
export type MemoryCtx = { res: ServerResponse; url: URL; params: string[]; me: Me; session: string; form: Map<string, string[]> };
export type MemorySite = {
  on(method: "GET" | "POST", path: RegExp, handler: (c: MemoryCtx) => Promise<void>): void;
  show(c: MemoryCtx, title: string, body: Safe, status?: number): Promise<void>;
  redirect(res: ServerResponse, to: string): void;
};

export const memoryStore = (pool: Pool) => {
  const call = <T>(fn: string, session: string, ...args: unknown[]) => callFn<T>(pool, fn, [tokenHash(session), ...args]);
  return {
    howto: (session: string, department: string) => call<HowTo>("ws_howto", session, department),
    save: (session: string, department: string, body: string) => call<void>("ws_howto_save", session, department, body),
    use: (session: string, department: string, body: string) => call<number>("ws_howto_use", session, department, body),
    draft: (session: string, department: string) => call<void>("ws_howto_draft", session, department),
    discard: (session: string, department: string) => call<void>("ws_howto_discard", session, department),
    stop: (session: string, department: string) => call<void>("ws_howto_stop", session, department),
    back: (session: string, department: string) => call<void>("ws_howto_back", session, department),
    editAnswer: (session: string, id: string, reply: string) => call<string>("ws_answer_edit", session, id, reply),
    deleteAnswer: (session: string, id: string) => call<string>("ws_answer_delete", session, id),
    ofResult: (session: string, result: string) => call<Kept[]>("ws_answers_of_result", session, result),
  };
};

const REFUSED: Record<string, [status: number, text: string]> = {
  WF151: [404, "No such page."],
  WF152: [403, "Only a company admin may do this."],
  WF153: [400, "Write something, at most 6,000 characters for the note and 2,000 for an answer. Nothing was done."],
  WF158: [409, "That is not possible as things stand now. Reload the page. Nothing was changed."],
  WF258: [400, "Choose a department, not Outcome."],
  WF304: [429, "That is too many drafts for one day. Nothing was done. Try again tomorrow."],
};

export function memoryRoutes(site: MemorySite, pool: Pool): void {
  const store = memoryStore(pool);
  const on = (method: "GET" | "POST", path: string, handler: (c: MemoryCtx) => Promise<void>) =>
    site.on(method, new RegExp(`^${path}$`), async (c) => {
      try {
        await handler(c);
      } catch (err) {
        const known = REFUSED[(err as { code?: string }).code ?? ""];
        if (!known) throw err;
        await site.show(c, "Not done", html`<p class="warn">${known[1]}</p><p><a href="/">Back to the start</a></p>`, known[0]);
      }
    });
  const HOW = `/d/(${SLUG})/how`;
  const slug = (c: MemoryCtx) => c.params[0]!;
  const to = (c: MemoryCtx) => site.redirect(c.res, `/d/${slug(c)}/how`);
  on("GET", HOW, async (c) => {
    const h = await store.howto(c.session, slug(c));
    await site.show(c, `${h.name}: How we do it`, howToPage(c.me, h));
  });
  on("POST", HOW, async (c) => {
    const what = first(c.form, "do");
    if (what !== "use" && what !== "save") throw new BadRequest("use or save");
    await store[what](c.session, slug(c), first(c.form, "body") ?? "");
    to(c);
  });
  for (const act of ["draft", "discard", "stop", "back"] as const) {
    on("POST", `${HOW}/${act}`, async (c) => {
      await store[act](c.session, slug(c));
      to(c);
    });
  }
  on("POST", `/answers/(${UUID})/edit`, async (c) => {
    const department = await store.editAnswer(c.session, c.params[0]!, first(c.form, "reply") ?? "");
    site.redirect(c.res, `/d/${department}/how#told`);
  });
  on("POST", `/answers/(${UUID})/delete`, async (c) => {
    const department = await store.deleteAnswer(c.session, c.params[0]!);
    // Back to the page the button was on; only our own two, never an address from outside.
    const back = first(c.form, "back") ?? "";
    site.redirect(c.res, new RegExp(`^(/outcome/results/${UUID}|/d/${SLUG}/how)$`).test(back) ? back : `/d/${department}/how#told`);
  });
}
