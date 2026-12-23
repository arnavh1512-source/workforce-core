import { spendMeter } from "../quality/spend.ts";
import type { AgentDefinition } from "../agents/loader.ts";
import { ConfigError } from "../core/errors.ts";
import { guardLoader, trippedWhere, type HoneytokenGuard } from "../core/honeytokens.ts";
import { readStopped } from "../core/stop.ts";
import { routeModel } from "../quality/routing.ts";
import { runAgent } from "../agents/runtime.ts";
import type { PriceTable } from "../providers/pricing.ts";
import type { ModelProvider } from "../providers/types.ts";
import { QueueRefusal, type Deliverable, type Queue, type TaskStatus, type VerificationMethod } from "../queue/queue.ts";
import { MemoryEventSink, ToolGateway } from "../tools/gateway.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import { evaluateBasic, evaluateWithRegistry, type AcceptanceDecision } from "../verification/acceptance.ts";
import type { CheckRegistry, Criterion } from "../verification/checks.ts";
import { buildVerifierInput, interpretVerifierOutput, type VerifierOutput } from "../verification/verifier.ts";
import { validatePlan, type PlannerOutput, type ValidatedPlan } from "./plan.ts";
import { applyTags, tagFindings } from "../quality/findings.ts";
import { rulesFingerprint, VERIFIER_RULES } from "../quality/locks.ts";
import { independenceCheck, independenceProblems, quorumDecision, realCheckRan, type IndependenceOverride, type Voter } from "../quality/verification.ts";

export type OrchestratorOptions = {
  queue: Queue;
  definitions: ReadonlyMap<string, AgentDefinition>;
  registry: ToolRegistry;
  providerFor: (def: AgentDefinition, model: string) => ModelProvider;
  prices: PriceTable;
  plannerId?: string;
  defaultTaskAgent?: string;
  /** Planning attempts in total, including the first; bounded so planning cannot loop. */
  maxPlanningAttempts?: number;
  /** Definition used for verifier_agent reviews (ADR-0016). */
  verifierId?: string;
  /**
   * Extra gates that only observe: each judges every deliverable and its
   * conclusion is recorded as an observation, never acted on.
   */
  observers?: Array<{ gate: string; judge: Judge }>;
  /** Also run the verifier agent as an observer (gate "verifier_agent") on tasks verified by other methods. */
  shadowVerifier?: boolean;
  /** Deterministic domain checks for criteria of type "registered" (unknown names fail). */
  checks?: CheckRegistry;
  /** Batch 2: independent voters; a finding stands only if `need` agree (gate "quorum", observe until promoted). */
  quorum?: { voters: Voter[]; need?: number };
  /** Batch 2: a person's override of the verifier-independence check, logged at preflight. */
  independenceOverride?: IndependenceOverride;
  /** Add-on A: how long one judgement may take before it counts as not passed (default 120 s). */
  reviewTimeoutMs?: number;
  /** Add-on E: the honeytoken scanner for the planner and verifier runs. Default: loaded from the database. */
  honeytokens?: () => Promise<HoneytokenGuard>;
};

/** Add-on A: the longest one judgement (verifier, check set, voter) may take. */
export const REVIEW_TIMEOUT_MS = 120_000;
const DECISIONS = new Set(["pass", "fail", "escalate"]);

/**
 * Fail closed (add-on A): a judgement that throws, times out or answers with
 * anything but pass/fail/escalate never passes. It escalates to a person, with
 * the reason, because the work was not shown to be wrong either.
 */
