import type { ServerResponse } from "node:http";
import { BadRequest, first } from "../console/body.ts";
import { html, type Safe } from "../console/html.ts";
import { deskInfo, InfoProblem, salesInfo } from "./agent-info.ts";
import { UUID } from "./file-routes.ts";
import type { WorkspaceFiles } from "./files.ts";
import { AGENT_DEPARTMENTS, aiKeyForm, aiKeyPage, leadsPage, setupPage, type AgentDepartment } from "./runner-pages.ts";
import type { Me, WorkspaceStore } from "./store.ts";

/** The AI key and agent setup pages (ADR-0057). Sign-in, origin and the form token are checked before these run; the database decides who may. */
export type RunnerCtx = { res: ServerResponse; params: string[]; me: Me; session: string; form: Map<string, string[]> };
export type RunnerSite = {
  store: WorkspaceStore;
  files: WorkspaceFiles | null;
  realAi: boolean;
  on(method: "GET" | "POST", path: RegExp, handler: (c: RunnerCtx) => Promise<void>): void;
  show(c: RunnerCtx, title: string, body: Safe, status?: number): Promise<void>;
  redirect(res: ServerResponse, to: string): void;
};

/** An API key: printable, no spaces. Its real shape is the provider's business; "Test the key" asks it. */
const KEY = /^[\x21-\x7e]{20,400}$/;
const DEPARTMENT = `(${Object.keys(AGENT_DEPARTMENTS).join("|")})`;

export function runnerRoutes(site: RunnerSite): void {
  const { store } = site;
  const on = (method: "GET" | "POST", path: string, handler: (c: RunnerCtx) => Promise<void>) => site.on(method, new RegExp(`^${path}$`), handler);

  const keyPage = async (c: RunnerCtx) => site.show(c, "AI key", aiKeyPage(c.me, await store.aiKey(c.session), site.realAi));
  // Asked before the form is shown: the database wants a fresh "it is you", and no key has been typed yet.
  const keyForm = async (c: RunnerCtx, problem?: string, status = 200) => {
    await store.aiKeyOpen(c.session);
    await site.show(c, "AI key", aiKeyForm(c.me, problem), status);
  };
  on("GET", "/ai-key", keyPage);
  on("POST", "/ai-key/open", (c) => keyForm(c));
  const admin = (c: RunnerCtx) => {
    // The database refuses anyone else too; this is so that nothing they sent is read or repeated back.
    if (!c.me.isAdmin) throw Object.assign(new Error("admins only"), { code: "WF152" });
  };
  on("POST", "/ai-key/set", async (c) => {
    admin(c);
    if (!site.files) throw new BadRequest("no master key");
    const key = (first(c.form, "ai_key") ?? "").trim();
    // Never echoed: a refused or interrupted key is typed again.
    if (!key) return keyForm(c, "Type the key again.");
    if (!KEY.test(key)) return keyForm(c, "That is not an API key: it has 20 to 400 characters and no spaces. Nothing was saved.", 400);
    // Only an admin who just confirmed gets as far as sealing: the database checks both again.
    await store.aiKeyOpen(c.session);
    const sealed = await site.files.sealAiKey(c.session, key);
    await store.aiKeySet(c.session, sealed.version, sealed.nonce, sealed.content, key.slice(-4));
    site.redirect(c.res, "/ai-key");
  });
  on("POST", "/ai-key/remove", async (c) => {
    await store.aiKeyRemove(c.session);
    site.redirect(c.res, "/ai-key");
  });
  on("POST", "/ai-key/test", async (c) => {
    await store.aiKeyTest(c.session);
    site.redirect(c.res, "/ai-key");
  });

  on("GET", "/sales-leads", async (c) => site.show(c, "Sales leads", leadsPage(c.me, await store.salesLeads(c.session))));
  on("POST", `/sales-leads/(${UUID})/(no-contact|remove)`, async (c) => {
    const reason = first(c.form, "reason") ?? "";
    await (c.params[1] === "remove" ? store.salesLeadRemove(c.session, c.params[0]!, reason) : store.salesLeadDnc(c.session, c.params[0]!, reason));
    site.redirect(c.res, "/sales-leads");
  });

  const setup = async (c: RunnerCtx, notice?: Safe, status = 200) => {
    const slug = c.params[0] as AgentDepartment;
    const s = await store.runnerSetup(c.session, slug);
    await site.show(c, `${c.me.departments.find((d) => d.slug === slug)?.name ?? "Department"}: the agent`, setupPage(c.me, slug, s, notice), status);
  };
  on("GET", `/d/${DEPARTMENT}/agent`, (c) => setup(c));
  on("POST", `/d/${DEPARTMENT}/agent`, async (c) => {
    const slug = c.params[0] as AgentDepartment;
    admin(c);
    const info = (first(c.form, "info") ?? "").replaceAll("\u0000", "").replaceAll("\r\n", "\n").trim();
    if (info) {
      try {
        if (slug === "sales") salesInfo(info);
        if (slug === "front_desk") deskInfo(c.me.company, info);
      } catch (err) {
        if (!(err instanceof InfoProblem)) throw err;
        return setup(c, html`<p class="warn">Not saved: ${err.message}.</p><pre>${info}</pre>`, 400);
      }
    }
    const files = (c.form.get("file") ?? []).filter((id) => new RegExp(`^${UUID}$`).test(id));
    await store.runnerSetupSet(c.session, slug, files, info, slug === "finance" ? (first(c.form, "sector") ?? "") : "");
    site.redirect(c.res, `/d/${slug}/agent`);
  });
  on("POST", `/d/${DEPARTMENT}/agent/undo`, async (c) => {
    await store.runnerSetupUndo(c.session, c.params[0]!);
    site.redirect(c.res, `/d/${c.params[0]}/agent`);
  });
}
