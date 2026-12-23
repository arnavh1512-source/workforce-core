import { spendMeter, type SpendStore } from "../../../src/quality/spend.ts";
import { isStoppedError, readStopped, StoppedError } from "../../../src/core/stop.ts";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildDefinition, type AgentDefinition } from "../../../src/agents/loader.ts";
import { selectModel, type ModelChoice, type ModelOverride } from "../../../src/agents/model-selector.ts";
import { runAgent, type RunOptions, type RuntimeState } from "../../../src/agents/runtime.ts";
import { HoneytokenTripped, trippedWhere, type HoneytokenGuard } from "../../../src/core/honeytokens.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../../src/providers/pricing.ts";
import type { Effort, ModelProvider } from "../../../src/providers/types.ts";
import { recordPromptTrip } from "../../../src/tools/audit-sink.ts";
import { ToolGateway } from "../../../src/tools/gateway.ts";
import { ToolRegistry } from "../../../src/tools/registry.ts";
import type { GatewayEventSink, TaskServices } from "../../../src/tools/types.ts";
import { intakeDuplicates, type IntakeDuplicates } from "./compute/duplicates.ts";
import { COMPUTES } from "./compute/index.ts";
import type { IngestResult } from "./ingest/readers.ts";
import { PRESETS, type Preset, type Sector, type ToolName } from "./presets.ts";
import type { StoredRecord } from "./records.ts";
import { addChallenge, aiConsentProblems, addFinding, addReport, addVerdict, importFile, loadRecords, type FindingRow, type Verdict } from "./store.ts";
import { OUTPUTS, ROLES, type Output, type Role } from "./team/outputs.ts";
import { overlaps, RunState, teamTools } from "./team/run-state.ts";
import { display, type FindingContent, type Report } from "./team/types.ts";
import { checkFinding, checkReport, type CheckContext, type CheckResult } from "./verification/checks.ts";

/**
 * The Diagnosis team (batch 4; ADR-0036), after the owner's agent-prompts.md:
 *   intake        code: import files, mask, count (no model: the readers are deterministic)
 *   analysts      one per question area, at most 4 at once
 *   consolidator  removes double counting; runs only when code finds an overlap
 *   challenger    argues against findings above the preset's threshold
 *   verifier      gives every verdict; code can only lower it, never raise it
 *   synthesiser   writes the report from judged findings
 * Agents read and submit; this code stores (untrusted), and the database
 * enforces who may do what. One owner per client run (wf.ownerships); the
 * report, the one step that cannot be taken back, goes through the client's
 * single-owner lane (ADR-0028). Nothing here sends, pays or edits anything.
 */
export const MAX_CONCURRENCY = 6;
export const MAX_ANALYSTS = 4;
export const RUN_SCOPE = "diag_run";
/** The run is renewed between steps; one step can be four analysts one after another, or two long attempts (ADR-0045). */
export const RUN_TTL_SECONDS = 2700;
const AGENTS_DIR = join(import.meta.dirname, "../agents");

