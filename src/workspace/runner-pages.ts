import { when } from "./ui.ts";
import { csrfField, html, type Safe } from "../console/html.ts";
import { table } from "./ui.ts";
import { ownerName } from "../console/owner-name.ts";
import type { AiKeyState, Me, WorkspaceStore } from "./store.ts";

/** The AI key page (ADR-0057) and the leads kept from the older Sales job. No scripts. A key is never put into a page. */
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

export function leadsPage(me: Me, leads: Awaited<ReturnType<WorkspaceStore["salesLeads"]>>): Safe {
  const post = (id: string, what: string, label: string) => html`<form class="inline" method="post" action="/sales-leads/${id}/${what}">${csrfField(me.csrf)}<input type="text" name="reason" maxlength="300" required placeholder="Why (without the name)"><button>${label}</button></form>`;
  return html`<p><strong>Do not contact</strong> stops any new draft for a lead. <strong>Remove</strong> deletes the lead, its drafts and their copies in Outcome, and keeps it from being added again. Neither can be undone. Also take it out of your list file.</p>
    ${leads.length ? table(["Lead", "City", "State", ""], leads.map((l) => [html`<bdi>${l.name}</bdi>`, html`<bdi>${l.city}</bdi>`, l.doNotContact ? "Do not contact" : "",
      html`${l.doNotContact ? "" : post(l.id, "no-contact", "Do not contact")} ${post(l.id, "remove", "Remove")}`])) : html`<p class="empty">No leads yet.</p>`}
    <p><a href="/d/sales">Back</a></p>`;
}
