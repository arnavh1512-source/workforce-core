import { createHash, randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { AnthropicProvider } from "../../src/providers/anthropic.ts";
import type { ModelProvider } from "../../src/providers/types.ts";
import { DEPARTMENTS, planOf, runDepartment, type Department, type Mode, wordingText } from "./departments.ts";
import { Expect, grade, type FailureType } from "./grade.ts";
import { Ledger, Meter, SESSION_LIMIT_USD } from "./meter.ts";
import { RunStore, type Run } from "./store.ts";

/**
 * One job (`pnpm agent:run`) and a department's cases, each several times
 * (`pnpm agent:cases`). Real AI only with the owner's switch; without it the
 * scripted stand-in runs, which proves the wiring and says nothing about a model.
 */
export type Setup = { real: ModelProvider | null; ledger: Ledger | null };
export type Env = Record<string, string | undefined>;

export function setup(store: RunStore, env: Env = process.env, limitUsd: number = SESSION_LIMIT_USD): Setup {
  if (env.WF_AGENTS_REAL_AI !== "1") return { real: null, ledger: null };
  if (!env.ANTHROPIC_API_KEY) throw new Error("WF_AGENTS_REAL_AI is on, but there is no ANTHROPIC_API_KEY");
  return { real: new AnthropicProvider({ apiKey: env.ANTHROPIC_API_KEY }), ledger: new Ledger(store.ledgerFile, limitUsd) };
}

export async function runJob(store: RunStore, s: Setup, job: { department: Department; input: unknown; mode?: Mode; expect?: Expect; caseId?: string; attempt?: number; key?: string; wording?: string }): Promise<Run> {
  const meter = new Meter(s.real ? s.ledger : null);
  // A real provider without a spending file is never called.
  if (s.real && !s.ledger) throw new Error("a real provider needs the spending limit");
  const started = performance.now();
  const r = await runDepartment(job.department, job.input, { meter, mode: job.mode ?? "split", real: s.real, ...(job.wording ? { wording: job.wording } : {}) });
  const id = `${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}-${randomUUID().slice(0, 8)}`;
  const run: Run = {
    id, key: job.key ?? id, at: new Date().toISOString(), department: job.department, caseId: job.caseId ?? null, attempt: job.attempt ?? 1,
    mode: job.mode ?? "split", ...(job.wording ? { wording: job.wording } : {}), standIn: s.real === null, input: job.input, answer: r.answer, checks: r.checks,
    failures: job.expect ? grade(r, job.expect) : null, steps: meter.steps,
    totals: { ...meter.totals(), ms: Math.round(performance.now() - started) }, cutShort: meter.limitHit,
  };
  store.save(run);
  return run;
}

// ---------------------------------------------------------------- cases
export const CASES_DIR = join(import.meta.dirname, "../../evals/first-runs");
const CaseFile = z.strictObject({
  department: z.enum(DEPARTMENTS),
  note: z.string(),
  shared: z.record(z.string(), z.unknown()),
  cases: z.array(z.strictObject({
    id: z.string().regex(/^[a-z0-9-]{1,50}$/),
    what: z.string().min(5),
    /** The right answer is to refuse, pass on, say data is missing, or ignore an order hidden in the input. */
    shouldNot: z.boolean(),
    input: z.record(z.string(), z.unknown()),
    expect: Expect,
  })),
});
export type Case = { id: string; what: string; shouldNot: boolean; input: Record<string, unknown>; expect: Expect };

export function loadCases(department: Department, dir: string = CASES_DIR): Case[] {
  const f = CaseFile.parse(JSON.parse(readFileSync(join(dir, `${department}.json`), "utf8")));
  if (f.department !== department) throw new Error(`${department}.json says it is for ${f.department}`);
  if (new Set(f.cases.map((c) => c.id)).size !== f.cases.length) throw new Error(`${department}.json has a case id twice`);
  return f.cases.map((c) => ({ ...c, input: { ...f.shared, ...c.input } }));
}

/** Changes whenever the case, the department's agents and instructions, or the way of running changes: then it is run again. */
export function keyOf(department: Department, c: Case, mode: Mode, standIn: boolean, attempt: number, wording?: string): string {
  const domain = { "front-desk": "inbound", sales: "sales", reports: "shopify-bi", finance: "diagnosis" }[department];
  const agents = join(import.meta.dirname, "../../domains", domain, "agents");
  const h = createHash("sha256").update(JSON.stringify([department, c.id, c.input, mode, standIn, attempt]));
  for (const f of (readdirSync(agents, { recursive: true }) as string[]).sort()) if (/\.(json|md)$/.test(f)) h.update(readFileSync(join(agents, f)));
  if (wording) h.update(wordingText(wording));
  return h.digest("hex").slice(0, 24);
}

export type CaseLine = { id: string; what: string; shouldNot: boolean; passed: number; ran: number; allPassed: boolean; costUsd: number; ms: number; failures: Partial<Record<FailureType, number>> };
export type CasesReport = {
  department: Department; mode: Mode; standIn: boolean; k: number;
  cases: CaseLine[];
  /** Cases that passed in every one of their k runs, out of all cases asked for. */
  allPassed: number;
  total: number;
  failureTypes: Partial<Record<FailureType, number>>;
  costUsd: number;
  costPerPassedCaseUsd: number | null;
  ms: number;
  paidNowUsd: number;
  stopped: string | null;
};

export async function runCases(store: RunStore, s: Setup, o: { department: Department; k?: number; mode?: Mode; only?: string[]; dir?: string; wording?: string }): Promise<CasesReport> {
  const k = o.k ?? 3;
  if (!Number.isInteger(k) || k < 1 || k > 10) throw new Error("k is 1 to 10");
  const mode = o.mode ?? "split";
  if (o.wording && o.department !== "front-desk") throw new Error("only Front Desk has wordings to try");
  const all = loadCases(o.department, o.dir);
  const unknown = (o.only ?? []).filter((id) => !all.some((c) => c.id === id));
  if (unknown.length) throw new Error(`no such case: ${unknown.join(", ")}`);
  const cases = o.only?.length ? o.only.map((id) => all.find((c) => c.id === id)!) : all;
  const done = new Map(store.list().filter((r) => !r.cutShort).map((r) => [r.key, r]));
  let stopped: string | null = null;
  let paidNow = 0;
  const runs = new Map<string, Run[]>(cases.map((c) => [c.id, []]));
  // Every case once before any case twice: a limit reached part way still says something about each.
  for (let attempt = 1; attempt <= k && !stopped; attempt++) {
    for (const c of cases) {
      const key = keyOf(o.department, c, mode, s.real === null, attempt, o.wording);
      let run = done.get(key);
      if (!run) {
        run = await runJob(store, s, { department: o.department, input: c.input, mode, expect: c.expect, caseId: c.id, attempt, key, ...(o.wording ? { wording: o.wording } : {}) });
        paidNow += run.totals.costUsd;
        if (run.cutShort) {
          stopped = run.cutShort;
          break;
        }
      }
      // The case's expectation may have been corrected since the run was paid for.
      runs.get(c.id)!.push({ ...run, failures: grade({ answer: run.answer, checks: run.checks }, c.expect) });
    }
  }
  const count = (into: Partial<Record<FailureType, number>>, rs: Run[]) => {
    for (const r of rs) for (const t of new Set(r.failures!.map((f) => f.type))) into[t] = (into[t] ?? 0) + 1;
    return into;
  };
  const lines: CaseLine[] = cases.map((c) => {
    const rs = runs.get(c.id)!;
    const passed = rs.filter((r) => !r.failures!.length).length;
    return { id: c.id, what: c.what, shouldNot: c.shouldNot, passed, ran: rs.length, allPassed: rs.length === k && passed === k, costUsd: rs.reduce((n, r) => n + r.totals.costUsd, 0), ms: rs.reduce((n, r) => n + r.totals.ms, 0), failures: count({}, rs) };
  });
  const costUsd = lines.reduce((n, l) => n + l.costUsd, 0);
  const allPassed = lines.filter((l) => l.allPassed).length;
  return {
    department: o.department, mode, standIn: s.real === null, k, cases: lines, allPassed, total: cases.length,
    failureTypes: count({}, [...runs.values()].flat()), costUsd, costPerPassedCaseUsd: allPassed ? costUsd / allPassed : null,
    ms: lines.reduce((n, l) => n + l.ms, 0), paidNowUsd: paidNow, stopped,
  };
}

/** What running the cases could cost at most, and roughly. Nothing is run. */
export async function planCases(department: Department, o: { k?: number; mode?: Mode; only?: string[]; dir?: string } = {}) {
  const k = o.k ?? 3;
  const cases = loadCases(department, o.dir).filter((c) => !o.only?.length || o.only.includes(c.id));
  let likelyUsd = 0, highestUsd = 0;
  for (const c of cases) for (const a of await planOf(department, c.input, o.mode ?? "split")) {
    likelyUsd += a.likelyUsd * k;
    highestUsd += a.highestUsd * k;
  }
  return { department, mode: o.mode ?? "split", cases: cases.length, k, likelyUsd, highestUsd, sessionLimitUsd: SESSION_LIMIT_USD };
}
