import type { AgentDefinition } from "../agents/loader.ts";
import { defaultTaskCap, routeModel, type RoutingConfig, type SpendCaps } from "../quality/routing.ts";
import { LeaseLostError, runAgent, type RunResult, type RuntimeState } from "../agents/runtime.ts";
import type { PriceTable } from "../providers/pricing.ts";
import type { ModelProvider } from "../providers/types.ts";
import { StaleWriteError, type Claim, type Queue, type TaskContext } from "../queue/queue.ts";
import { ToolGateway, untrustedWithWrites } from "../tools/gateway.ts";
import { ConfigError } from "../core/errors.ts";
import { isStoppedError, readStopped } from "../core/stop.ts";
import { spendMeter } from "../quality/spend.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import type { OperationLedger, TaskServices } from "../tools/types.ts";
import { composeFeedback } from "../quality/findings.ts";
import { databaseLane } from "../tools/lane.ts";
import { AuditSink } from "../tools/audit-sink.ts";
import { guardLoader, trippedWhere, type HoneytokenGuard } from "../core/honeytokens.ts";

export type WorkerEngineOptions = {
  queue: Queue;
  definitions: ReadonlyMap<string, AgentDefinition>;
  registry: ToolRegistry;
  providerFor: (def: AgentDefinition, model: string) => ModelProvider;
  prices: PriceTable;
  workerId: string;
  /** Hard cap on tasks in flight in this engine; no unbounded spawning. */
  concurrency: number;
  leaseSeconds: number;
  heartbeatMs: number;
  pollMs: number;
  /** Only claim tasks for these agents / this project. */
  agents?: string[];
  project?: string;
  onEvent?: (e: EngineEvent) => void;
  /**
   * Test hook. false simulates a faulty worker that ignores lease loss, to show
   * the database rejects its writes anyway (fencing does not depend on clients).
   */
  trustHeartbeat?: boolean;
  /**
   * Per-project permission policy (ADR-0024): the permissions a project
   * allows. A task's granted permissions are the agent definition's
   * permissions narrowed to these; a policy can never add a permission.
   * Unset = the definition's permissions.
   */
  projectPermissions?: (projectId: string) => ReadonlySet<string> | null;
  /** Batch 4: model routing by step type (decided by code). Default DEFAULT_ROUTING. */
  routing?: RoutingConfig;
  /**
   * Batch 4: overrides for the spend caps (gate "spend_caps": observe alerts, enforce stops).
   * Without it the task cap is defaultTaskCap; the client's monthly cap is in the database (ADR-0045).
   */
  spendCaps?: SpendCaps;
  /** Batch 6: use the improvement loop's active artifacts (prompt and template wording, client notes) and record their versions. */
  improvements?: boolean;
  /** Batch 4/6: the client's notes for a task's project (placed after the stable prompt parts). */
  clientNotes?: (projectId: string) => Promise<string | null> | string | null;
  /** Add-on B: the shared-limit allocator (model API calls go through it). Tasks with priority > 0 are urgent. */
  allocator?: NonNullable<import("../agents/runtime.ts").RunOptions["allocator"]>;
  /**
   * Add-on E: the honeytoken scanner. Default: loaded from the database
   * (every token ever planted), refreshed every 30 s. A task does not run
   * if it cannot be loaded.
   */
  honeytokens?: () => Promise<HoneytokenGuard>;
  /** Test hook: replace the runtime's backoff sleep and jitter source. */
  runtime?: { sleep?: (ms: number, signal?: AbortSignal) => Promise<void>; random?: () => number };
};

export type EngineEvent =
  | { type: "claimed"; taskId: string; fence: string }
  | { type: "finished"; taskId: string; outcome: RunResult["status"]; detail?: string }
  | { type: "stale"; taskId: string; during: string }
  | { type: "heartbeat"; taskId: string; result: "cancelled" | "lost" }
  | { type: "error"; taskId?: string; message: string };

/**
 * Pulls READY tasks and runs them through the generic runtime, at most
 * `concurrency` at a time (backpressure: it claims only when a slot is free).
 * One task's failure never blocks others. A lost lease or a cancellation stops
 * the task without writing anything further.
 */