export async function judgeClosed(gate: string, run: () => Promise<AcceptanceDecision>, timeoutMs: number): Promise<AcceptanceDecision> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const r = await Promise.race([
      run(),
      new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error(`timed out after ${timeoutMs} ms`)), timeoutMs))),
    ]);
    if (!r || !DECISIONS.has(r.decision as string)) {
      return { decision: "escalate", reasons: [`${gate} gave an unknown verdict (${JSON.stringify((r as { decision?: unknown } | null)?.decision ?? null)}); counted as not passed`], failedCriteria: [] };
    }
    const spendCapped = (r as { spendCapped?: string }).spendCapped; // ADR-0045: not a verdict at all
    const stopped = (r as { stopped?: boolean }).stopped; // ADR-0051: nor is this
    return { decision: r.decision, reasons: Array.isArray(r.reasons) ? r.reasons : [], failedCriteria: Array.isArray(r.failedCriteria) ? r.failedCriteria : [], ...(spendCapped ? { spendCapped } : {}), ...(stopped ? { stopped } : {}) };
  } catch (err) {
    return { decision: "escalate", reasons: [`${gate} could not judge: ${(err as Error).message}; counted as not passed`], failedCriteria: [] };
  } finally {
    clearTimeout(timer);
  }
}

/** A gate's judgement of one deliverable against its stored criteria. */
export type Judge = (d: Deliverable, criteria: Criterion[], task: { taskId: string; objectiveId: string }) => Promise<AcceptanceDecision>;

export type ObjectiveSpec = {
  projectId: string;
  statement: string;
  hardConstraints: string[];
  maxCostUsd: number;
  maxTasks?: number;
  maxConcurrentAgents?: number;
  maxAgentSpawns?: number;
  maxApprovalRequests?: number;
  deadline?: Date | null;
  repeatFailureLimit?: number;
};

export type ObjectiveSummary = {
  objectiveId: string;
  status: string;
  tasks: Array<{ key: string; status: TaskStatus; completionKind: string | null; blockedReason: string | null }>;
  spentUsd: number;
  capUsd: number;
};

/**
 * Coordinates; never does the delegated work. It asks the planner definition
 * for a plan, validates and persists it, reviews deliverables against stored
 * criteria, and keeps the queue moving (reaping expired leases, enforcing
 * deadlines and budgets). Workers do the work.
 */
export class Orchestrator {
  private readonly o: Required<Omit<OrchestratorOptions, "plannerId" | "defaultTaskAgent" | "maxPlanningAttempts" | "verifierId" | "observers" | "shadowVerifier" | "checks" | "quorum" | "independenceOverride" | "reviewTimeoutMs" | "honeytokens">> & {
    reviewTimeoutMs: number;
    honeytokens: () => Promise<HoneytokenGuard>;
    quorum?: { voters: Voter[]; need?: number };
    independenceOverride?: IndependenceOverride;
    plannerId: string;
    defaultTaskAgent: string;
    maxPlanningAttempts: number;
    verifierId: string;
    observers: Array<{ gate: string; judge: Judge }>;
    shadowVerifier: boolean;
    checks: CheckRegistry;
  };
  /** Add-on D: the fingerprint of the verifier's rules as they were when this orchestrator started. */
  readonly rulesAtStart: string;
  constructor(o: OrchestratorOptions) {
    this.o = { plannerId: "planner", defaultTaskAgent: "worker", maxPlanningAttempts: 2, verifierId: "verifier", observers: [], shadowVerifier: false, checks: new Map(), ...o, reviewTimeoutMs: o.reviewTimeoutMs ?? Math.max(REVIEW_TIMEOUT_MS, (o.definitions.get(o.verifierId ?? "verifier")?.timeoutMs ?? 0) + 30_000), honeytokens: o.honeytokens ?? guardLoader(o.queue) };
    // Add-on D: private copies, so a caller changing its maps later cannot change the judge.
    this.o.definitions = new Map(this.o.definitions);
    this.o.checks = new Map(this.o.checks);
    this.rulesAtStart = rulesFingerprint(this.o.definitions.get(this.o.verifierId), this.o.checks);
  }

  /** Add-on D: null if the verifier's rules are unchanged since start, else the reason. */
  private rulesChanged(): string | null {
    return rulesFingerprint(this.o.definitions.get(this.o.verifierId), this.o.checks) === this.rulesAtStart
      ? null
      : "the verifier's rules (definition or check code) changed after the orchestrator started, so it cannot judge; counted as not passed";
  }

