import { html, postForm, type Safe } from "../console/html.ts";
import { table } from "./ui.ts";
import { rupees } from "../feedback/console.ts";
import { ACTIONS, accessWords, HOW_OFTEN, MAX_TEXT, OUTSIDE, TYPES, understood, questions, complete, type Request } from "../maker/spec.ts";
import type { AgentRequest, AgentRequestRow, MadeAgent, Me } from "./store.ts";
import { ownerName } from "../console/owner-name.ts";

/** "Our agents": asking the Agent Maker, the quote, the progress line and the agent's switches (ADR-0052). */
const shared = () => `What you write here is shared with ${ownerName()}. Do not write names or private details: numbers and email addresses are hidden, names cannot be removed for certain.`;
/** The company's departments: an admin's list is all of them. */
type Departments = Me["departments"];
const nameIn = (all: Departments) => (slug: string) => all.find((d) => d.slug === slug)?.name ?? slug;
const post = (me: Me, path: string, inner: Safe) => postForm(me.csrf, `/maker/${path}`, inner);
const boxes = (name: string, legend: string, items: Array<[string, string]>, chosen: readonly string[]) =>
  html`<fieldset><legend>${legend}</legend>${items.map(([v, l]) => html`<label><input type="checkbox" name="${name}" value="${v}" ${chosen.includes(v) ? html`checked` : ""}> ${l}</label>`)}</fieldset>`;
const select = (name: string, label: string, items: Record<string, string>, value = "") =>
  html`<label>${label} <select name="${name}"><option value="">Choose…</option>${Object.entries(items).map(([k, v]) => html`<option value="${k}" ${k === value ? html`selected` : ""}>${v}</option>`)}</select></label>`;
const area = (name: string, label: string, value = "") => html`<label>${label} <textarea name="${name}" rows="3" maxlength="${MAX_TEXT}">${value}</textarea></label>`;

export function requestForm(me: Me, departments: Departments, action: string, button: string, r: Request | null): Safe {
  const s = r?.spec ?? {};
  const all = departments.map((d): [string, string] => [d.slug, d.name]);
  const may = Object.keys(ACTIONS).filter((k) => r?.rights[k as keyof typeof ACTIONS]);
  return post(me, action, html`<p class="warn">${shared()}</p>
    <label>Name of the agent <input type="text" name="name" required maxlength="60" value="${s.name ?? ""}"></label>
    ${area("purpose", "What is it for?", s.purpose)}${select("type", "What kind of work is it?", TYPES, s.type)}
    ${area("trigger", "What starts it?", s.trigger)}${area("steps", "The steps it should follow", s.steps)}${area("never", "What it must never do", s.never)}
    ${boxes("department", "Which departments is it for?", all, r?.departments ?? [])}
    ${boxes("read", "It may READ the files of", all, r?.rights.readFiles ?? [])}
    ${boxes("may", "It may also", Object.entries(ACTIONS), may)}
    ${boxes("outside", "Outside the app (needs separate work, not included)", Object.entries(OUTSIDE), r?.outside ?? [])}
    ${area("outsideNote", "What is needed outside?", s.outsideNote)}
    <h2>Three real examples</h2>${[1, 2, 3].map((n) => html`${area(`input${n}`, `Example ${n}: what comes in`, s.examples?.[n - 1]?.input)}${area(`wanted${n}`, `Example ${n}: what you want out`, s.examples?.[n - 1]?.wanted)}`)}
    ${select("howOften", "How often?", HOW_OFTEN, s.howOften)}${area("judged", "How will you judge it?", s.judged)}<button>${button}</button>`);
}

export function listPage(me: Me, requests: AgentRequestRow[], agents: MadeAgent[], departments: Departments, notice?: Safe): Safe {
  return html`${notice ?? ""}<p>Ask the Agent Maker for an agent made for your company. It is quoted first, and nothing is made until it is paid.</p>
    <p><a href="/maker/new">${me.isAdmin ? "Ask for a new agent" : "Propose an agent to your admin"}</a></p>
    <h2>At work in your departments</h2>${table(["Agent", "Department", "State", ""], agents.map((a) => [a.name, nameIn(departments)(a.department ?? ""), a.state, a.suggestOnly ? "Suggestions only" : ""]))}
    <h2>${me.isAdmin ? "Requests" : "Your proposals"}</h2>${table(["Date", "Agent", "Where it stands"], requests.map((r) => [r.date, html`<a href="/maker/r/${r.id}">${r.name}</a>`, r.stage]))}`;
}

