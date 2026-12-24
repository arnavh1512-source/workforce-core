import { ofType, RECORD_SCHEMAS, type StoredRecord } from "../records.ts";
import { ids, type ComputeFn, type Confidence, type Figure } from "./result.ts";

export type CashRunwayParams = { /** paise in hand on asOf */ openingBalance: number | null; asOf: string };

const WINDOW = 6;
const NOT_BURNING = "not burning cash";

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

const monthIndex = (day: string): number => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
const monthName = (i: number): string => `${String(Math.floor(i / 12)).padStart(4, "0")}-${String((i % 12) + 1).padStart(2, "0")}`;
/** Half away from zero, never -0. */
const round = (v: number): number => Math.sign(v) * Math.round(Math.abs(v)) + 0;

type Tx = StoredRecord<"transaction">;

/**
 * The transaction that closes the last day. Statements run oldest-first or
 * newest-first, so on a day with several rows follow the running balance: the
 * closing row is the one no other row starts from. If that does not settle it,
 * the highest id.
 */
function lastTransaction(txs: Tx[]): Tx | undefined {
  const lastDay = txs.reduce((d, t) => (t.data.date > d ? t.data.date : d), "");
  const day = txs.filter((t) => t.data.date === lastDay).sort((a, b) => b.id - a.id);
  if (day.length > 1 && day.every((t) => t.data.balance !== null)) {
    const starts = new Set(day.map((t) => t.data.balance! - t.data.amount));
    const closing = day.filter((t) => !starts.has(t.data.balance!));
    if (closing.length === 1) return closing[0];
  }
  return day[0];
}

