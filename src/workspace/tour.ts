import { isPractice } from "./practice.ts";
import { TOUR, TOUR_HELP, type StopId, type Words } from "./guide-words.ts";
import type { Me } from "./store.ts";

/** The tour's stops for this person (ADR-0061): only pages they can open. */
export type Stop = Words & { id: StopId; href: string };
const ORDER: readonly StopId[] = ["home", "departments", "ask", "outcome", "people", "money", "stop"];

export function stopsFor(me: Pick<Me, "isAdmin" | "departments">): Stop[] {
  const first = me.departments.find((d) => isPractice(d.slug)) ?? me.departments[0];
  const href: Partial<Record<StopId, string>> = {
    home: "/", departments: "/meet",
    ...(first ? { ask: `/d/${first.slug}/ask`, outcome: "/outcome" } : {}),
    ...(me.isAdmin ? { people: "/people", money: "/ai-key", stop: "/stop" } : { stop: "/help" }),
  };
  return ORDER.filter((id) => href[id]).map((id) => ({ id, href: href[id]!, ...(id === "stop" && !me.isAdmin ? TOUR_HELP : TOUR[id]) }));
}

/** Where a stored step stands among my stops: a step I no longer have gives the next one I do have. */
export function at(stops: Stop[], step: string): number {
  const from = Math.max(0, ORDER.indexOf(step as StopId));
  const i = stops.findIndex((s) => ORDER.indexOf(s.id) >= from);
  return i < 0 ? stops.length - 1 : i;
}