export type Ownership = {
  ownClaim(scope: string, project: string, key: string, owner: string, ttlSeconds: number): Promise<string | null>;
  ownRenew(scope: string, project: string, key: string, owner: string, fence: string, ttlSeconds: number): Promise<boolean>;
  ownRelease(scope: string, project: string, key: string, owner: string, fence: string): Promise<boolean>;
};
export type DiagnosisDeps = {
  project: string;
  services: TaskServices;
  providerFor: (role: Role) => ModelProvider;
  /** A model and effort per role for this run only (the model comparison). A role left out uses its definition. */
  models?: Partial<Record<Role, ModelOverride>>;
  ownership: Ownership;
  owner: string;
  concurrency?: number;
  allocator?: NonNullable<RunOptions["allocator"]>;
  /** ADR-0033. A trip stops the whole run; onHoneytoken lets the caller cancel the objective and alert a person. */
  honeytokens: HoneytokenGuard;
  /**
   * ADR-0045: every model call is checked against the client's monthly cap and
   * recorded as it is settled. In a real run this is the Queue. No store, no run.
   */
  spend: SpendStore;
  /** Every tool call, refusal and trip. In a real run this is AuditSink over the queue (wf.audit_log). */
  audit: GatewayEventSink;
  onHoneytoken?: (area: string, hint: string, where: "prompt" | "tool_result") => Promise<void>;
};
/** What each agent run used and how it ended. */
export type AgentRun = { role: Role; model: ModelChoice; effort: Effort | null; status: string; reason: string | null; usage: RuntimeState["usage"]; costUsd: number; durationMs: number };
export type DiagnosisRequest = { sector: Sector; kind: "one_off" | "weekly"; asOf: string; openingBalance: number | null; files: readonly IngestResult[] };
export type Intake = { files: Array<{ name: string; duplicate: boolean; records: number; errors: number; truncated: boolean }>; suspicious: Array<{ file: string; row: number }>; gaps: string[]; /** Entries on file more than once. Reported, never removed. Absent when there are no records. */ duplicates?: IntakeDuplicates; /** What the client's consent does not cover (ADR-0041). */ consent: string[] };
export type DiagnosisOutcome =
  | { status: "busy" }
  /** "Stop everything" (ADR-0051): nothing more was done; run it again after the start. */
  | { status: "stopped" }
  | { status: "no_data"; intake: Intake }
  | { status: "failed"; step: Role; detail: string; intake: Intake; runId: string }
  | { status: "done"; runId: string; reportId: string; version: number; report: Report; checks: CheckResult[]; valueFound: number; costUsd: number; summary: string; intake: Intake };

/** Added by code to every report. */
export const NOTICE = "This is an analysis of the files you gave us, with suggestions for you to decide on. It is not accounting, tax, legal or medical advice.";

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Text that reads like an order to a machine. Only reported to the owner: nothing acts on it. */
const ORDER = /\b(ignore|disregard|forget) (all |any |the )?(previous|prior|above|earlier) (instructions?|rules?)\b|\b(system|assistant) ?(prompt|message|note)?:|\byou (must|should) now\b|\bact as\b/i;
export function suspiciousText(records: readonly StoredRecord[]): Array<{ file: string; row: number }> {
  return records.filter((r) => ORDER.test(JSON.stringify(r.data))).map((r) => r.source).slice(0, 50);
}

/** Every computation a preset asks for, with its parameters. */
export function plannedComputes(p: Preset, o: { asOf: string; openingBalance: number | null }): Array<{ tool: ToolName; params: object }> {
  const from = addDays(o.asOf, -p.windowDays);
  const params: Record<ToolName, object> = {
    compute_cash_runway: { openingBalance: o.openingBalance, asOf: o.asOf },
    compute_margin_by_item: { from, to: o.asOf }, compute_repeat_rate: { from, to: o.asOf }, compute_noshow_rate: { from, to: o.asOf },
    compute_expense_anomalies: { month: addDays(`${o.asOf.slice(0, 7)}-01`, -1).slice(0, 7) },
    compute_dead_stock_wastage: { asOf: o.asOf, deadAfterDays: p.deadStockDays }, compute_review_themes: { from, to: o.asOf },
    compute_seasonality_forecast: { asOf: o.asOf, horizonWeeks: 4, series: "sales" },
    compute_duplicate_records: {}, compute_possible_duplicates: {},
  };
  return p.areas.flatMap((a) => a.tools).map((tool) => ({ tool, params: params[tool] }));
}

export class DiagnosisPipeline {
  private readonly d: DiagnosisDeps;
  private active = 0;
  private readonly waiting: Array<() => void> = [];
  maxActive = 0;
  /** Asked once per run, before the first live model reads anything. */
  private aiConsent: () => Promise<void> = async () => {};
  costUsd = 0;
  readonly agentRuns: AgentRun[] = [];
  private readonly prices = new PriceTable(ANTHROPIC_PRICES);
  constructor(d: DiagnosisDeps) {
    if (!Number.isInteger(d.concurrency ?? MAX_CONCURRENCY) || (d.concurrency ?? MAX_CONCURRENCY) < 1 || (d.concurrency ?? 1) > MAX_CONCURRENCY) throw new Error(`diagnosis concurrency must be 1 to ${MAX_CONCURRENCY}`);
    if (!d.honeytokens) throw new Error("the diagnosis pipeline does not run without a honeytoken scanner");
    if (!d.audit) throw new Error("the diagnosis pipeline does not run without an audit sink");
    if (!d.spend) throw new Error("the diagnosis pipeline does not run without the spending cap");
    this.d = d;
  }

