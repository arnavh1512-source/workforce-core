import { runStats } from "../improve/policy.ts";
import { MIN_RUNS } from "./evals.ts";
import type { Pool } from "pg";
import { PriceTable, ANTHROPIC_PRICES } from "../providers/pricing.ts";
import type { Deliverable } from "../queue/queue.ts";
import { evaluateBasic, type AcceptanceDecision } from "../verification/acceptance.ts";
import type { Criterion } from "../verification/checks.ts";
import type { SeededCase } from "../verification/recall.ts";
import { deliverableText } from "../verification/verifier.ts";
import { fakeVoters, quorumDecision, realCheckRan } from "./verification.ts";

/**
 * Lean harness: measure, don't guess (improvement pass, batch 3; ADR-0026).
 * Lists every role, gate and extra review step with its cost per run, how
 * often it changed an outcome and how often it was a false alarm. Report
 * only: nothing here removes or switches off anything. A step that never
 * changed an outcome is marked "candidate to remove" for a person to decide.
 * In fake mode the numbers measure the wiring and the fixtures, not a model
 * (ADR-0019); M1 fills them in with a real model.
 */
export type HarnessItem = {
  kind: "role" | "gate" | "review_step";
  id: string;
  mode?: "observe" | "enforce";
  runs: number;
  costPerRunUsd: number | null;
  changedOutcome: number;
  falseAlarms: number;
  candidateToRemove: boolean;
  note: string;
};

const finish = (x: Omit<HarnessItem, "candidateToRemove">): HarnessItem => ({ ...x, candidateToRemove: x.runs > 0 && x.changedOutcome === 0 });

/**
 * From the database: roles (agent definitions and their model spend), gates
 * (verdicts and observations) and correction rounds.
 *  - A gate changed an outcome when it did not pass a version (enforcing), or
 *    when its observation disagreed with the enforcing verdict on the same
 *    version (observe: it would have changed the outcome).
 *  - A false alarm is a gate that did not pass a version which a person
 *    later accepted, or which another enforcing gate passed.
 *  - A correction round changed an outcome when the task completed verified
 *    after it.
 */
export async function auditDatabase(pool: Pool, roles: Array<{ id: string; role: string }>): Promise<HarnessItem[]> {
  const items: HarnessItem[] = [];
  const usage = (await pool.query(
    `SELECT agent, count(DISTINCT COALESCE(task_id::text, split_part(correlation_id, ':', 1) || ':' || split_part(correlation_id, ':', 2)))::int AS runs, COALESCE(sum(cost_usd), 0)::float8 AS usd
       FROM wf.usage_records GROUP BY agent`,
  )).rows as Array<{ agent: string; runs: number; usd: number }>;
  for (const r of roles) {
    const u = usage.find((x) => x.agent === r.id);
    items.push(finish({ kind: "role", id: r.id, runs: u?.runs ?? 0, costPerRunUsd: u && u.runs ? u.usd / u.runs : null, changedOutcome: 0, falseAlarms: 0, note: `role ${r.role}; writes or plans, outcome effect is measured by the gates that judge it` }));
  }
  for (const it of items) it.candidateToRemove = false; // roles do the work; only gates and review steps can be candidates
  const gates = (await pool.query(`SELECT id, mode FROM wf.gates ORDER BY id`)).rows as Array<{ id: string; mode: "observe" | "enforce" }>;
  const verifierUsage = usage.find((x) => x.agent === "verifier");
  for (const g of gates) {
    const s = (await pool.query(
      `SELECT count(*)::int AS runs,
              count(*) FILTER (WHERE v.enforced AND v.decision <> 'pass')::int AS enforced_changed,
              count(*) FILTER (WHERE NOT v.enforced AND EXISTS (
                 SELECT 1 FROM wf.verdicts e WHERE e.task_id = v.task_id AND e.output_version = v.output_version AND e.enforced AND e.gate <> v.gate
                   AND (e.decision = 'pass') <> (v.decision = 'pass')))::int AS observed_changed,
              count(*) FILTER (WHERE v.decision <> 'pass' AND EXISTS (
                 SELECT 1 FROM wf.verdicts e WHERE e.task_id = v.task_id AND e.output_version = v.output_version AND e.id <> v.id
                   AND e.enforced AND e.decision IN ('pass', 'accepted_with_caveats')))::int AS false_alarms
         FROM wf.verdicts v WHERE v.gate = $1`,
      [g.id],
    )).rows[0] as { runs: number; enforced_changed: number; observed_changed: number; false_alarms: number };
    const model = g.id === "verifier_agent" || g.id === "quorum";
    items.push(finish({
      kind: "gate", id: g.id, mode: g.mode, runs: s.runs,
      costPerRunUsd: model ? (verifierUsage && s.runs ? verifierUsage.usd / s.runs : null) : 0,
      changedOutcome: s.enforced_changed + s.observed_changed, falseAlarms: s.false_alarms,
      note: model ? "model-based (verifier runs)" : g.id === "human" ? "a person's decision: no model cost" : "deterministic code: no model cost",
    }));
  }
  const rounds = (await pool.query(
    `SELECT count(*)::int AS rounds,
            count(*) FILTER (WHERE t.status = 'COMPLETED' AND t.completion_kind = 'verified')::int AS fixed
       FROM wf.messages m JOIN wf.tasks t ON t.id = m.task_id WHERE m.type = 'correction_request'`,
  )).rows[0] as { rounds: number; fixed: number };
  items.push(finish({ kind: "review_step", id: "correction_rounds", runs: rounds.rounds, costPerRunUsd: null, changedOutcome: rounds.fixed, falseAlarms: 0, note: "a correction round counts as changing the outcome when its task then completed verified" }));
  return items;
}