export class WorkerEngine {
  private readonly o: WorkerEngineOptions;
  private readonly gateway: ToolGateway;
  private readonly honeytokens: () => Promise<HoneytokenGuard>;
  private readonly inFlight = new Map<string, { promise: Promise<void>; abort: AbortController; stage: string; since: number }>();
  private running = false;
  private loop: Promise<void> | null = null;
  private killed = false;
  /** Highest number of tasks observed in flight at once. */
  maxObservedInFlight = 0;
  readonly finished: Array<{ taskId: string; outcome: string }> = [];

  constructor(o: WorkerEngineOptions) {
    // Batch 5.4 (a rule in code): the engine refuses to start with an agent that
    // reads untrusted text and can also write or send, however it was built.
    for (const d of o.definitions.values()) {
      const mix = untrustedWithWrites(d.resolvedTools);
      if (mix) throw new ConfigError(`agent "${d.id}": ${mix}`);
    }
    if (!(o.concurrency >= 1)) throw new Error("concurrency must be at least 1");
    if (o.heartbeatMs * 2 >= o.leaseSeconds * 1000) throw new Error("heartbeat must be well inside the lease (heartbeatMs < lease/2)");
    this.o = o;
    this.honeytokens = o.honeytokens ?? guardLoader(o.queue);
    this.gateway = new ToolGateway(o.registry, new AuditSink(o.queue, (message) => this.emit({ type: "error", message })));
  }

  get inFlightCount(): number {
    return this.inFlight.size;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.loop = this.run();
  }

  /** Stop claiming and wait for in-flight tasks to finish. */
  async stop(): Promise<void> {
    this.running = false;
    await this.loop;
    await Promise.allSettled([...this.inFlight.values()].map((x) => x.promise));
  }

  /**
   * Simulate a crash: stop at once, abort every task, write nothing more
   * (no result, no failure, no heartbeat). Leases expire and the reaper
   * requeues the work.
   */
  async kill(): Promise<void> {
    this.killed = true;
    this.running = false;
    for (const x of this.inFlight.values()) x.abort.abort("lost");
    await this.loop;
    await Promise.allSettled([...this.inFlight.values()].map((x) => x.promise));
  }

  private async run(): Promise<void> {
    while (this.running) {
      if (this.inFlight.size >= this.o.concurrency) {
        await Promise.race([...this.inFlight.values()].map((x) => x.promise));
        continue;
      }
      let claim: Claim | null = null;
      try {
        claim = await this.o.queue.claim(this.o.workerId, this.o.leaseSeconds, { agents: this.o.agents, project: this.o.project });
      } catch (err) {
        this.emit({ type: "error", message: `claim failed: ${(err as Error).message}` });
      }
      if (!claim) {
        await sleep(this.o.pollMs);
        continue;
      }
      if (!this.running) break; // claimed while stopping: the lease will expire and be reclaimed
      this.emit({ type: "claimed", taskId: claim.taskId, fence: claim.fenceToken });
      const abort = new AbortController();
      const c = claim;
      const promise = this.handle(c, abort).finally(() => this.inFlight.delete(c.taskId));
      this.inFlight.set(c.taskId, { promise, abort, stage: "claimed", since: Date.now() });
      this.maxObservedInFlight = Math.max(this.maxObservedInFlight, this.inFlight.size);
    }
  }

  /** Diagnostics: what each in-flight task is doing and for how long. */
  inFlightStages(): Array<{ taskId: string; stage: string; ms: number }> {
    return [...this.inFlight.entries()].map(([taskId, x]) => ({ taskId, stage: x.stage, ms: Date.now() - x.since }));
  }

  private setStage(taskId: string, stage: string): void {
    const x = this.inFlight.get(taskId);
    if (x) {
      x.stage = stage;
      x.since = Date.now();
    }
  }

