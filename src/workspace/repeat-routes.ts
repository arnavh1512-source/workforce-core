import type { ServerResponse } from "node:http";
import type { Pool } from "pg";
import { BadRequest, first } from "../console/body.ts";
import { html, type Safe } from "../console/html.ts";
import { SLUG, UUID } from "./file-routes.ts";
import * as view from "./repeat-pages.ts";
import { repeatStore } from "./repeat-store.ts";
import { factsOf } from "./repeat-words.ts";
import type { Me } from "./store.ts";

/** Repeated work (ADR-0087). Sign-in, origin and the form token are checked before these run; the database decides who may. */
export type RepeatCtx = { res: ServerResponse; url: URL; params: string[]; me: Me; session: string; form: Map<string, string[]> };
export type RepeatSite = {
  on(method: "GET" | "POST", path: RegExp, handler: (c: RepeatCtx) => Promise<void>): void;
  show(c: RepeatCtx, title: string, body: Safe, status?: number): Promise<void>;
  redirect(res: ServerResponse, to: string): void;
};

const REFUSED: Record<string, [status: number, text: string]> = {
  WF152: [403, "Only the person whose job it is, or a company admin, may do this."],
  WF153: [400, "Check what you entered."],
  WF158: [409, "That is not possible any more. Reload the page. Nothing was changed."],
  WF254: [409, "Too many are open or set for that department already. End one first. Nothing was changed."],
  WF304: [429, "You have asked a hundred times in the last 24 hours. Try again tomorrow. Nothing was asked."],
  WF340: [409, "It cannot be taken over as things stand. Look at the plan again. Nothing was changed."],
};

/**
 * What stands above the desk, What's new and a department's page: the person's card, and on a department's
 * page its taken-over jobs. Looking for repeats happens here, when it is due.
 */
export async function repeatTop(pool: Pool, me: Me, session: string, path: string): Promise<Safe | ""> {
  const department = new RegExp(`^/d/(${SLUG})$`).exec(path)?.[1];
  if (path !== "/" && path !== "/news" && !department) return "";
  const store = repeatStore(pool);
  await store.notice(session);
  if (!department) {
    const plan = await store.plan(session);
    return plan ? view.card(me, plan) : "";
  }
  const all = await store.list(session);
  return view.departmentBlock(me, all.cards.find((c) => c.department === department) ?? null, all.jobs.filter((j) => j.department === department));
}

export function repeatRoutes(site: RepeatSite, pool: Pool): void {
  const store = repeatStore(pool);
  const on = (method: "GET" | "POST", path: string, handler: (c: RepeatCtx) => Promise<void>) =>
    site.on(method, new RegExp(`^${path}$`), async (c) => {
      try {
        await handler(c);
      } catch (err) {
        const refused = REFUSED[(err as { code?: string }).code ?? ""];
        if (!refused) throw err;
        await site.show(c, "Not done", html`<p class="warn">${refused[1]}</p><p><a href="/repeats">Back to repeated work</a></p>`, refused[0]);
      }
    });
  const ONE = `/repeats/(${UUID})`;

  on("GET", "/repeats", async (c) => {
    await store.notice(c.session);
    await site.show(c, "Repeated work", view.listPage(c.me, await store.list(c.session)));
  });
  on("GET", ONE, async (c) => {
    const card = await store.card(c.session, c.params[0]!);
    const job = card.state === "taken" ? (await store.list(c.session)).jobs.find((j) => j.id === card.id) ?? null : null;
    await site.show(c, `A plan for ${card.departmentName}`, view.planPage(c.me, card, job));
  });
  const act = (what: string, run: (c: RepeatCtx, id: string) => Promise<string>) =>
    on("POST", `${ONE}/${what}`, async (c) => site.redirect(c.res, await run(c, c.params[0]!)));
  act("answer", async (c, id) => {
    const answer = (name: string) => first(c.form, name) ?? null;
    await store.answer(c.session, id, answer("needed"), answer("quick"), answer("cheap"));
    return `/repeats/${id}`;
  });
  act("take", async (c, id) => {
    // When it runs comes from the days it was asked, not from the form.
    const { rhythm } = factsOf(await store.card(c.session, id));
    await store.take(c.session, id, rhythm?.every ?? null, rhythm?.day ?? null);
    return `/repeats/${id}`;
  });
  act("not-now", async (c, id) => (await store.dismiss(c.session, id, "not_now"), "/repeats"));
  act("never", async (c, id) => (await store.dismiss(c.session, id, "never"), "/repeats"));
  act("now", async (c, id) => (await store.now(c.session, id), "/repeats"));
  act("stop", async (c, id) => (await store.stop(c.session, id), "/repeats"));
  on("POST", "/repeats/(on|off)", async (c) => {
    await store.switchMine(c.session, c.params[0] === "off");
    site.redirect(c.res, "/repeats");
  });
  on("POST", "/repeats/company/(on|off)", async (c) => {
    if (c.params[0] !== "on" && c.params[0] !== "off") throw new BadRequest("on or off");
    await store.switchCompany(c.session, c.params[0] === "off");
    site.redirect(c.res, "/repeats");
  });
}
