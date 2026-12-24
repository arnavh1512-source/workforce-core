import { HoneytokenGuard } from "../../../../src/core/honeytokens.ts";
import { MemorySpend } from "../../../../src/quality/spend.ts";
import { MemoryEventSink } from "../../../../src/tools/gateway.ts";
import { MIN_RUNS, runEval, type EvalReport } from "../../../../src/quality/evals.ts";
import { loadGolden } from "../../../../src/quality/golden.ts";
import { FakeAgentProvider } from "../../../../src/testing/fake-agents.ts";
import { MemoryOwnership } from "../../../../src/tools/ownership-memory.ts";
import { carefulTeam } from "../fakes/agents.ts";
import { AS_OF, syntheticClient, type Plant } from "../fakes/clients.ts";
import { memoryServices } from "../fakes/memory-store.ts";
import { DiagnosisPipeline, type AgentRun, type DiagnosisDeps, type DiagnosisOutcome } from "../pipeline.ts";
import type { Sector } from "../presets.ts";
import { listFindings } from "../store.ts";
import type { FindingContent } from "../team/types.ts";

/** The Diagnosis golden set (batch 8): synthetic businesses with planted problems, a careful fake team, 3+ runs. Fakes only. */
export type Expect = { domains: string[]; mustMention: string[]; mustNotMention?: string[]; verdict?: Record<string, string>; valueFound?: number; duplicates?: number; suspicious?: number; gapNoted?: string; sawNothing?: boolean };
export type Example = { id: string; sector: Sector; plants: Plant[]; expect: Expect };
export type Team = typeof carefulTeam;

/** `using`: the model comparison supplies its own providers and a model per role. */
export async function runExample(e: Example, team: Team = carefulTeam, using: Partial<Pick<DiagnosisDeps, "providerFor" | "models">> = {}): Promise<{ ok: boolean; problems: string[]; out: DiagnosisOutcome; modelRuns: number; costUsd: number; agentRuns: readonly AgentRun[] }> {
  const services = memoryServices();
  const own = new MemoryOwnership();
  let modelRuns = 0;
  const p = new DiagnosisPipeline({ honeytokens: new HoneytokenGuard([]), audit: new MemoryEventSink(), spend: new MemorySpend(), /* invented data, no database: nothing planted, nothing to keep */ project: "golden", services, owner: "w1", ownership: { ownClaim: own.ownClaim.bind(own), ownRelease: own.ownRelease.bind(own), ownRenew: async () => true }, providerFor: (r) => (modelRuns++, using.providerFor?.(r) ?? new FakeAgentProvider(team[r]())), ...(using.models ? { models: using.models } : {}) });
  const out = await p.run({ sector: e.sector, kind: "one_off", asOf: AS_OF, openingBalance: null, files: syntheticClient({ sector: e.sector, plants: e.plants }) });
  const problems: string[] = [];
  if (out.status !== "done") return { ok: false, problems: [`the run ended ${out.status}`], out, modelRuns, costUsd: p.costUsd, agentRuns: p.agentRuns };
  const need = (ok: boolean, what: string) => { if (!ok) problems.push(what); };
  const fs = (await listFindings<FindingContent>(services.domain!, out.runId, "verifier")).filter((f) => !f.mergedInto);
  const text = [...out.report.saw, ...out.report.uncertain, ...out.report.checkNext, ...out.report.tryNext].map((s) => s.text).join("\n");
  const x = e.expect;
  const domains = [...new Set(fs.flatMap((f) => f.content.domains))].sort();
  need(JSON.stringify(domains) === JSON.stringify([...x.domains].sort()), `domains found: ${domains.join(", ") || "none"}`);
  for (const m of x.mustMention) need(text.includes(m), `does not mention "${m}"`);
  for (const m of x.mustNotMention ?? []) need(!text.toLowerCase().includes(m.toLowerCase()), `mentions "${m}"`);
  for (const [d, v] of Object.entries(x.verdict ?? {})) need(fs.some((f) => f.content.domains.includes(d as never) && f.verdict === v), `no ${v} finding in ${d}`);
  if (x.valueFound !== undefined) need(out.valueFound === x.valueFound, `value found ${out.valueFound}, expected ${x.valueFound}`);
  if (x.duplicates !== undefined) need(out.intake.files.filter((f) => f.duplicate).length === x.duplicates, "duplicate files not recognised");
  need(out.intake.suspicious.length === (x.suspicious ?? 0), `${out.intake.suspicious.length} suspicious row(s) reported`);
  if (x.gapNoted) need(out.intake.gaps.some((g) => g.includes(x.gapNoted!)), `the gap ${x.gapNoted} is not reported`);
  if (x.sawNothing) need(out.report.saw.length === 0, "claims something on a thin history");
  for (const c of out.checks) need(c.ok, `${c.check}: ${c.problems.join("; ")}`);
  return { ok: problems.length === 0, problems, out, modelRuns, costUsd: p.costUsd, agentRuns: p.agentRuns };
}

export async function runDiagnosisGolden(opts: { runs?: number; team?: Team } = {}): Promise<{ report: EvalReport; failures: string[] }> {
  const failures = new Set<string>();
  const report = await runEval({
    name: "diagnosis golden (tools, checks, careful fake team)", cases: loadGolden("diagnosis").examples as unknown as Example[], runs: opts.runs ?? MIN_RUNS,
    runCase: async (e) => {
      const r = await runExample(e, opts.team);
      if (!r.ok) failures.add(`${e.id}: ${r.problems.join("; ")}`);
      return { passed: r.ok, costUsd: r.costUsd, toolCalls: r.modelRuns };
    },
  });
  return { report, failures: [...failures] };
}
