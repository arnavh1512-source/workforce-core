import { ofType, RECORD_SCHEMAS, type StoredRecord } from "../records.ts";
import { bp, ids, type ComputeFn, type Confidence, type Figure } from "./result.ts";

export type RepeatRateParams = { from: string; to: string };

const WINDOWS = [30, 60, 90] as const;
const LOW_SAMPLE = 10;

/** A real calendar day (the schema only checks the shape, so 31 February passes it). */
function realDay(day: unknown): day is string {
  if (typeof day !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return false;
  const t = Date.parse(`${day}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === day;
}

/** Why a record cannot be used, or null. Names the field, never its content. */
function problem(r: StoredRecord): string | null {
  const parsed = RECORD_SCHEMAS[r.type].safeParse(r.data);
  if (!parsed.success) return `invalid ${parsed.error.issues[0]?.path.join(".") || "record"}`;
  return "date" in r.data && !realDay(r.data.date) ? "date is not a real calendar day" : null;
}

const dayNumber = (day: string): number => Date.parse(`${day}T00:00:00Z`) / 86_400_000;

type Visit = { id: number; day: number; date: string };
type Customer = { first: number; month: string; visits: Visit[] };

/** Share of new customers who come back within 30, 60 and 90 days. */
export const computeRepeatRate: ComputeFn<RepeatRateParams> = (records, { from, to }) => {
  const skipped: Array<{ recordId: number; why: string }> = [];
  const notes: string[] = [];
  const periodOk = realDay(from) && realDay(to) && from <= to;
  if (!periodOk) notes.push("The period is not valid, so nothing could be computed.");

  const byRef = new Map<string, Visit[]>();
  let anonymous = 0;
  let visits = 0;
  for (const r of periodOk ? [...ofType(records, "item"), ...ofType(records, "appointment")] : []) {
    // Only a sale or an attended appointment is a visit.
    if (r.type === "item" && ["purchase", "wastage", "stock"].includes(r.data?.kind)) continue;
    if (r.type === "appointment" && ["no_show", "cancelled", "unknown"].includes(r.data?.status)) continue;
    if (realDay(r.data?.date) && (r.data.date < from || r.data.date > to)) continue;
    const why = problem(r);
    if (why) {
      skipped.push({ recordId: r.id, why });
      continue;
    }
    visits++;
    const ref = r.data.customerRef?.trim();
    if (!ref) {
      anonymous++;
      skipped.push({ recordId: r.id, why: "no customer reference, so the visit cannot be tied to a customer" });
      continue;
    }
    const list = byRef.get(ref) ?? [];
    list.push({ id: r.id, day: dayNumber(r.data.date), date: r.data.date });
    byRef.set(ref, list);
  }

  const customers: Customer[] = [...byRef.values()].map((list) => {
    const first = list.reduce((a, b) => (b.day < a.day ? b : a));
    return { first: first.day, month: first.date.slice(0, 7), visits: list };
  });
  const last = periodOk ? dayNumber(to) : 0;
  const none = customers.length === 0 ? "no visits with a customer reference in the period" : undefined;
  const visitIds = (list: Customer[], days = Infinity): number[] => ids(list.flatMap((c) => c.visits.filter((v) => v.day - c.first <= days).map((v) => v.id)));

  const figures: Figure[] = [];
  const eligibleCounts: number[] = [];
  const add = (prefix: string, where: string, group: Customer[]): void => {
    figures.push({ key: `${prefix}customers`, label: `Customers${where}`, value: none ? null : group.length, unit: "count", recordIds: visitIds(group), ...(none ? { unknown: none } : {}) });
    for (const days of WINDOWS) {
      const eligible = group.filter((c) => c.first + days <= last);
      const excluded = group.filter((c) => c.first + days > last);
      // A later day only: several records on the first day are one visit.
      const returned = eligible.filter((c) => c.visits.some((v) => v.day > c.first && v.day - c.first <= days));
      const unknown = none ?? (eligible.length === 0 ? `no customer's ${days} days have fully passed by ${to}` : undefined);
      const low = eligible.length < LOW_SAMPLE ? ", low sample" : "";
      figures.push(
        { key: `${prefix}repeat_${days}d`, label: `Came back within ${days} days${where} (${returned.length} of ${eligible.length}${low}; ${excluded.length} excluded, too recent)`, value: unknown ? null : bp(returned.length, eligible.length), unit: "bp", recordIds: visitIds(eligible, days), ...(unknown ? { unknown } : {}) },
        { key: `${prefix}excluded_${days}d`, label: `Customers too recent to judge at ${days} days${where}`, value: none ? null : excluded.length, unit: "count", recordIds: visitIds(excluded.length ? excluded : group, 0), ...(none ? { unknown: none } : {}) },
      );
      if (prefix === "") {
        eligibleCounts.push(eligible.length);
        if (excluded.length) notes.push(`${excluded.length} customer${excluded.length === 1 ? "" : "s"} left out of the ${days}-day rate: their ${days} days had not passed by ${to}.`);
      }
    }
  };
  add("", "", customers);
  for (const month of [...new Set(customers.map((c) => c.month))].sort()) add(`cohort:${month}:`, `, first visit ${month}`, customers.filter((c) => c.month === month));

  if (anonymous) notes.push(`${anonymous} of ${visits} visits have no customer reference and are left out.`);
  const least = Math.min(...eligibleCounts);
  const basis = `${eligibleCounts.join(", ")} customers could be judged at ${WINDOWS.join(", ")} days`;
  const confidence: Confidence =
    least < 30 ? { level: "low", reason: `${basis}; fewer than 30 is a thin sample.` }
    : anonymous * 2 > visits ? { level: "low", reason: `${basis}, but more than half of visits have no customer reference.` }
    : { level: least < 100 ? "medium" : "high", reason: `${basis}.` };
  const assumptions = [
    `A customer's first visit is their first between ${from} and ${to}; someone who came before that counts as new.`,
    "The records cover every visit up to the end of the period.",
    "The same customer reference is the same person.",
  ];
  skipped.sort((a, b) => a.recordId - b.recordId);
  return { tool: "repeat-rate", params: { from, to, windowDaysA: 30, windowDaysB: 60, windowDaysC: 90 }, figures, confidence, assumptions, skipped, notes };
};
