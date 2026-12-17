/**
 * A metric is a number computed in code, with the records behind it. The
 * model never computes a number: it may only quote `display`, exactly, and
 * the report verifier recomputes every quoted metric (ADR-0023).
 */
export type Unit = "inr_minor" | "count" | "percent" | "days" | "ratio" | "units_per_day";

export type Metric = {
  value: number | null;
  unit: Unit;
  /** Canonical text for the value; reports must quote exactly this. */
  display: string;
  recordIds: string[];
  method: string;
  /** Set when the value could not be computed (value is then null). */
  unavailable?: string;
};

export function money(minor: number, recordIds: string[], method: string): Metric {
  return { value: minor, unit: "inr_minor", display: formatInr(minor), recordIds: sortIds(recordIds), method };
}
export function count(n: number, recordIds: string[], method: string): Metric {
  return { value: n, unit: "count", display: String(n), recordIds: sortIds(recordIds), method };
}
/** num/den as a percentage rounded half-away-from-zero to 2 decimals; null when den is 0. */
export function percent(num: number, den: number, recordIds: string[], method: string): Metric {
  if (den === 0) return unavailableMetric("percent", recordIds, method, "denominator is zero (no records)");
  const v = round2((num * 100) / den);
  return { value: v, unit: "percent", display: `${v.toFixed(2)}%`, recordIds: sortIds(recordIds), method };
}
export function ratio(num: number, den: number, recordIds: string[], method: string): Metric {
  if (den === 0) return unavailableMetric("ratio", recordIds, method, "denominator is zero (no records)");
  const v = round2(num / den);
  return { value: v, unit: "ratio", display: `${v.toFixed(2)}x`, recordIds: sortIds(recordIds), method };
}
export function days(v: number | null, recordIds: string[], method: string, why = "no sales in the lookback window"): Metric {
  if (v === null || !Number.isFinite(v)) return unavailableMetric("days", recordIds, method, why);
  const r = round1(v);
  return { value: r, unit: "days", display: `${r.toFixed(1)} days`, recordIds: sortIds(recordIds), method };
}
export function rate(perDay: number, recordIds: string[], method: string): Metric {
  const r = round2(perDay);
  return { value: r, unit: "units_per_day", display: `${r.toFixed(2)} units/day`, recordIds: sortIds(recordIds), method };
}
export function unavailableMetric(unit: Unit, recordIds: string[], method: string, reason: string): Metric {
  return { value: null, unit, display: "data unavailable", recordIds: sortIds(recordIds), method, unavailable: reason };
}

export function round2(x: number): number {
  return Math.sign(x) * Math.round(Math.abs(x) * 100 + 1e-9) / 100;
}
export function round1(x: number): number {
  return Math.sign(x) * Math.round(Math.abs(x) * 10 + 1e-9) / 10;
}

/** ₹1,23,456.78 style (Indian grouping), from minor units. */
export function formatInr(minor: number): string {
  const neg = minor < 0;
  const abs = Math.abs(minor);
  const rupees = Math.floor(abs / 100);
  const paise = String(abs % 100).padStart(2, "0");
  const s = String(rupees);
  const last3 = s.slice(-3);
  const rest = s.slice(0, -3).replace(/\B(?=(\d{2})+(?!\d))/g, ",");
  return `${neg ? "-" : ""}₹${rest ? rest + "," : ""}${last3}.${paise}`;
}

function sortIds(ids: string[]): string[] {
  return [...new Set(ids)].sort();
}

/** Walk a result and collect every metric in it (path -> metric). */
export function collectMetrics(x: unknown, path = ""): Array<{ path: string; metric: Metric }> {
  if (x && typeof x === "object") {
    const o = x as Record<string, unknown>;
    if ("display" in o && "recordIds" in o && "method" in o && "unit" in o) return [{ path, metric: o as unknown as Metric }];
    const out: Array<{ path: string; metric: Metric }> = [];
    for (const [k, v] of Object.entries(o)) out.push(...collectMetrics(v, path ? `${path}.${k}` : k));
    return out;
  }
  return [];
}
