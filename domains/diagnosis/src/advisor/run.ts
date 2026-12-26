import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildDefinition, type AgentDefinition } from "../../../../src/agents/loader.ts";
import { selectModel, type ModelOverride } from "../../../../src/agents/model-selector.ts";
import { runAgent } from "../../../../src/agents/runtime.ts";
import type { HoneytokenGuard } from "../../../../src/core/honeytokens.ts";
import type { Project } from "../../../../src/agents/projects.ts";
import type { PriceTable } from "../../../../src/providers/pricing.ts";
import type { ModelProvider } from "../../../../src/providers/types.ts";
import { spendMeter, type SpendStore } from "../../../../src/quality/spend.ts";
import { ToolGateway } from "../../../../src/tools/gateway.ts";
import { ToolRegistry } from "../../../../src/tools/registry.ts";
import type { GatewayEventSink, TaskServices } from "../../../../src/tools/types.ts";
import type { PreparedChange, Tool } from "../../../../src/connectors/types.ts";
import { Answer, renderAnswer, renderLines, Review, URGENT_HERE } from "./answer.ts";
import { alertsFor, BriefingDraft, fingerprint, isStale, keepAgreed, ruleProblems, type Audience, type Briefing, type Rule } from "./briefing.ts";
import { changeBook, type MayChange } from "./changes.ts";
import { requestBook, type Askable, type WantedFile } from "./requests.ts";
import { ADVISOR } from "./roles.ts";
import { MODEL_FOR, sizeOf, type Size } from "./size.ts";
import { quiet, type CompanyMemory } from "./memory.ts";
import { sortBook, sortMemory, type SortMemory } from "./sort.ts";
import { maskLines, readLibrary, type Upload } from "./tables.ts";
import { advisorState, advisorTools, knowHow, noteTool } from "./tools.ts";
import { aboutFiles } from "./trust.ts";

/**
 * The company advisor (ADR-0063): a request in the owner's own words, the
 * company's own files, an answer. There is no fixed list of steps. What is fixed
 * is what keeps it honest: code does the arithmetic, every figure names its
 * rows, and an answer with a problem goes back with the reasons, at most twice.
 * What all answers about a company share is its briefing (briefing.ts).
 */
const ROUNDS = 3;
/** Money a sorted list must leave for the answer itself. */
const KEPT_FOR_ANSWER = 0.3;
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
  /** One named model for every request, to compare models. Without it and with `fit`, the size of the request decides. */
  model?: ModelOverride;
  /** Choose the model that fits the work (ADR-0067). */
  fit?: boolean;
  /** The connected tools and what may be changed in them for this job (ADR-0070). Without both, nothing can be prepared. */
  tools?: readonly Tool[];
  mayChange?: readonly MayChange[];
  /** The checked list of free tools (ADR-0072). Not given: the files in open-source/. Null: it cannot be read. */
  projects?: readonly Project[] | null;
  /** The departments that may be asked for a file in the asker's name (ADR-0074). Empty or not given: no such tool. */
  mayAsk?: readonly Askable[];
};
export type AdvisorOutcome =
  | { status: Answer["kind"]; text: string; answer: Answer; /** Still wrong after the last round: a person must look first. */ problems: string[]; rounds: number; /** Everything the reviewer sent back. */ reviewed: string[]; /** How hard the work was taken to be; "normal" where nobody looked. */ size: Size; /** Prepared, not made: a company admin says yes or no. */ changes?: PreparedChange[]; /** Files to ask other departments for; the caller records them (ADR-0074). */ requests?: WantedFile[] }
  | { status: "failed"; reason: string };