/** How many months the cash lasts at the client's own recent burn. */
export const computeCashRunway: ComputeFn<CashRunwayParams> = (records, { openingBalance, asOf }) => {
  const skipped: Array<{ recordId: number; why: string }> = [];
  const notes: string[] = [];
  const txs: Tx[] = [];
  if (!realDay(asOf)) notes.push("asOf is not a real calendar day, so nothing could be computed.");
  else {
    for (const r of ofType(records, "transaction")) {
      if (realDay(r.data?.date) && r.data.date > asOf) continue;
      const why = problem(r);
      if (why) skipped.push({ recordId: r.id, why });
      else txs.push(r);
    }
  }

  // asOf's own month is never complete.
  const end = realDay(asOf) ? monthIndex(asOf) : 0;
  const months = new Map<number, { net: number; ids: number[] }>();
  for (const t of txs) {
    const m = monthIndex(t.data.date);
    if (m >= end) continue;
    const month = months.get(m) ?? { net: 0, ids: [] };
    month.net += t.data.amount;
    month.ids.push(t.id);
    months.set(m, month);
  }
  const known = [...months.keys()].sort((a, b) => a - b);
  const window = known.filter((m) => m >= end - WINDOW);

  // A month without transactions is missing data, not a month of zero.
  const gaps: string[] = [];
  let windowGaps = 0;
  known.forEach((m, i) => {
    const next = known[i + 1] ?? end;
    if (next - m < 2) return;
    gaps.push(next - m === 2 ? monthName(m + 1) : `${monthName(m + 1)} to ${monthName(next - 1)}`);
    windowGaps += next - Math.max(m + 1, end - WINDOW) > 0 ? next - Math.max(m + 1, end - WINDOW) : 0;
  });
  if (gaps.length > 0) notes.push(`Gap: no usable transactions in ${gaps.join(", ")}. Left out of the average, not counted as zero.`);
  if (window.length > 0 && window[0] === known[0]) notes.push(`${monthName(window[0]!)} is the first month in the data and may be only part of a month.`);

  const figures: Figure[] = known.map((m) => ({ key: `net:${monthName(m)}`, label: `Net cash movement, ${monthName(m)}`, value: months.get(m)!.net + 0, unit: "paise", recordIds: ids(months.get(m)!.ids) }));

  const windowIds = ids(window.flatMap((m) => months.get(m)!.ids));
  const net = window.reduce((sum, m) => sum + months.get(m)!.net, 0);
  const noMonths = `no transactions in the ${WINDOW} complete months before asOf`;
  figures.push({ key: "avg_net", label: `Average monthly net, last ${window.length} complete months with data`, value: window.length ? round(net / window.length) : null, unit: "paise", recordIds: windowIds, ...(window.length ? {} : { unknown: noMonths }) });
  const burnUnknown = window.length === 0 ? noMonths : net >= 0 ? NOT_BURNING : undefined;
  figures.push({ key: "burn", label: "Average monthly burn", value: burnUnknown ? null : round(-net / window.length), unit: "paise", recordIds: windowIds, ...(burnUnknown ? { unknown: burnUnknown } : {}) });

  const assumptions = [
    "Future months behave like the client's own recent months; no outside benchmark is used.",
    "Best and worst case repeat the single best and worst month of the same months the average uses.",
    "Fees are taken to be already inside each transaction's amount.",
  ];
  let balance: number | null = Number.isFinite(openingBalance) ? openingBalance : null;
  let balanceIds: number[] = [];
  if (balance === null) {
    const last = lastTransaction(txs);
    if (last && last.data.balance !== null) {
      balance = last.data.balance;
      balanceIds = [last.id];
      assumptions.push(`Cash in hand is the balance after the last transaction, on ${last.data.date}.`);
    }
  } else assumptions.push("Cash in hand is the balance given, not one from the records.");
  const noBalance = "no balance was given and the last transaction does not show one";
  figures.push({ key: "balance", label: "Cash in hand", value: balance, unit: "paise", recordIds: balanceIds, ...(balance === null ? { unknown: noBalance } : {}) });

  const best = window.reduce<number | undefined>((b, m) => (b === undefined || months.get(m)!.net > months.get(b)!.net ? m : b), undefined);
  const worst = window.reduce<number | undefined>((w, m) => (w === undefined || months.get(m)!.net < months.get(w)!.net ? m : w), undefined);
  const monthsLeft = (key: string, label: string, total: number, count: number, used: number[]): Figure => {
    const unknown = count === 0 ? noMonths : total >= 0 ? NOT_BURNING : balance === null ? noBalance : undefined;
    // One decimal, rounded down so the runway is never overstated.
    const value = unknown ? null : Math.floor((Math.max(balance!, 0) * count * 10) / -total) / 10;
    return { key: `months_left.${key}`, label, value, unit: "months", recordIds: ids([...used, ...balanceIds]), ...(unknown ? { unknown } : {}) };
  };
  const single = (m: number | undefined) => (m === undefined ? ([0, 0, []] as const) : ([months.get(m)!.net, 1, months.get(m)!.ids] as const));
  const suffix = (m: number | undefined) => (m === undefined ? "" : ` (every month like ${monthName(m)})`);
  const [bestNet, bestCount, bestIds] = single(best);
  const [worstNet, worstCount, worstIds] = single(worst);
  figures.push(
    monthsLeft("expected", "Months of cash left, expected", net, window.length, windowIds),
    monthsLeft("best", `Months of cash left, best case${suffix(best)}`, bestNet, bestCount, [...bestIds]),
    monthsLeft("worst", `Months of cash left, worst case${suffix(worst)}`, worstNet, worstCount, [...worstIds]),
  );

  const n = window.length;
  const basis = `${n} complete month${n === 1 ? "" : "s"} with data${windowGaps ? ` and ${windowGaps} missing` : ""} in the last ${WINDOW}`;
  const confidence: Confidence = { level: n < 3 ? "low" : n < WINDOW ? "medium" : "high", reason: n < 3 ? `Only ${basis}; fewer than 3 is a thin sample.` : `${basis}.` };
  skipped.sort((a, b) => a.recordId - b.recordId);
  return { tool: "cash-runway", params: { openingBalance, asOf }, figures, confidence, assumptions, skipped, notes };
};