  private async handle(claim: Claim, abort: AbortController): Promise<void> {
    const { queue, workerId } = this.o;
    const stage = (s: string) => this.setStage(claim.taskId, s);
    const write = async <T>(during: string, fn: () => Promise<T>): Promise<T | undefined> => {
      if (this.killed) return undefined;
      stage(during);
      try {
        return await fn();
      } catch (err) {
        if (isStoppedError(err)) throw err;
        if (err instanceof StaleWriteError) {
          this.emit({ type: "stale", taskId: claim.taskId, during });
          return undefined;
        }
        throw err;
      }
    };

    let stopHeartbeat: (() => void) | undefined;
    try {
      const def = this.o.definitions.get(claim.agent);
      if (!def) {
        await write("fail", () => queue.failAttempt(claim, workerId, { reason: "unknown_agent", agent: claim.agent }, false));
        return;
      }
      await write("start", () => queue.start(claim, workerId));
      const ctx = await write("context", () => queue.context(claim, workerId)); // undefined if the claim went stale
      if (!ctx) return;

      // Heartbeats never overlap: each starts only after the previous one
      // returned (found by the M3 latency test, where overlapping heartbeats
      // exhausted the connection pool and let leases expire).
      let beating = true;
      stopHeartbeat = () => {
        beating = false;
      };
      void (async () => {
        while (beating && !this.killed) {
          await sleep(this.o.heartbeatMs);
          if (!beating || this.killed) break;
          try {
            const r = await queue.heartbeat(claim, workerId, this.o.leaseSeconds);
            if (!beating) break; // the task ended while this heartbeat was in flight
            if (r === "cancelled") abort.abort("cancelled");
            else if (r === "lost" && this.o.trustHeartbeat !== false) abort.abort("lost");
            if (r !== "ok") this.emit({ type: "heartbeat", taskId: claim.taskId, result: r });
          } catch (err) {
            if (beating) this.emit({ type: "error", taskId: claim.taskId, message: `heartbeat failed: ${(err as Error).message}` });
          }
        }
      })();

      // Batch 4: the model is chosen by code from the step type, and fixed for the task.
      const model = routeModel(def, this.o.routing);
      let notes = this.o.clientNotes ? await this.o.clientNotes(ctx.projectId) : null;
      const sameAgentCheckpoint = ctx.checkpoint && (ctx.checkpoint.state as RuntimeState | null)?.messages ? ctx.checkpoint : null;
      let addendum: string | null = null;
      // ADR-0046: the playbook versions in the prompt are recorded with the task, like the guidance versions.
      const resumed = !!(sameAgentCheckpoint?.state as RuntimeState | undefined)?.system;
      const books = Object.fromEntries((def.playbookVersions ?? []).map((p) => [`playbook:${p.id}@${p.sha}`, p.version]));
      if (!this.o.improvements && !resumed && def.playbookVersions?.length) await queue.recordRunVersions(claim, workerId, books);
      if (this.o.improvements) {
        // Batch 6: active, versioned guidance for this client and agent; the versions are recorded with the task.
        const active = await queue.activeImprovements(ctx.projectId);
        const wording = active.filter((a) => (a.class === "prompt_wording" && (a.key === def.id || a.key === "all")) || a.class === "report_template");
        const memory = active.filter((a) => a.class === "client_note");
        addendum = wording.map((a) => a.content).join("\n") || null;
        if (memory.length) notes = [notes, ...memory.map((m) => m.content)].filter(Boolean).join("\n");
        // A resumed run keeps the prompt it started with (ADR-0037), so the versions recorded then stay true.
        if (!resumed) await queue.recordRunVersions(claim, workerId, { ...books, ...Object.fromEntries([...wording, ...memory].map((a) => [`${a.class}:${a.key}`, a.version])) });
      }
      let capAlerted = false;
      const capState: { last: { mode: "observe" | "enforce"; capLeft: number; objectiveLeft: number; detail: Record<string, unknown> } | null } = { last: null };
      const ledger: OperationLedger = {
        begin: async (k, tool, h) => {
          if (this.killed) throw new LeaseLostError();
          return queue.ledgerBegin(claim, workerId, k, tool, h);
        },
        finish: async (k, status, result, error) => {
          if (this.killed) return; // a crashed process records nothing
          await queue.ledgerFinish(workerId, k, status, result, error);
        },
      };
      const guard = await this.honeytokens(); // throws if it cannot be loaded: the task does not run (fail closed)
      const session = this.gateway.openSession(
        { agentId: def.id, projectId: ctx.projectId, objectiveId: ctx.objectiveId, taskId: ctx.taskId, grantedPermissions: grantedPermissions(def.permissions, this.o.projectPermissions?.(ctx.projectId) ?? null), quarantined: def.quarantined },
        def.tools,
        def.outputSchema,
        { ledger, taintedBy: initialTaint(ctx, sameAgentCheckpoint), services: this.services(claim, ctx), honeytokens: guard },
      );

      stage("run");
      const result = await runAgent({
        definition: def,
        input: taskEnvelope(ctx),
        provider: this.o.providerFor(def, model.model),
        session,
        model,
        prices: this.o.prices,
        signal: abort.signal,
        stopped: () => queue.stopped(ctx.projectId),
        ...(this.o.runtime?.sleep ? { sleep: this.o.runtime.sleep } : {}),
        ...(this.o.runtime?.random ? { random: this.o.runtime.random } : {}),
        resume: (sameAgentCheckpoint?.state as RuntimeState | undefined) ?? null,
        ...(notes ? { clientNotes: notes } : {}),
        honeytokens: guard,
        ...(this.o.allocator ? { allocator: this.o.allocator, priority: (await queue.taskPriority(ctx.taskId)) > 0 ? ("urgent" as const) : ("normal" as const) } : {}),
        ...(addendum ? { promptAddendum: addendum } : {}),
        remainingBudgetUsd: async () => {
          try {
            const b = await queue.objectiveBudget(ctx.objectiveId, "worker");
            let left = b.capUsd - b.spentUsd;
            // The task cap applies in every program that starts an engine: no option switches it on.
            const caps = this.o.spendCaps ?? {};
            const taskCap = caps.taskCapUsd ? caps.taskCapUsd(def.id, def) : defaultTaskCap(def);
            const projectCap = caps.projectMonthCapUsd?.(ctx.projectId) ?? null;
            if (taskCap !== null || projectCap !== null) {
              const s = await queue.spendTotals(ctx.taskId, "worker");
              const taskLeft = taskCap === null ? Infinity : taskCap - s.taskUsd;
              const projectLeft = projectCap === null ? Infinity : projectCap - s.projectMonthUsd;
              const capLeft = Math.min(taskLeft, projectLeft);
              const detail = { mode: s.mode, project: ctx.projectId, agent: def.id, taskUsd: s.taskUsd, taskCapUsd: taskCap, projectMonthUsd: s.projectMonthUsd, projectMonthCapUsd: projectCap };
              capState.last = { mode: s.mode, capLeft, objectiveLeft: left, detail };
              if (s.mode === "enforce") left = Math.min(left, capLeft); // hard stop at the cap
              // Alert once per run when a cap is near or reached (both modes); the console lists it.
              const near = (taskCap !== null && s.taskUsd >= 0.8 * taskCap) || (projectCap !== null && s.projectMonthUsd >= 0.8 * projectCap);
              if (near && !capAlerted) {
                capAlerted = true;
                await queue.audit("spend_cap_alert", ctx.taskId, { ...detail, stopped: false }, "worker");
              }
            }
            return left;
          } catch (err) {
            // Fail safe: an unknown budget is treated as none left, and said so.
            this.emit({ type: "error", taskId: claim.taskId, message: `budget check failed: ${(err as Error).message}` });
            return 0;
          }
        },
        onCheckpoint: async (state, taint) => {
          if (this.killed) throw new LeaseLostError();
          try {
            await queue.checkpoint(claim, workerId, state, taint);
          } catch (err) {
            if (err instanceof StaleWriteError) throw new LeaseLostError(err.message);
            throw err;
          }
        },
        onUnpricedUsage: async (u) => {
          if (this.killed) throw new LeaseLostError();
          // Recorded even if the lease is gone (the money was spent); then a stale worker stops.
          if (!(await queue.auditUnpricedUsage(claim, workerId, u))) throw new LeaseLostError();
        },
        // ADR-0045: every call is checked against the client's month, and recorded as it is settled.
        meter: spendMeter(queue, { projectId: ctx.projectId, agent: def.id, objectiveId: ctx.objectiveId, taskId: ctx.taskId, fenceToken: claim.fenceToken, correlation: `${ctx.taskId}:${claim.fenceToken}`, killed: () => this.killed }),
      });
      stopHeartbeat?.();
      // Batch 4: a run stopped because the spend cap (not the objective budget) was the limit is a hard stop; say so.
      const capNow = capState.last;
      if (result.status === "budget_exhausted" && capNow && capNow.mode === "enforce" && capNow.capLeft <= capNow.objectiveLeft) {
        await queue.audit("spend_cap_alert", ctx.taskId, { ...capNow.detail, stopped: true, reason: "detail" in result ? result.detail : "" }, "worker").catch(() => {});
      }
      const pa = result.state.providerAttempts;
      const detail = "detail" in result ? result.detail : undefined;
      this.finished.push({ taskId: claim.taskId, outcome: result.status });
      this.emit({ type: "finished", taskId: claim.taskId, outcome: result.status, ...(detail ? { detail } : {}) });

      switch (result.status) {
        case "submitted":
          await write("submit", () => queue.submitOutput(claim, workerId, result.output, result.trust, pa));
          break;
        case "failed":
          if (result.reason === "honeytoken" && session.honeytoken) {
            // Add-on E: the whole objective stops (parent and every sub-agent), with an alert; hint only, never the token.
            await write("honeytoken", () => queue.honeytokenTripped(claim, workerId, session.honeytoken!.area, session.honeytoken!.hint, trippedWhere(result.detail)));
            break;
          }
          await write("fail", () => queue.failAttempt(claim, workerId, { reason: result.reason, detail: result.detail }, result.retryable, pa));
          break;
        case "timeout":
          await write("fail", () => queue.failAttempt(claim, workerId, { reason: "timeout" }, true, pa));
          break;
        case "budget_exhausted":
          await write("fail", () => queue.failAttempt(claim, workerId, { reason: "budget_exhausted", detail: result.detail }, false, pa));
          break;
        case "spend_cap":
          await write("block", () => queue.blockSpendCap(claim, workerId, result.detail, pa));
          break;
        case "provider_exhausted":
          await write("block", () => queue.block(claim, workerId, "provider_unavailable", result.detail, pa));
          break;
        case "ambiguous_side_effect":
          await write("block", () => queue.block(claim, workerId, "ambiguous_side_effect", result.detail, pa));
          break;
        case "awaiting_approval":
          // request_action_approval already moved the task to BLOCKED (or escalated it at the cap); nothing more to write.
          break;
        case "cancelled":
          await write("audit", () => queue.audit("worker_stopped", claim.taskId, { reason: "cancelled", fence: claim.fenceToken }));
          break;
        case "lost":
          break;
        case "stopped":
          await this.putAside(claim);
          break;
      }
    } catch (err) {
      if (isStoppedError(err)) {
        stopHeartbeat?.();
        await this.putAside(claim);
        return;
      }
      this.emit({ type: "error", taskId: claim.taskId, message: (err as Error).message });
      // Bugs and infrastructure errors count as a retryable attempt; attempts are bounded.
      await write("fail", () => queue.failAttempt(claim, workerId, { reason: "internal_error", detail: (err as Error).message }, true)).catch(() => {});
    } finally {
      stopHeartbeat?.();
    }
  }

