import { isoWeek } from "../scheduler.ts";

/**
 * Review C13: test runs are not reports. They are left out of the verifier's
 * per-week counts and of per-report and per-week costs, shown on their own,
 * and still count against the month's margin (they cost money).
 */
export const isTestRun = (statement: string): boolean => statement.startsWith("TEST RUN");

type Counts = { pass: number; reject: number };
export type VerdictRow = { decision: string; enforced: boolean; created_at: Date | string; project_id: string; statement: string };

export function verifierCounts(rows: VerdictRow[]): { reports: Array<[string, Counts]>; testRuns: Array<[string, Counts]> } {
  const reports = new Map<string, Counts>();
  const tests = new Map<string, Counts>();
  for (const r of rows.filter((x) => x.enforced)) {
    const m = isTestRun(r.statement) ? tests : reports;
    const w = `${r.project_id} ${isoWeek(new Date(r.created_at).toISOString().slice(0, 10)).key}`;
    const e = m.get(w) ?? { pass: 0, reject: 0 };
    if (r.decision === "pass") e.pass++;
    else e.reject++;
    m.set(w, e);
  }
  const sorted = (m: Map<string, Counts>) => [...m.entries()].sort(([a], [b]) => a.localeCompare(b));
  return { reports: sorted(reports), testRuns: sorted(tests) };
}

/** USD as integer units of 1e-8, summed exactly. */
export const usdUnits = (usd: string): bigint => {
  const neg = usd.startsWith("-");
  const [i, f = ""] = (neg ? usd.slice(1) : usd).split(".");
  const u = BigInt(i!) * 100000000n + BigInt((f + "00000000").slice(0, 8));
  return neg ? -u : u;
};
export const formatUsd = (u: bigint): string => `${u < 0n ? "-" : ""}$${(u < 0n ? -u : u) / 100000000n}.${String((u < 0n ? -u : u) % 100000000n).padStart(8, "0")}`;

export type CostRow = { id: string; project_id: string; statement: string; created_at: Date | string; model_usd: string; tool_usd: string; run: string | null };
export type CostLine = CostRow & { model: bigint; tool: bigint; total: bigint; test: boolean };
export type MonthLine = { client: string; month: string; reports: bigint; testRuns: bigint; fee: bigint | null; margin: bigint | null };

export function costSummary(rows: CostRow[], feeUsd: (client: string) => number | undefined): { reports: CostLine[]; testRuns: CostLine[]; weeks: Array<[string, string, bigint]>; months: MonthLine[] } {
  const lines: CostLine[] = rows.map((r) => {
    const model = usdUnits(r.model_usd);
    const tool = usdUnits(r.tool_usd);
    return { ...r, model, tool, total: model + tool, test: isTestRun(r.statement) };
  });
  const reports = lines.filter((l) => !l.test);
  const testRuns = lines.filter((l) => l.test);
  const weekMap = new Map<string, bigint>();
  for (const l of reports) {
    const k = `${l.project_id}|${isoWeek(new Date(l.created_at).toISOString().slice(0, 10)).key}`;
    weekMap.set(k, (weekMap.get(k) ?? 0n) + l.total);
  }
  const monthMap = new Map<string, { reports: bigint; testRuns: bigint }>();
  for (const l of lines) {
    const k = `${l.project_id}|${new Date(l.created_at).toISOString().slice(0, 7)}`;
    const e = monthMap.get(k) ?? { reports: 0n, testRuns: 0n };
    if (l.test) e.testRuns += l.total;
    else e.reports += l.total;
    monthMap.set(k, e);
  }
  const months = [...monthMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, e]) => {
    const [client, month] = k.split("|") as [string, string];
    const fee = feeUsd(client);
    const feeUnits = fee === undefined ? null : BigInt(Math.round(fee * 100)) * 1000000n;
    return { client, month, ...e, fee: feeUnits, margin: feeUnits === null ? null : feeUnits - e.reports - e.testRuns };
  });
  const weeks = [...weekMap.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => {
    const [client, week] = k.split("|") as [string, string];
    return [client, week, v] as [string, string, bigint];
  });
  return { reports, testRuns, weeks, months };
}
