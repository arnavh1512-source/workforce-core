import { gainBeyondNoise, runStats, type RunStats } from "../../../../src/improve/policy.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../../../src/providers/pricing.ts";
import type { Effort, ModelProvider, Usage } from "../../../../src/providers/types.ts";
import { MIN_RUNS } from "../../../../src/quality/evals.ts";
import { loadGolden } from "../../../../src/quality/golden.ts";
import { FakeAgentProvider } from "../../../../src/testing/fake-agents.ts";
import { carefulTeam } from "../fakes/agents.ts";
import { ROLES, type Role } from "../team/outputs.ts";
import { ASSUMPTIONS, estimateMix, roleLimits, traceFakes, type Estimate } from "./estimate.ts";
import { runExample, type Example } from "./golden.ts";
import { isSingleModel, MIXES, type Mix } from "./mixes.ts";
import { assertLiveAllowed, LiveRefusedError, MeteredProvider, SpendLedger, type LiveApproval, type LiveRequest, type MeteredCall } from "./spend.ts";

/** Runs the golden businesses on each model mix and compares them (claude-models-plan.md, steps 3 and 4). */
export const FAKE_LABEL = "fakes: not a benchmark";
export const LIVE_LABEL = "real model calls";

export type BusinessRun = {
  mix: string;
  run: number;
  caseId: string;
  /** The team produced a report. `passed` also needs the report to say what the golden set expects. */
  finished: boolean;
  passed: boolean;
  failure: string | null;
  problems: string[];
  latencyMs: number;
  costUsd: number;
  unknownUsd: number;
  calls: MeteredCall[];
};
export type RoleResult = { role: Role; model: string; effort: Effort | null; justification: string; calls: number; tokens: Usage; costUsd: number; msPerCall: number };
export type MixResult = {
  id: string;
  label: string;
  singleModel: boolean;
  /** Every planned business finished being tried. Without it nothing is compared. */
  complete: boolean;
  tried: number;
  planned: number;
  cases: number;
  finished: number;
  passed: number;
  passRate: RunStats;
  /** Cost of all runs, failed ones too, divided by finished reports. null: no report was finished. */
  costPerFinishedUsd: number | null;
  /** The same per run, for the spread. null: a run finished no report. */
  costPerFinished: RunStats | null;
  costPerPassedUsd: number | null;
  costUsd: number;
  unknownUsd: number;
  tokens: Usage;
  /** Seconds per business, averaged within each run. */
  latencyS: RunStats;
  failures: Array<{ reason: string; count: number; cases: string[]; example: string }>;
  perRole: RoleResult[];
};
export type Standing = "better" | "worse" | "no real difference";
export type Pair = { mix: string; against: string; passRate: Standing; cost: Standing; beats: boolean };
export type Verdict = { judged: false; why: string } | { judged: true; keep: string[]; pairs: Pair[]; text: string[] };
export type Comparison = {
  label: string;
  live: boolean;
  generatedAt: string;
  runs: number;
  cases: number;
  capUsd: number | null;
  /** The cost cap of one agent run in this comparison. null: each definition's own. */
  agentCapUsd: number | null;
  spentUsd: number;
  unknownUsd: number;
  stopped: string | null;
  assumptions: typeof ASSUMPTIONS;
  estimates: Estimate[];
  mixes: MixResult[];
  verdict: Verdict;
  businessRuns: BusinessRun[];
};

const sum = <T>(xs: readonly T[], f: (x: T) => number): number => xs.reduce((n, x) => n + f(x), 0);
const tokens = (cs: readonly MeteredCall[]): Usage => ({
  inputTokens: sum(cs, (c) => c.usage.inputTokens), outputTokens: sum(cs, (c) => c.usage.outputTokens),
  cacheReadTokens: sum(cs, (c) => c.usage.cacheReadTokens), cacheWriteTokens: sum(cs, (c) => c.usage.cacheWriteTokens),
});

