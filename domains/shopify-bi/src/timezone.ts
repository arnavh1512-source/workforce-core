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
export { fromLocal, isUtc, localDayOf, toZonedIso } from "../../../src/ingest/time.ts";
import { isUtc, toZonedIso } from "../../../src/ingest/time.ts";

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
