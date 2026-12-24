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
import { Answer, renderAnswer, renderLines, Review, URGENT_HERE } from "./answer.ts";
import { alertsFor, BriefingDraft, fingerprint, isStale, keepAgreed, ruleProblems, type Audience, type Briefing, type Rule } from "./briefing.ts";
import { ADVISOR } from "./roles.ts";
import { readLibrary, type Upload } from "./tables.ts";
import { advisorState, advisorTools, knowHow } from "./tools.ts";

/**
 * The company advisor (ADR-0063): a request in the owner's own words, the
 * company's own files, an answer. There is no fixed list of steps. What is fixed
 * is what keeps it honest: code does the arithmetic, every figure names its
 * rows, and an answer with a problem goes back with the reasons, at most twice.
 * What all answers about a company share is its briefing (briefing.ts).
 */
const ROUNDS = 3;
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
  | { status: Answer["kind"]; text: string; answer: Answer; /** Still wrong after the last round: a person must look first. */ problems: string[]; rounds: number; /** Everything the reviewer sent back. */ reviewed: string[] }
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

/**
 * Reads all of a company's files once and writes down what every answer shares.
 * Rules already agreed stay as they are. The caller keeps the result with the files.
 */
export async function makeBriefing(d: AdvisorDeps, q: { today: string; files: readonly Upload[]; agreed?: readonly Rule[] }): Promise<{ status: "made"; briefing: Briefing } | { status: "failed"; reason: string }> {
  const lib = readLibrary(q.files), agreed = q.agreed ?? [];
  if (!lib.tables.length && !lib.docs.length) return { status: "failed", reason: "no file could be read" };
  const state = advisorState(d.project, lib), registry = new ToolRegistry(), stopped = d.stopped ?? (async () => false);
  for (const t of advisorTools(state, lib, agreed)) registry.register(t);
  const def = await buildDefinition(JSON.parse(readFileSync(join(ADVISOR_DIR, "briefing.json"), "utf8")), "briefing.json", ADVISOR_DIR, { registry });
  let problems: string[] = [], previous: string | null = null;
  for (let round = 1; ; round++) {
    const session = new ToolGateway(registry, d.audit).openSession(
      { agentId: def.id, projectId: d.project, objectiveId: `advisor:${d.project}`, taskId: `advisor:briefing:${round}`, grantedPermissions: new Set(def.permissions), quarantined: false },
      def.tools, def.outputSchema, { services: { stopped } as TaskServices, honeytokens: d.honeytokens },
    );
    const run = await runAgent({
      definition: def, input: { today: q.today, company: d.company, agreed: [...agreed], problems, previous }, provider: d.provider(def.id), session, stopped,
      model: selectModel(def), prices: d.prices, honeytokens: d.honeytokens, meter: spendMeter(d.spend, { projectId: d.project, agent: def.id, correlation: `advisor:${randomUUID()}` }),
    });
    if (run.status !== "submitted") return { status: "failed", reason: `${run.status}${"detail" in run ? `: ${run.detail}` : ""}` };
    const draft = BriefingDraft.parse(run.output);
    const rules = keepAgreed(agreed, draft.rules);
    const why = renderLines(draft.alerts.map((a) => a.why), state, lib), act = renderLines(draft.alerts.map((a) => a.act), state, lib), cash = renderLines(draft.cash, state, lib);
    problems = [...ruleProblems(rules, lib), ...why.problems, ...act.problems, ...cash.problems].map((p) => p.slice(0, 500));
    if (!problems.length) {
      return { status: "made", briefing: { files: fingerprint(q.files), made: q.today, rules, alerts: draft.alerts.map((a, i) => ({ title: a.title, department: a.department, deadline: a.deadline, why: why.texts[i]!, act: act.texts[i]! })), cash: cash.texts } };
    }
    if (round === ROUNDS) return { status: "failed", reason: `the briefing was refused: ${problems.slice(0, 3).join("; ")}` };
    problems = problems.slice(0, 30);
    previous = JSON.stringify(draft).slice(0, 40_000);
  }
}

