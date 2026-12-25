import type { Project } from "../agents/projects.ts";
import { LICENCES } from "../agents/projects.ts";
import { ownerName } from "../console/owner-name.ts";
import { html, type Safe } from "../console/html.ts";
import { when } from "./ui.ts";

/** Free, open-source tools (ADR-0072). Nothing here installs or runs anything. */
export const licenceWords = (p: Pick<Project, "licence">): string => (LICENCES[p.licence] === "free" ? "free to use" : "free with conditions: read them first");
export const SETUP_WORDS: Readonly<Record<Project["setup"], string>> = {
  easy: "a person who is good with computers, following a guide",
  it_person: "an IT person: it needs a server",
  developer: "a developer: it needs building work",
};
/** The addresses that may become links: the listed ones, with or without a last slash, and no other. */
export const sitesOf = (all: readonly Project[]): ReadonlySet<string> => new Set(all.flatMap((p) => (p.off ? [] : [p.site, p.site.replace(/\/$/, ""), `${p.site.replace(/\/$/, "")}/`])));

export function freeToolsPage(department: { slug: string; name: string }, all: readonly Project[]): Safe {
  const on = all.filter((p) => !p.off);
  const own = on.filter((p) => p.department === department.slug);
  const general = on.filter((p) => p.department === "general");
  const facts = (p: Project) => html`<p><strong>${p.name}</strong></p><p>${p.what}</p>
    <p><a href="${p.site}" rel="noopener noreferrer">${p.site}</a></p>
    <p>Licence: ${licenceWords(p)}</p><p>Who can set it up: ${SETUP_WORDS[p.setup]}</p><p>Be careful: ${p.careful}</p>
    <p><small>Last looked at: ${when(`${p.checked}T12:00:00Z`, false)}.</small></p>`;
  return html`<p class="warn">These programs are made by others and free to use, a few only with conditions. We only suggest them: nothing is installed, and we do not check how safe they are. Ask somebody who knows computers before you use one.</p>
    ${own.length || general.length ? "" : html`<p class="empty">There is no list yet.</p>`}
    ${own.map((p) => html`<h2>${p.need}</h2>${facts(p)}`)}
    ${general.length ? html`<h2>For every department</h2>${general.map((p) => html`<h3>${p.need}</h3>${facts(p)}`)}` : ""}
    <p><a href="/help">Want one set up for you? Ask ${ownerName()}.</a></p>
    <p><a href="/d/${department.slug}/tools">Back to Connected tools</a></p>`;
}
