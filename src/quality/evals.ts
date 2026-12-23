import { runStats, type RunStats } from "../improve/policy.ts";
import { ReplayProvider } from "../providers/replay.ts";
import type { Cassette } from "../providers/cassette.ts";
import type { Effort, ModelProvider } from "../providers/types.ts";
import { measureRecall, type CaseJudge, type SeededCase } from "../verification/recall.ts";

/**
 * Add-on F (ADR-0028): every eval records pass rate, cost, time and tool
 * calls, with their variance over at least 3 runs. One number from one run
 * says nothing about noise; a change smaller than the spread is not a change.
 */
export const MIN_RUNS = 3;

export type CaseOutcome = { passed: boolean; costUsd: number; toolCalls: number };
export type Spread = { mean: number; spread: number; runs: number[] };
export type EvalReport = {
  name: string;
  runs: number;
  cases: number;
  passRate: RunStats;
  costUsd: Spread;
  timeMs: Spread;
  toolCalls: Spread;
  /** How many runs each case passed in. */
  perCase: Array<{ id: string; passed: number }>;
};

const spread = (xs: number[]): Spread => {
  const s = runStats(xs);
  return { mean: s.mean, spread: s.spread, runs: s.runs };
};

export async function runEval<C extends { id: string }>(opts: {
  name: string;
  cases: readonly C[];
  runs?: number;
  /** One run of one case. `run` counts from 0 (a fresh provider or replay per run is the caller's job). */
  runCase: (c: C, run: number) => Promise<CaseOutcome>;
  now?: () => number;
}): Promise<EvalReport> {
  const runs = opts.runs ?? MIN_RUNS;
  if (runs < MIN_RUNS) throw new Error(`an eval needs at least ${MIN_RUNS} runs to show its variance (got ${runs})`);
  if (!opts.cases.length) throw new Error(`eval ${opts.name} has no cases`);
  const now = opts.now ?? (() => performance.now());
  const pass: number[] = [];
  const cost: number[] = [];
  const time: number[] = [];
  const calls: number[] = [];
  const passedBy = new Map(opts.cases.map((c) => [c.id, 0]));
  for (let r = 0; r < runs; r++) {
    let p = 0;
    let usd = 0;
    let n = 0;
    const t0 = now();
    for (const c of opts.cases) {
      const o = await opts.runCase(c, r);
      if (o.passed) {
        p++;
        passedBy.set(c.id, passedBy.get(c.id)! + 1);
      }
      usd += o.costUsd;
      n += o.toolCalls;
    }
    time.push(now() - t0);
    pass.push(p / opts.cases.length);
    cost.push(usd);
    calls.push(n);
  }
  return {
    name: opts.name, runs, cases: opts.cases.length,
    passRate: runStats(pass), costUsd: spread(cost), timeMs: spread(time), toolCalls: spread(calls),
    perCase: [...passedBy.entries()].map(([id, passed]) => ({ id, passed })),
  };
}

/** The verifier eval: caught, missed and false alarms per run, with their spread, plus cost, time and tool calls. */
export type VerifierEvalReport = {
  name: string;
  runs: number;
  caught: Spread;
  missed: Spread;
  falseAlarms: Spread;
  recall: Spread;
  falsePositiveRate: Spread;
  costUsd: Spread;
  timeMs: Spread;
  toolCalls: Spread;
  /** Case ids missed or falsely flagged in any run. */
  everMissed: string[];
  everFalseAlarm: string[];
};