  /**
   * Batch 2.2: run before starting work. The verifier must not use the same
   * provider and model as a writer. Gate "verifier_independence": in observe
   * mode the problem is logged; in enforce mode this refuses to start unless a
   * person's override was given, which is logged.
   */
  async preflight(): Promise<{ warnings: string[] }> {
    const verifier = this.o.definitions.get(this.o.verifierId);
    const writers = [...this.o.definitions.values()].filter((d) => d.id !== this.o.verifierId && d.id !== this.o.plannerId);
    const problems = independenceProblems(verifier, writers);
    const mode = (await this.o.queue.gateMode("verifier_independence")) === "enforce" ? "enforce" : "observe";
    const r = independenceCheck(problems, mode, this.o.independenceOverride);
    if (r.override) await this.o.queue.audit("verifier_independence_override", "verifier_independence", { approvedBy: r.override.approvedBy, note: r.override.note, problems }, "orchestrator");
    else if (r.warnings.length) await this.o.queue.audit("verifier_independence_observed", "verifier_independence", { problems }, "orchestrator");
    // Add-on D: the rules must match the copy a person locked (gate "locked_rules").
    const locked = await this.o.queue.ruleLock(VERIFIER_RULES);
    if (locked !== this.rulesAtStart) {
      const problem = locked ? `the verifier's rules differ from the locked copy (locked ${locked}, running ${this.rulesAtStart})` : `no locked copy of the verifier's rules (running ${this.rulesAtStart}; a person locks it with wf.lock_rules('${VERIFIER_RULES}', '${this.rulesAtStart}'))`;
      // A missing gate row reads as enforce: the safe reading when the database cannot say.
      const lockMode = (await this.o.queue.gateMode("locked_rules")) === "observe" ? "observe" : "enforce";
      await this.o.queue.audit(lockMode === "enforce" ? "locked_rules_refused" : "locked_rules_observed", "locked_rules", { locked, running: this.rulesAtStart }, "orchestrator");
      if (lockMode === "enforce") throw new ConfigError(`refusing to start: ${problem}. A person locks the current copy with wf.lock_rules('${VERIFIER_RULES}', '${this.rulesAtStart}').`);
      r.warnings.push(problem);
    }
    return { warnings: r.warnings };
  }

  /** Verifier runs so far (for tests and reports). */
  verifierRuns = 0;

  /** ADR-0051. The real queue answers from the database; an error counts as stopped. A stand-in queue may have no switch. */
  private stopped(projectId: string): Promise<boolean> {
    const queue: Partial<Pick<Queue, "stopped">> = this.o.queue;
    return readStopped(queue.stopped && (() => this.o.queue.stopped(projectId)));
  }

  async submit(spec: ObjectiveSpec): Promise<string> {
    return this.o.queue.createObjective({ ...spec, deadline: spec.deadline ?? null });
  }

