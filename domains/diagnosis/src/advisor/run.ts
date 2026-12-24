import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildDefinition, type AgentDefinition } from "../../../../src/agents/loader.ts";
import { selectModel, type ModelOverride } from "../../../../src/agents/model-selector.ts";
import { runAgent } from "../../../../src/agents/runtime.ts";
import type { HoneytokenGuard } from "../../../../src/core/honeytokens.ts";
import type { PriceTable } from "../../../../src/providers/pricing.ts";
import type { ModelProvider } from "../../../../src/providers/types.ts";
import { spendMeter, type SpendStore } from "../../../../src/quality/spend.ts";
import { ToolGateway } from "../../../../src/tools/gateway.ts";
import { ToolRegistry } from "../../../../src/tools/registry.ts";
import type { GatewayEventSink, TaskServices } from "../../../../src/tools/types.ts";
import { Answer, renderAnswer, Review } from "./answer.ts";
import { readLibrary, type Upload } from "./tables.ts";
import { advisorState, advisorTools, knowHow } from "./tools.ts";

/**
 * The company advisor (ADR-0063): a request in the owner's own words, the
 * company's own files, an answer. There is no fixed list of steps. What is fixed
 * is what keeps it honest: code does the arithmetic, every figure names its
 * rows, and an answer with a problem goes back once with the reasons.
 */
export const ADVISOR_DIR = join(import.meta.dirname, "../../agents");
export type AdvisorDeps = {
  project: string;
  company: string;
  provider: (agentId: string) => ModelProvider;
  prices: PriceTable;
  honeytokens: HoneytokenGuard;
  audit: GatewayEventSink;
  spend: SpendStore;
  stopped?: () => Promise<boolean>;
  model?: ModelOverride;
};
export type AdvisorOutcome =
  | { status: Answer["kind"]; text: string; answer: Answer; problems: string[]; rounds: number; /** What the reviewer sent back. */ reviewed: string[] }
  | { status: "failed"; reason: string };

export async function advisorDefinition(registry: ToolRegistry): Promise<AgentDefinition> {
  return buildDefinition(JSON.parse(readFileSync(join(ADVISOR_DIR, "advisor.json"), "utf8")), "advisor.json", ADVISOR_DIR, { registry });
}

export async function reviewerDefinition(): Promise<AgentDefinition> {
  return buildDefinition(JSON.parse(readFileSync(join(ADVISOR_DIR, "reviewer.json"), "utf8")), "reviewer.json", ADVISOR_DIR, { registry: new ToolRegistry() });
}

/** A second pair of eyes: does each figure mean what the sentence says it means? It has no tools and changes nothing. */
async function review(d: AdvisorDeps, q: { request: string; today: string }, audited: string, stopped: () => Promise<boolean>): Promise<string[]> {
  const def = await reviewerDefinition();
  const session = new ToolGateway(new ToolRegistry(), d.audit).openSession(
    { agentId: def.id, projectId: d.project, objectiveId: `advisor:${d.project}`, taskId: "advisor:review", grantedPermissions: new Set(def.permissions), quarantined: false },
    def.tools, def.outputSchema, { services: { stopped } as TaskServices, honeytokens: d.honeytokens },
  );
  const run = await runAgent({
    definition: def, input: { request: q.request, today: q.today, answer: audited.slice(0, 60_000) }, provider: d.provider(def.id), session, stopped,
    model: selectModel(def), prices: d.prices, honeytokens: d.honeytokens, meter: spendMeter(d.spend, { projectId: d.project, agent: def.id, correlation: `advisor:${randomUUID()}` }),
  });
  // The figures are already checked by code: without a reviewer the answer still stands on that.
  return run.status === "submitted" ? Review.parse(run.output).mistakes.map((m) => `the reviewer: "${m.quote}": ${m.why}`.slice(0, 500)) : [];
}

export async function advise(d: AdvisorDeps, q: { request: string; today: string; files: readonly Upload[] }): Promise<AdvisorOutcome> {
  const lib = readLibrary(q.files);
  // No file at all is fine: some questions are about people or plans. Files that all fail to read are not.
  if (q.files.length && !lib.tables.length && !lib.docs.length) return { status: "failed", reason: "no file could be read" };
  const state = advisorState(d.project, lib);
  const registry = new ToolRegistry();
  for (const t of advisorTools(state, lib)) registry.register(t);
  const base = await advisorDefinition(registry);
  const def = d.model?.maxCostUsd ? { ...base, limits: { ...base.limits, maxCostUsd: d.model.maxCostUsd } } : base;
  const stopped = d.stopped ?? (async () => false);
  const expertise = [...knowHow().values()].filter((p) => !base.playbooks?.includes(p.id)).map((p) => ({ id: p.id, title: `${p.department.replaceAll("_", " ")}: ${p.title}` }));
  let reviewed: string[] = [];
  let problems: string[] = [], previous: string | null = null;
  for (let round = 1; ; round++) {
    const session = new ToolGateway(registry, d.audit).openSession(
      { agentId: def.id, projectId: d.project, objectiveId: `advisor:${d.project}`, taskId: `advisor:${round}`, grantedPermissions: new Set(def.permissions), quarantined: false },
      def.tools, def.outputSchema, { services: { stopped } as TaskServices, honeytokens: d.honeytokens },
    );
    const run = await runAgent({
      definition: def, input: { request: q.request, today: q.today, company: d.company, expertise, problems, previous }, provider: d.provider(def.id), session, stopped,
      model: selectModel(def, d.model), ...(d.model?.effort ? { effort: d.model.effort } : {}), prices: d.prices, honeytokens: d.honeytokens,
      meter: spendMeter(d.spend, { projectId: d.project, agent: def.id, correlation: `advisor:${randomUUID()}` }),
    });
    if (run.status !== "submitted") return { status: "failed", reason: `${run.status}${"detail" in run ? `: ${run.detail}` : ""}` };
    const answer = Answer.parse(run.output);
    const r = renderAnswer(answer, state, lib, q.request);
    if (round === 1 && /⟦/.test(r.audited)) reviewed = await review(d, q, r.audited, stopped);
    if (round === 2 || !(r.problems.length + reviewed.length)) return { status: answer.kind, text: r.text, answer, problems: r.problems, rounds: round, reviewed };
    problems = [...r.problems, ...reviewed].slice(0, 30).map((p) => p.slice(0, 500));
    previous = JSON.stringify(answer).slice(0, 40_000);
  }
}