/** What code adds under the short answer. A missing or old briefing is said, never passed over in silence. */
function urgentBlock(b: Briefing | null, who: Audience, today: string, files: readonly Upload[]): string {
  if (!files.length) return "";
  if (!b) return "\nUrgent matters were not checked for this answer: the company briefing could not be made.\n";
  const old = isStale(b, files, today) ? `\nThe urgent matters below were last checked on ${b.made}; the files or the date have changed since.\n` : "";
  const alerts = alertsFor(b, who, today);
  return `${old}${alerts.length ? `\n## Urgent, whatever you asked\n${alerts.map((a) => `- ${a}`).join("\n")}\n` : ""}`;
}

export async function advise(d: AdvisorDeps, q: { request: string; today: string; files: readonly Upload[]; briefing?: Briefing | null; who?: Audience; /** Who the agent is; the adviser to the whole company if not said. */ role?: string }): Promise<AdvisorOutcome> {
  const b = q.briefing ?? null, who = q.who ?? "owner", rules = b?.rules ?? [];
  const alerts = b ? alertsFor(b, who, q.today) : [];
  // Cash is the owner's and Finance's to see.
  const cash = b && (who === "owner" || who.includes("finance")) ? b.cash : [];
  const lib = readLibrary(q.files);
  // No file at all is fine: some questions are about people or plans. Files that all fail to read are not.
  if (q.files.length && !lib.tables.length && !lib.docs.length) return { status: "failed", reason: "no file could be read" };
  const state = advisorState(d.project, lib);
  const registry = new ToolRegistry();
  for (const t of advisorTools(state, lib, rules)) registry.register(t);
  const base = await advisorDefinition(registry);
  const def = d.model?.maxCostUsd ? { ...base, limits: { ...base.limits, maxCostUsd: d.model.maxCostUsd } } : base;
  const stopped = d.stopped ?? (async () => false);
  const expertise = [...knowHow().values()].filter((p) => !base.playbooks?.includes(p.id)).map((p) => ({ id: p.id, title: `${p.department.replaceAll("_", " ")}: ${p.title}` }));
  const reviewed: string[] = [];
  let problems: string[] = [], previous: string | null = null;
  for (let round = 1; ; round++) {
    const session = new ToolGateway(registry, d.audit).openSession(
      { agentId: def.id, projectId: d.project, objectiveId: `advisor:${d.project}`, taskId: `advisor:${round}`, grantedPermissions: new Set(def.permissions), quarantined: false },
      def.tools, def.outputSchema, { services: { stopped } as TaskServices, honeytokens: d.honeytokens },
    );
    const run = await runAgent({
      definition: def, input: { request: q.request, today: q.today, company: d.company, role: q.role ?? ADVISOR.role, expertise, agreed: rules.map((r) => ({ name: r.name, means: r.means })), urgent: alerts.map((a) => /\*\*(.*?)\*\*/.exec(a)![1]!), cash: [...cash], problems, previous }, provider: d.provider(def.id), session, stopped,
      model: selectModel(def, d.model), ...(d.model?.effort ? { effort: d.model.effort } : {}), prices: d.prices, honeytokens: d.honeytokens,
      meter: spendMeter(d.spend, { projectId: d.project, agent: def.id, correlation: `advisor:${randomUUID()}` }),
    });
    if (run.status !== "submitted") return { status: "failed", reason: `${run.status}${"detail" in run ? `: ${run.detail}` : ""}` };
    const answer = Answer.parse(run.output);
    const r = renderAnswer(answer, state, lib, q.request, { rules, known: [...cash, ...alerts] });
    // Every draft is read, the last one too: a slip can come in while another is put right.
    const doubts = /⟦/.test(r.audited) ? await review(d, q, r.audited, stopped) : [];
    reviewed.push(...doubts);
    problems = [...r.problems, ...doubts].slice(0, 30).map((p) => p.slice(0, 500));
    if (round === ROUNDS || !problems.length) {
      const counted = r.counted.length ? `\n\nHow these numbers are counted, the same in every answer:\n${r.counted.map((x) => `- ${x.name}: ${x.means}`).join("\n")}` : "";
      const doubt = problems.length ? "\nA person should check this answer before it is used: the reviewer still found something wrong in it.\n" : "";
      return { status: answer.kind, text: r.text.replace(URGENT_HERE, () => `${doubt}${urgentBlock(b, who, q.today, q.files)}`) + counted, answer, problems, rounds: round, reviewed };
    }
    previous = JSON.stringify(answer).slice(0, 40_000);
  }
}
