import { RECORD_SCHEMAS, ofType, type RecordType, type StoredRecord } from "../records.ts";
import { ids, type ComputeFn, type ComputeResult, type Figure } from "./result.ts";

export type SeasonalityParams = { asOf: string; horizonWeeks: number; series: "sales" | "net_cash" };

const MIN_WEEKS = 12;
const BASE_WEEKS = 8;
const YEAR_WEEKS = 52;
/** If the newest usable week is older than this many weeks, the history is too old to forecast from. */
const MAX_STALE_WEEKS = 4;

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

const median = (xs: readonly number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

const dayNo = (d: string): number => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
const dayOf = (n: number): string => new Date(n * 86_400_000).toISOString().slice(0, 10);

/** The Monday of a day's week. Day 0 (1 January 1970) was a Thursday. */
const mondayOf = (n: number): number => n - ((((n + 3) % 7) + 7) % 7);
const weekOfMonth = (monday: number): number => Math.ceil(Number(dayOf(monday).slice(8)) / 7);
/** Percentile with straight-line interpolation between neighbours. */
const percentile = (xs: readonly number[], p: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  const at = (s.length - 1) * p;
  const lo = Math.floor(at);
  return s[lo]! + (s[Math.min(lo + 1, s.length - 1)]! - s[lo]!) * (at - lo);
};
const whole = (x: number): number => Math.round(x) + 0;

type Week = { monday: number; total: number; ids: number[] };
type Row = { id: number; day: number; amount: number | null };

/** Complete Monday-to-Sunday weeks with data, oldest first. */
function completeWeeks(rows: readonly Row[], asOf: number): { weeks: Week[]; gaps: number } {
  if (!rows.length) return { weeks: [], gaps: 0 };
  const firstDay = rows.reduce((m, r) => Math.min(m, r.day), Infinity);
  // The first week counts only if the data starts on its Monday; otherwise it may be part of a week.
  const first = mondayOf(firstDay) === firstDay ? firstDay : mondayOf(firstDay) + 7;
  const last = mondayOf(asOf + 1) - 7;
  const byWeek = new Map<number, Week & { unknown: boolean }>();
  for (const r of rows) {
    const monday = mondayOf(r.day);
    if (monday < first || monday > last) continue;
    const w = byWeek.get(monday) ?? { monday, total: 0, ids: [], unknown: false };
    if (r.amount === null) w.unknown = true;
    else {
      w.total += r.amount;
      w.ids.push(r.id);
    }
    byWeek.set(monday, w);
  }
  const weeks = [...byWeek.values()].filter((w) => !w.unknown).sort((a, b) => a.monday - b.monday).map(({ monday, total, ids: i }) => ({ monday, total, ids: i }));
  return { weeks, gaps: Math.max(0, (last - first) / 7 + 1) - weeks.length };
}

/** The method: what it says a week will be, given only the weeks before it. */
function predict(past: readonly Week[], monday: number): { value: number; seasonal: boolean } {
  const base = median(past.slice(-BASE_WEEKS).map((w) => w.total));
  // A ratio only means something when every week is above zero.
  if (past.length < YEAR_WEEKS || past.some((w) => w.total <= 0)) return { value: base, seasonal: false };
  const same = past.filter((w) => weekOfMonth(w.monday) === weekOfMonth(monday));
  if (!same.length) return { value: base, seasonal: false };
  return { value: (base * median(same.map((w) => w.total))) / median(past.map((w) => w.total)), seasonal: true };
}

/** A weekly forecast from the client's own history, always with a range, or a refusal. */
export const computeSeasonalityForecast: ComputeFn<SeasonalityParams> = (records, params) => {
  const { asOf, horizonWeeks, series } = params;
  const skipped: Skipped = [];
  const notes: string[] = [];
  const horizonOk = Number.isInteger(horizonWeeks) && horizonWeeks >= 1 && horizonWeeks <= 12;
  const badParams = !isDay(asOf) ? "The as-of day is not a real calendar day" : !horizonOk ? "horizonWeeks must be a whole number from 1 to 12" : series !== "sales" && series !== "net_cash" ? "The series must be sales or net_cash" : null;
  const today = badParams ? 0 : dayNo(asOf);

  const read = <T extends { data: { date: string }; id: number }>(rs: readonly T[], amount: (r: T) => number | null): Row[] => rs.map((r) => ({ id: r.id, day: dayNo(r.data.date), amount: amount(r) }));
  const sources: Array<{ name: string; rows: Row[] }> =
    series === "net_cash"
      ? [{ name: "transactions, money in less money out", rows: read(usable(records, "transaction", skipped), (r) => r.data.amount) }]
      : [
          { name: "sale invoices", rows: read(usable(records, "invoice", skipped).filter((r) => r.data.direction === "sale"), (r) => r.data.total) },
          { name: "sold items, quantity times price", rows: read(usable(records, "item", skipped).filter((r) => r.data.kind === "sale"), (r) => (r.data.quantity === 0 ? 0 : r.data.unitPrice === null ? null : whole(r.data.quantity * r.data.unitPrice))) },
        ];
  // Invoices and sold items can describe the same sale, so only one is used: the one with more complete weeks.
  const candidates = sources.map((s) => {
    const rows = badParams ? [] : s.rows.filter((r) => r.day <= today);
    return { name: s.name, rows, later: s.rows.length - rows.length, ...completeWeeks(rows, today) };
  });
  const used = candidates.reduce((best, s) => (s.weeks.length > best.weeks.length || (!best.rows.length && s.rows.length) ? s : best));
  const { weeks, gaps } = used;
  for (const r of used.rows) if (r.amount === null) skipped.push({ recordId: r.id, why: "Sale has no price, so its week is treated as missing" });

  const lastFull = mondayOf(today + 1) - 7;
  const stale = weeks.length ? (lastFull - weeks.at(-1)!.monday) / 7 : 0;
  const refuse =
    badParams ??
    (weeks.length < MIN_WEEKS
      ? `Only ${weeks.length} complete weeks of history; ${MIN_WEEKS} needed`
      : stale > MAX_STALE_WEEKS
        ? `The newest complete week of history is ${stale} weeks old, too old to forecast from`
        : null);
  const allIds = ids(weeks.flatMap((w) => w.ids));
  const what = series === "sales" ? "sales" : "net cash";
  const figures: Figure[] = [];
  const put = (key: string, label: string, unit: Figure["unit"], value: number, recordIds: number[], unknown: string | null): void => {
    figures.push(unknown ? { key, label, value: null, unit, recordIds, unknown } : { key, label, value, unit, recordIds });
  };
  const noRows = badParams ?? (used.rows.length ? null : "No records on file for this series");
  put("history_weeks", "Complete weeks of history used", "count", weeks.length, allIds, noRows);
  put("history_gap_weeks", "Weeks inside the history with no usable data", "count", gaps, allIds, noRows);

  // How far off the method would have been, one week ahead, on the client's own past.
  const errors = refuse ? [] : weeks.slice(BASE_WEEKS).map((w, i) => w.total - predict(weeks.slice(0, BASE_WEEKS + i), w.monday).value);
  const neverNegative = weeks.every((w) => w.total >= 0) && series === "sales";
  const baseIds = ids(weeks.slice(-BASE_WEEKS).flatMap((w) => w.ids));
  const total = { expected: 0, low: 0, high: 0 };
  let seasonalUsed = false;
  const weekly: Figure[] = [];
  const emit = (key: string, label: string, v: { expected: number; low: number; high: number }, expectedIds: number[]): void => {
    put(`${key}:expected`, `Forecast ${what}, ${label}: expected`, "paise", v.expected, expectedIds, refuse);
    put(`${key}:low`, `Forecast ${what}, ${label}: low end`, "paise", v.low, allIds, refuse);
    put(`${key}:high`, `Forecast ${what}, ${label}: high end`, "paise", v.high, allIds, refuse);
  };
  for (let k = 1; !badParams && k <= horizonWeeks; k++) {
    const monday = lastFull + 7 * k;
    const v = { expected: 0, low: 0, high: 0 };
    if (!refuse) {
      const p = predict(weeks, monday);
      seasonalUsed ||= p.seasonal;
      v.expected = whole(p.value);
      v.low = Math.min(v.expected, whole(p.value + percentile(errors, 0.1)));
      v.high = Math.max(v.expected, whole(p.value + percentile(errors, 0.9)));
      if (neverNegative) v.low = Math.max(0, v.low);
      total.expected += v.expected;
      total.low += v.low;
      total.high += v.high;
    }
    const at = figures.length;
    emit(`week:${k}`, `${dayOf(monday)} to ${dayOf(monday + 6)}`, v, seasonalUsed ? allIds : baseIds);
    weekly.push(...figures.splice(at));
  }
  emit("total", horizonOk ? `all ${horizonWeeks} weeks` : "all weeks", total, seasonalUsed ? allIds : baseIds);
  figures.push(...weekly);

  if (used.rows.length) notes.push(`History is read from ${used.name}.`);
  if (gaps) notes.push(`${gaps} weeks inside the history have no usable data: treated as missing, not as zero.`);
  if (used.later) notes.push(`${used.later} records are dated after ${asOf} and were not used.`);
  if (!refuse && weeks.length >= YEAR_WEEKS && !seasonalUsed) notes.push("No week-of-month adjustment: some weeks are zero or below, so a ratio would mislead.");
  const n = weeks.length;
  return {
    tool: "computeSeasonalityForecast",
    params: { asOf, horizonWeeks, series },
    figures,
    confidence: refuse ? { level: "low", reason: refuse } : { level: n < 26 ? "low" : n < YEAR_WEEKS ? "medium" : "high", reason: `${n} complete weeks of history; the range rests on ${errors.length} past forecast errors` },
    assumptions: [
      `Method: the median of the last ${BASE_WEEKS} complete weeks${seasonalUsed ? ", times how that week of the month usually compares with a normal week" : ""}. No outside data is used.`,
      "Range: the 10th to 90th percentile of the method's own one-week-ahead errors on this history. It is not widened for later weeks, which are less certain.",
      "The range for all weeks together adds up the weekly ranges, so it is on the wide side.",
      "The coming weeks are like the recent ones: no price change, new outlet, festival or closure is allowed for.",
      "Weeks run Monday to Sunday. A week with no records is missing data, not zero, and records are complete up to the as-of day.",
    ],
    skipped: skipped.sort(bySkip),
    notes,
  };
};
