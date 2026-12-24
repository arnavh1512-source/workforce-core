import { args, department } from "./bench/args.ts";
import { planCases, runCases, setup } from "./bench/run.ts";
import { RunStore } from "./bench/store.ts";

/**
 * A department's cases, each k times (default 3), judged by code (ADR-0062).
 *   pnpm agent:cases front-desk [--k 3] [--only id,id] [--one-writer] [--wording v3] [--dry-run] [--limit <dollars, at most 8>]
 * --wording tries a draft Front Desk wording (domains/inbound/prompts/responder); it switches nothing on.
 * Finished runs are kept: running again pays only for what is not done.
 */
try {
  const a = args(process.argv.slice(2));
  const d = department(a.positionals[0]);
  if (a.dryRun) console.log(JSON.stringify({ dryRun: true, ...(await planCases(d, a)) }, null, 2));
  else {
    const store = new RunStore();
    const report = await runCases(store, setup(store, process.env, a.limitUsd), { department: d, ...a });
    console.log(JSON.stringify(report, null, 2));
    if (report.stopped) process.exitCode = 3;
  }
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
}