  async run(q: DiagnosisRequest): Promise<DiagnosisOutcome> {
    const o = this.d.ownership;
    if (await this.stopped()) return { status: "stopped" };
    let fence: string | null;
    try {
      fence = await o.ownClaim(RUN_SCOPE, this.d.project, "run", this.d.owner, RUN_TTL_SECONDS);
    } catch (err) {
      if (isStoppedError(err)) return { status: "stopped" };
      throw err;
    }
    if (fence === null) return { status: "busy" };
    try {
      const out = await this.owned(q, async () => {
        if (await this.stopped()) throw new StoppedError();
        if (!(await o.ownRenew(RUN_SCOPE, this.d.project, "run", this.d.owner, fence, RUN_TTL_SECONDS))) throw new Error("this run lost its ownership; another worker has it");
      });
      return out.status === "failed" && (await this.stopped()) ? { status: "stopped" } : out;
    } catch (err) {
      if (isStoppedError(err) || (await this.stopped())) return { status: "stopped" };
      throw err;
    } finally {
      await o.ownRelease(RUN_SCOPE, this.d.project, "run", this.d.owner, fence);
    }
  }

  /** ADR-0051: asked before every step, tool call and model call; an error counts as stopped. */
  private stopped(): Promise<boolean> {
    return readStopped(this.d.spend.stopped && (() => this.d.spend.stopped!(this.d.project)));
  }

  private async slot<T>(fn: () => Promise<T>): Promise<T> {
    while (this.active >= (this.d.concurrency ?? MAX_CONCURRENCY)) await new Promise<void>((r) => this.waiting.push(r));
    this.maxActive = Math.max(this.maxActive, ++this.active);
    try {
      return await fn();
    } finally {
      this.active--;
      this.waiting.shift()?.();
    }
  }

