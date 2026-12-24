import { readFileSync } from "node:fs";
import { z } from "zod";
import { args } from "./bench/args.ts";
import { DEPARTMENTS, planOf } from "./bench/departments.ts";
import { runJob, setup } from "./bench/run.ts";
import { RunStore } from "./bench/store.ts";

/**
 * One department's job, made up, result as JSON (ADR-0062).
 *   pnpm agent:run job.json [--dry-run] [--one-writer] [--limit <dollars, at most 8>]
 *   cat job.json | pnpm agent:run
 * job.json: {"department": "front-desk", "input": {"info": "...", "message": "..."}}
 *   WF_AGENTS_REAL_AI=1 with ANTHROPIC_API_KEY: the real provider. Off: the scripted stand-in.
 *   WF_BENCH_DIR: where runs and the spending are kept (default .bench/).
 */
const Job = z.strictObject({ department: z.enum(DEPARTMENTS), input: z.record(z.string(), z.unknown()) });
try {
  const a = args(process.argv.slice(2));
  const job = Job.parse(JSON.parse(readFileSync(a.positionals[0] ?? 0, "utf8")));
  const store = new RunStore();
  if (a.dryRun) {
    const plan = await planOf(job.department, job.input, a.mode);
    console.log(JSON.stringify({ dryRun: true, department: job.department, mode: a.mode, agents: plan, likelyUsd: plan.reduce((n, x) => n + x.likelyUsd, 0), highestUsd: plan.reduce((n, x) => n + x.highestUsd, 0) }, null, 2));
  } else {
    const run = await runJob(store, setup(store, process.env, a.limitUsd), { ...job, mode: a.mode });
    const t = run.totals;
    console.log(JSON.stringify({ run: run.id, standIn: run.standIn, answer: run.answer, checks: run.checks, tokens: { input: t.inputTokens, output: t.outputTokens, cacheRead: t.cacheReadTokens, cacheWrite: t.cacheWriteTokens }, costUsd: t.costUsd, ms: t.ms, turns: t.turns, cacheHitRate: t.cacheHitRate, stopped: run.cutShort }, null, 2));
    if (run.cutShort) process.exitCode = 3;
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
}
