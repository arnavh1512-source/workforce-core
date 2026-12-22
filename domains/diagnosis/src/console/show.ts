import type { Pool } from "pg";
import { humanRead } from "../../../../src/console/db.ts";
import { html, untrusted, type Safe } from "../../../../src/console/html.ts";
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

export type Clients = () => Promise<string[]>;
/** The clients the console knows; without that list, the ones that already have files. */
export const clientList = (pool: Pool, given?: () => string[]): Clients => async () =>
  given ? [...given()].sort() : humanRead(pool, async (q) => (await q.query(`SELECT DISTINCT project_id FROM wf.diag_sources ORDER BY project_id`)).rows.map((r) => r.project_id as string));
export const notFound = (c: PageContext, what: string): void => c.page("Not found", html`<p class="warn">No such ${what}.</p><p><a href="/diagnosis">Diagnosis</a></p>`, 404);
