import { BadRequest, first, UUID_PATTERN } from "../console/body.ts";
import { html, type Safe } from "../console/html.ts";
import { monthlyAiUsd } from "../maker/definition.ts";
import { complete, fromForm } from "../maker/spec.ts";
import type { FileCtx, FileSite } from "./file-routes.ts";
import * as view from "./maker-pages.ts";
import { ownerName } from "../console/owner-name.ts";

/** "Our agents" (ADR-0052). Sign-in, origin and the form token are checked before these run; the database decides who may. */
export type MakerSite = Pick<FileSite, "store" | "on" | "show" | "redirect">;

const REFUSED: Record<string, [status: number, text: string]> = {
  WF190: [409, "Agents are stopped, so nothing is switched on. You can still ask for agents and read quotes."],
  WF153: [400, "Check what you entered: something is missing, too long or not on the list."],
  get WF210(): [number, string] { return [409, `That is not possible as the request stands. Once work or a payment has started, ask ${ownerName()}.`]; },
  WF211: [400, "The request is not complete yet. Answer the Agent Maker's questions first."],
  WF212: [409, "That quote is no longer open. Reload the page."],
  WF213: [409, "Not paid, so it cannot be switched on. Nothing was changed."],
  WF214: [409, "That department was not part of the request. Nothing was changed."],
  WF216: [409, "It is not approved yet. Nothing was changed."],
  WF218: [409, "Not possible for this agent now. Reload the page."],
  WF219: [429, "There are too many open requests. Finish or drop some first."],
  WF220: [409, "A confirmed request cannot be changed. Make a new one."],
  WF261: [403, "You can only propose an agent for your own departments. Nothing was sent."],
};
const UUID = `(${UUID_PATTERN})`;

export function makerRoutes(site: MakerSite): void {
  const { store } = site;
  const on = (method: "GET" | "POST", path: string, handler: (c: FileCtx) => Promise<void>) =>
    site.on(method, new RegExp(`^${path}$`), async (c) => {
      try {
        await handler(c);
      } catch (err) {
        const refused = REFUSED[(err as { code?: string }).code ?? ""];
        if (!refused) throw err;
        await site.show(c, "Not done", html`<p class="warn">${refused[1]}</p><p><a href="/maker">Back to our agents</a></p>`, refused[0]);
      }
    });
  const request = async (c: FileCtx, id: string, notice?: Safe) => {
    const r = await store.agentRequest(c.session, id);
    await site.show(c, r.name, view.requestPage(c.me, c.me.departments, r, notice));
  };
  /** An admin's departments are all of the company's. Anyone else proposes for their own. */
  const form = (c: FileCtx) => fromForm(c.form);
  const back = (c: FileCtx) => {
    const id = first(c.form, "request") ?? "";
    if (!new RegExp(`^${UUID}$`).test(id)) throw new BadRequest("which request?");
    site.redirect(c.res, `/maker/r/${id}`);
  };

  on("GET", "/maker", async (c) => {
    await site.show(c, "Our agents", view.listPage(c.me, await store.agentRequests(c.session), await store.madeAgents(c.session), c.me.departments));
  });
  on("GET", "/maker/new", async (c) => {
    await site.show(c, c.me.isAdmin ? "Ask for a new agent" : "Propose an agent", view.requestForm(c.me, c.me.departments, c.me.isAdmin ? "create" : "propose", c.me.isAdmin ? "Save and see what was understood" : "Send to your admin", null));
  });
  on("POST", "/maker/create", async (c) => {
    site.redirect(c.res, `/maker/r/${await store.saveAgentRequest(c.session, null, form(c))}`);
  });
  on("POST", "/maker/propose", async (c) => {
    const asked = form(c);
    const mine = new Set(c.me.departments.map((d) => d.slug));
    if ([...asked.departments, ...asked.rights.readFiles].some((d) => !mine.has(d))) return site.show(c, "Not done", html`<p class="warn">You can only propose an agent for your own departments.</p><p><a href="/maker">Back to our agents</a></p>`, 403);
    if (!(asked.spec.name ?? "").trim()) return site.show(c, "Not done", html`<p class="warn">Give the agent a name. Nothing was sent.</p><p><a href="/maker/new">Back to the form</a></p>`, 400);
    site.redirect(c.res, `/maker/r/${await store.proposeAgent(c.session, asked)}`);
  });
  on("GET", `/maker/r/${UUID}`, (c) => request(c, c.params[0]!));
  on("POST", `/maker/r/${UUID}/save`, async (c) => {
    await store.saveAgentRequest(c.session, c.params[0]!, form(c));
    site.redirect(c.res, `/maker/r/${c.params[0]!}`);
  });
  on("POST", `/maker/r/${UUID}/confirm`, async (c) => {
    const r = await store.agentRequest(c.session, c.params[0]!);
    // The estimate is worked out here, from what is stored, never from the form.
    await store.confirmAgentRequest(c.session, r.id, complete(r) ? await monthlyAiUsd(r) : 0);
    site.redirect(c.res, `/maker/r/${r.id}`);
  });
  on("POST", `/maker/r/${UUID}/cancel`, async (c) => {
    await store.cancelAgentRequest(c.session, c.params[0]!);
    site.redirect(c.res, "/maker");
  });
  on("POST", `/maker/quote/${UUID}/(accept|decline)`, async (c) => {
    await store.decideQuote(c.session, c.params[0]!, c.params[1] === "accept");
    back(c);
  });
  on("POST", `/maker/a/${UUID}/switch`, async (c) => {
    await store.switchOnAgent(c.session, c.params[0]!, first(c.form, "department") ?? "");
    back(c);
  });
  on("POST", `/maker/a/${UUID}/(pause|resume|undo|remove)`, async (c) => {
    await store.agentAct(c.session, c.params[0]!, c.params[1] as "pause" | "resume" | "undo" | "remove");
    back(c);
  });
}