/** `extra`: tools only some jobs have, on top of the ones the definition file names. */
export async function advisorDefinition(registry: ToolRegistry, extra: readonly string[] = []): Promise<AgentDefinition> {
  const raw = JSON.parse(readFileSync(join(ADVISOR_DIR, "advisor.json"), "utf8")) as { tools: string[] };
  return buildDefinition({ ...raw, tools: [...raw.tools, ...extra] }, "advisor.json", ADVISOR_DIR, { registry });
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
    // A title stands on every answer, and a rule's words under its numbers: they are held to the files like the rest.
    const typed = (text: string) => ({ text, cites: [], suggestion: false });
    const title = renderLines(draft.alerts.map((a) => typed(a.title)), state, lib);
    // A rule may name its own limits ("over 500"), but no address.
    const named = renderLines(draft.rules.flatMap((r) => [typed(r.name), typed(r.means)]), state, lib).problems.filter((p) => /^the (?:email )?address /.test(p));
    problems = [...ruleProblems(rules, lib), ...title.problems, ...named, ...why.problems, ...act.problems, ...cash.problems].map((p) => p.slice(0, 500));
    if (!problems.length) {
      return { status: "made", briefing: { files: fingerprint(q.files), made: q.today, rules: rules.map((r) => ({ ...r, name: r.name.replace(/\s+/g, " "), means: r.means.replace(/\s+/g, " ") })), alerts: draft.alerts.map((a, i) => ({ title: title.texts[i]!, department: a.department, deadline: a.deadline, why: why.texts[i]!, act: act.texts[i]! })), cash: cash.texts } };
    }
    if (round === ROUNDS) return { status: "failed", reason: `the briefing was refused: ${problems.slice(0, 3).join("; ")}` };
    problems = problems.slice(0, 30);
    previous = JSON.stringify(draft).slice(0, 40_000);
  }
}

/** How every warning starts; the page shows that line large. */
const DOUBT = "Do not rely on this yet:";
const REFUSED = "## The answer that was refused";
/** A problem as the person reads it, without the places and ids that are for the agent. */
function plainly(p: string): string {
  const mistake = /^the reviewer: ([\s\S]*)$/.exec(p);
  if (mistake) return mistake[1]!;
  if (/^the (?:email )?address /.test(p)) return `T${p.slice(1)}.`;
  const typed = /"([^"]*)" is (?:not a cited figure|a number in words)/.exec(p);
  if (typed) return `"${typed[1]}" is a number that does not come from your files.`;
  if (/^the agreed way/.test(p)) return "A number was not counted the agreed way.";
  if (/average|benchmark|other businesses/i.test(p)) return "It compares you with other businesses, which your files cannot show.";
  return "It points to a figure that could not be checked against your files.";
}
/** The warning first, then what was wrong, then what was refused. The title may hold the very thing refused, so it is not shown. */
function refused(body: string, problems: readonly string[], byCode: boolean, hadChanges: boolean): string {
  const found = byCode ? "our check found something here that does not come from your files" : "a second look still found a mistake";
  return [
    "Please check this answer", "",
    `${DOUBT} ${found}. A person should check this answer before it is used.`,
    ...[...new Set(problems.map(plainly))].slice(0, 8).map((p) => `- ${p}`),
    ...(hadChanges ? ["No change was prepared from this answer."] : []),
    "", REFUSED, ...body.split("\n").slice(2),
  ].join("\n");
}

/** What code adds under the short answer. A missing or old briefing is said, never passed over in silence. */
function urgentBlock(b: Briefing | null, who: Audience, today: string, files: readonly Upload[]): string {
  if (!files.length) return "";
  if (!b) return "\nUrgent matters were not checked for this answer: the company briefing could not be made.\n";
  const old = isStale(b, files, today) ? `\nThe urgent matters below were last checked on ${b.made}; the files or the date have changed since.\n` : "";
  const alerts = alertsFor(b, who, today);
  return `${old}${alerts.length ? `\n## Urgent, whatever you asked\n${alerts.map((a) => `- ${a}`).join("\n")}\n` : ""}`;
}

type Question = { /** What was answered before, when the person asks further. */ earlier?: { asked: string; title: string; answer: string } | null; request: string; today: string; files: readonly Upload[]; briefing?: Briefing | null; /** The company's own notes and kept answers (ADR-0077). */ memory?: CompanyMemory; who?: Audience; /** Who the agent is; the adviser to the whole company if not said. */ role?: string };

/**
 * One request, on the model that fits it. A quick question that the small model
 * does not get past the checks is done again on the usual one, and so is a hard
 * one when the large model cannot be used: the person gets an answer, not a reason.
 */
