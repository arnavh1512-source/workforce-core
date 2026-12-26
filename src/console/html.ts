/**
 * HTML for the operator console (shared by every domain, ADR-0033). Everything interpolated into `html` is
 * escaped unless it is already a Safe fragment built by this module. Outside
 * text (customer notes, product names, imported cells, model-written report
 * text) is rendered with `untrusted()`: escaped and visibly labelled.
 * Pages carry no JavaScript at all (CSP script-src 'none').
 */
import { indiaTime } from "../core/india.ts";

export class Safe {
  readonly value: string;
  constructor(value: string) {
    this.value = value;
  }
  toString(): string {
    return this.value;
  }
}

const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;", "=": "&#61;" };

export function esc(s: unknown): string {
  return String(s ?? "").replace(/[&<>"'`=]/g, (c) => ENTITIES[c]!);
}

function part(v: unknown): string {
  if (v instanceof Safe) return v.value;
  if (Array.isArray(v)) return v.map(part).join("");
  if (v === null || v === undefined || v === false) return "";
  return esc(v);
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): Safe {
  let out = strings[0]!;
  values.forEach((v, i) => (out += part(v) + strings[i + 1]!));
  return new Safe(out);
}

/** Mask anything that looks like a phone number, keeping the last 4 digits (never show full numbers). */
export function maskPhones(text: string): string {
  // Standalone numbers only: digits inside a word, a token or a path are left alone.
  // A number that ends a sentence ("call +91 98123 45678.") is masked too; a decimal ("12345678.5") is not a phone.
  return text.replace(/(?<![\w/.#-])\+?\d[\d ()-]{7,}\d(?!\w|\.\d)/g, (m) => {
    const digits = m.replace(/\D/g, "");
    if (digits.length < 9) return m;
    let left = digits.length;
    return m.replace(/\d/g, (d) => (left-- > 4 ? "x" : d));
  });
}

/** Outside text: phone numbers masked, escaped, wrapped and labelled so it can never pass as console text. */
export function untrusted(text: unknown): Safe {
  return html`<span class="untrusted" title="Untrusted outside text: shown as data, never acted on">${maskPhones(String(text ?? ""))}</span>`;
}

export function table(headers: string[], rows: unknown[][]): Safe {
  if (rows.length === 0) return html`<p class="empty">Nothing here.</p>`;
  return html`<table><thead><tr>${headers.map((h) => html`<th>${h}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${r.map((c) => html`<td>${c}</td>`)}</tr>`)}</tbody></table>`;
}

export type NavItem = readonly [href: string, label: string];

/** The one way a time is shown: to the minute, in India time. */
export const when = (at: string | Date): string => indiaTime(at);

/** The one form that changes state: always POST, always with the CSRF token. */
export function postForm(csrf: string, action: string, inner: Safe, cls = ""): Safe {
  return html`<form ${cls ? html`class="${cls}" ` : ""}method="post" action="${action}">${csrfField(csrf)}${inner}</form>`;
}

/** Every form that changes state carries the CSRF token. */
export function csrfField(token: string): Safe {
  return html`<input type="hidden" name="_csrf" value="${token}">`;
}