export function summarise(mix: Mix, all: readonly BusinessRun[], runs: number, cases: number): MixResult {
  const mine = all.filter((b) => b.mix === mix.id);
  const byRun = Array.from({ length: runs }, (_, r) => mine.filter((b) => b.run === r)).filter((g) => g.length);
  const calls = mine.flatMap((b) => b.calls);
  const cost = sum(mine, (b) => b.costUsd);
  const finished = mine.filter((b) => b.finished).length, passed = mine.filter((b) => b.passed).length;
  const failures = new Map<string, MixResult["failures"][number]>();
  for (const b of mine.filter((x) => !x.passed)) {
    const f = failures.get(b.failure!) ?? { reason: b.failure!, count: 0, cases: [], example: b.problems[0] ?? "" };
    f.count++;
    if (!f.cases.includes(b.caseId)) f.cases.push(b.caseId);
    failures.set(f.reason, f);
  }
  return {
    id: mix.id, label: mix.label, singleModel: isSingleModel(mix),
    complete: mine.length === runs * cases, tried: mine.length, planned: runs * cases, cases, finished, passed,
    passRate: runStats(byRun.map((g) => g.filter((b) => b.passed).length / g.length)),
    costPerFinishedUsd: finished ? cost / finished : null,
    costPerFinished: byRun.length && byRun.every((g) => g.some((b) => b.finished)) ? runStats(byRun.map((g) => sum(g, (b) => b.costUsd) / g.filter((b) => b.finished).length)) : null,
    costPerPassedUsd: passed ? cost / passed : null,
    costUsd: cost, unknownUsd: sum(mine, (b) => b.unknownUsd), tokens: tokens(calls),
    latencyS: runStats(byRun.map((g) => sum(g, (b) => b.latencyMs) / g.length / 1000)),
    failures: [...failures.values()].sort((a, b) => b.count - a.count),
    perRole: ROLES.map((role) => {
      const cs = calls.filter((c) => c.role === role), m = mix.roles[role];
      return { role, model: m.model, effort: m.effort ?? null, justification: m.justification, calls: cs.length, tokens: tokens(cs), costUsd: sum(cs, (c) => c.costUsd), msPerCall: cs.length ? sum(cs, (c) => c.ms) / cs.length : 0 };
    }),
  };
}

const flip = (s: RunStats): RunStats => ({ ...s, mean: -s.mean });
/** A difference counts only if it is larger than both spreads (improve/policy.ts). */
const standing = (a: RunStats, b: RunStats): Standing => (gainBeyondNoise(b, a) ? "better" : gainBeyondNoise(a, b) ? "worse" : "no real difference");

export function comparePair(a: MixResult, b: MixResult): Pair {
  // Three equal runs show a spread of zero, which is luck as often as certainty, so one business either way never counts.
  const passRate = Math.abs(a.passRate.mean - b.passRate.mean) > 1 / a.cases + 1e-9 ? standing(a.passRate, b.passRate) : "no real difference";
  // A run that spent money and finished nothing has no finite cost per report: worse than any that has one.
  const ca = a.costPerFinished, cb = b.costPerFinished;
  const cost = ca && cb ? standing(flip(ca), flip(cb)) : ca ? "better" : cb ? "worse" : "no real difference";
  const beats = a.passed > 0 && ((passRate === "better" && cost !== "worse") || (cost === "better" && passRate !== "worse"));
  return { mix: a.id, against: b.id, passRate, cost, beats };
}

/** Failures caused by a limit we set in the agent definitions, not by the model. */
const isOurLimit = (reason: string): boolean => /: (budget_exhausted|token_limit)$/.test(reason);

/** The plan's rule: keep a mix only if it beats every single-model option. Never judged on fakes, on part of the runs, or when our own limits decided the result. */
export function judge(mixes: readonly MixResult[], live: boolean): Verdict {
  if (!live) return { judged: false, why: `${FAKE_LABEL}. The scripted agents answer the same way whatever model they are given.` };
  const cut = mixes.filter((m) => !m.complete);
  if (cut.length) return { judged: false, why: `not every run was made (${cut.map((m) => `${m.id}: ${m.tried} of ${m.planned}`).join(", ")}), so nothing is compared.` };
  const capped = mixes.filter((m) => m.failures.some((f) => isOurLimit(f.reason)));
  if (capped.length) return { judged: false, why: `our own cost or token limits stopped agents in ${capped.map((m) => m.id).join(", ")}. That says nothing about the model, so nothing is compared. Raise --agent-cap-usd, or the token limits, and run again.` };
  const missing = Object.values(MIXES).filter((m) => isSingleModel(m) && !mixes.some((x) => x.id === m.id)).map((m) => m.id);
  if (missing.length) return { judged: false, why: `the rule needs every single-model option, and these were not run: ${missing.join(", ")}.` };
  const singles = mixes.filter((m) => m.singleModel);
  const pairs = mixes.flatMap((a) => mixes.filter((b) => b.id !== a.id).map((b) => comparePair(a, b)));
  const keep: string[] = [], text: string[] = [];
  for (const m of mixes.filter((x) => !x.singleModel)) {
    const lost = pairs.filter((p) => p.mix === m.id && singles.some((s) => s.id === p.against) && !p.beats);
    if (!lost.length) keep.push(m.id);
    text.push(lost.length
      ? `Do not keep ${m.id}: it does not beat ${lost.map((p) => `${p.against} (pass rate: ${p.passRate}; cost: ${p.cost})`).join(", ")}.`
      : `${m.id} beats every single-model option.`);
  }
  const best = singles.filter((s) => singles.every((o) => o.id === s.id || pairs.find((p) => p.mix === s.id && p.against === o.id)!.beats));
  text.push(best.length ? `${best[0]!.id} beats the other single-model options.` : "No single-model option beats the others: the differences are within the spread, or one is better but costs more. That is the owner's choice.");
  return { judged: true, keep, pairs, text };
}

