import { addDays, type DayRange } from "./model.ts";
import { isUnavailable, type ClientSources, type Result } from "./sources.ts";

/**
 * Review C7: a client's day is its own local day. Sources answer by UTC day,
 * so for a client in another zone every fetch is widened by one day each side,
 * each timestamp is rewritten as the same instant in the client's offset
 * ("2026-11-16T03:00:00.000+05:30"), and records are kept by that local day.
 * The first ten characters of a rewritten timestamp are the local day, so the
 * computations, read tools, verifier and scheduler all count local days
 * without change. Day-only rows (ads, traffic, settlements) are already in the
 * client's days and are not touched. A UTC client is left exactly as it was.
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

const widen = (r: DayRange): DayRange => ({ from: addDays(r.from, -1), to: addDays(r.to, 1) });
const within = (day: string, r: DayRange) => day >= r.from && day <= r.to;

function rangeRead<T>(fetch: (r: DayRange) => Promise<Result<T>>, rewrite: (x: T) => T, day: (x: T) => string) {
  return async (r: DayRange): Promise<Result<T>> => {
    const got = await fetch(widen(r));
    if (isUnavailable(got)) return got;
    return got.map(rewrite).filter((x) => within(day(x), r));
  };
}

export function localizeSources(s: ClientSources, timeZone: string): ClientSources {
  if (isUtc(timeZone)) return s;
  const z = (iso: string) => toZonedIso(iso, timeZone);
  const out: ClientSources = { ...s };
  if (s.shopify) {
    const sh = s.shopify;
    out.shopify = {
      ...(sh.absentOrderFields ? { absentOrderFields: () => sh.absentOrderFields!() } : {}),
      orders: rangeRead((r) => sh.orders(r), (o) => ({ ...o, createdAt: z(o.createdAt) }), (o) => o.createdAt.slice(0, 10)),
      abandonedCheckouts: rangeRead((r) => sh.abandonedCheckouts(r), (a) => ({ ...a, createdAt: z(a.createdAt) }), (a) => a.createdAt.slice(0, 10)),
      products: async () => {
        const got = await sh.products();
        return isUnavailable(got) ? got : got.map((p) => ({ ...p, createdAt: z(p.createdAt) }));
      },
      customers: async () => {
        const got = await sh.customers();
        return isUnavailable(got) ? got : got.map((c) => ({ ...c, firstOrderAt: z(c.firstOrderAt) }));
      },
    };
  }
  if (s.courier) {
    const co = s.courier;
    out.courier = { shipments: rangeRead((r) => co.shipments(r), (x) => ({ ...x, createdAt: z(x.createdAt) }), (x) => x.createdAt.slice(0, 10)) };
  }
  return out;
}