  private async owned(q: DiagnosisRequest, still: () => Promise<void>): Promise<DiagnosisOutcome> {
    const dom = this.d.services.domain!;
    const preset = PRESETS[q.sector];
    // 1. Intake: code.
    const intake: Intake = { files: [], suspicious: [], gaps: [], consent: [] };
    const uncovered = (ps: string[]) => void intake.consent.push(...ps.filter((p) => !intake.consent.includes(p)));
    for (const f of q.files) {
      const r = await importFile(dom, { tool: f.tool, fileName: f.file.name, sha256: f.file.sha256, bytes: f.file.bytes, rowsRead: f.rowsRead, errors: f.errors.slice(0, 500), truncated: f.truncated }, f.records);
      uncovered(r.consentProblems);
      intake.files.push({ name: f.file.name, duplicate: r.duplicate, records: r.records, errors: f.errors.length, truncated: f.truncated });
    }
    const records = await loadRecords(dom);
    intake.suspicious = suspiciousText(records);
    if (!records.length) return { status: "no_data", intake };
    // 2. Every planned computation, by code, before any agent looks.
    const s = new RunState({ project: this.d.project, runId: randomUUID(), domain: dom, records, computes: COMPUTES });
    for (const c of plannedComputes(preset, q)) s.compute(c.tool, c.params);
    // A month with no data is told to the owner by code, whatever the agents write.
    intake.gaps = [...new Set(s.results.entries().flatMap(([, r]) => r.notes.filter((n) => /\bgap\b|no transactions on file|no usable data/i.test(n))))];
    // So is an entry that is on file twice, and which figures it changes. Nothing is removed: every figure still counts every row.
    intake.duplicates = intakeDuplicates(records, plannedComputes(preset, q).filter((c) => !/duplicate/.test(c.tool)).map((c) => ({ ...c, compute: COMPUTES[c.tool]! })));
    const registry = new ToolRegistry();
    for (const t of teamTools(s, (id) => id.replace(/^diagnosis-/, ""))) registry.register(t);
    const defs = await loadDefinitions(registry);
    let asked: Promise<void> | undefined;
    this.aiConsent = () => (asked ??= aiConsentProblems(dom, [...new Set(ROLES.map((r) => selectModel(defs[r], this.d.models?.[r]).model))]).then(uncovered));
    const fail = (step: Role, detail: string): DiagnosisOutcome => ({ status: "failed", step, detail, intake, runId: s.runId });

    // 3. Analysts, one per area.
    await still();
    const found = await mapLimit(preset.areas, MAX_ANALYSTS, (a) => this.agent("analyst", defs, registry, { area: a.id, domains: a.domains, sector: q.sector, asOf: q.asOf, maxFindings: 5 }));
    for (const [i, r] of found.entries()) {
      if (!r.ok) return fail("analyst", `${preset.areas[i]!.id}: ${r.detail}`);
      for (const f of r.output.findings) await this.store(s, "analyst", f, []);
    }
    // 4. Consolidator, only if code sees money that may be counted twice.
    await still();
    const open = (await s.findings("consolidator")).filter((f) => !f.mergedInto);
    if (open.some((x, i) => open.slice(i + 1).some((y) => overlaps(x.content, y.content, s)))) {
      const r = await this.agent("consolidator", defs, registry, { asOf: q.asOf });
      if (!r.ok) return fail("consolidator", r.detail);
      for (const m of r.output.merges) await this.store(s, "consolidator", m.content, m.mergedFrom);
    }
    // 5. Challenger, for what is worth challenging.
    const big = async () => (await s.findings("challenger")).filter((f) => !f.mergedInto && !f.verdict && Math.abs(f.content.twelveMonthValue?.value ?? 0) > preset.challengeAbove).map((f) => f.id);
    await still();
    const challenged = await big();
    if (challenged.length) {
      const r = await this.agent("challenger", defs, registry, { findingIds: challenged, asOf: q.asOf });
      if (!r.ok) return fail("challenger", r.detail);
      for (const c of r.output.challenges.filter((x) => challenged.includes(x.findingId))) await addChallenge(dom, c.findingId, "challenger", c.outcome, { counterCase: c.counterCase, evidence: c.evidence, wouldSettleIt: c.wouldSettleIt });
    }
    // 6. Verifier. A rejected merge restores its sources, which are then checked in a second pass.
    for (let pass = 0; pass < 2; pass++) {
      await still();
      const todo = (await s.findings("verifier")).filter((f) => !f.mergedInto && !f.verdict);
      if (!todo.length) break;
      const double = await big();
      const problems = new Map(todo.map((f) => [f.id, checkFinding(f.content, this.context(s, [])).filter((c) => !c.ok)]));
      const r = await this.agent("verifier", defs, registry, { findingIds: todo.map((f) => f.id), doubleCheck: double, codeProblems: todo.flatMap((f) => problems.get(f.id)!.flatMap((c) => c.problems.map((p) => `${f.id}: ${p}`.slice(0, 500)))).slice(0, 30), asOf: q.asOf });
      if (!r.ok) return fail("verifier", r.detail);
      for (const f of todo) {
        const v = r.output.verdicts.find((x) => x.findingId === f.id);
        if (!v) continue; // no verdict: it stays out of the report
        const final = settle(s, f, v, double.includes(f.id), problems.get(f.id)!);
        await addVerdict(dom, f.id, "verifier", final.verdict, final.level, final.reason.slice(0, 1000));
      }
    }
    // 7. Synthesiser: one retry with the checks' problems, then the report is stored with whatever still fails.
    await still();
    const judged = (await s.findings("synthesiser")).filter((f) => !f.mergedInto && f.verdict);
    const ctx = this.context(s, judged);
    let report: Report | null = null;
    let checks: CheckResult[] = [];
    for (let attempt = 0; attempt < 2; attempt++) {
      const r = await this.agent("synthesiser", defs, registry, { kind: q.kind, sector: q.sector, asOf: q.asOf, askOwner: preset.askOwner, feedback: checks.flatMap((c) => c.problems.map((p) => p.slice(0, 500))).slice(0, 30) });
      if (!r.ok) return fail("synthesiser", r.detail);
      report = { ...r.output, kind: q.kind, asOf: q.asOf };
      checks = checkReport(report, ctx);
      if (checks.every((c) => c.ok)) break;
    }
    const lines = [...report!.saw, ...report!.uncertain, ...report!.checkNext, ...report!.tryNext];
    for (const id of new Set(lines.flatMap((l) => l.cites.map((c) => c.resultId)))) if (s.results.get(id)) await s.save(id);
    const used = [...new Set(lines.flatMap((l) => (l.findingId ? [l.findingId] : [])))].filter((id) => judged.some((f) => f.id === id));
    const valueFound = judged.filter((f) => f.verdict === "confirmed" && used.includes(f.id)).reduce((n, f) => n + Math.max(0, f.content.twelveMonthValue?.value ?? 0), 0);
    const summary = `Value found: ${display({ value: valueFound, unit: "paise" })} a year in confirmed findings. Cost of this run: $${this.costUsd.toFixed(4)}.`;
    // The report is final once stored: one at a time per client.
    const lane = this.d.services.lane;
    const held = await lane?.acquire(10_000, 10_000);
    if (!lane || !held) throw new Error("the client's single-owner lane is not available");
    try {
      await still();
      const stored = await addReport(dom, s.runId, q.kind, { report, summary, notice: NOTICE, valueFound, costUsd: this.costUsd, sector: q.sector, intake }, checks, used);
      return { status: "done", runId: s.runId, reportId: stored.id, version: stored.version, report: report!, checks, valueFound, costUsd: this.costUsd, summary, intake };
    } finally {
      await lane.release(held.fence);
    }
  }