export type CompareOptions = {
  mixes?: readonly Mix[];
  runs?: number;
  cases?: readonly Example[];
  /** The cap for all calls of all mixes together. Optional with fakes only. */
  approval?: LiveApproval;
  /** The cost cap of one agent run, the same for every mix. Default: each definition's own. */
  agentCapUsd?: number | null;
  /** Default: the scripted careful team. */
  providerFor?: (role: Role, mix: Mix) => ModelProvider;
  now?: () => number;
  /** The report so far, after every business, so a crash does not lose results that were paid for. */
  onProgress?: (c: Comparison) => Promise<void> | void;
};

export async function estimates(o: Pick<CompareOptions, "mixes" | "runs" | "cases" | "agentCapUsd"> = {}): Promise<Estimate[]> {
  const cases = o.cases ?? goldenCases();
  const shared = { cases, runs: o.runs ?? MIN_RUNS, traces: await traceFakes(cases), limits: roleLimits(o.agentCapUsd), prices: new PriceTable(ANTHROPIC_PRICES) };
  return (o.mixes ?? Object.values(MIXES)).map((m) => estimateMix(m, shared));
}

/** The scripted team, with the token counter a real provider has, so the budget checks run as they would for real. */
const scripted = (role: Role): ModelProvider => {
  const fake = new FakeAgentProvider(carefulTeam[role]());
  return { id: fake.id, live: false, generate: fake.generate.bind(fake), countTokens: async (q) => Math.ceil(Buffer.byteLength(JSON.stringify([q.system, q.tools, q.messages])) / ASSUMPTIONS.bytesPerToken) };
};
export const goldenCases = (): readonly Example[] => loadGolden("diagnosis").examples as unknown as Example[];