  /** Plan an objective: run the planner, validate, re-plan once with the problems if needed, persist. */
  async plan(objectiveId: string): Promise<{ ok: true; plan: ValidatedPlan; taskIds: Map<string, string> } | { ok: false; problems: string[] }> {
    const { queue } = this.o;
    const objective = await queue.getObjective(objectiveId);
    // ADR-0051: nothing is planned while stopped; the objective is left to be planned later.
    const halted = { ok: false as const, problems: ["agents are stopped"] };
    if (await this.stopped(objective.projectId)) return halted;
    const planner = this.o.definitions.get(this.o.plannerId);
    if (!planner) throw new Error(`planner definition "${this.o.plannerId}" not loaded`);
    const taskAgents = new Set([...this.o.definitions.values()].filter((d) => d.id !== planner.id && d.id !== this.o.verifierId && !d.quarantined).map((d) => d.id));
    // Add-on D: the verifier never writes, so it can never be asked to judge its own work.
    let feedback: string[] = [];
    for (let attempt = 1; attempt <= this.o.maxPlanningAttempts; attempt++) {
      try {
        await queue.registerSpawn(objectiveId, planner.id); // planner runs count toward the spawn cap
      } catch (err) {
        if (err instanceof QueueRefusal && err.sqlState === "WF024") {
          feedback = [...feedback, "agent spawn cap reached during planning"];
          break;
        }
        throw err;
      }
      const model = routeModel(planner);
      const guard = await this.o.honeytokens();
      const session = new ToolGateway(this.o.registry, new MemoryEventSink()).openSession(
        { agentId: planner.id, projectId: objective.projectId, objectiveId, taskId: `plan:${objectiveId}:${attempt}`, grantedPermissions: new Set(planner.permissions), quarantined: planner.quarantined },
        planner.tools,
        planner.outputSchema,
        { honeytokens: guard },
      );
      const run = await runAgent({
        stopped: () => this.stopped(objective.projectId),
        honeytokens: guard,
        definition: planner,
        input: { objective: objective.statement, hardConstraints: objective.hardConstraints, ...(feedback.length ? { feedback } : {}) },
        provider: this.o.providerFor(planner, model.model),
        session,
        model,
        prices: this.o.prices,
        remainingBudgetUsd: async () => {
          const b = await queue.objectiveBudget(objectiveId);
          return b.capUsd - b.spentUsd;
        },
        onUnpricedUsage: (u) => queue.audit("unpriced_provider_usage", objectiveId, { ...u, attempt }, "orchestrator"),
        meter: spendMeter(queue, { projectId: objective.projectId, agent: planner.id, objectiveId, correlation: `plan:${objectiveId}:${attempt}`, as: "orchestrator" }),
      });
      if (run.status === "failed" && run.reason === "honeytoken" && session.honeytoken) {
        // Add-on E: stop everything for this objective and alert a person.
        await queue.honeytokenTrippedObjective(objectiveId, session.honeytoken.area, session.honeytoken.hint, trippedWhere(run.detail), planner.id);
        return { ok: false, problems: ["stopped: the planner's run reached a place agents must never reach; a person has been alerted"] };
      }
      // ADR-0045: the objective is not cancelled; it can be planned once the cap is raised.
      if (run.status === "spend_cap") return { ok: false, problems: [run.detail] };
      if (run.status === "stopped") return halted;
      if (run.status !== "submitted") {
        feedback = [`planning run ended with ${run.status}${"detail" in run ? ": " + run.detail : ""}`];
        if (run.status === "failed" && !run.retryable) break;
        continue;
      }
      const v = validatePlan(run.output as PlannerOutput, { maxTasks: objective.maxTasks, defaultAgent: this.o.defaultTaskAgent, taskAgents });
      if (!v.ok) {
        feedback = v.problems;
        await queue.audit("plan_rejected", objectiveId, { attempt, problems: v.problems }, "orchestrator");
        continue;
      }
      const taskIds = await queue.persistPlan(objectiveId, v.plan);
      await queue.audit("plan_accepted", objectiveId, { attempt, mode: v.plan.mode, delegationReason: v.plan.delegationReason, estimatedTokenMultiple: v.plan.estimatedTokenMultiple, tasks: v.plan.tasks.length }, "orchestrator");
      return { ok: true, plan: v.plan, taskIds };
    }
    await queue.cancelObjective(objectiveId, `planning_failed: ${feedback.join("; ")}`.slice(0, 1900));
    return { ok: false, problems: feedback };
  }