export async function verifierEval(opts: {
  name: string;
  cases: SeededCase[];
  runs?: number;
  /** A fresh judge per run, and what that run cost. */
  judgeFor: (run: number) => { judge: CaseJudge; meter: () => { costUsd: number; toolCalls: number } };
  now?: () => number;
}): Promise<VerifierEvalReport> {
  const runs = opts.runs ?? MIN_RUNS;
  if (runs < MIN_RUNS) throw new Error(`an eval needs at least ${MIN_RUNS} runs to show its variance (got ${runs})`);
  const now = opts.now ?? (() => performance.now());
  const k = { caught: [] as number[], missed: [] as number[], fa: [] as number[], recall: [] as number[], fpr: [] as number[], cost: [] as number[], time: [] as number[], calls: [] as number[] };
  const everMissed = new Set<string>();
  const everFa = new Set<string>();
  for (let r = 0; r < runs; r++) {
    const { judge, meter } = opts.judgeFor(r);
    const t0 = now();
    const rep = await measureRecall(opts.name, opts.cases, judge);
    k.time.push(now() - t0);
    k.caught.push(rep.caught);
    k.missed.push(rep.missed.length);
    k.fa.push(rep.falseAlarms.length);
    k.recall.push(rep.recall ?? 0);
    k.fpr.push(rep.falsePositiveRate ?? 0);
    const m = meter();
    k.cost.push(m.costUsd);
    k.calls.push(m.toolCalls);
    rep.missed.forEach((x) => everMissed.add(x));
    rep.falseAlarms.forEach((x) => everFa.add(x));
  }
  return {
    name: opts.name, runs,
    caught: spread(k.caught), missed: spread(k.missed), falseAlarms: spread(k.fa), recall: spread(k.recall), falsePositiveRate: spread(k.fpr),
    costUsd: spread(k.cost), timeMs: spread(k.time), toolCalls: spread(k.calls),
    everMissed: [...everMissed].sort(), everFalseAlarm: [...everFa].sort(),
  };
}

/**
 * Compare effort levels for one agent role on the replay provider: one
 * cassette per effort level, a fresh replay per run, the same cases.
 */
export async function compareEffort<C extends { id: string }>(opts: {
  role: string;
  cases: readonly C[];
  levels: Array<{ effort: Effort; cassette: Cassette }>;
  runs?: number;
  run: (provider: ModelProvider, effort: Effort, c: C) => Promise<CaseOutcome>;
}): Promise<Array<{ effort: Effort; report: EvalReport }>> {
  const out: Array<{ effort: Effort; report: EvalReport }> = [];
  for (const level of opts.levels) {
    let provider = new ReplayProvider(level.cassette);
    let current = -1;
    const report = await runEval({
      name: `${opts.role} effort=${level.effort}`, cases: opts.cases, ...(opts.runs ? { runs: opts.runs } : {}),
      runCase: (c, run) => {
        if (run !== current) {
          provider = new ReplayProvider(level.cassette); // a fresh replay each run
          current = run;
        }
        return opts.run(provider, level.effort, c);
      },
    });
    out.push({ effort: level.effort, report });
  }
  return out;
}

/**
 * ADR-0046: the same cases with playbooks on and off. The caller gives a
 * provider per arm; in this repository only fakes and replay, so it shows the
 * wiring and the cost of the longer prompt, not whether answers get better.
 */
export async function comparePlaybooks<C extends { id: string }>(opts: {
  name: string;
  cases: readonly C[];
  runs?: number;
  run: (playbooksOn: boolean, c: C, run: number) => Promise<CaseOutcome>;
}): Promise<{ on: EvalReport; off: EvalReport }> {
  const arm = (on: boolean) => runEval({ name: `${opts.name} playbooks=${on ? "on" : "off"}`, cases: opts.cases, ...(opts.runs ? { runs: opts.runs } : {}), runCase: (c, r) => opts.run(on, c, r) });
  return { on: await arm(true), off: await arm(false) };
}

/** Cases every configuration passed in every run: they no longer tell configurations apart. A person may retire them. */
export function saturatedCases(reports: readonly EvalReport[]): string[] {
  if (!reports.length) return [];
  const ids = reports[0]!.perCase.map((p) => p.id);
  return ids.filter((id) => reports.every((r) => r.perCase.find((p) => p.id === id)?.passed === r.runs));
}