function quoteBlock(me: Me, r: AgentRequest): Safe | string {
  const q = r.quote;
  if (!q || r.state !== "confirmed") return "";
  return html`<h2>Quote (version ${q.version})</h2>
    ${table(["", ""], [["Size", q.size], ["Setup, paid once", rupees(q.setupPaise)], ...q.extras.map((e) => [`Extra: ${e.name}`, rupees(e.paise)]), ["To pay before it is made", q.waived ? `${rupees(0)} (the setup fee was waived)` : rupees(q.duePaise)],
      ["Monthly, from the day you switch it on", rupees(q.monthlyPaise)], ["AI cost, paid by you to the AI company on your own key (an ESTIMATE)", `about $${q.aiUsdMonth ?? 0} a month`],
      ["Delivery", q.delivery], ["Included", q.included], ["Not included", q.notIncluded], ["Valid until", q.validUntil ?? ""]])}
    ${q.state === "sent" ? html`${post(me, `quote/${q.id}/accept`, html`<input type="hidden" name="request" value="${r.id}"><button>Accept the quote</button>`)}
      ${post(me, `quote/${q.id}/decline`, html`<input type="hidden" name="request" value="${r.id}"><button>Decline</button>`)}` : ""}
    ${q.state === "accepted" && !q.paid ? html`<p class="ok">Accepted. Pay ${rupees(q.duePaise)} in one payment with this reference: <code>${q.reference}</code>. Nothing is made until it has arrived.</p>` : ""}
    ${q.state === "accepted" && q.paid ? html`<p class="ok">${q.waived ? "The setup fee was waived." : "Paid."}</p>` : ""}
    ${q.state === "declined" ? html`<p>You declined this quote.</p>` : ""}`;
}

function agentBlock(me: Me, departments: Departments, r: AgentRequest): Safe | string {
  const a = r.agent;
  if (!a || !a.latest) return "";
  const name = nameIn(departments);
  const words = accessWords(a.live && a.version === a.latest.version ? a.live : a.latest.access, name);
  const act = (what: string, label: string) => post(me, `a/${a.id}/${what}`, html`<input type="hidden" name="request" value="${r.id}"><button>${label}</button>`);
  const on = (label: string) => post(me, `a/${a.id}/switch`, html`<input type="hidden" name="request" value="${r.id}">
    ${select("department", "For which department?", Object.fromEntries(r.departments.map((d) => [d, name(d)])), a.department ?? "")}<button>${label}</button>`);
  if (a.state === "removed") return html`<p>This agent was removed.</p>`;
  return html`<h2>Your agent (version ${a.latest.version})</h2>
    <p><strong>It may see:</strong></p><ul>${words.sees.map((x) => html`<li>${x}</li>`)}</ul>
    <p><strong>It may suggest:</strong></p><ul>${words.does.map((x) => html`<li>${x}</li>`)}</ul>
    <p>It cannot send, pay, delete or change anything itself, and it sees nothing of any other company. For the first two weeks everything it does is a suggestion${a.suggestUntil ? ` (until ${a.suggestUntil})` : ""}.</p>
    ${a.state === "being_made" ? on("Switch it on") : ""}
    ${a.state !== "being_made" ? html`<p>Now: ${a.state} in ${name(a.department ?? "")}, version ${a.version}, switched on ${a.switchedOn}.</p>
      <p class="warn">A made agent cannot do real work yet: that part is still being built. It reads nothing and suggests nothing for now.</p>
      ${a.version !== a.latest.version ? on(`Switch to version ${a.latest.version}`) : ""}
      ${a.state === "live" ? act("pause", "Pause") : act("resume", "Carry on")}
      ${a.previous ? act("undo", `Undo: go back to version ${a.previous}`) : ""}` : ""}
    ${act("remove", "Remove this agent")}`;
}

export function requestPage(me: Me, departments: Departments, r: AgentRequest, notice?: Safe): Safe {
  const editing = r.state === "draft" || r.state === "proposed";
  const ask = questions(r);
  const summary = html`<h2>This is what I understood</h2><ul>${understood(r, nameIn(departments)).map((l) => html`<li><bdi>${l}</bdi></li>`)}</ul>`;
  return html`${notice ?? ""}<p><a href="/maker">Back to our agents</a> · <strong>${r.stage}</strong></p>
    ${editing && ask.length ? (me.isAdmin
      ? html`<div class="note"><p><strong>The Agent Maker asks:</strong></p><ol>${ask.map((q) => html`<li>${q}</li>`)}</ol></div>`
      : html`<p class="note">Your admin will answer the questions.</p>`) : ""}
    ${summary}
    ${editing && me.isAdmin
      ? html`${complete(r) && r.state === "draft" ? post(me, `r/${r.id}/confirm`, html`<button>Yes, that is right: ask for a quote</button>`) : ""}
        <h2>Change or complete it</h2>${requestForm(me, departments, `r/${r.id}/save`, "Save", r)}`
      : ""}
    ${quoteBlock(me, r)}${agentBlock(me, departments, r)}
    ${r.state !== "cancelled" && (me.isAdmin || r.state === "proposed") && !r.agent ? post(me, `r/${r.id}/cancel`, html`<button>Drop this request</button>`) : ""}`;
}
