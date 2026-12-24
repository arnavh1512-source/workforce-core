import { when } from "./ui.ts";
import { csrfField, html, type Safe } from "../console/html.ts";
import { table } from "./ui.ts";
import { ownerName } from "../console/owner-name.ts";
import { DESK_EXAMPLE, SALES_EXAMPLE } from "./agent-info.ts";
import type { AiKeyState, Me, RunnerSetup, WorkspaceStore } from "./store.ts";

/** The AI key page and "what the agent works from" (ADR-0057). No scripts. A key is never put into a page. */
const day = (at: string) => when(at, false);
export const realAiNote = (real: boolean): Safe =>
  real ? html`<p class="note">Real AI is switched on: jobs use your company's key, and Anthropic bills your company.</p>`
    : html`<p class="warn">Real AI is switched off on this installation. Jobs run with a scripted stand-in: every result says "Test result made without real AI", your key is not sent anywhere and nothing is billed.</p>`;

const STATUS = { untested: "Not tested yet", working: "Working", not_working: "Not working: check the key, or make a new one and replace it" } as const;

export function aiKeyPage(me: Me, k: AiKeyState, real: boolean, notice?: Safe): Safe {
  const post = (to: string, label: string) => html`<form method="post" action="${to}">${csrfField(me.csrf)}<button>${label}</button></form>`;
  return html`${notice ?? ""}${realAiNote(real)}
    <p>Your company's agents use your own Anthropic API key. It is stored encrypted and is never shown again, to you or to ${ownerName()}. ${ownerName()} sees only whether a key is set and whether it works.</p>
    ${k.set
      ? html`<p>A key ending in <code>${k.last4}</code> was set on ${day(k.setAt!)}. ${k.testing ? "It is waiting to be tested by the agents' runner." : STATUS[k.status!]}${k.testedAt ? ` (${day(k.testedAt)})` : ""}.</p>
        ${post("/ai-key/test", "Test the key")}${real ? "" : html`<p><small>While real AI is off, a test only checks that the key can be opened. It stays "Not tested".</small></p>`}
        ${post("/ai-key/open", "Replace the key")}
        <details><summary>Remove the key</summary><p>Removing cannot be undone: you would have to enter the key again. Jobs then wait.</p>${post("/ai-key/remove", "Remove the key")}</details>`
      : html`<p class="warn">No key yet. Jobs wait until one is added.</p>${post("/ai-key/open", "Add the key")}`}`;
}

export const aiKeyForm = (me: Me, problem?: string): Safe =>
  html`${problem ? html`<p class="warn">${problem}</p>` : ""}<form method="post" action="/ai-key/set" autocomplete="off">${csrfField(me.csrf)}
    <label>Anthropic API key <input type="password" name="ai_key" autocomplete="off" required minlength="20" maxlength="400"></label><button>Save the key</button></form>
    <p>It is shown to nobody afterwards. <a href="/ai-key">Cancel</a></p>`;

export const AGENT_DEPARTMENTS = {
  finance: { files: "Pick the files the business check-up reads: bank statements, sales, appointments or invoices (CSV, XLSX or PDF).", info: null, does: "A business check-up on these files. What you type under Ask for work is kept as a note; it does not change what is checked." },
  sales: { files: "Pick the lead list (CSV with a Name and City column).", info: { label: "About you and what you sell", example: SALES_EXAMPLE }, does: "A checked draft message for each lead in the list, up to 20 at a time. Nothing is ever sent. Websites are not read yet." },
  reports: { files: "Pick your shop's orders export (Shopify's orders CSV). A live shop connection is not built.", info: null, does: "The weekly numbers of the newest week in the export." },
  front_desk: { files: null, info: { label: "What the Front desk may tell a customer", example: DESK_EXAMPLE }, does: "Paste or type a customer's message under Ask for work: you get a draft reply. No channel is connected and nothing is sent." },
} as const;
export type AgentDepartment = keyof typeof AGENT_DEPARTMENTS;

const SECTORS = [["clinic", "Clinic"], ["cafe", "Cafe or restaurant"], ["hotel", "Hotel"], ["retail", "Shop"]] as const;

export function setupPage(me: Me, slug: AgentDepartment, s: RunnerSetup, notice?: Safe): Safe {
  const d = AGENT_DEPARTMENTS[slug];
  const fields = html`${d.files ? html`<fieldset><legend>Files</legend><p>${d.files}</p>${s.files.length ? s.files.map((f) => html`<label><input type="checkbox" name="file" value="${f.id}" ${f.chosen ? html`checked` : ""}> <bdi>${f.name}</bdi></label>`) : html`<p class="empty">There are no files in this department yet. <a href="/d/${slug}">Add one</a>.</p>`}</fieldset>` : ""}
    ${slug === "finance" ? html`<label>Kind of business <select name="sector">${SECTORS.map(([v, label]) => html`<option value="${v}" ${s.sector === v ? html`selected` : ""}>${label}</option>`)}</select></label>` : ""}
    ${d.info ? html`<label>${d.info.label} <textarea name="info" rows="10" maxlength="8000">${s.info}</textarea></label><p>Write it like this:</p><pre>${d.info.example}</pre>` : ""}`;
  return html`${notice ?? ""}<p>${d.does}</p>
    ${me.isAdmin
      ? html`<form method="post" action="/d/${slug}/agent">${csrfField(me.csrf)}${fields}<button>Save</button></form>
        ${s.version ? html`<form method="post" action="/d/${slug}/agent/undo">${csrfField(me.csrf)}<button>Undo the last change</button></form>` : ""}`
      : html`<p>A company admin chooses what the agent works from. Chosen now: ${s.files.filter((f) => f.chosen).map((f) => f.name).join(", ") || (s.info ? "the business information" : "nothing")}.</p>`}
    <p><a href="/d/${slug}/ask">Ask for work</a>${slug === "sales" && me.isAdmin ? html` · <a href="/sales-leads">Leads: do not contact, or remove</a>` : ""}</p>`;
}

export function leadsPage(me: Me, leads: Awaited<ReturnType<WorkspaceStore["salesLeads"]>>): Safe {
  const post = (id: string, what: string, label: string) => html`<form class="inline" method="post" action="/sales-leads/${id}/${what}">${csrfField(me.csrf)}<input type="text" name="reason" maxlength="300" required placeholder="Why (without the name)"><button>${label}</button></form>`;
  return html`<p><strong>Do not contact</strong> stops any new draft for a lead. <strong>Remove</strong> deletes the lead, its drafts and their copies in Outcome, and keeps it from being added again. Neither can be undone. Also take it out of your list file.</p>
    ${leads.length ? table(["Lead", "City", "State", ""], leads.map((l) => [html`<bdi>${l.name}</bdi>`, html`<bdi>${l.city}</bdi>`, l.doNotContact ? "Do not contact" : "",
      html`${l.doNotContact ? "" : post(l.id, "no-contact", "Do not contact")} ${post(l.id, "remove", "Remove")}`])) : html`<p class="empty">No leads yet.</p>`}
    <p><a href="/d/sales/agent">Back</a></p>`;
}
