import type { Pool } from "pg";
import { humanRead } from "../../../../src/console/db.ts";
import { html, table, untrusted, type Safe } from "../../../../src/console/html.ts";
import type { PageContext } from "../../../../src/console/pages.ts";
import type { Unit } from "../compute/result.ts";
import { clean } from "../ingest/common.ts";
import { display } from "../team/types.ts";

/**
 * How the Diagnosis pages show things (ADR-0033, ADR-0036). Text from files
 * and agents is masked again here (accounts, cards, IDs, phones), escaped and
 * labelled; money and counts have one form, display(). Stored JSON was written
 * by agents or old code, so nothing about its shape is assumed.
 */
export const UUID = "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";
export const PROJECT = "([a-z][a-z0-9-]{1,40})";
const IS_UUID = new RegExp(`^${UUID}$`);
const UNITS: readonly string[] = ["paise", "count", "bp", "months", "days"] satisfies Unit[];
const MONEY = new Set(["amount", "balance", "fee", "total", "tax", "unitPrice", "unitCost", "openingBalance"]);

export type Obj = Record<string, unknown>;
export const obj = (v: unknown): Obj => (v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
export const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

/** Also a long number stuck to a word ("MOB9876543210"), which clean() leaves alone: on a page, masking too much is the safe side. */
const maskGlued = (s: string): string => s.replace(/(?<![\d₹.,])\d{9,}(?!\d|\.\d)/g, (m) => `${"X".repeat(m.length - 4)}${m.slice(-4)}`);
/** Text a person types here, masked before it is stored. */
export const masked = (s: string): string => maskGlued(clean(wellFormed(s)));
/** Outside text: masked, escaped and labelled. */
export const outside = (v: unknown): Safe => untrusted(maskGlued(clean(typeof v === "string" ? v : v === null || v === undefined ? "" : typeof v === "object" ? JSON.stringify(v) : String(v))));
/** Text cut in the middle of an emoji leaves half a surrogate pair, which neither a URL nor Postgres accepts. */
export const wellFormed = (s: string): string => s.replace(/\p{Surrogate}/gu, "\uFFFD");
/** A number in its one written form; anything else is unknown, never zero. */
export const amount = (value: unknown, unit: unknown = "paise"): string =>
  typeof value === "number" && Number.isFinite(value) ? (UNITS.includes(String(unit)) ? display({ value, unit: unit as Unit }) : `${value} (unit not recorded)`) : "unknown";
export const when = (d: unknown): string => (d instanceof Date ? `${d.toISOString().slice(0, 16).replace("T", " ")} UTC` : String(d ?? "-"));
export const items = (xs: unknown[]): Safe => (xs.length ? html`<ul>${xs.map((x) => html`<li>${x}</li>`)}</ul>` : html`-`);

/** One record or parameter list as "field: value". */
export function fields(data: unknown): Safe {
  return html`${Object.entries(obj(data)).map(([k, v], i) => html`${i ? " · " : ""}${outsideName(k)}: ${v === null ? "unknown" : MONEY.has(k) ? amount(v) : typeof v === "number" || typeof v === "boolean" ? String(v) : outside(v)}`)}`;
}
const outsideName = (k: string): unknown => (/^[A-Za-z][A-Za-z_]{0,40}$/.test(k) ? k : outside(k));

export function evidenceLink(client: string, ref: unknown, text?: unknown): Safe {
  const r = obj(ref);
  const id = String(r.resultId ?? "");
  const key = typeof r.key === "string" ? r.key : "";
  if (!IS_UUID.test(id)) return html`(no evidence recorded)`;
  return html`<a href="/diagnosis/evidence/${client}/${id}${key ? html`?key=${encodeURIComponent(wellFormed(key))}` : ""}">${text ?? html`evidence ${key ? outside(key) : ""}`}</a>`;
}
export const findingLink = (client: string, runId: string, id: unknown, text: string): Safe =>
  IS_UUID.test(String(id ?? "")) ? html`<a href="/diagnosis/runs/${client}/${runId}#f-${String(id)}">${text}</a>` : html`-`;

/** A comparison and what it rests on. An outside page is shown as text, never as a link to click. */
export function comparisons(client: string, v: unknown): Safe | string {
  const xs = list(v).map(obj);
  return xs.length ? items(xs.map((x) => {
    const b = obj(x.basis);
    return html`Comparison: ${outside(x.text)} (${b.resultId ? evidenceLink(client, b) : html`source: ${outside(`${String(b.title ?? "not given")} ${String(b.url ?? "")}`)}`})`;
  })) : "";
}

/** Entries on file more than once: which rows, how much, and why one is only possible. Information only: there is nothing to press. */
export function duplicates(v: unknown): Safe {
  const d = obj(v);
  const part = (title: string, x: Obj, note: string): Safe => {
    const groups = list(x.list).map(obj), changes = list(x.changes).map(obj);
    if (x.unknown) return html`<h3>${title}</h3><p>Not worked out: ${outside(x.unknown)}.</p>`;
    if (!groups.length) return html`<h3>${title}</h3><p class="empty">None found.</p>`;
    const more = Number(x.groups) - groups.length;
    return html`<h3>${title}: ${amount(x.groups, "count")}, extra copies worth ${amount(x.atStake)}</h3><p>${note}</p>
      ${table(["What", "Number", "Party", "Amount", "Extra copies", "Rows", "Why it is not certain"], groups.map((g) => {
        const copies = list(g.copies).map(obj), hidden = Number(g.onFile) - copies.length;
        return [String(g.kind ?? "").replaceAll("_", " "), g.number ? outside(g.number) : "-", g.party ? outside(g.party) : "-", amount(g.amount), amount(g.atStake),
          items([...copies.map((c) => html`${outside(c.date)}: ${list(c.rows).map(obj).map((r, i) => html`${i ? ", " : ""}${outside(r.file)} row ${amount(r.row, "count")}`)}`), ...(hidden > 0 ? [`and ${amount(hidden, "count")} more`] : [])]),
          list(g.why).length ? items(list(g.why).map(outside)) : "-"];
      }))}
      ${more > 0 ? html`<p>${amount(more, "count")} more are in the total but not listed.</p>` : ""}
      ${changes.length ? html`<p>Figures that would be different without the extra copies:</p>${table(["Figure", "Now", "Without them"], changes.map((c) => [outside(c.label), amount(c.now, c.unit), amount(c.without, c.unit)]))}` : ""}
      ${Number(x.moreChanges) > 0 ? html`<p>${amount(x.moreChanges, "count")} more figures would change.</p>` : ""}`;
  };
  return html`<p>Nothing was removed or corrected: every figure still counts every row. The first copy is taken as the real one only to work out these amounts.</p>
    ${part("Certain duplicates", obj(d.certain), "The same number, party and amount. This says the entry is on file more than once, not that money was paid twice.")}
    ${part("Possible duplicates", obj(d.possible), "A question for you, not a fact: two real entries can look like this.")}
    ${list(d.notes).length ? items(list(d.notes).map(outside)) : ""}`;
}

export type Clients = () => Promise<string[]>;
/** The clients the console knows; without that list, the ones Diagnosis holds anything about (reports can outlive files). */
export const clientList = (pool: Pool, given?: () => string[]): Clients => async () =>
  given ? [...given()].sort() : humanRead(pool, async (q) => (await q.query(`SELECT project_id FROM wf.diag_sources UNION SELECT project_id FROM wf.diag_reports UNION SELECT project_id FROM wf.diag_consents UNION SELECT project_id FROM wf.diag_deletions ORDER BY project_id`)).rows.map((r) => r.project_id as string));
export const notFound = (c: PageContext, what: string): void => c.page("Not found", html`<p class="warn">No such ${what}.</p><p><a href="/diagnosis">Diagnosis</a></p>`, 404);
