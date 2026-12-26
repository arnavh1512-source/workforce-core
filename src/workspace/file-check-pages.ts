import { ageText, alikeText } from "../ingest/any-table.ts";
import { html, type Safe } from "../console/html.ts";
import type { AlikeFile, FileCheck } from "./file-check.ts";

/** "Can we trust this file?" (ADR-0093). Its words are ours, but column, sheet and file names are people's: always escaped. */
export const isDoubtful = (c: FileCheck | null, alike: readonly AlikeFile[]): boolean => !!c && (alike.length > 0 || c.findings.some((f) => f.problem));

/** The day in India, where the companies are. */
export const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

export function checkSection(c: FileCheck | null, alike: readonly AlikeFile[], today: string): Safe {
  const title = html`<h2 id="check">Can we trust this file?</h2>`;
  if (!c) return html`${title}<p class="empty">Not checked yet. It is checked when somebody of its department opens this page.</p>`;
  const age = ageText(c.period, today);
  const problems = [...c.findings.filter((f) => f.problem).map((f) => html`${f.text}`), ...alike.map((a) => html`<a href="/files/${a.id}"><bdi>${a.name}</bdi></a>: ${alikeText(a.name)}`), ...(age ? [html`${age}`] : [])];
  const notes = c.findings.filter((f) => !f.problem);
  const facts = c.rows === null ? "" : html`<p>${c.rows.toLocaleString("en-IN")} ${c.rows === 1 ? "row" : "rows"} read${c.period ? html`, "${c.period.column}" from ${c.period.from} to ${c.period.to}` : ""}.</p>`;
  return html`${title}${facts}
    ${problems.length ? html`<p class="warn">Look at this before you rely on it:</p><ul>${problems.map((p) => html`<li>${p}</li>`)}</ul>`
      : c.rows === null ? html`<p>The agents can read its text. Only Excel and CSV files are checked further.</p>` : html`<p>No problem found. This looks at how the file is made, not at whether its figures are true.</p>`}
    ${notes.length ? html`<p>What the agents do with it:</p><ul>${notes.map((f) => html`<li>${f.text}</li>`)}</ul>` : ""}
    ${problems.length && c.readable ? html`<p>The agents can still use it. An answer that comes from it repeats these points.</p>` : ""}`;
}
