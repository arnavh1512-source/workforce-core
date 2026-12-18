/**
 * Time zones for imported files (ADR-0035): a date written without a zone is
 * the client's local time. Moved from the Shopify BI domain unchanged so every
 * domain's importers share it.
 */
export function isUtc(timeZone: string): boolean {
  return timeZone === "UTC" || timeZone === "Etc/UTC" || timeZone === "Etc/GMT";
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function parts(t: number, timeZone: string): Record<string, number> {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
    formatters.set(timeZone, f);
  }
  const out: Record<string, number> = {};
  for (const p of f.formatToParts(new Date(t))) if (p.type !== "literal") out[p.type] = Number(p.value);
  return out;
}

/** The same instant, written in the zone's offset. Throws on a timestamp that does not parse (never guesses). */
export function toZonedIso(iso: string, timeZone: string): string {
  const t = Date.parse(iso);
  if (Number.isNaN(t)) throw new Error(`not a timestamp: ${JSON.stringify(iso.slice(0, 40))}`);
  const p = parts(t, timeZone);
  const wall = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
  const offsetMin = Math.round((wall - Math.floor(t / 1000) * 1000) / 60000);
  const sign = offsetMin < 0 ? "-" : "+";
  const a = Math.abs(offsetMin);
  const pad = (n: number, w = 2) => String(n).padStart(w, "0");
  const ms = pad(((t % 1000) + 1000) % 1000, 3);
  return `${p.year}-${pad(p.month!)}-${pad(p.day!)}T${pad(p.hour!)}:${pad(p.minute!)}:${pad(p.second!)}.${ms}${sign}${pad(Math.floor(a / 60))}:${pad(a % 60)}`;
}

/** The instant of a wall-clock time in the zone (for dates written without a zone). */
export function fromLocal(y: number, mo: number, d: number, h: number, mi: number, s: number, timeZone: string): string {
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  let t = wall;
  for (let i = 0; i < 3; i++) {
    const p = parts(t, timeZone);
    const shown = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
    t += wall - shown;
  }
  return new Date(t).toISOString();
}

/** The client's local day of an instant. */
export function localDayOf(iso: string, timeZone: string): string {
  return toZonedIso(iso, timeZone).slice(0, 10);
}
