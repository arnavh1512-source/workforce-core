/**
 * HTML for the operator console (shared by every domain, ADR-0033). Everything interpolated into `html` is
 * escaped unless it is already a Safe fragment built by this module. Outside
 * text (customer notes, product names, imported cells, model-written report
 * text) is rendered with `untrusted()`: escaped and visibly labelled.
 * Pages carry no JavaScript at all (CSP script-src 'none').
 */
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

export const CSS = `
body{font:14px/1.45 system-ui,sans-serif;margin:0;color:#111;background:#fafafa}
nav{background:#222;padding:.5rem 1rem;display:flow-root}nav a{color:#eee;margin-right:1rem;text-decoration:none}nav form{display:inline;float:right}
nav details{display:inline}nav summary{display:inline;color:#eee;cursor:pointer;margin-right:1rem}nav details[open]{display:block}nav details a{display:inline-block;padding:.25rem 0}
main{max-width:72rem;margin:1rem auto;padding:0 1rem}
table{border-collapse:collapse;width:100%;margin:.5rem 0 1.5rem;background:#fff}th,td{border:1px solid #ddd;padding:.3rem .5rem;text-align:left;vertical-align:top}
th{background:#f0f0f0}.untrusted{unicode-bidi:isolate;background:#fff4d6;border:1px dashed #c90;padding:0 .2rem;white-space:pre-wrap}
.untrusted::before{content:"untrusted: ";font-size:.75em;color:#963}
.warn{background:#fde8e8;padding:.5rem;border-left:4px solid #c00}.ok{background:#e8f6ea;padding:.5rem;border-left:4px solid #090}
.empty{color:#777}pre{white-space:pre-wrap;background:#fff;border:1px solid #ddd;padding:.5rem}
form.inline{display:inline}label{display:block;margin:.3rem 0}input[type=text],input[type=password],input[type=number],select,textarea{min-width:16rem}
button{padding:.3rem .8rem;margin:.2rem}
.card{background:#fff;border:1px solid #ddd;border-left:6px solid #ddd;border-radius:6px;padding:.1rem 1rem;margin:.7rem 0}.card h2{font-size:1.1rem;margin:.6rem 0 .2rem}.card p{margin:.3rem 0 .6rem}.card p.health:only-child{margin:.6rem 0}
.card.needs{border-left-color:#c00}.card.quiet{border-left-color:#c90}.card.fine{border-left-color:#090}
.health{font-weight:600}.needs .health{color:#a00}.quiet .health{color:#850}.fine .health{color:#060}
fieldset{border:1px solid #ddd;margin:.6rem 0}.ticks label{display:inline-block;min-width:13rem}.reason input{min-width:14rem}td small{display:block;color:#555}
@media(max-width:40rem){table{display:block;overflow-x:auto}input[type=text],input[type=password],input[type=number],select,textarea{min-width:0;max-width:100%}}`;

export type NavItem = readonly [href: string, label: string];

/** The page shell. The nav is given by the console that renders it (core pages plus each domain's registered pages). */
export function layout(title: string, body: Safe, opts: { csrf?: string; user?: string; refreshSeconds?: number; nav?: readonly NavItem[]; more?: readonly NavItem[]; product?: string; top?: Safe; signOut?: string } = {}): string {
  const link = ([href, label]: NavItem) => html`<a href="${href}">${label}</a>`;
  const more = opts.more?.length ? html`<details><summary>More</summary>${opts.more.map(link)}</details>` : "";
  const nav = opts.user
    ? html`<nav>${(opts.nav ?? []).map(link)}${more}<form method="post" action="/logout"><input type="hidden" name="_csrf" value="${opts.csrf ?? ""}"><button>${opts.signOut ?? "Log out"} ${opts.user}</button></form></nav>`
    : html``;
  const refresh = opts.refreshSeconds ? html`<meta http-equiv="refresh" content="${opts.refreshSeconds}">` : "";
  return html`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="robots" content="noindex">${refresh}<title>${title} · ${opts.product ?? "Workforce console"}</title><link rel="stylesheet" href="/static/console.css"></head><body>${nav}${opts.top ?? ""}<main><h1>${title}</h1>${body}</main></body></html>`.value;
}

/** The one way a time is shown: to the minute, in UTC. */
export const when = (at: string | Date) => `${new Date(at).toISOString().slice(0, 16).replace("T", " ")} UTC`;

/** The one form that changes state: always POST, always with the CSRF token. */
export function postForm(csrf: string, action: string, inner: Safe, cls = ""): Safe {
  return html`<form ${cls ? html`class="${cls}" ` : ""}method="post" action="${action}">${csrfField(csrf)}${inner}</form>`;
}

/** Every form that changes state carries the CSRF token. */
export function csrfField(token: string): Safe {
  return html`<input type="hidden" name="_csrf" value="${token}">`;
}
