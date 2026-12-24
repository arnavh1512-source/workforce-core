import { html, type Safe } from "../console/html.ts";
import type { AgentCounts } from "./store.ts";

/**
 * The agents a person can use (ADR-0048): one small line at the top of every page.
 * Only ones that work are listed. Faces are drawn here and served as files.
 */
type KeyAgent = { id: "guide" | "sorter"; name: string; href: string; colour: string; prop: string };

export const KEY_AGENTS: KeyAgent[] = [
  { id: "guide", name: "Guide", href: "/guide", colour: "#0f766e",
    prop: '<path d="M70 20l8 14-8 3-8-3z" fill="#fde68a"/>' },
  { id: "sorter", name: "File Sorter", href: "/drop", colour: "#b45309",
    prop: '<rect x="66" y="62" width="18" height="22" rx="2" fill="#fff"/><path d="M70 68h10M70 73h10M70 78h7" stroke="#b45309" stroke-width="2"/>' },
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

/** The small links at the top of every signed-in page, with the Guide's ask box. */
export const agentBar = (counts: AgentCounts | null): Safe => html`<div class="agent-bar">${KEY_AGENTS.map((a) => {
  const inner = html`<span class="face"></span> ${a.name}${waiting(a, counts) ? html` <span class="count">${waiting(a, counts)}</span>` : ""}`;
  return html`<a class="agent-${a.id}" href="${a.href}">${inner}</a>`;
})}<form class="ask" method="get" action="/guide"><input type="text" name="q" maxlength="200" aria-label="Ask the Guide" placeholder="Where is ...? How do I ...?"><button>Ask</button></form></div>`;

export const AGENT_STYLE = `
.agent-bar{display:flex;flex-wrap:wrap;gap:.75rem;align-items:center;background:#fff;border-bottom:1px solid #ddd;padding:.4rem 1rem}
.agent-bar a{display:inline-flex;align-items:center;gap:.25rem;color:#111;text-decoration:none;font-weight:600}
.agent-bar .count{background:#c00;color:#fff;border-radius:1rem;padding:0 .45rem}
.agent-bar form.ask{margin-left:auto}.agent-bar form.ask input{min-width:14rem}
.face{display:inline-block;width:24px;height:24px;background-size:contain;background-repeat:no-repeat}
.agent-guide .face{background-image:url(/static/agent-guide.svg)}.agent-sorter .face{background-image:url(/static/agent-sorter.svg)}
.drop{border:2px dashed #b45309;border-radius:10px;padding:1rem;background:#fff}
.suggestion,.question,.topic{background:#fff;border:1px solid #ddd;border-radius:6px;padding:.25rem .75rem;margin:.5rem 0}
`;
