/**
 * The plain home of the owner's console (docs/design-console.md): a greeting, what needs the owner,
 * then what the other pages bring (the companies and their work). It is the full equivalent of the
 * owner's town for phones, slow computers and screen readers, so it says everything in words.
 */
import { html, Safe } from "./html.ts";
import type { HomePart, Need, Waiting } from "./pages.ts";
import { icon } from "./frame.ts";

/** The console is used in India: the greeting goes by that clock. */
export function greeting(name: string, now = new Date()): string {
  const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", hourCycle: "h23" }).format(now));
  return `Good ${hour < 12 ? "morning" : hour < 17 ? "afternoon" : "evening"}, ${name}`;
}

const SHOWN = 6;
const ORDER = ["/help", "/owner", "/maker", "/backups"];
const line = (n: Need) => html`<li>${icon("warn")}<a href="${n.href}">${n.text}</a></li>`;

/** What waits, each in one sentence with one link. A long list folds after the first few. */
export function needsYou(needs: readonly Need[]): Safe {
  if (!needs.length) return html`<section class="needs-you calm"><h2>Needs you</h2><p>${icon("check")}Nothing waits for you.</p></section>`;
  const rest = needs.slice(SHOWN);
  return html`<section class="needs-you"><h2>Needs you <span class="count">${needs.length}</span></h2><ul>${needs.slice(0, SHOWN).map(line)}</ul>
    ${rest.length ? html`<details><summary>${rest.length} more</summary><ul>${rest.map(line)}</ul></details>` : ""}</section>`;
}

/**
 * `waiting`: the lines every set of pages says for itself (help, feedback, agent requests, backups).
 * `parts`: what the pages bring to the home. `notes` and `own`: what the console says about its own work.
 */
export function homeBody(o: { waiting: readonly Waiting[]; parts: readonly HomePart[]; notes: Safe; own: Safe }): Safe {
  // Companies with a problem first, then help, feedback, agent requests and backups.
  const place = (href: string) => { const i = ORDER.indexOf(href); return i < 0 ? ORDER.length : i; };
  const waiting = [...o.waiting].sort((a, b) => place(a.href) - place(b.href));
  const needs = [...o.parts.flatMap((p) => p.needs), ...waiting.map((w) => ({ href: w.href, text: `${w.label}: ${w.count}` }))];
  return html`${o.notes}${needsYou(needs)}${o.parts.map((p) => html`${p.companies}${p.work}`)}${o.own}`;
}