  /**
   * Review every deliverable waiting in REVIEW (optionally for one objective).
   * Each verdict names the output version it judged; the database refuses it
   * if that version is no longer current, and voids it if an artifact bound
   * into the deliverable moved. The enforcing gate is the task's verification
   * method; while that gate is in observe mode its conclusion is recorded and
   * the task goes to a person instead. Observer gates are only recorded.
   */
  async reviewPending(objectiveId?: string): Promise<number> {
    // tasksInReview leaves out a review the spending cap stopped, until the cap is raised (ADR-0045).
    const { queue } = this.o;
    let n = 0;
    for (const t of await queue.tasksInReview(objectiveId)) {
      let version: number | null = null;
      try {
        const d = await queue.deliverable(t.taskId);
        if (!d) continue;
        version = d.version;
        const criteria = await queue.criteria(t.taskId);
        const task = { taskId: t.taskId, objectiveId: t.objectiveId };
        const ms = this.o.reviewTimeoutMs;
        for (const obs of this.observerGates(t.method)) {
          const r = await judgeClosed(obs.gate, () => obs.judge(d, criteria, task), ms);
          await queue.recordObservation({ taskId: t.taskId, outputVersion: d.version, gate: obs.gate, decision: r.decision, reasons: r.reasons, failedCriteria: r.failedCriteria });
        }
        const changed = this.rulesChanged();
        const raw = await judgeClosed(t.method, async () =>
          changed ? { decision: "escalate", reasons: [changed], failedCriteria: [] } : t.method === "verifier_agent"
            ? await this.verifierJudge(d, criteria, task)
            : criteria.some((c) => c.check?.type === "registered")
              ? await evaluateWithRegistry(d.content, criteria, t.method, artifactMap(d), this.o.checks, { projectId: t.projectId, objectiveId: t.objectiveId, taskId: t.taskId })
              : evaluateBasic(d.content, criteria, t.method, artifactMap(d)), ms);
        // ADR-0051: stopped meanwhile: nothing is decided now; the task stays in REVIEW.
        if ((raw as { stopped?: boolean }).stopped || (await this.stopped(t.projectId))) continue;
        const capped = (raw as { spendCapped?: string }).spendCapped;
        if (capped) {
          await queue.spendReviewHold(t.taskId, capped);
          continue;
        }
        // Batch 1: tag findings. Style findings are dropped; a finding that also
        // fails on the state before this task (pre-existing) is reported but
        // never blamed on this change. Only new findings fail the task.
        let judged = raw.decision === "fail" ? applyTags(raw, tagFindings(raw, criteria, await this.baselineFailures(t, criteria))) : raw;
        // Batch 2.1: several independent checks; a finding stands only with a quorum.
        let quorumEnforces = false;
        if (this.o.quorum) {
          const quorum = this.o.quorum;
          const qd = await quorumDecision(quorum.voters.map((v) => ({ ...v, judge: (dd, cc) => judgeClosed(`voter ${v.id}`, () => v.judge(dd, cc), ms) })), d, criteria, quorum.need ?? 2);
          const decided = { decision: qd.decision, reasons: [...qd.reasons, `votes: ${qd.votes.map((v) => `${v.voter}=${v.decision}`).join(", ")}`], failedCriteria: qd.failedCriteria };
          if (t.method === "verifier_agent" && (await queue.gateMode("quorum")) === "enforce") {
            judged = decided;
            quorumEnforces = true;
          } else await queue.recordObservation({ taskId: t.taskId, outputVersion: d.version, gate: "quorum", ...decided });
        }
        // Batch 2.3: a task is not done unless a real check ran.
        if (judged.decision === "pass") {
          const rc = realCheckRan(t.method, criteria);
          if (!rc.ran) {
            if ((await queue.gateMode("real_check")) === "enforce") judged = { decision: "escalate", reasons: [`not reported done: ${rc.reason}`, ...judged.reasons], failedCriteria: [] };
            else await queue.recordObservation({ taskId: t.taskId, outputVersion: d.version, gate: "real_check", decision: "fail", reasons: [rc.reason], failedCriteria: [] });
          }
        }
        // A promoted quorum decides through its own gate.
        const gate = quorumEnforces ? "quorum" : t.method;
        if ((await queue.gateMode(gate)) === "enforce") {
          await queue.reviewVersion({ taskId: t.taskId, outputVersion: d.version, gate, decision: judged.decision, method: t.method, reasons: judged.reasons, failedCriteria: judged.failedCriteria });
        } else {
          await queue.recordObservation({ taskId: t.taskId, outputVersion: d.version, gate, decision: judged.decision, reasons: judged.reasons, failedCriteria: judged.failedCriteria });
          await queue.reviewVersion({
            taskId: t.taskId, outputVersion: d.version, gate, decision: "escalate", method: t.method,
            reasons: [`gate ${gate} is in observe mode, so a person decides; it observed: ${judged.decision}`, ...judged.reasons],
            failedCriteria: judged.failedCriteria,
          });
        }
        n++;
      } catch (err) {
        // Reviewed concurrently, cancelled meanwhile, or the output moved on:
        // the next tick re-reads. Anything else is reported, never hidden.
        if (err instanceof QueueRefusal && ["WF076", "WF094"].includes(err.sqlState)) continue;
        await queue.audit("review_error", t.taskId, { message: (err as Error).message }, "orchestrator").catch(() => {});
        // Add-on A: a review that errors never leaves the task looking fine; it goes to a person.
        if (version !== null) {
          await queue
            .reviewVersion({ taskId: t.taskId, outputVersion: version, gate: t.method, decision: "escalate", method: t.method, reasons: [`the review could not be completed: ${(err as Error).message}; counted as not passed`.slice(0, 1900)], failedCriteria: [] })
            .catch(() => {});
        }
      }
    }
    return n;
  }

