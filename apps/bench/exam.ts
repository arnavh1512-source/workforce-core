import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HoneytokenGuard } from "../../src/core/honeytokens.ts";
import { MemorySpend } from "../../src/quality/spend.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { MemoryEventSink } from "../../src/tools/gateway.ts";
import { fingerprint, isStale, type Briefing } from "../../domains/diagnosis/src/advisor/briefing.ts";
import { advise, makeBriefing, type AdvisorDeps } from "../../domains/diagnosis/src/advisor/run.ts";
import type { ModelOverride } from "../../src/agents/model-selector.ts";
import { CASES, DEPARTMENT_OF, ERRORS_ALLOWED, judge, judgeBriefing, SETS, type ExamCase, type Level } from "../../evals/company/cases.ts";
import { Meter, prices } from "./meter.ts";
import type { Setup } from "./run.ts";
import type { RunStore } from "./store.ts";

/** The company advisor's exam (ADR-0063, stricter since ADR-0092), under the bench's own spending limit. */
export const MODELS: Record<string, ModelOverride> = {
  opus: { model: "claude-opus-5-6", tier: "large", maxCostUsd: 3, justification: "the exam compares models" },
  haiku: { model: "claude-haiku-5-5", tier: "small", justification: "the exam compares models" },
};
/** As the company site does it: the size of each request picks the model (ADR-0067). */
export const FIT = "fit";
export type ExamLine = { id: string; /** Which of the k runs. */ attempt: number; level: Level; passed: boolean; status: string; rounds: number; why: string[]; costUsd: number; ms: number; run: string };
export type ExamOptions = { level?: Level; only?: string[]; set?: string; model?: string; at?: number; standIn?: FakeBehavior; /** How often each question runs, 1 to 5. */ k?: number };
export type ExamResult = {
  lines: ExamLine[]; skipped: string[]; stopped: string | null; briefing: string | null;
  questions: Array<{ id: string; passed: number; of: number }>;
  /** Departments with more runs with a wrong figure than they are allowed (ADR-0092). */
  limits: Array<{ department: string; wrong: number; allowed: number }>;
};

/**
 * What a run is likely to cost, from the usual run of the adviser and its reviewer; the briefing
 * once. An estimate, not a ceiling: the ceiling is the meter's limit on every call.
 */
const RUN_USD = 0.41, OPUS_RUN_USD = 1, BRIEFING_USD = 0.35;
export const estimateUsd = (queue: readonly ExamCase[], k: number, model?: string): number =>
  queue.length * k * (model === "opus" ? OPUS_RUN_USD : RUN_USD) + (queue.some((c) => SETS[c.set].briefed) ? BRIEFING_USD : 0);

export function chosen(o: ExamOptions): ExamCase[] {
  const unknown = (o.only ?? []).filter((id) => !CASES.some((c) => c.id === id));
  if (unknown.length) throw new Error(`no such case: ${unknown.join(", ")}`);
  return CASES.filter((c) => (!o.level || c.level === o.level) && (!o.set || c.set === o.set) && (!o.only || o.only.includes(c.id)));
}

/** Made once for a set of files and kept beside the runs, as the product would keep it with the company. */
async function briefingFor(store: RunStore, s: Setup, o: ExamOptions, set: (typeof SETS)[keyof typeof SETS], files: NonNullable<ReturnType<typeof set.files>>): Promise<{ briefing: Briefing | null; note: string }> {
  const file = join(store.dir, `briefing-${s.real ? "real" : "stand-in"}-${fingerprint(files)}.json`);
  try {
    const kept = JSON.parse(readFileSync(file, "utf8")) as Briefing;
    if (!isStale(kept, files, set.today)) return { briefing: kept, note: "briefing: kept from before" };
  } catch { /* none yet */ }
  const meter = new Meter(s.real ? s.ledger : null);
  const r = await makeBriefing(deps(s, o, meter, set.company, "made-up-saanjh"), { today: set.today, files });
  if (r.status === "failed") return { briefing: null, note: `briefing: FAILED, $${meter.totals().costUsd.toFixed(3)}: ${r.reason}` };
  mkdirSync(store.dir, { recursive: true });
  writeFileSync(file, JSON.stringify(r.briefing, null, 1));
  const missed = judgeBriefing(r.briefing);
  return { briefing: r.briefing, note: `briefing: ${missed.length ? `FAIL: ${missed.join("; ")}` : "PASS"}, $${meter.totals().costUsd.toFixed(3)}` };
}
const nothing: FakeBehavior = (t) => ({ submit: "agreed" in t.input && !("request" in t.input) ? { rules: [], alerts: [], cash: [] } : { kind: "cannot", title: "Stand-in", short: { answer: { text: "A stand-in cannot answer.", cites: [], suggestion: false }, actions: [] }, sections: [], question: null, missing: [] } });
const deps = (s: Setup, o: ExamOptions, meter: Meter, company: string, project: string): AdvisorDeps => ({
  project, company, prices, honeytokens: new HoneytokenGuard([]), audit: new MemoryEventSink(), spend: new MemorySpend(),
  provider: (agent) => meter.wrap(agent, s.real ?? new FakeAgentProvider(o.standIn ?? nothing)), ...(o.model === FIT ? { fit: true } : o.model ? { model: MODELS[o.model]! } : {}),
});