export async function runComparison(o: CompareOptions = {}): Promise<Comparison> {
  const mixes = o.mixes ?? Object.values(MIXES), cases = o.cases ?? goldenCases(), runs = o.runs ?? MIN_RUNS;
  if (!Number.isInteger(runs) || runs < MIN_RUNS) throw new Error(`a comparison needs at least ${MIN_RUNS} runs to show its variance (got ${runs})`);
  if (!mixes.length || !cases.length) throw new Error("nothing to compare");
  const now = o.now ?? (() => performance.now());
  const prices = new PriceTable(ANTHROPIC_PRICES);
  const agentCapUsd = o.agentCapUsd ?? null;
  if (agentCapUsd !== null && !(Number.isFinite(agentCapUsd) && agentCapUsd > 0)) throw new Error("the cost cap of one agent must be above zero");
  const estimated = await estimates({ mixes, runs, cases, agentCapUsd });
  const inner = o.providerFor ?? scripted;
  const asked: LiveRequest = { businessRuns: mixes.length * cases.length * runs, expectedUsd: sum(estimated, (e) => e.expectedUsd), agentCapUsd };
  const assertLive = () => {
    assertLiveAllowed(o.approval ?? null, asked);
    const tight = estimated.flatMap((e) => e.tightCaps.map((t) => ({ ...t, mix: e.mix })));
    if (tight.length) throw new LiveRefusedError(`the cost cap of one agent would stop ${tight.map((t) => `${t.mix} ${t.role}`).join(", ")} before it finishes, so the money would be wasted. The estimate needs --agent-cap-usd of at least ${needed(tight)}`);
  };
  // Checked before the first call, and again for each provider as it is made.
  const allow = (p: ModelProvider): ModelProvider => {
    if (p.live) assertLive();
    return p;
  };
  if (o.approval?.live) assertLive();
  let live = false;
  for (const m of mixes) for (const r of ROLES) live = allow(inner(r, m)).live || live;
  const capUsd = o.approval?.capUsd ?? null;
  const ledger = new SpendLedger(capUsd ?? Infinity);
  const done: BusinessRun[] = [];
  const report = (): Comparison => {
    const results = mixes.map((m) => summarise(m, done, runs, cases.length));
    return {
      label: live ? LIVE_LABEL : FAKE_LABEL, live, generatedAt: new Date().toISOString(), runs, cases: cases.length, capUsd, agentCapUsd, spentUsd: ledger.spentUsd, unknownUsd: ledger.unknownUsd,
      stopped: ledger.stopped, assumptions: ASSUMPTIONS, estimates: estimated, mixes: results, verdict: judge(results, live), businessRuns: done,
    };
  };

  // Each round runs every mix, so a slow or bad hour at the provider does not fall on one mix alone.
  rounds: for (let run = 0; run < runs; run++) for (const mix of mixes) for (const c of cases) {
    const calls: MeteredCall[] = [];
    let refused: LiveRefusedError | null = null;
    const t0 = now();
    const r = await runExample(c, carefulTeam, {
      models: agentCapUsd === null ? mix.roles : Object.fromEntries(ROLES.map((r) => [r, { ...mix.roles[r], maxCostUsd: agentCapUsd }])),
      providerFor: (role) => {
        try {
          const p = allow(inner(role, mix));
          live ||= p.live;
          return new MeteredProvider({ inner: p, role, ledger, prices, calls, now });
        } catch (e) {
          if (e instanceof LiveRefusedError) refused = e;
          throw e;
        }
      },
    }).catch((e: unknown) => ({ ok: false, problems: [String((e as Error).message).slice(0, 300)], out: null, agentRuns: [] }));
    if (refused) throw refused;
    const latencyMs = now() - t0;
    const finished = r.out?.status === "done";
    const bad = r.agentRuns.find((a) => a.status !== "submitted");
    const b: BusinessRun = {
      mix: mix.id, run, caseId: c.id, finished, passed: r.ok, latencyMs, costUsd: sum(calls, (x) => x.costUsd), unknownUsd: sum(calls, (x) => x.unknownUsd), calls,
      failure: r.ok ? null : finished ? "finished, but the report was wrong" : !r.out ? "crashed" : bad ? `${bad.role}: ${bad.reason ?? bad.status}` : r.out.status === "failed" ? `${r.out.step}: output does not fit its schema` : r.out.status,
      problems: r.out?.status === "failed" ? [r.out.detail.slice(0, 300)] : r.problems.slice(0, 5),
    };
    if (ledger.stopped) {
      // Cut short, so it is neither a pass nor a failure; what it cost is still in the total.
      break rounds;
    }
    done.push(b);
    await o.onProgress?.(report());
  }
  return report();
}

/** The cap that fits every role, rounded up to the next 5 cents. */
const needed = (tight: ReadonlyArray<{ needUsd: number }>): string => (Math.ceil(Math.max(...tight.map((t) => t.needUsd)) * 20) / 20).toFixed(2);
const usd = (n: number | null, d = 4) => (n === null ? "none finished" : `$${n.toFixed(d)}`);
const pct = (s: RunStats) => `${(s.mean * 100).toFixed(1)}% (±${(s.spread * 100).toFixed(1)})`;
const int = (n: number) => Math.round(n).toLocaleString("en-US");
const cell = (s: string) => s.replace(/\s+/g, " ").replace(/\|/g, "\\|");