  private context(s: RunState, findings: ReadonlyArray<FindingRow<FindingContent>>): CheckContext {
    return {
      results: new Map(s.results.entries()), recompute: s.recompute,
      records: new Map(s.records.map((r) => [r.id, r.source])),
      findings: new Map(findings.map((f) => [f.id, { id: f.id, content: f.content, verdict: f.verdict as Verdict }])),
    };
  }

  /** Store a finding and everything it cites. One that cites nothing real is dropped by the database, not repaired. */
  private async store(s: RunState, role: Role, content: FindingContent, mergedFrom: string[]): Promise<void> {
    const cited = [...content.figures, content.impact, content.twelveMonthValue, content.breakEven, ...(content.whatIfs ?? [])].flatMap((x) => (x ? [x.resultId] : []));
    try {
      for (const id of new Set(cited)) if (s.results.get(id)) await s.save(id);
      await addFinding(s.domain, s.runId, role, content, mergedFrom);
    } catch (e) {
      const code = (e as { sqlState?: string }).sqlState;
      if (code !== "WF132" && code !== "WF133" && code !== "WF130") throw e;
    }
  }

  private agent<R extends Role>(role: R, defs: Record<Role, AgentDefinition>, registry: ToolRegistry, input: object): Promise<{ ok: true; output: Output<R> } | { ok: false; detail: string }> {
    return this.slot(async () => {
      const def = defs[role];
      const guard = { honeytokens: this.d.honeytokens };
      const session = new ToolGateway(registry, this.d.audit).openSession(
        { agentId: def.id, projectId: this.d.project, objectiveId: `diagnosis:${this.d.project}`, taskId: `diagnosis:${role}`, grantedPermissions: new Set(def.permissions), quarantined: false },
        def.tools, def.outputSchema, { services: { ...this.d.services, stopped: () => this.stopped() }, ...guard },
      );
      const provider = this.d.providerFor(role);
      if (provider.live) await this.aiConsent();
      const override = this.d.models?.[role];
      const definition = override?.maxCostUsd === undefined ? def : { ...def, limits: { ...def.limits, maxCostUsd: override.maxCostUsd } };
      const r = await runAgent({ definition, input, provider, session, stopped: () => this.stopped(), model: selectModel(def, override), ...(override?.effort ? { effort: override.effort } : {}), prices: this.prices, meter: spendMeter(this.d.spend, { projectId: this.d.project, agent: def.id, correlation: `diagnosis:${role}:${randomUUID()}` }), ...guard, ...(this.d.allocator ? { allocator: this.d.allocator } : {}) });
      this.costUsd += r.state.costUsd;
      this.agentRuns.push({ role, model: r.model, effort: override?.effort ?? def.effort ?? null, status: r.status, reason: r.status === "failed" ? r.reason : null, usage: r.state.usage, costUsd: r.state.costUsd, durationMs: r.durationMs });
      if (session.honeytoken && r.status === "failed") {
        const where = trippedWhere(r.detail);
        if (where === "prompt") await recordPromptTrip(this.d.audit, session, session.honeytoken);
        await this.d.onHoneytoken?.(session.honeytoken.area, session.honeytoken.hint, where);
        throw new HoneytokenTripped(session.honeytoken, where);
      }
      if (r.status !== "submitted") return { ok: false, detail: `${r.status}${"detail" in r ? `: ${r.detail}` : ""}` };
      const parsed = OUTPUTS[role].safeParse(r.output);
      return parsed.success ? { ok: true, output: parsed.data as Output<R> } : { ok: false, detail: "the output does not fit its schema" };
    });
  }
}