  /** Criteria (with an executable check on an artifact) that already fail on the baseline: the state before the task. */
  private async baselineFailures(t: { taskId: string; projectId: string; objectiveId: string; method: VerificationMethod }, criteria: Criterion[]): Promise<Set<string>> {
    const onArtifacts = criteria.filter((c) => c.artifact !== undefined && c.check !== undefined && c.kind !== "style");
    if (!onArtifacts.length || t.method === "verifier_agent" || t.method === "none") return new Set();
    const base = await this.o.queue.baselineArtifacts(t.taskId);
    const present = onArtifacts.filter((c) => base.has(c.artifact!));
    if (!present.length) return new Set();
    const r = present.some((c) => c.check?.type === "registered")
      ? await evaluateWithRegistry({ status: "completed", result: "" }, present, t.method, base, this.o.checks, { projectId: t.projectId, objectiveId: t.objectiveId, taskId: t.taskId })
      : evaluateBasic({ status: "completed", result: "" }, present, t.method, base);
    return new Set(r.failedCriteria);
  }

  private observerGates(method: VerificationMethod): Array<{ gate: string; judge: Judge }> {
    const extra = this.o.shadowVerifier && method !== "verifier_agent" ? [{ gate: "verifier_agent", judge: this.verifierJudge }] : [];
    return [...this.o.observers, ...extra];
  }