export function renderComparison(c: Comparison): string {
  const A = c.assumptions, L: string[] = [];
  const table = (head: string[], rows: string[][]) => L.push(`| ${head.join(" | ")} |`, `|${" --- |".repeat(head.length)}`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`), "");
  L.push(`# Model comparison, business diagnosis (${c.label})`, "");
  if (!c.live) L.push(`**This is ${FAKE_LABEL}.** Scripted agents answered, so the results below test the wiring only. They say nothing about any model (ADR-0019).`, "");
  L.push(`${c.cases} synthetic golden businesses, ${c.runs} runs each, for each mix. Made on ${c.generatedAt}. (±) is the spread: highest run minus lowest run.`, "");
  L.push(`Total cost: ${usd(c.spentUsd)}${c.live ? "" : " (made-up usage at real prices, not money spent)"}. Cap: ${c.capUsd === null ? "none (fakes)" : usd(c.capUsd, 2)}. Cap for one agent run: ${c.agentCapUsd === null ? "as in each definition" : usd(c.agentCapUsd, 2)}.${c.unknownUsd ? ` Up to ${usd(c.unknownUsd)} more may be billed for calls that failed without reporting their usage.` : ""}`, "");
  if (c.stopped) L.push(`**Stopped early:** ${c.stopped}. The business being run at that moment is left out of the results, but its cost is in the total.`, "");

  L.push("## Verdict", "");
  L.push(...(c.verdict.judged ? c.verdict.text.map((t) => `- ${t}`) : [`Not judged: ${c.verdict.why}`]), "");
  if (c.verdict.judged) {
    L.push("A difference counts only if it is larger than the spread of both sides and, for pass rate, larger than one business. To beat another option is to be really better on pass rate or cost, and not really worse on the other.", "");
    table(["Option", "Against", "Pass rate", "Cost per finished report", "Beats it"], c.verdict.pairs.map((p) => [p.mix, p.against, p.passRate, p.cost, p.beats ? "yes" : "no"]));
  }

  L.push("## Results", "");
  table(["Mix", "Runs made", "Pass rate", "Finished", "Cost per finished report", "Cost per correct report", "Seconds per business"],
    c.mixes.map((m) => [`${m.label} (\`${m.id}\`)`, `${m.tried} of ${m.planned}`, pct(m.passRate), String(m.finished), `${usd(m.costPerFinishedUsd)}${m.costPerFinished ? ` (±${m.costPerFinished.spread.toFixed(4)})` : ""}`, usd(m.costPerPassedUsd), `${m.latencyS.mean.toFixed(1)} (±${m.latencyS.spread.toFixed(1)})`]));
  L.push("Both costs include what failed runs cost.", "", "## Tokens", "");
  table(["Mix", "Input", "Cache read", "Cache write", "Output (thinking included)", "Total cost"], c.mixes.map((m) => [m.id, int(m.tokens.inputTokens), int(m.tokens.cacheReadTokens), int(m.tokens.cacheWriteTokens), int(m.tokens.outputTokens), usd(m.costUsd)]));
  L.push("## Failures by reason", "");
  const fails = c.mixes.flatMap((m) => m.failures.map((f) => [m.id, f.reason, String(f.count), f.cases.join(", "), f.example]));
  if (fails.length) table(["Mix", "Reason", "Count", "Businesses", "Example"], fails);
  else L.push("None.", "");
  if (fails.some((f) => isOurLimit(f[1]!))) L.push("`budget_exhausted` and `token_limit` mean our own limit for one agent stopped it. That is a limit we set, not the model's quality.", "");
  L.push("## Cost by role", "");
  table(["Mix", "Role", "Model", "Effort", "Calls", "Input", "Cache read", "Cache write", "Output", "Cost", "Seconds per call"],
    c.mixes.flatMap((m) => m.perRole.map((r) => [m.id, r.role, r.model, r.effort ?? "default", String(r.calls), int(r.tokens.inputTokens), int(r.tokens.cacheReadTokens), int(r.tokens.cacheWriteTokens), int(r.tokens.outputTokens), usd(r.costUsd), (r.msPerCall / 1000).toFixed(1)])));
  L.push(...renderEstimates(c.estimates, A));
  return L.join("\n");
}

export function renderEstimates(es: readonly Estimate[], A: typeof ASSUMPTIONS = ASSUMPTIONS): string[] {
  const total = (f: (e: Estimate) => number) => usd(sum(es, f), 2);
  const L = ["## What a real run would cost (estimate made before any run)", "",
    "| Mix | Business runs | Expected per business | Expected total | Worst case |", "| --- | --- | --- | --- | --- |",
    ...es.map((e) => `| ${e.mix} | ${e.businessRuns} | ${usd(e.perBusinessUsd)} | ${usd(e.expectedUsd, 2)} | ${usd(e.worstUsd, 2)} |`),
    `| **All** | ${sum(es, (e) => e.businessRuns)} | | ${total((e) => e.expectedUsd)} | ${total((e) => e.worstUsd)} |`, "",
    `**Expected** uses the prompt sizes of the fake team, plus guesses: ${A.bytesPerToken} bytes per token; ${A.extraTurns} more turns per agent than the fakes take, each adding ${int(A.extraTurnTokens)} tokens; thinking of ${int(A.thinkingTokensPerTurn.medium)} tokens a turn at medium effort and ${int(A.thinkingTokensPerTurn.high)} at high; each turn reads the earlier prompt from cache; and ${Math.round((A.margin - 1) * 100)}% on top for retries and extra findings.`, "",
    "**Worst case** is every possible agent run using its whole cost cap. The total spend cap stops the comparison long before that.", ""];
  const tight = es.flatMap((e) => e.tightCaps.map((t) => `${e.mix}, ${t.role} (${Math.round(t.share * 100)}% of its runs)`));
  if (tight.length) L.push(`**A real run would be refused:** the cost cap of one agent would stop these before they finish: ${tight.join("; ")}. That would show our cap, not the model's quality. The estimate needs \`--agent-cap-usd\` of at least ${needed(es.flatMap((e) => e.tightCaps))}.`, "");
  return L;
}