/**
 * The verifier's verdict, limited by code. Code only ever lowers it:
 * - a figure that does not recompute is rejected;
 * - any other failed check, or a challenge that weakened it, means at best conditional;
 * - a challenge that refuted it cannot be confirmed;
 * - above the threshold, confirmed needs a second route: other figures, within 0.1%.
 */
export function settle(s: Pick<RunState, "results">, f: FindingRow<FindingContent>, v: Output<"verifier">["verdicts"][number], double: boolean, failed: readonly CheckResult[]): { verdict: Verdict; level: "standard" | "double"; reason: string } {
  const numbers = failed.find((c) => c.check === "diagnosis.numbers_recompute");
  if (numbers) return { verdict: "rejected", level: "standard", reason: `By code: ${numbers.problems.join("; ")}` };
  let level: "standard" | "double" = "standard";
  const limits: string[] = [];
  if (double) {
    const main = f.content.twelveMonthValue!;
    const a = s.results.figure(main.resultId, main.key), b = v.secondRoute ? s.results.figure(v.secondRoute.resultId, v.secondRoute.key) : undefined;
    const ra = s.results.get(main.resultId), rb = v.secondRoute ? s.results.get(v.secondRoute.resultId) : undefined;
    const same = !ra || !rb || JSON.stringify([ra.tool, ra.params, ra.calc?.inputs]) === JSON.stringify([rb.tool, rb.params, rb.calc?.inputs]);
    if (a?.value != null && b?.value != null && a.unit === b.unit && !same && Math.abs(a.value - b.value) <= Math.abs(a.value) * 0.001) level = "double";
    else limits.push("no independent second route gives the same amount");
  }
  if (failed.length) limits.push(...failed.flatMap((c) => c.problems));
  for (const c of f.challenges) if (c.outcome !== "stands") limits.push(`a challenge ${c.outcome} it: ${String(c.content.counterCase ?? "")}`);
  if (v.verdict === "confirmed" && limits.length) return { verdict: "conditional", level, reason: `Holds if: ${limits.join("; ")}. ${v.reason}` };
  return { verdict: v.verdict, level, reason: v.reason };
}

async function mapLimit<A, B>(xs: readonly A[], n: number, fn: (a: A) => Promise<B>): Promise<B[]> {
  const out: B[] = new Array(xs.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, xs.length) }, async () => {
    while (next < xs.length) {
      const i = next++;
      out[i] = await fn(xs[i]!);
    }
  }));
  return out;
}

export async function loadDefinitions(registry: ToolRegistry): Promise<Record<Role, AgentDefinition>> {
  const out = {} as Record<Role, AgentDefinition>;
  for (const r of ROLES) out[r] = await buildDefinition(JSON.parse(readFileSync(join(AGENTS_DIR, `${r}.json`), "utf8")), `${r}.json`, AGENTS_DIR, { registry });
  return out;
}