  /** ADR-0051: the task waits, with its checkpoint, until a person starts agents again. */
  private async putAside(claim: Claim): Promise<void> {
    if (this.killed) return;
    // If this fails (the database cannot be reached) the lease runs out and the task is taken up again later.
    await this.o.queue.pause(claim, this.o.workerId).catch((err: Error) => this.emit({ type: "error", taskId: claim.taskId, message: `could not put the task aside: ${err.message}` }));
  }

  /**
   * Fenced shared-artifact and message calls for one claim. Artifact versions
   * written by a task that was given untrusted content are marked untrusted,
   * so whoever reads them later is tainted (ADR-0007, ADR-0022).
   */
  private services(claim: Claim, ctx: TaskContext): TaskServices {
    return buildTaskServices(this.o.queue, claim, this.o.workerId, ctx, () => this.killed);
  }

  private emit(e: EngineEvent): void {
    this.o.onEvent?.(e);
  }
}

/**
 * Fenced shared-artifact, message, document, cost and verdict calls for one
 * claim. Artifact versions and documents written by a task that was given
 * untrusted content are marked untrusted, so whoever reads them later is
 * tainted (ADR-0007, ADR-0022). killed() true = a crashed process: write nothing.
 */
export function buildTaskServices(queue: Queue, claim: Claim, workerId: string, ctx: TaskContext, killed: () => boolean = () => false): TaskServices {
  const writeTrust = envelopeTrust(ctx);
  return {
    stopped: () => queue.stopped(ctx.projectId),
    artifacts: {
      create: async (name, content) => {
        if (killed()) throw new LeaseLostError();
        return { version: (await queue.artifactCreate(claim, workerId, name, content, writeTrust)).version };
      },
      write: async (name, expected, content) => {
        if (killed()) throw new LeaseLostError();
        return { version: await queue.artifactWrite(claim, workerId, name, expected, content, writeTrust) };
      },
      read: async (name, version) => {
        const a = await queue.artifactRead(claim, workerId, name, version);
        return { name: a.name, version: a.version, headVersion: a.headVersion, content: a.content, trust: a.trust };
      },
    },
    messages: {
      send: async (m) => {
        if (killed()) throw new LeaseLostError();
        return { id: await queue.sendMessage(claim, workerId, m) };
      },
    },
    documents: {
      put: async (kind, key, expected, content) => {
        if (killed()) throw new LeaseLostError();
        return { version: await queue.documentPut(claim, workerId, kind, key, expected, content, writeTrust) };
      },
      get: (kind, key, version) => queue.documentGet(claim, workerId, kind, key, version),
      list: (kind, prefix) => queue.documentList(claim, workerId, kind, prefix),
    },
    costs: {
      record: async (tool, usd, detail) => {
        if (killed()) return;
        await queue.recordToolCost(claim, workerId, tool, usd, detail);
      },
      objectiveSpend: () => queue.objectiveSpend(claim, workerId),
    },
    verdicts: { objective: () => queue.objectiveVerdicts(claim, workerId) },
    runVersions: () => queue.objectiveRunVersions(claim, workerId),
    board: {
      post: async (artifact, version, quote) => {
        if (killed()) throw new LeaseLostError();
        return { id: await queue.postEvidence(claim, workerId, artifact, version, quote) };
      },
      read: () => queue.board(claim, workerId),
    },
    domain: {
      call: async <T,>(fn: string, args: readonly unknown[], opts: { untrusted?: boolean } = {}) => {
        if (killed()) throw new LeaseLostError();
        return (await queue.domainCall(claim, workerId, fn, opts.untrusted ? "untrusted" : writeTrust, args)) as T;
      },
    },
    problems: {
      report: async (kind, detail) => {
        if (killed()) throw new LeaseLostError();
        return { id: await queue.reportProblem(claim, workerId, kind, detail) };
      },
    },
    // Add-on A: one irreversible action at a time per client, across workers and processes.
    lane: databaseLane(queue, ctx.projectId, `${workerId}:${claim.taskId}:${claim.fenceToken}`, { killed }),
    approvals: {
      find: (hash) => queue.findActionApproval(claim, workerId, hash),
      request: async (r) => {
        if (killed()) throw new LeaseLostError();
        return { id: await queue.requestActionApproval(claim, workerId, r) };
      },
      void: async (id, reason) => {
        if (killed()) throw new LeaseLostError();
        await queue.voidApproval(claim, workerId, id, reason);
      },
      consume: async (id, result) => {
        if (killed()) throw new LeaseLostError();
        await queue.consumeApproval(claim, workerId, id, result);
      },
    },
  };
}