export async function exam(store: RunStore, s: Setup, o: ExamOptions): Promise<ExamResult> {
  const k = o.k ?? 1;
  if (!Number.isInteger(k) || k < 1 || k > 5) throw new Error("k is a whole number from 1 to 5");
  if (o.model && o.model !== FIT && !MODELS[o.model]) throw new Error(`the model is one of: ${[FIT, ...Object.keys(MODELS)].join(", ")}`);
  if (s.real && !s.ledger) throw new Error("a real provider needs the spending limit");
  const queue = chosen(o), lines: ExamLine[] = [], skipped: string[] = [];
  let stopped: string | null = null;
  const files = new Map(Object.entries(SETS).filter(([k]) => queue.some((c) => c.set === k)).map(([k, v]) => [k, v.files()]));
  // Half an exam of several runs says nothing about passes out of k: it is not started.
  if (s.real && k > 1) {
    const need = estimateUsd(queue.filter((c) => files.get(c.set)), k, o.model), left = s.ledger!.limitUsd - s.ledger!.spentUsd();
    if (need > left) throw new Error(`not started: the estimate for ${k} runs of each question is $${need.toFixed(2)}, and $${left.toFixed(2)} is left of the session limit; choose fewer questions or a smaller --k`);
  }
  const own = queue.find((c) => SETS[c.set].briefed);
  const shared = own ? await briefingFor(store, s, o, SETS[own.set], files.get(own.set)!) : null;
  const one = async ({ c, attempt }: { c: ExamCase; attempt: number }) => {
    const set = SETS[c.set], given = files.get(c.set);
    if (!given) return void (attempt === 1 && skipped.push(c.id));
    const meter = new Meter(s.real ? s.ledger : null), started = performance.now();
    const project = `made-up-${c.set}`;
    const out = await advise(deps(s, o, meter, set.company, project), { request: c.request, today: set.today, files: given, briefing: set.briefed ? shared?.briefing ?? null : null });
    if (meter.limitHit) stopped = meter.limitHit;
    const r = out.status === "failed" ? { status: "failed", text: out.reason, problems: [] as string[] } : out;
    const why = judge(c, r), ms = Math.round(performance.now() - started), totals = meter.totals();
    const id = `${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${randomUUID().slice(0, 8)}`;
    store.save({
      id, key: id, at: new Date().toISOString(), department: "advisor", caseId: c.id, attempt, mode: "split", standIn: s.real === null, input: { request: c.request, set: c.set },
      answer: { status: r.status, text: r.text, data: { rounds: "rounds" in out ? out.rounds : 0, model: o.model ?? "default", size: "size" in out ? out.size : null, reviewed: "reviewed" in out ? out.reviewed : [] } }, checks: [{ check: "advisor.answer", ok: !r.problems.length, problems: r.problems }],
      failures: why.map((detail) => ({ type: detail.startsWith("check:") ? "failed_check" as const : detail.startsWith("the figure") ? "wrong_figure" as const : detail.startsWith("no answer") ? "no_result" as const : "missing_fact" as const, detail })),
      steps: meter.steps, totals: { ...totals, ms }, cutShort: meter.limitHit,
    });
    lines.push({ id: c.id, attempt, level: c.level, passed: !why.length, status: r.status, rounds: "rounds" in out ? out.rounds : 0, why, costUsd: totals.costUsd, ms, run: id });
  };
  const work = queue.flatMap((c) => Array.from({ length: k }, (_, i) => ({ c, attempt: i + 1 })));
  await Promise.all(Array.from({ length: Math.min(o.at ?? 4, work.length) }, async () => {
    for (let w = work.shift(); w && !stopped; w = work.shift()) await one(w);
  }));
  const sorted = CASES.flatMap((c) => lines.filter((l) => l.id === c.id).toSorted((a, b) => a.attempt - b.attempt));
  // A run the limit stopped before it began is not a pass.
  const questions = queue.filter((c) => files.get(c.set)).map((c) => ({ id: c.id, passed: sorted.filter((l) => l.id === c.id && l.passed).length, of: k }));
  const wrong = new Map<string, number>();
  for (const l of sorted) if (l.why.some((w) => w.startsWith("the figure") || w.startsWith("says a wrong figure"))) wrong.set(DEPARTMENT_OF[l.id]!, (wrong.get(DEPARTMENT_OF[l.id]!) ?? 0) + 1);
  const limits = [...wrong].flatMap(([department, n]) => (n > ERRORS_ALLOWED[department]! ? [{ department, wrong: n, allowed: ERRORS_ALLOWED[department]! }] : []));
  return { lines: sorted, skipped, stopped, briefing: shared?.note ?? null, questions, limits };
}

/** The end of the exam in words: each question's passes, the pass rate, the unstable ones and the limits passed. */
export function summary(r: ExamResult): string {
  const all = r.questions.filter((q) => q.passed === q.of).length, runs = r.lines.filter((l) => l.passed).length;
  const unstable = r.questions.filter((q) => q.passed > 0 && q.passed < q.of);
  const several = r.questions.some((q) => q.of > 1);
  return [
    ...(several ? r.questions.map((q) => `${q.id} ${q.passed} of ${q.of}`) : []),
    `${all} of ${r.questions.length} questions passed every time (${r.questions.length ? Math.round((100 * all) / r.questions.length) : 0}%); ${runs} of ${r.lines.length} runs`,
    ...(unstable.length ? [`Unstable: ${unstable.map((q) => q.id).join(", ")}`] : []),
    ...r.limits.map((l) => `LIMIT PASSED: ${l.department}: ${l.wrong} run${l.wrong === 1 ? "" : "s"} with a wrong figure, ${l.allowed} allowed`),
  ].join("\n");
}