// ---- A/B runner ------------------------------------------------------------------------
/** A switchable step. `apply` returns the decision with the step on; `modelCalls` is how many model calls it makes per case. */
export type AbStep = { id: string; modelCalls: number; apply: (d: Deliverable, criteria: Criterion[], base: AcceptanceDecision) => Promise<AcceptanceDecision> };
export type AbResult = {
  step: string;
  cases: number;
  scoreOff: number;
  scoreOn: number;
  costOffUsd: number;
  costOnUsd: number;
  changedOutcome: number;
  falseAlarmsAdded: number;
  candidateToRemove: boolean;
  /** Add-on F: every eval runs at least 3 times and reports variance, time and calls. */
  runs: number;
  scoreOnSpread: number;
  timeMsOn: number;
  modelCallsOn: number;
};

const correct = (c: SeededCase, d: AcceptanceDecision) => (c.knownBad ? d.decision !== "pass" : d.decision === "pass");

/**
 * Run the same fixture set with a step off and on; compare the score (share of
 * cases judged correctly: known-bad not passed, clean passed) and the cost.
 * Model cost is an estimate from the verified price of the model the step
 * would use (input = the deliverable and criteria, output = 300 tokens), so
 * it is labelled an estimate. Report only.
 */
export async function runAb(cases: SeededCase[], steps: AbStep[], opts: { model?: string; prices?: PriceTable; runs?: number } = {}): Promise<AbResult[]> {
  const prices = opts.prices ?? new PriceTable(ANTHROPIC_PRICES);
  // The review steps are judged by the verifier, which the owner put on the large model (docs/costs.md).
  const model = opts.model ?? "claude-opus-5-6";
  const out: AbResult[] = [];
  const runs = Math.max(MIN_RUNS, opts.runs ?? MIN_RUNS);
  for (const step of steps) {
    let scoreOff = 0;
    const scoresOn: number[] = [];
    let cost = 0;
    let changed = 0;
    let falseAdded = 0;
    const t0 = performance.now();
    for (let r = 0; r < runs; r++) {
      let on1 = 0;
      for (const c of cases) {
        const d: Deliverable = { taskId: `seed:${c.id}`, version: 1, content: c.content, trust: "trusted", artifactVersions: {}, artifacts: c.artifacts ?? [] };
        const base = evaluateBasic(c.content, c.criteria, "acceptance_checks", new Map(d.artifacts.map((a) => [a.name, a.content])));
        const on = await step.apply(d, c.criteria, base);
        if (correct(c, on)) on1++;
        if (r > 0) continue; // outcome counts and cost from the first run; the rest give the spread
        if (correct(c, base)) scoreOff++;
        if ((on.decision === "pass") !== (base.decision === "pass")) changed++;
        if (!c.knownBad && base.decision === "pass" && on.decision !== "pass") falseAdded++;
        const inputTokens = Math.ceil((deliverableText(c.content).length + JSON.stringify(c.criteria).length) / 4) + 500;
        cost += step.modelCalls * prices.cost(model, { inputTokens, outputTokens: 300, cacheReadTokens: 0, cacheWriteTokens: 0 });
      }
      scoresOn.push(on1 / cases.length);
    }
    const stats = runStats(scoresOn);
    out.push({
      step: step.id, cases: cases.length, scoreOff: scoreOff / cases.length, scoreOn: stats.mean, costOffUsd: 0, costOnUsd: cost, changedOutcome: changed, falseAlarmsAdded: falseAdded, candidateToRemove: changed === 0,
      runs, scoreOnSpread: stats.spread, timeMsOn: (performance.now() - t0) / runs, modelCallsOn: step.modelCalls * cases.length,
    });
  }
  return out;
}