  /**
   * Run the verifier definition on the deliverable. Its input is built from the
   * stored deliverable and criteria only (buildVerifierInput). A run that does
   * not produce an answer escalates; it never passes.
   */
  readonly verifierJudge: Judge = async (d, criteria, task) => {
    const { queue } = this.o;
    const def = this.o.definitions.get(this.o.verifierId);
    if (!def) return { decision: "escalate", reasons: [`verifier definition "${this.o.verifierId}" is not loaded`], failedCriteria: [] };
    try {
      await queue.registerSpawn(task.objectiveId, def.id);
    } catch (err) {
      if (err instanceof QueueRefusal && err.sqlState === "WF024") return { decision: "escalate", reasons: ["agent spawn cap reached before verification"], failedCriteria: [] };
      throw err;
    }
    this.verifierRuns++;
    const objective = await queue.getObjective(task.objectiveId);
    const model = routeModel(def);
    const runKey = `verify:${task.taskId}:${d.version}:${this.verifierRuns}`;
    const guard = await this.o.honeytokens();
    const session = new ToolGateway(this.o.registry, new MemoryEventSink()).openSession(
      { agentId: def.id, projectId: objective.projectId, objectiveId: task.objectiveId, taskId: runKey, grantedPermissions: new Set(def.permissions), quarantined: def.quarantined },
      def.tools,
      def.outputSchema,
      { honeytokens: guard },
    );
    const run = await runAgent({
      stopped: () => this.stopped(objective.projectId),
      honeytokens: guard,
      definition: def,
      // Later rounds: the change since the previous version too (the work only, never an earlier verdict).
      input: buildVerifierInput(d, criteria, d.version > 1 ? ((await queue.outputVersion(task.taskId, d.version - 1)) ?? undefined) : undefined),
      provider: this.o.providerFor(def, model.model),
      session,
      model,
      prices: this.o.prices,
      remainingBudgetUsd: async () => {
        const b = await queue.objectiveBudget(task.objectiveId);
        return b.capUsd - b.spentUsd;
      },
      onUnpricedUsage: (u) => queue.audit("unpriced_provider_usage", task.objectiveId, { ...u, runKey }, "orchestrator"),
      meter: spendMeter(queue, { projectId: objective.projectId, agent: def.id, objectiveId: task.objectiveId, correlation: runKey, as: "orchestrator" }),
    });
    if (run.status === "failed" && run.reason === "honeytoken" && session.honeytoken) {
      await queue.honeytokenTrippedObjective(task.objectiveId, session.honeytoken.area, session.honeytoken.hint, trippedWhere(run.detail), def.id);
      return { decision: "escalate", reasons: ["the verifier's run reached a place agents must never reach; the objective is stopped and a person alerted"], failedCriteria: [] };
    }
    if (run.status === "spend_cap") return { decision: "escalate", reasons: [run.detail], failedCriteria: [], spendCapped: run.detail } as Awaited<ReturnType<Judge>>;
    if (run.status === "stopped") return { decision: "escalate", reasons: ["agents are stopped"], failedCriteria: [], stopped: true } as Awaited<ReturnType<Judge>>;
    if (run.status !== "submitted") return { decision: "escalate", reasons: [`verifier run ended with ${run.status}${"detail" in run && run.detail ? ": " + run.detail : ""}`], failedCriteria: [] };
    return interpretVerifierOutput(run.output as VerifierOutput, criteria);
  };

  /** One round of coordination. */
  async tick(objectiveId?: string): Promise<void> {
    await this.o.queue.reapExpired();
    await this.o.queue.enforceObjectiveLimits();
    await this.reviewPending(objectiveId);
  }

  /** Coordinate until the objective ends, or until nothing more can happen without a person (PARTIAL). */
  async runUntilSettled(objectiveId: string, opts: { pollMs?: number; timeoutMs?: number } = {}): Promise<ObjectiveSummary> {
    const deadline = Date.now() + (opts.timeoutMs ?? 60_000);
    for (;;) {
      await this.tick(objectiveId);
      const s = await this.summary(objectiveId);
      const active = s.tasks.some((t) => ["READY", "CLAIMED", "IN_PROGRESS", "REVIEW"].includes(t.status));
      if (["COMPLETED", "FAILED", "CANCELLED"].includes(s.status)) return s;
      // Nothing is running or waiting to run: what is left needs a decision
      // (blocked tasks) or is waiting on them. Report instead of waiting forever.
      if (!active) return s;
      // A review held by the spending cap waits for a person too (ADR-0045).
      const running = s.tasks.filter((t) => ["READY", "CLAIMED", "IN_PROGRESS", "REVIEW"].includes(t.status));
      if (running.every((t) => t.status === "REVIEW") && (await this.o.queue.spendHeldReviews(objectiveId)) === running.length) return s;
      if (Date.now() > deadline) throw new Error(`objective ${objectiveId} did not settle in time: ${JSON.stringify(s)}`);
      await new Promise((r) => setTimeout(r, opts.pollMs ?? 25));
    }
  }

  /** One consistent snapshot of the objective, its tasks and its budget. */
  async summary(objectiveId: string): Promise<ObjectiveSummary> {
    const snap = await this.o.queue.objectiveSnapshot(objectiveId);
    const tasks = snap.tasks.map((t) => ({ key: t.key.replace(/^plan:/, ""), status: t.status, completionKind: t.completionKind, blockedReason: t.blockedReason }));
    return { objectiveId, status: snap.objective.status, tasks, spentUsd: snap.budget.spentUsd, capUsd: snap.budget.capUsd };
  }
}

function artifactMap(d: Deliverable): Map<string, unknown> {
  return new Map(d.artifacts.map((a) => [a.name, a.content]));
}
