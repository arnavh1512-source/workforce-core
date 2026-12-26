import { html, type Safe } from "../console/html.ts";
import { FACES } from "./look/art.ts";
import type { AgentCounts } from "./store.ts";

/**
 * The agents a person can use (ADR-0048): one small line at the top of every page.
 * Only ones that work are listed. Their faces are the town's, served as files.
 */
type KeyAgent = { id: "guide" | "sorter"; name: string; href: string };

export const KEY_AGENTS: KeyAgent[] = [
  { id: "guide", name: "Guide", href: "/guide" },
  { id: "sorter", name: "File Sorter", href: "/drop" },
];

/** The town's own face for this agent, as a file of its own. */
export const face = (a: KeyAgent): string => FACES[a.id].replace("<svg ", `<svg xmlns="http://www.w3.org/2000/svg" role="img" aria-label="${a.name}" `).replace(' aria-hidden="true"', "");

const waiting = (a: KeyAgent, counts: AgentCounts | null) => (a.id === "sorter" && counts ? counts.suggestions + counts.questions : 0);

/** The agents at work, with the Guide's ask box. */
export const askForm: Safe = html`<form class="ask" role="search" method="get" action="/guide"><input type="text" name="q" maxlength="200" aria-label="Ask the Guide" placeholder="Where is ...? How do I ...?"><button>Find</button></form>`;
export const agentBar = (counts: AgentCounts | null, ask = true): Safe => html`<div class="agent-bar"><div class="who">${KEY_AGENTS.map((a) => {
  const inner = html`<span class="face"></span> ${a.name}${waiting(a, counts) ? html` <span class="count">${waiting(a, counts)}</span>` : ""}`;
  return html`<a class="agent-${a.id}" href="${a.href}">${inner}</a>`;
})}</div>${ask ? askForm : ""}</div>`;