/** The steps the fixture A/B covers, in fake mode. */
export function fakeSteps(): AbStep[] {
  const basic = (d: Deliverable, cr: Criterion[]) => evaluateBasic(d.content, cr, "acceptance_checks", new Map(d.artifacts.map((a) => [a.name, a.content])));
  return [
    {
      id: "quorum (3 fake voters, 2 must agree)",
      modelCalls: 3,
      apply: async (d, cr) => quorumDecision(fakeVoters(basic, [[], ["c3"], ["c2", "c3"]]), d, cr, 2),
    },
    {
      id: "real_check gate (enforce)",
      modelCalls: 0,
      apply: async (_d, cr, base) => (base.decision === "pass" && !realCheckRan("acceptance_checks", cr).ran ? { decision: "escalate", reasons: ["no real check"], failedCriteria: [] } : base),
    },
    {
      id: "shadow verifier (scripted fake, observe only)",
      modelCalls: 1,
      // Observe only: it is recorded and never changes the decision.
      apply: async (_d, _cr, base) => base,
    },
  ];
}

/** The quality log (docs/quality/harness-log.md): fake-mode numbers now, a column M1 fills with real-model numbers. */
export function renderQualityLog(db: HarnessItem[] | null, ab: AbResult[], at: string): string {
  const usd = (x: number | null) => (x === null ? "-" : `$${x.toFixed(6)}`);
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const lines = [
    "# Quality log: harness audit",
    "",
    `Generated by \`pnpm harness:audit\` on ${at}. Fake mode: these numbers measure the wiring and the fixtures, not a model (ADR-0019). M1 fills the last column of each table with real-model numbers.`,
    "",
    "Nothing is removed automatically. \"Candidate to remove\" means the step never changed an outcome on these runs; a person decides.",
    "",
    "## Fixture A/B (seeded corpus, step off vs on)",
    "",
    "| Step | Cases | Runs | Score off | Score on (spread) | Est. cost on (USD) | Model calls on | Time on (ms/run) | Changed outcome | False alarms added | Candidate to remove | M1 (real model) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...ab.map((r) => `| ${r.step} | ${r.cases} | ${r.runs} | ${pct(r.scoreOff)} | ${pct(r.scoreOn)} (±${pct(r.scoreOnSpread)}) | ${usd(r.costOnUsd)} | ${r.modelCallsOn} | ${r.timeMsOn.toFixed(2)} | ${r.changedOutcome} | ${r.falseAlarmsAdded} | ${r.candidateToRemove ? "yes" : "no"} | to fill |`),
    "",
  ];
  if (db) {
    lines.push(
      "## Roles, gates and review steps (from the database)",
      "",
      "| Kind | Id | Mode | Runs | Cost per run (USD) | Changed outcome | False alarms | Candidate to remove | Note | M1 (real model) |",
      "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
      ...db.map((r) => `| ${r.kind} | ${r.id} | ${r.mode ?? "-"} | ${r.runs} | ${usd(r.costPerRunUsd)} | ${r.changedOutcome} | ${r.falseAlarms} | ${r.candidateToRemove ? "yes" : "no"} | ${r.note} | to fill |`),
      "",
    );
  } else {
    lines.push("## Roles, gates and review steps", "", "Run `pnpm harness:audit -- --db` against a database with runs to fill this table.", "");
  }
  return lines.join("\n");
}
