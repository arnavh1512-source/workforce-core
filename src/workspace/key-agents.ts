import { html, type Safe } from "../console/html.ts";
import type { AgentCounts } from "./store.ts";

/**
 * The four key agents (ADR-0048): large cards on Home and small links on every
 * page. Faces are drawn here and served as files; the Advisor and the Trainer
 * are not built yet and their cards do nothing.
 */
type KeyAgent = { id: "guide" | "sorter" | "advisor" | "trainer"; name: string; line: string; button: string; href: string | null; colour: string; prop: string };

export const KEY_AGENTS: KeyAgent[] = [
  { id: "guide", name: "Guide", line: "Knows where your things are and how to do things.", button: "Ask me where something is", href: "/guide", colour: "#0f766e",
    prop: '<path d="M70 20l8 14-8 3-8-3z" fill="#fde68a"/>' },
  { id: "sorter", name: "File Sorter", line: "Reads your files and suggests where each belongs.", button: "Give me files to sort", href: "/drop", colour: "#b45309",
    prop: '<rect x="66" y="62" width="18" height="22" rx="2" fill="#fff"/><path d="M70 68h10M70 73h10M70 78h7" stroke="#b45309" stroke-width="2"/>' },
  { id: "advisor", name: "Advisor", line: "Will suggest better ways of working.", button: "Show me ideas", href: null, colour: "#6d28d9",
    prop: '<circle cx="76" cy="20" r="9" fill="#fde68a"/><rect x="72" y="28" width="8" height="5" fill="#e5e7eb"/>' },
  { id: "trainer", name: "Trainer", line: "Will help your team teach the agents and each other.", button: "Teach the team something", href: null, colour: "#15803d",
    prop: '<path d="M66 16l22 8-22 8-22-8z" fill="#111" opacity=".75"/>' },
];

/** A round face with its own colour and one thing in its hand, like the people of the town. */
export function face(a: KeyAgent): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 96 96" role="img" aria-label="${a.name}">`
    + `<circle cx="48" cy="48" r="46" fill="${a.colour}"/><path d="M20 96c2-22 14-28 28-28s26 6 28 28z" fill="#1f2937"/>`
    + `<circle cx="48" cy="44" r="24" fill="#f2c9a0"/><path d="M24 42c0-18 12-24 24-24s24 6 24 24c-8-2-14-8-18-12-6 8-18 12-30 12z" fill="#3b2415"/>`
    + `<circle cx="40" cy="46" r="3" fill="#111"/><circle cx="56" cy="46" r="3" fill="#111"/><path d="M39 55q9 8 18 0" stroke="#7c2d12" stroke-width="3" fill="none" stroke-linecap="round"/>`
    + `${a.prop}</svg>`;
}

const waiting = (a: KeyAgent, counts: AgentCounts | null) => (a.id === "sorter" && counts ? counts.suggestions + counts.questions : 0);

export const agentCards = (counts: AgentCounts | null): Safe => html`<div class="key-agents">${KEY_AGENTS.map((a) => html`<div class="agent-card agent-${a.id}">
  <span class="face"></span><h2>${a.name}</h2><p>${a.line}</p>
  ${a.href ? html`<a class="agent-button" href="${a.href}">${a.button}</a>` : html`<span class="agent-button off">${a.button}</span><p class="soon">Coming soon</p>`}
  ${waiting(a, counts) ? html`<p class="count"><a href="${counts!.suggestions ? "/suggestions" : "/questions"}">${waiting(a, counts)} waiting for you</a></p>` : ""}</div>`)}</div>`;

/** The small links at the top of every signed-in page, with the Guide's ask box. */
export const agentBar = (counts: AgentCounts | null): Safe => html`<div class="agent-bar">${KEY_AGENTS.map((a) => {
  const inner = html`<span class="face"></span> ${a.name}${waiting(a, counts) ? html` <span class="count">${waiting(a, counts)}</span>` : ""}`;
  return a.href ? html`<a class="agent-${a.id}" href="${a.href}">${inner}</a>` : html`<span class="agent-${a.id} off" title="Coming soon">${inner} (soon)</span>`;
})}<form class="ask" method="get" action="/guide"><input type="text" name="q" maxlength="200" aria-label="Ask the Guide" placeholder="Where is ...? How do I ...?"><button>Ask</button></form></div>`;

export const AGENT_STYLE = `
.agent-bar{display:flex;flex-wrap:wrap;gap:.75rem;align-items:center;background:#fff;border-bottom:1px solid #ddd;padding:.4rem 1rem}
.agent-bar a,.agent-bar span.off{display:inline-flex;align-items:center;gap:.25rem;color:#111;text-decoration:none;font-weight:600}
.agent-bar .off{opacity:.55}.agent-bar .count{background:#c00;color:#fff;border-radius:1rem;padding:0 .45rem}
.agent-bar form.ask{margin-left:auto}.agent-bar form.ask input{min-width:14rem}
.key-agents{display:grid;grid-template-columns:repeat(auto-fit,minmax(13rem,1fr));gap:1rem;margin-bottom:1.5rem}
.agent-card{background:#fff;border:1px solid #ddd;border-top:8px solid;border-radius:10px;padding:1rem;text-align:center}
.agent-card h2{margin:.5rem 0 .25rem}
.face{display:inline-block;width:24px;height:24px;background-size:contain;background-repeat:no-repeat}.agent-card .face{width:96px;height:96px}
.agent-guide .face{background-image:url(/static/agent-guide.svg)}.agent-sorter .face{background-image:url(/static/agent-sorter.svg)}.agent-advisor .face{background-image:url(/static/agent-advisor.svg)}.agent-trainer .face{background-image:url(/static/agent-trainer.svg)}
.agent-guide{border-top-color:#0f766e}.agent-sorter{border-top-color:#b45309}.agent-advisor{border-top-color:#6d28d9}.agent-trainer{border-top-color:#15803d}
.agent-button{display:inline-block;padding:.5rem .9rem;border-radius:6px;color:#fff;text-decoration:none;font-weight:600}
.agent-guide .agent-button{background:#0f766e}.agent-sorter .agent-button{background:#b45309}.agent-advisor .agent-button{background:#6d28d9}.agent-trainer .agent-button{background:#15803d}
.agent-button.off{opacity:.45}.soon{color:#555;margin:.3rem 0 0}
.drop{border:2px dashed #b45309;border-radius:10px;padding:1rem;background:#fff}
.suggestion,.question,.topic{background:#fff;border:1px solid #ddd;border-radius:6px;padding:.25rem .75rem;margin:.5rem 0}
`;
