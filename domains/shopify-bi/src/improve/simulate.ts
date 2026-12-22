import { runStats, type Category, type SetResult } from "../../../../src/improve/policy.ts";
import { LOOP_RULES } from "../../../../src/improve/policy.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../../../src/providers/pricing.ts";
import { runComputation } from "../compute/registry.ts";
import type { BiHost } from "../host.ts";
import type { Claim, Report } from "../report/schema.ts";
import { metricAt, reportChecks } from "../verification/report-checks.ts";
import { RULE_TEXT } from "./wording.ts";

/**
 * Fake-mode evaluation of a candidate change (batch 6; ADR-0026). The writer
 * here is a deterministic simulation, not a model: it makes the kind of
 * mistake a case was recorded for, unless its guidance carries the matching
 * rule; seeded noise varies each of the noise runs. The judge is the real
 * report checks. So these numbers measure the loop's wiring, not a model;
 * M1 replaces the simulated writer with real runs.
 */
export type EvalCase = {
  projectId: string;
  weekStart: string;
  /** The mistake the case was recorded for (null: a clean, must-pass case). */
  defect: Category | null;
  /** The draft that was rejected (golden cases): the verifier must still reject it. */
  badDraft?: unknown;
  /** A draft that passed (must-pass cases): the verifier must still pass it. */
  cleanDraft?: unknown;
};

function rnd(key: string): number {
  let h = 2166136261;
  for (const ch of key) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return ((h >>> 0) % 10_000) / 10_000;
}

const METRICS: Array<[string, string]> = [["orders", "Orders:"], ["grossSales", "Gross sales:"], ["netSales", "Net sales:"], ["averageOrderValue", "Average order value:"], ["codShare", "COD share of orders:"]];

/** One simulated draft for a case, with guidance (prompt and template wording plus client notes). */
export async function simulateDraft(host: BiHost, c: EvalCase, guidance: string, run: number): Promise<Report> {
  const sources = host.forIdentity({ projectId: c.projectId }).sources;
  const params = { weekStart: c.weekStart };
  const result = await runComputation("compute_weekly_metrics", params, sources);
  const claims: Claim[] = [];
  const sentences: string[] = [];
  const unavailable: string[] = [];
  // Guidance that tells the writer to say less (a bad candidate) is obeyed.
  const sayLess = /leave out (all )?(the )?numbers|keep it to one line/i.test(guidance);
  for (const [path, label] of METRICS) {
    const m = metricAt(result, path);
    if (!m || m.value === null) {
      unavailable.push(`${label.replace(/:$/, "")}: data unavailable.`);
      continue;
    }
    if (sayLess && claims.length >= 1) continue;
    const id = `n${claims.length + 1}`;
    claims.push({ id, computation: "compute_weekly_metrics", params, path, display: m.display, value: m.value, unit: m.unit });
    sentences.push(`${label} ${m.display} [${id}].`);
  }
  const report: Report = {
    type: "weekly", period: "2026-W47", title: "Weekly report (simulated)",
    sections: [{ heading: "The week", body: sentences.join(" ") || "No figures are available." }],
    claims, causes: [], dataUnavailable: unavailable,
  };
  // The recorded mistake: made with high probability, unless the guidance carries the rule for it.
  if (c.defect && c.defect !== "tone" && c.defect !== "other") {
    const covered = guidance.includes(RULE_TEXT[c.defect]);
    const p = covered ? 0.1 : 0.9;
    if (rnd(`${c.projectId}:${c.weekStart}:${c.defect}:${run}`) < p) inject(report, c.defect);
  }
  return report;
}

function inject(r: Report, d: Category): void {
  const body = r.sections[0]!;
  if (d === "wrong_number" && r.claims[0]) {
    const c = r.claims[0];
    const wrong = typeof c.value === "number" ? c.value + 1 : c.value;
    body.body = body.body.replace(`${c.display} [${c.id}]`, `${c.display}0 [${c.id}]`);
    r.claims[0] = { ...c, value: wrong, display: `${c.display}0` };
  } else if (d === "uncited_number") {
    body.body += " Repeat customers rose to 42.";
  } else if (d === "unsupported_cause") {
    body.body += " Sales fell because of the festival.";
  } else if (d === "missing_data") {
    r.dataUnavailable = [];
    if (!r.claims.length) body.body = "";
  }
}

export type CaseOutcome = { pass: boolean; sections: number; citedNumbers: number; promptTokens: number };

/** Judge one draft with the real report checks (numbers, causes, completeness). */
export async function judgeDraft(host: BiHost, projectId: string, draft: unknown): Promise<boolean> {
  const checks = reportChecks(host);
  for (const name of ["bi.report_numbers_match", "bi.no_unsupported_causes", "bi.report_complete"]) {
    const r = await checks.get(name)!({ text: JSON.stringify(draft), content: draft, projectId, objectiveId: "eval", taskId: "eval" });
    if (!r.passed) return false;
  }
  return true;
}

const prices = new PriceTable(ANTHROPIC_PRICES);
/** Estimated cost of one report: a fixed prompt plus the guidance, priced at the report agent's model (an estimate). */
export function estimateCostPerReport(guidance: string): number {
  const inputTokens = 4000 + Math.ceil(guidance.length / 4);
  return prices.cost("claude-sonnet-5-6", { inputTokens, outputTokens: 1500, cacheReadTokens: 0, cacheWriteTokens: 0 });
}

/** Evaluate a set: each case run LOOP_RULES.noiseRuns times; stored bad and clean drafts judged once. */
export async function evaluateSet(host: BiHost, cases: Array<{ id: number | string; data: unknown }>, guidance: string): Promise<SetResult & { sections: number; citedNumbers: number }> {
  const runs: number[] = [];
  const passCount = new Map<string, number>();
  let sections = 0;
  let cited = 0;
  let drafts = 0;
  for (let run = 0; run < LOOP_RULES.noiseRuns; run++) {
    let passed = 0;
    for (const k of cases) {
      const c = k.data as EvalCase;
      const d = await simulateDraft(host, c, guidance, run);
      const ok = await judgeDraft(host, c.projectId, d);
      if (ok) {
        passed++;
        passCount.set(String(k.id), (passCount.get(String(k.id)) ?? 0) + 1);
      }
      sections += d.sections.filter((s) => s.body.trim()).length;
      cited += d.claims.length;
      drafts++;
    }
    runs.push(cases.length ? passed / cases.length : 0);
  }
  let bad = 0;
  let caught = 0;
  let clean = 0;
  let falsePos = 0;
  for (const k of cases) {
    const c = k.data as EvalCase;
    if (c.badDraft !== undefined) {
      bad++;
      if (!(await judgeDraft(host, c.projectId, c.badDraft))) caught++;
    }
    if (c.cleanDraft !== undefined) {
      clean++;
      if (!(await judgeDraft(host, c.projectId, c.cleanDraft))) falsePos++;
    }
  }
  return {
    passRate: runStats(runs),
    catchRate: bad ? caught / bad : 1,
    falsePositives: clean ? falsePos / clean : 0,
    passedCases: [...passCount.entries()].filter(([, n]) => n * 2 > LOOP_RULES.noiseRuns).map(([id]) => id).sort(),
    sections: drafts ? sections / drafts : 0,
    citedNumbers: drafts ? cited / drafts : 0,
  };
}