export async function advise(d: AdvisorDeps, q: Question): Promise<AdvisorOutcome> {
  const sorted = sortMemory();
  if (d.model || !d.fit) return answerOn(d, q, sorted, "normal", d.model);
  const { size, why } = await sizeOf(d, { request: maskLines(q.request), role: q.role ?? ADVISOR.role, files: q.files.length });
  const fits = MODEL_FOR[size];
  if (!fits) return answerOn(d, q, sorted, size);
  const first = await answerOn(d, q, sorted, size, { ...fits, justification: `the request was taken to be ${size}: ${why}` });
  // Stopped, out of money or no file to read: another model would change nothing.
  if (first.status === "failed" ? /spend_cap|honeytoken|no file could be read/.test(first.reason) || (await d.stopped?.()) : size === "hard" || !first.problems.length) return first;
  return answerOn(d, q, sorted, "normal");
}

async function answerOn(d: AdvisorDeps, q: Question, sorted: SortMemory, size: Size, model?: ModelOverride): Promise<AdvisorOutcome> {
  // A briefing is made from files. With none for this job, an old one would tell what was taken away.
  const b = q.files.length ? (q.briefing ?? null) : null, who = q.who ?? "owner", rules = b?.rules ?? [];
  const alerts = b ? alertsFor(b, who, q.today) : [];
  // Cash is the owner's and Finance's to see.
  const cash = b && (who === "owner" || who.includes("finance")) ? b.cash : [];
  const lib = readLibrary(q.files);
  // No file at all is fine: some questions are about people or plans. Files that all fail to read are not.
  if (q.files.length && !lib.tables.length && !lib.docs.length) return { status: "failed", reason: "no file could be read" };
  // One memory of prepared changes for every round: the last word wins.
  const book = changeBook(lib, d.tools ?? [], d.mayChange ?? []);
  let cost = 0;
  const sorting = sortBook(d, lib, sorted, () => def.limits.maxCostUsd - cost - sorted.spent - KEPT_FOR_ANSWER);
  const state = advisorState(d.project, lib, { prepared_change: book.compute as never, sort_rows: sorting.compute as never });
  const registry = new ToolRegistry();
  const listed: string[] = [], programs: string[] = [];
  const asking = requestBook(d.mayAsk ?? []);
  for (const t of advisorTools(state, lib, rules, { projects: d.projects, listed, programs })) registry.register(t);
  if (book.offered) registry.register(book.tool(state));
  if (asking.offered) registry.register(asking.tool(d.project));
  if (sorting.offered) registry.register(sorting.tool(state));
  const ourWay = q.memory?.ourWay ? quiet(q.memory.ourWay) : null;
  const toldBefore = (q.memory?.toldBefore ?? []).map((a) => ({ question: quiet(a.question), reply: quiet(a.reply), on: a.at.slice(0, 10), by: a.by }));
  const notes = (q.memory?.notes ?? []).map((n) => ({ ...n, note: quiet(n.note) }));
  if (notes.length) registry.register(noteTool(d.project, notes));
  const company = [...(ourWay ? [ourWay] : []), ...toldBefore.flatMap((a) => [a.question, a.reply]), ...notes.map((n) => n.note)];
  const memory = { ...(ourWay ? { ourWay } : {}), ...(toldBefore.length ? { toldBefore } : {}), ...(notes.length ? { companyNotes: notes.map((n) => ({ department: n.department, name: n.name })) } : {}) };
  const base = await advisorDefinition(registry, [...(book.offered ? ["prepare_change"] : []), ...(asking.offered ? ["request_file"] : []), ...(sorting.offered ? ["sort_rows"] : []), ...(notes.length ? ["company_notes"] : [])]);
  const def = model?.maxCostUsd ? { ...base, limits: { ...base.limits, maxCostUsd: model.maxCostUsd } } : base;
  const stopped = d.stopped ?? (async () => false);
  const expertise = [...knowHow().values()].filter((p) => !base.playbooks?.includes(p.id)).map((p) => ({ id: p.id, title: `${p.department.replaceAll("_", " ")}: ${p.title}` }));
  // The models read what the person typed as they read files: with the numbers hidden.
  const request = maskLines(q.request);
  const earlier = q.earlier ? { asked: maskLines(q.earlier.asked), title: maskLines(q.earlier.title), answer: maskLines(q.earlier.answer) } : null;
  // What a refused answer said does not become something that may be repeated.
  // The person may have edited the warning line away; the heading over the refused text stays.
  const before = earlier && !earlier.answer.includes(DOUBT) && !earlier.answer.includes(REFUSED) ? [q.earlier!.answer, earlier.answer] : [];
  const reviewed: string[] = [];
  let problems: string[] = [], previous: string | null = null;
  for (let round = 1; ; round++) {
    const session = new ToolGateway(registry, d.audit).openSession(
      { agentId: def.id, projectId: d.project, objectiveId: `advisor:${d.project}`, taskId: `advisor:${round}`, grantedPermissions: new Set(def.permissions), quarantined: false },
      def.tools, def.outputSchema, { services: { stopped } as TaskServices, honeytokens: d.honeytokens },
    );
    cost = 0;
    const run = await runAgent({
      remainingBudgetUsd: () => def.limits.maxCostUsd - sorted.spent - cost, onCheckpoint: async (s) => void (cost = s.costUsd),
      definition: def, input: { request, today: q.today, company: d.company, role: q.role ?? ADVISOR.role, expertise, agreed: rules.map((r) => ({ name: r.name, means: r.means })), urgent: alerts.map((a) => /\*\*(.*?)\*\*/.exec(a)![1]!), cash: [...cash], earlier, ...memory, problems: [...problems, ...(round > 1 ? [...book.noted(), ...asking.noted(), ...sorting.noted()] : [])].slice(0, 30), previous }, provider: d.provider(def.id), session, stopped,
      model: selectModel(def, model), ...(model?.effort ? { effort: model.effort } : {}), prices: d.prices, honeytokens: d.honeytokens,
      meter: spendMeter(d.spend, { projectId: d.project, agent: def.id, correlation: `advisor:${randomUUID()}` }),
    });
    if (sorted.tripped) return { status: "failed", reason: "failed: honeytoken: a planted token was in the rows to be sorted" };
    if (run.status !== "submitted") return { status: "failed", reason: `${run.status}${"detail" in run ? `: ${run.detail}` : ""}` };
    const answer = Answer.parse(run.output);
    const r = renderAnswer(answer, state, lib, `${q.request}\n${request}`, { rules, listed, programs, company, known: [...cash, ...alerts, ...before] });
    // Every draft is read, the last one too: a slip can come in while another is put right.
    const noted = book.audit();
    const doubts = noted || /⟦/.test(r.audited) ? await review(d, { request, today: q.today }, `${r.audited.slice(0, 60_000 - noted.length)}${noted}`, stopped) : [];
    reviewed.push(...doubts);
    problems = [...r.problems, ...doubts].slice(0, 30).map((p) => p.slice(0, 500));
    if (round === ROUNDS || !problems.length) {
      const counted = r.counted.length ? `\n\nHow these numbers are counted, the same in every answer:\n${r.counted.map((x) => `- ${x.name}: ${x.means}`).join("\n")}` : "";
      const trust = aboutFiles(r.cited, state, lib, q.today);
      const files = trust.length ? `\n\n## About the files\n${trust.map((x) => `- ${x}`).join("\n")}` : "";
      const changes = book.list();
      const body = r.text.replace(URGENT_HERE, () => urgentBlock(b, who, q.today, q.files) + sorting.section()) + counted + files;
      // A refused answer says so before anything else, and nothing it prepared goes on.
      const text = problems.length ? refused(body, problems, r.problems.length > 0, changes.length > 0) : body;
      return { status: answer.kind, text, answer, problems, rounds: round, reviewed, size, ...(changes.length && !problems.length ? { changes } : {}), ...(asking.list().length && !problems.length ? { requests: asking.list() } : {}) };
    }
    previous = JSON.stringify(answer).slice(0, 40_000);
  }
}
