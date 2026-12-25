import { html, Safe, table as plainTable } from "../console/html.ts";
import { BUILDINGS, FACES, ICONS, SIGNS } from "./look/art.ts";

/** The parts every company page is made of (apps/workspace-look/DESIGN.md). Our own drawings, no scripts, no style attributes. */
const svg = (paths: string, cls = "i") => new Safe(`<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${paths}</svg>`);
export const icon = (name: keyof typeof ICONS, cls?: string): Safe => svg(`<path d="${ICONS[name]}"/>`, cls);
export const sign = (slug: string): Safe => svg(SIGNS[slug] ?? `<path d="M3 6h7l2 3h9v10H3z"/>`);
export const building = (slug: string): Safe => new Safe(BUILDINGS[slug] ?? "");
export const face = (who: keyof typeof FACES, big = false): Safe => new Safe(`<span class="face${big ? " big" : ""}">${FACES[who]}</span>`);
export const key = (slug: string): Safe => html`<span class="key d-${slug}">${sign(slug)}</span>`;
export const tag = (slug: string, name: string): Safe => html`<span class="tag d-${slug}">${sign(slug)}${name}</span>`;

const INDIA = "Asia/Kolkata";
const part = (d: Date, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: INDIA, ...o }).format(d);
const dayOf = (d: Date) => part(d, { day: "numeric", month: "long", year: "numeric" });
/** A date in the person's words, India time; the full one on hover and for screen readers. */
export function when(at: string | Date, clock = true): Safe {
  const d = new Date(at);
  const now = new Date();
  const time = part(d, { hour: "2-digit", minute: "2-digit" });
  const day = dayOf(d) === dayOf(now) ? "today" : dayOf(d) === dayOf(new Date(now.getTime() - 86_400_000)) ? "yesterday"
    : part(d, { day: "numeric", month: "short", ...(part(d, { year: "numeric" }) === part(now, { year: "numeric" }) ? {} : { year: "numeric" }) });
  const full = `${dayOf(d)}${clock ? `, ${time} India time` : ""}`;
  return html`<time datetime="${d.toISOString()}" title="${full}">${clock ? `${day}, ${time}` : day}</time>`;
}

const DRAWN = new Set(["pdf", "xlsx", "csv", "docx", "txt", "md", "png", "jpg"]);
/** A file drawn as a sheet with its ending. */
export function fileIcon(kind: string): Safe {
  const k = DRAWN.has(kind) ? kind : "file";
  return new Safe(`<svg class="doc k-${k}" viewBox="0 0 36 44" aria-hidden="true"><path class="paper" d="M3 1h22l8 8v34H3z"/><path class="paper" d="M25 1v8h8"/><rect class="band" x="0" y="23" width="30" height="13" rx="3"/><text x="15" y="32.5" text-anchor="middle">${k.toUpperCase()}</text></svg>`);
}

/** The first letters of a name, for the round badge; works for Hindi names too. */
export function initials(name: string): string {
  const first = (w: string) => [...new Intl.Segmenter().segment(w)][0]?.segment ?? "";
  const words = name.trim().split(/\s+/);
  return (first(words[0] ?? "") + (words.length > 1 ? first(words.at(-1)!) : "")).toUpperCase();
}
export const avatar = (name: string): Safe => html`<span class="avatar" aria-hidden="true">${initials(name)}</span>`;

/** The console's table, with each cell told its column so that a phone can stack the rows. */
export function table(headers: string[], rows: unknown[][]): Safe {
  if (!rows.length) return plainTable(headers, rows);
  // A wide table stacks sooner: seven columns do not fit a small laptop without breaking words.
  return html`<table class="stack-rows${headers.length > 6 ? " many" : ""}"><thead><tr>${headers.map((h) => html`<th>${h}</th>`)}</tr></thead><tbody>${rows.map((r) => html`<tr>${r.map((c, i) => html`<td data-label="${headers[i] ?? ""}">${c}</td>`)}</tr>`)}</tbody></table>`;
}
