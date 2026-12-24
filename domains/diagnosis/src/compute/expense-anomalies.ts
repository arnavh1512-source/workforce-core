import { RECORD_SCHEMAS, ofType, type RecordType, type StoredRecord } from "../records.ts";
import { bp, ids, type ComputeFn, type ComputeResult, type Figure } from "./result.ts";

export type ExpenseAnomaliesParams = { month: string; minHistoryMonths?: number };

const TRAILING = 6;

type Skipped = ComputeResult["skipped"];

const isDay = (d: string): boolean => {
  const t = Date.parse(`${d}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
};

/** Usable records of one type in id order, so input order never matters. Reasons name fields only, never their content. */
function usable<K extends Exclude<RecordType, "customer">>(records: readonly StoredRecord[], type: K, skipped: Skipped): Array<StoredRecord<K>> {
  const sorted = ofType(records, type)
    .map((r) => ({ r, tie: JSON.stringify(r) }))
    .sort((a, b) => a.r.id - b.r.id || (a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0));
  const out: Array<StoredRecord<K>> = [];
  const seen = new Set<number>();
  for (const { r } of sorted) {
    const parsed = RECORD_SCHEMAS[type].safeParse(r.data);
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? "fields")))].sort();
      skipped.push({ recordId: r.id, why: `Impossible or missing value in: ${fields.join(", ")}` });
    } else if (!isDay((r.data as { date: string }).date)) skipped.push({ recordId: r.id, why: "The date is not a real calendar day" });
    else if (seen.has(r.id)) skipped.push({ recordId: r.id, why: "Another record has the same id" });
    else {
      seen.add(r.id);
      out.push(r);
    }
  }
  return out;
}
const bySkip = (a: Skipped[number], b: Skipped[number]): number => a.recordId - b.recordId || (a.why < b.why ? -1 : a.why > b.why ? 1 : 0);

/** Names that differ only in case or spacing are the same name. */
const norm = (s: string): string => s.trim().replace(/\s+/g, " ").toLowerCase();
/** A name made safe inside a figure key, so two different names never share a key. */
const seg = (s: string): string => s.replace(/[%:|]/g, (c) => `%${c.charCodeAt(0).toString(16)}`);

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

const push = <V>(m: Map<string, V[]>, k: string, v: V): void => {
  const xs = m.get(k);
  if (xs) xs.push(v);
  else m.set(k, [v]);
};

const monthBack = (month: string, n: number): string => {
  const m = Number(month.slice(0, 4)) * 12 + Number(month.slice(5)) - 1 - n;
  return `${String(Math.floor(m / 12)).padStart(4, "0")}-${String((m % 12) + 1).padStart(2, "0")}`;
};

/** Spend by category against the client's own earlier months, and supplier price creep. */
export const computeExpenseAnomalies: ComputeFn<ExpenseAnomaliesParams> = (records, params) => {
  const { month } = params;
  const min = params.minHistoryMonths ?? 3;
  const skipped: Skipped = [];
  const notes: string[] = [];
  const figures: Figure[] = [];
  const monthOk = /^\d{4}-(0[1-9]|1[0-2])$/.test(month) && Number(month.slice(0, 4)) > 0;
  const minOk = Number.isInteger(min) && min >= 1 && min <= TRAILING;
  const badParams = !monthOk ? "The month asked for is not a real month" : !minOk ? `minHistoryMonths must be a whole number from 1 to ${TRAILING}` : null;

  type Tx = StoredRecord<"transaction">;
  const byMonth = new Map<string, Tx[]>();
  for (const t of usable(records, "transaction", skipped)) {
    push(byMonth, t.data.date.slice(0, 7), t);
  }
  const trailing = badParams ? [] : Array.from({ length: TRAILING }, (_, i) => monthBack(month, TRAILING - i));
  // A month with no transactions at all is a gap in the data, never a month of zero spend.
  const history = trailing.filter((m) => byMonth.has(m));
  const gaps = trailing.filter((m) => !byMonth.has(m));
  const current = badParams ? [] : (byMonth.get(month) ?? []);
  const catOf = (t: Tx): string => norm(t.data.category ?? "") || "uncategorised";
  const out = (xs: readonly Tx[]): Tx[] => xs.filter((t) => t.data.amount < 0);
  const spendOf = (xs: readonly Tx[]): number => xs.reduce((s, t) => s - t.data.amount, 0);
  const idsOf = (xs: readonly Tx[]): number[] => xs.map((t) => t.id);

  const noMonth = badParams ?? (current.length === 0 ? `No transactions on file for ${month}` : null);
  const noHistory = badParams ?? (history.length < min ? `Only ${history.length} of the ${TRAILING} earlier months have transactions; ${min} needed` : null);
  const put = (key: string, label: string, unit: Figure["unit"], value: number, recordIds: Iterable<number>, unknown: string | null): void => {
    figures.push(unknown ? { key, label, value: null, unit, recordIds: ids(recordIds), unknown } : { key, label, value, unit, recordIds: ids(recordIds) });
  };

  const currentOut = out(current);
  put("total_outgoing", `Total outgoing in ${month}`, "paise", spendOf(currentOut), idsOf(currentOut.length ? currentOut : current), noMonth);

  // Group once: category -> month -> its outgoing transactions.
  const groups = new Map<string, Map<string, Tx[]>>();
  for (const m of badParams ? [] : [...history, month])
    for (const t of out(byMonth.get(m) ?? [])) {
      const g = groups.get(catOf(t)) ?? new Map<string, Tx[]>();
      push(g, m, t);
      groups.set(catOf(t), g);
    }
  let flagged = 0;
  let flagIds: number[] = [];
  const perCategory: Figure[] = [];
  for (const cat of [...groups.keys()].sort()) {
    const g = groups.get(cat)!;
    // No spend in a month that has other transactions is a real zero; it rests on that month's records.
    const evidence = (m: string): number[] => idsOf(g.get(m) ?? byMonth.get(m) ?? []);
    const past = history.map((m) => spendOf(g.get(m) ?? []));
    const spend = spendOf(g.get(month) ?? []);
    const med = past.length ? median(past) : 0;
    const mad = past.length ? median(past.map((x) => Math.abs(x - med))) : 0;
    // Spend is whole paise, so "above the limit" and "above the limit rounded down" are the same test.
    const limit = Math.floor(med + Math.max((3 * 14_826 * mad) / 10_000, med / 5));
    const pastIds = history.flatMap(evidence);
    const nowIds = evidence(month);
    const isFlagged = spend > limit;
    const unknown = noMonth ?? noHistory;
    if (!unknown && isFlagged) {
      flagged += 1;
      flagIds = flagIds.concat(pastIds, nowIds);
    }
    const key = `category:${seg(cat)}`;
    const before = figures.length;
    put(`${key}:spend`, `Spend on ${cat} in ${month}`, "paise", spend, nowIds, noMonth);
    put(`${key}:median`, `Usual monthly spend on ${cat} (median of ${history.length} earlier months)`, "paise", Math.round(med), pastIds, noHistory);
    put(`${key}:threshold`, `Spend on ${cat} above this is unusual`, "paise", limit, pastIds, noHistory);
    put(`${key}:excess`, `Spend on ${cat} above (or below) the usual month`, "paise", spend - Math.round(med), [...pastIds, ...nowIds], unknown);
    put(`${key}:flagged`, `Spend on ${cat} is unusually high (1 yes, 0 no)`, "count", isFlagged ? 1 : 0, [...pastIds, ...nowIds], unknown);
    perCategory.push(...figures.splice(before));
    if (!unknown && isFlagged && med === 0) notes.push(`"${cat}" is flagged because the usual month has no spend on it.`);
  }
  const allIds = [...history, month].flatMap((m) => idsOf(byMonth.get(m) ?? []));
  put("flagged_count", `Categories with unusually high spend in ${month}`, "count", flagged, flagged ? flagIds : badParams ? [] : allIds, noMonth ?? noHistory);
  figures.push(...perCategory);

  // Supplier price creep over the same months.
  const window = new Set([...trailing, month]);
  const pairs = new Map<string, { supplier: string; item: string; rows: Array<{ id: number; date: string; price: number }> }>();
  for (const r of usable(records, "item", skipped)) {
    const d = r.data;
    if (badParams || d.kind !== "purchase" || !window.has(d.date.slice(0, 7))) continue;
    const price = d.unitPrice ?? d.unitCost;
    const supplier = norm(d.supplier ?? "");
    const why = price === null ? "Purchase has no price, so it is left out of the price comparison" : price <= 0 ? "Purchase price is not above zero" : !supplier ? "Purchase has no supplier, so its price cannot be compared" : null;
    if (why || price === null) {
      skipped.push({ recordId: r.id, why: why ?? "" });
      continue;
    }
    const item = norm(d.name);
    const key = `price:${seg(supplier)}|${seg(item)}`;
    const p = pairs.get(key) ?? { supplier, item, rows: [] };
    p.rows.push({ id: r.id, date: d.date, price });
    pairs.set(key, p);
  }
  let compared = 0;
  const rises: number[] = [];
  let riseCount = 0;
  const comparedIds: number[] = [];
  const priceFigures: Figure[] = [];
  for (const key of [...pairs.keys()].sort()) {
    const { supplier, item, rows } = pairs.get(key)!;
    const days = [...new Set(rows.map((r) => r.date))].sort();
    const on = (d: string) => rows.filter((r) => r.date === d);
    const [first, last] = [on(days[0]!), on(days.at(-1)!)];
    const [p0, p1] = [Math.round(median(first.map((r) => r.price))), Math.round(median(last.map((r) => r.price)))];
    const used = [...first, ...last].map((r) => r.id);
    const one = days.length < 2 ? "Bought on only one day; two different days are needed" : null;
    if (!one) {
      compared += 1;
      comparedIds.push(...used);
      if (p1 > p0) {
        riseCount += 1;
        rises.push(...used);
      }
    }
    const before = figures.length;
    put(`${key}:first`, `First price of ${item} from ${supplier} (${days[0]})`, "paise", p0, first.map((r) => r.id), null);
    put(`${key}:latest`, `Latest price of ${item} from ${supplier} (${days.at(-1)})`, "paise", p1, last.map((r) => r.id), null);
    put(`${key}:change`, `Price change of ${item} from ${supplier}`, "bp", (bp(p1 - p0, p0) ?? 0) + 0, used, one);
    priceFigures.push(...figures.splice(before));
  }
  put("price_rise_count", "Supplier prices that went up", "count", riseCount, riseCount ? rises : comparedIds, badParams ?? (compared === 0 ? "No item was bought from the same supplier on two different days" : null));
  figures.push(...priceFigures);

  if (!badParams && gaps.length) notes.push(`No transactions on file for ${gaps.join(", ")}: treated as missing, not as zero.`);
  const n = history.length;
  return {
    tool: "computeExpenseAnomalies",
    params: { month, minHistoryMonths: min },
    figures,
    confidence:
      noMonth || noHistory
        ? { level: "low", reason: (noMonth ?? noHistory)! }
        : { level: n >= TRAILING ? "high" : n >= 3 ? "medium" : "low", reason: `Compared with ${n} earlier month${n === 1 ? "" : "s"} of the client's own spend` },
    assumptions: [
      "Unusual means above the median by more than the larger of 3 x 1.4826 x the median absolute deviation and 20% of the median.",
      "A month with some transactions is taken as fully recorded, so no spend on a category in it is a real zero.",
      "Refunds are not netted off, and fees held in a separate column are not added.",
      "When an item was bought more than once on a day, that day's median price is used.",
    ],
    skipped: skipped.sort(bySkip),
    notes,
  };
};
