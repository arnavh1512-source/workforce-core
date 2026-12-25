/**
 * The owner's "Wants access" (decision 52, ADR-0085): what visitors asked on the public site. Every word here
 * was written by a stranger: shown as plain text and marked so. "Add this company" only fills the form in;
 * nothing is made until the owner presses the button there.
 */
import type { Pool } from "pg";
import { humanCall, humanLook } from "../console/db.ts";
import { csrfField, html, untrusted, type Safe } from "../console/html.ts";
import type { DomainPages, PageContext } from "../console/pages.ts";
import { UUID_PATTERN } from "../console/body.ts";
import { DEPARTMENT_NAMES, suggestId, type NewCompany } from "./owner-companies.ts";

export type AccessRequest = { id: string; company: string; name: string; email: string; departments: string[]; message: string; at: string; state: "waiting" | "not_now" | "added" };

export const accessList = (pool: Pool) => humanLook<AccessRequest[]>(pool, "ws_owner_access_list", []);
export const accessWaiting = async (pool: Pool) => (await accessList(pool)).filter((r) => r.state === "waiting").length;
export const accessAnswer = (pool: Pool, operator: string, id: string, answer: "not_now" | "added") => humanCall(pool, "ws_owner_access_answer", [operator, id, answer]);
/** Deletes what is older than 90 days (run on the console's timer). */
export const sweepAccess = (pool: Pool, operator: string) => humanCall<number>(pool, "ws_owner_access_sweep", [operator]);

const departments = (slugs: string[]) => DEPARTMENT_NAMES.filter(([s]) => slugs.includes(s)).map(([, name]) => name).join(", ") || "None chosen";
const message = (r: AccessRequest) => (r.message ? html`<p class="muted">Their message, written by a visitor:</p><p>${untrusted(r.message)}</p>` : "");

/** The add form filled in from a request, and what to say above it. Null when there is no such request. */
export async function fromRequest(pool: Pool, id: string): Promise<{ form: NewCompany; notice: Safe } | null> {
  const r = (await accessList(pool)).find((x) => x.id === id);
  if (!r) return null;
  return {
    form: { id: suggestId(r.company), name: r.company, kind: "", departments: r.departments.length ? r.departments : null, adminName: r.name, adminEmail: r.email, test: false, request: r.id },
    notice: html`<div class="warn"><p><strong>Filled in from a request written by a visitor.</strong> Nothing is made yet. Anyone can write any name: make sure it is really them before you send a link. <a href="#add">Go to the form</a></p>${message(r)}</div>`,
  };
}

function card(csrf: string, r: AccessRequest): Safe {
  const post = (what: string, label: string) => html`<form class="inline" method="post" action="/access/${r.id}/${what}">${csrfField(csrf)}<button>${label}</button></form>`;
  return html`<section class="co"><h2><bdi>${r.company}</bdi></h2>
    <p class="muted">Written by a visitor on ${r.at}. Not checked.</p>
    <p><strong>Name:</strong> <bdi>${r.name}</bdi><br><strong>Work email:</strong> <bdi>${r.email}</bdi><br><strong>Departments wanted:</strong> ${departments(r.departments)}</p>
    ${message(r)}
    ${r.state === "added" ? html`<p class="muted">You added this company.</p>` : ""}
    <div class="links">${r.state === "added" ? "" : html`<a class="btn go" href="/companies?request=${r.id}#add">Add this company</a>`}${r.state === "waiting" ? post("not-now", "Not now") : ""}${post("delete", "Delete")}</div></section>`;
}

async function page(pool: Pool, c: PageContext, notice?: Safe, status = 200): Promise<void> {
  const all = await accessList(pool);
  const waiting = all.filter((r) => r.state === "waiting");
  const rest = all.filter((r) => r.state !== "waiting");
  c.page("Wants access", html`${notice ?? ""}
    <p>Asked on your public site. Each is deleted by itself after 90 days. Nothing is sent to the visitor: if you say yes, you send the link from your own mail.</p>
    ${waiting.length ? html`<div class="companies">${waiting.map((r) => card(c.csrf, r))}</div>` : html`<p class="empty">Nothing waits for you.</p>`}
    ${rest.length ? html`<details class="fold"><summary>Answered (${rest.length})</summary><div class="in"><div class="companies">${rest.map((r) => card(c.csrf, r))}</div></div></details>` : ""}`, status);
}

export function accessPages(pool: Pool): DomainPages {
  const act = (what: string, run: (operator: string, id: string) => Promise<unknown>): DomainPages["routes"][number] => ({
    method: "POST",
    path: new RegExp(`^\\/access\\/(${UUID_PATTERN})\\/${what}$`),
    handler: async (c) => {
      if (!(await c.form())) return;
      const id = c.params[0]!;
      try {
        await run(c.operator, id);
      } catch (err) {
        if ((err as { code?: string }).code !== "WF151") throw err;
        return page(pool, c, html`<p class="warn">That request is not there any more.</p>`, 404);
      }
      await c.audit(`access_${what.replace("-", "_")}`, id, {});
      c.redirect("/access");
    },
  });
  return {
    domain: "access",
    nav: [],
    needsMe: async () => [{ label: "Wants access", count: await accessWaiting(pool), href: "/access" }],
    routes: [
      { method: "GET", path: /^\/access$/, handler: (c) => page(pool, c) },
      act("not-now", (operator, id) => accessAnswer(pool, operator, id, "not_now")),
      act("delete", (operator, id) => humanCall(pool, "ws_owner_access_delete", [operator, id])),
    ],
  };
}