/** The definition's permissions, narrowed to what the project allows (never widened). */
export function grantedPermissions(definition: readonly string[], projectAllows: ReadonlySet<string> | null): Set<string> {
  return new Set(projectAllows ? definition.filter((p) => projectAllows.has(p)) : definition);
}

/** The standard input every task agent receives: objective and hard constraints verbatim, plus task context. */
export function taskEnvelope(ctx: TaskContext): Record<string, unknown> {
  const env: Record<string, unknown> = {
    objective: ctx.objective,
    hardConstraints: ctx.hardConstraints,
    task: ctx.description,
    acceptanceCriteria: ctx.acceptanceCriteria.map((c) => ({ id: c.id, text: c.text })),
    inputs: ctx.inputs.map((i) => ({
      fromTask: i.fromTask,
      description: i.description,
      trust: i.trust,
      content: typeof (i.content as { result?: unknown })?.result === "string" ? (i.content as { result: string }).result : JSON.stringify(i.content),
    })),
  };
  if (ctx.instructions) env.instructions = ctx.instructions;
  if (ctx.lastVerdict && !ctx.lastVerdict.passed) {
    // Batch 1: a finding raised in an earlier round is marked still open, not raised again as new.
    const earlier = (ctx.messages ?? [])
      .filter((m) => m.type === "correction_request")
      .map((m) => m.payload as { round?: number; reasons?: string[]; failedCriteria?: string[] })
      .filter((p) => typeof p.round === "number")
      .map((p) => ({ round: p.round!, reasons: p.reasons ?? [], failedCriteria: p.failedCriteria ?? [] }));
    const f = composeFeedback({ reasons: ctx.lastVerdict.reasons, failedCriteria: ctx.lastVerdict.failedCriteria }, earlier);
    env.feedback = f.feedback;
    env.feedbackInstruction = f.instruction;
  }
  const inputArtifacts = ctx.inputs.map((i) => i.artifacts ?? []);
  if (inputArtifacts.some((a) => a.length)) (env.inputs as Array<Record<string, unknown>>).forEach((x, k) => (x.artifacts = inputArtifacts[k]));
  if (ctx.artifacts?.length) env.artifacts = ctx.artifacts.map((a) => ({ name: a.name, access: a.access, headVersion: a.headVersion }));
  // Corrections arrive as feedback above; other typed messages are passed as
  // data, labelled by who sent them (messages from tasks are untrusted).
  const msgs = (ctx.messages ?? []).filter((m) => m.type !== "correction_request" && m.type !== "escalation");
  if (msgs.length) {
    env.messages = msgs.map((m) => ({ id: m.id, from: m.from, type: m.type, trust: m.from.startsWith("task:") ? "untrusted" : "trusted", payload: JSON.stringify(m.payload) }));
  }
  return env;
}

/**
 * A task that starts from untrusted content (an untrusted input, or a message
 * from another task) starts tainted: its state-changing tools are disabled
 * from the first call, exactly as if it had read that content through a tool
 * (ADR-0007, ADR-0023). Taint restored from a checkpoint is kept.
 */
export function initialTaint(ctx: TaskContext, checkpoint: { taint: { tainted: boolean; by?: string } } | null): string | null {
  if (checkpoint?.taint.tainted) return checkpoint.taint.by ?? "checkpoint";
  const input = ctx.inputs.find((i) => i.trust === "untrusted");
  if (input) return `untrusted input from task ${input.fromTask}`;
  const msg = (ctx.messages ?? []).find((m) => m.from.startsWith("task:"));
  if (msg) return `message ${msg.id} from ${msg.from}`;
  return null;
}

/** Whether the task was given any untrusted content to work from. */
export function envelopeTrust(ctx: TaskContext): "trusted" | "untrusted" {
  const untrusted = ctx.inputs.some((i) => i.trust === "untrusted") || (ctx.messages ?? []).some((m) => m.from.startsWith("task:"));
  return untrusted ? "untrusted" : "trusted";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
