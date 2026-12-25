import type { Pool, PoolClient } from "pg";
import { WorkforceError } from "../core/errors.ts";
import type { SpendCall, SpendReservation, SpendRole, SpendSettlement } from "../quality/spend.ts";
import type { ValidatedPlan } from "../orchestrator/plan.ts";
import type { Criterion } from "../verification/checks.ts";
import { stampFor, type VerificationStamp } from "../quality/verification.ts";

/** A write was refused because the caller no longer holds the task (WF070). */
export class StaleWriteError extends WorkforceError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("stale_write", message, options);
    this.name = "StaleWriteError";
  }
}

/** An artifact write named a version that is no longer current (WF091). Never a silent overwrite. */
export class ArtifactConflictError extends WorkforceError {
  readonly currentVersion: number | null;
  constructor(message: string, currentVersion: number | null, options?: { cause?: unknown }) {
    super("artifact_conflict", message, options);
    this.name = "ArtifactConflictError";
    this.currentVersion = currentVersion;
  }
}

/** A document write named a version that is no longer current (WF098). */
export class DocumentConflictError extends WorkforceError {
  readonly currentVersion: number | null;
  constructor(message: string, currentVersion: number | null, options?: { cause?: unknown }) {
    super("document_conflict", message, options);
    this.name = "DocumentConflictError";
    this.currentVersion = currentVersion;
  }
}

/** Any refusal from a database guard, with its WF code. */
/** ADR-0034: the only shape of function name a domain may call through the engine. */
export const DOMAIN_FN = /^d_[a-z][a-z0-9_]{1,60}$/;

export class QueueRefusal extends WorkforceError {
  readonly sqlState: string;
  constructor(sqlState: string, message: string, options?: { cause?: unknown }) {
    super("queue_refusal", message, options);
    this.name = "QueueRefusal";
    this.sqlState = sqlState;
  }
}

export type Claim = {
  taskId: string;
  /** Kept as a string: fence tokens are bigint. */
  fenceToken: string;
  objectiveId: string;
  agent: string;
  leaseExpiresAt: Date;
};

export type TaskContext = {
  taskId: string;
  objectiveId: string;
  projectId: string;
  agent: string;
  idempotencyKey: string;
  objective: string;
  hardConstraints: string[];
  description: string;
  instructions: string;
  taskAttempt: number;
  correctionRound: number;
  acceptanceCriteria: Criterion[];
  inputs: Array<{
    fromTask: string;
    description: string;
    trust: "trusted" | "untrusted";
    content: unknown;
    /** The delivered output version (passed, or accepted by a person). */
    version: number;
    /** Artifact versions bound into that deliverable; readable at exactly these versions. */
    artifacts: Array<{ name: string; version: number }>;
  }>;
  /** The latest ENFORCED verdict; observations never reach the producer. */
  lastVerdict: { outputVersion: number; passed: boolean; reasons: string[]; decision: string; failedCriteria: string[] } | null;
  /** Artifacts this task owns or was granted. */
  artifacts: Array<{ name: string; access: "read" | "write"; headVersion: number | null }>;
  /** The task's inbox (latest 20). */
  messages: TaskMessage[];
  checkpoint: { seq: number; state: unknown; taint: { tainted: boolean; by?: string }; fromFence: string } | null;
};

export type MessageType = "question" | "answer" | "handoff" | "artifact_notice" | "correction_request" | "escalation";
export type TaskMessage = { id: number; from: string; type: MessageType; payload: Record<string, unknown>; correlationId: string };
export type ArtifactVersion = {
  artifactId: string;
  name: string;
  version: number;
  headVersion: number;
  content: unknown;
  checksum: string;
  trust: "trusted" | "untrusted";
  sourceTask: string;
  owner: string;
  createdAt: string;
};
export type Deliverable = {
  taskId: string;
  version: number;
  content: unknown;
  trust: string;
  /** artifact id -> version bound into this deliverable */
  artifactVersions: Record<string, number>;
  /** The bound artifact versions with their contents, by name. */
  artifacts: Array<{ name: string; version: number; content: unknown }>;
};
export type GateMode = "observe" | "enforce";

export type HeartbeatResult = "ok" | "cancelled" | "lost";
export type LedgerState = "new" | "done" | "retry" | "in_doubt";
export type VerificationMethod = "none" | "schema" | "acceptance_checks" | "verifier_agent" | "human";
export type TaskStatus = "PENDING" | "READY" | "CLAIMED" | "IN_PROGRESS" | "BLOCKED" | "REVIEW" | "COMPLETED" | "FAILED" | "CANCELLED";

export type QueueRoles = { worker?: string; orchestrator?: string; human?: string };

/**
 * Client for the durable queue. Every write goes through a SECURITY DEFINER
 * function that checks fencing in the same transaction. With roles set, each
 * call runs under that database role (tests use this to prove the grants are
 * sufficient and minimal); in production each component connects as its role.
 */
export class Queue {
  private readonly pool: Pool;
  private readonly roles: QueueRoles;
  constructor(pool: Pool, roles: QueueRoles = {}) {
    this.pool = pool;
    this.roles = roles;
  }

  private async tx<T>(role: string | undefined, fn: (c: PoolClient) => Promise<T>): Promise<T> {
    const c = await this.pool.connect();
    // A checked-out client emits 'error' if its connection dies between
    // statements; with no listener Node treats that as uncaught and the
    // process exits. Found by the M3 connection-cut chaos test (a worker
    // process crashed). A broken client is handed back with its error so the
    // pool destroys it instead of reusing it.
    let broken: Error | undefined;
    const onError = (err: Error) => {
      broken = err;
    };
    c.on("error", onError);
    try {
      await c.query("BEGIN");
      if (role) await c.query(`SET LOCAL ROLE ${quoteIdent(role)}`);
      const out = await fn(c);
      await c.query("COMMIT");
      return out;
    } catch (err) {
      if (!broken) await c.query("ROLLBACK").catch(() => {});
      throw translate(err);
    } finally {
      c.off("error", onError);
      c.release(broken);
    }
  }

  private w<T>(fn: (c: PoolClient) => Promise<T>) {
    return this.tx(this.roles.worker, fn);
  }

  /**
   * One statement as the worker. Without a role to switch to, it runs as a
   * single implicitly-transactional statement: one round trip instead of
   * three (BEGIN, statement, COMMIT). Found by the M3 latency test, where the
   * extra round trips starved heartbeats.
   */
  private async w1(sql: string, params: unknown[]): Promise<import("pg").QueryResult> {
    if (this.roles.worker) return this.tx(this.roles.worker, (c) => c.query(sql, params));
    try {
      return await this.pool.query(sql, params);
    } catch (err) {
      throw translate(err);
    }
  }
  private o<T>(fn: (c: PoolClient) => Promise<T>) {
    return this.tx(this.roles.orchestrator, fn);
  }

  // ---- worker -----------------------------------------------------------
  async claim(worker: string, leaseSeconds: number, opts: { agents?: string[]; project?: string } = {}): Promise<Claim | null> {
    const r = await this.w1(`SELECT * FROM wf.claim_task($1, $2, $3, $4)`, [worker, leaseSeconds, opts.agents ?? null, opts.project ?? null]);
    const row = r.rows[0];
    if (!row) return null;
    return { taskId: row.task_id, fenceToken: String(row.fence_token), objectiveId: row.objective_id, agent: row.agent_definition_id, leaseExpiresAt: row.lease_expires_at };
  }

  /** Is this client's work stopped (ADR-0051)? It throws if that cannot be read: callers read that as stopped. */
  async stopped(projectId: string): Promise<boolean> {
    const r = await this.w1(`SELECT wf.is_stopped($1) AS s`, [projectId]);
    return r.rows[0].s;
  }

  /** Put a task aside while stopped: no attempt used, its checkpoint stays. */
  async pause(c: Claim, worker: string): Promise<void> {
    await this.w1(`SELECT wf.pause_task($1, $2, $3)`, [c.taskId, worker, c.fenceToken]);
  }

  async start(c: Claim, worker: string): Promise<void> {
    await this.w1(`SELECT wf.start_task($1, $2, $3)`, [c.taskId, worker, c.fenceToken]);
  }

  async heartbeat(c: Claim, worker: string, leaseSeconds: number): Promise<HeartbeatResult> {
    const r = await this.w1(`SELECT wf.heartbeat($1, $2, $3, $4) AS r`, [c.taskId, worker, c.fenceToken, leaseSeconds]);
    return r.rows[0].r;
  }

  async context(c: Claim, worker: string): Promise<TaskContext> {
    const r = await this.w1(`SELECT wf.task_context($1, $2, $3) AS ctx`, [c.taskId, worker, c.fenceToken]);
    const ctx = r.rows[0].ctx;
    if (ctx.checkpoint) ctx.checkpoint.fromFence = String(ctx.checkpoint.fromFence);
    return ctx as TaskContext;
  }

  async checkpoint(c: Claim, worker: string, state: unknown, taint: { tainted: boolean; by?: string }): Promise<number> {
    const r = await this.w1(`SELECT wf.checkpoint($1, $2, $3, $4, $5) AS seq`, [c.taskId, worker, c.fenceToken, JSON.stringify(state), JSON.stringify(taint)]);
    return r.rows[0].seq;
  }

  async submitOutput(c: Claim, worker: string, content: unknown, trust: "trusted" | "untrusted", providerAttempts = 0): Promise<number> {
    const r = await this.w1(`SELECT wf.submit_output($1, $2, $3, $4, $5, $6) AS v`, [c.taskId, worker, c.fenceToken, JSON.stringify(content), trust, providerAttempts]);
    return r.rows[0].v;
  }

  async failAttempt(c: Claim, worker: string, failure: Record<string, unknown>, retryable: boolean, providerAttempts = 0): Promise<TaskStatus> {
    const r = await this.w1(`SELECT wf.fail_attempt($1, $2, $3, $4, $5, $6) AS s`, [c.taskId, worker, c.fenceToken, JSON.stringify(failure), retryable, providerAttempts]);
    return r.rows[0].s;
  }

  async block(c: Claim, worker: string, reason: "provider_unavailable" | "ambiguous_side_effect" | "awaiting_approval", detail: string, providerAttempts = 0): Promise<void> {
    await this.w1(`SELECT wf.block_task($1, $2, $3, $4, $5, $6)`, [c.taskId, worker, c.fenceToken, reason, detail, providerAttempts]);
  }

  async ledgerBegin(c: Claim, worker: string, opKey: string, tool: string, argsHash: string): Promise<{ state: LedgerState; result: unknown; attempts: number }> {
    const r = await this.w1(`SELECT * FROM wf.ledger_begin($1, $2, $3, $4, $5, $6)`, [opKey, c.taskId, worker, c.fenceToken, tool, argsHash]);
    return r.rows[0];
  }

  async ledgerFinish(worker: string, opKey: string, status: "SUCCEEDED" | "FAILED" | "AMBIGUOUS", result: unknown, error: string | null): Promise<void> {
    await this.w1(`SELECT wf.ledger_finish($1, $2, $3, $4, $5)`, [opKey, worker, status, result === undefined ? null : JSON.stringify(result), error]);
  }

  // ---- worker: shared artifacts and messages ------------------------------
  async artifactCreate(c: Claim, worker: string, name: string, content: unknown, trust: "trusted" | "untrusted" = "trusted"): Promise<{ artifactId: string; version: number }> {
    const r = await this.w1(`SELECT * FROM wf.artifact_create($1, $2, $3, $4, $5, $6)`, [c.taskId, worker, c.fenceToken, name, JSON.stringify(content), trust]);
    return { artifactId: r.rows[0].artifact_id, version: r.rows[0].version };
  }

  /** Write a new version; expectedVersion is the version the caller read. Throws ArtifactConflictError if it moved. */
  async artifactWrite(c: Claim, worker: string, name: string, expectedVersion: number, content: unknown, trust: "trusted" | "untrusted" = "trusted"): Promise<number> {
    const r = await this.w1(`SELECT wf.artifact_write($1, $2, $3, $4, $5, $6, $7) AS v`, [c.taskId, worker, c.fenceToken, name, expectedVersion, JSON.stringify(content), trust]);
    return r.rows[0].v;
  }

  async artifactRead(c: Claim, worker: string, name: string, version?: number): Promise<ArtifactVersion> {
    const r = await this.w1(`SELECT wf.artifact_read($1, $2, $3, $4, $5) AS a`, [c.taskId, worker, c.fenceToken, name, version ?? null]);
    return r.rows[0].a;
  }

  async sendMessage(
    c: Claim,
    worker: string,
    m: { to: string; type: "question" | "answer" | "handoff" | "artifact_notice"; payload: Record<string, unknown>; correlationId?: string; inReplyTo?: number },
  ): Promise<number> {
    const r = await this.w1(`SELECT wf.send_message($1, $2, $3, $4, $5, $6, $7, $8) AS id`, [
      c.taskId, worker, c.fenceToken, m.to, m.type, JSON.stringify(m.payload), m.correlationId ?? null, m.inReplyTo ?? null,
    ]);
    return Number(r.rows[0].id);
  }

  async inbox(c: Claim, worker: string, after = 0): Promise<TaskMessage[]> {
    const r = await this.w1(`SELECT * FROM wf.inbox($1, $2, $3, $4)`, [c.taskId, worker, c.fenceToken, after]);
    return r.rows.map((x) => ({ id: Number(x.id), from: x.sender, type: x.type, payload: x.payload, correlationId: x.correlation_id }));
  }

  // ---- worker: project documents, tool costs, own objective --------------
  async documentPut(c: Claim, worker: string, kind: string, key: string, expectedVersion: number, content: unknown, trust: "trusted" | "untrusted" = "trusted"): Promise<number> {
    const r = await this.w1(`SELECT wf.document_put($1, $2, $3, $4, $5, $6, $7, $8) AS v`, [c.taskId, worker, c.fenceToken, kind, key, expectedVersion, JSON.stringify(content), trust]);
    return r.rows[0].v;
  }

  async documentGet(c: Claim, worker: string, kind: string, key: string, version?: number): Promise<import("../tools/types.ts").ProjectDocument | null> {
    const r = await this.w1(`SELECT wf.document_get($1, $2, $3, $4, $5, $6) AS d`, [c.taskId, worker, c.fenceToken, kind, key, version ?? null]);
    return r.rows[0].d;
  }

  async documentList(c: Claim, worker: string, kind: string, keyPrefix = ""): Promise<Array<{ key: string; version: number; createdAt: string }>> {
    const r = await this.w1(`SELECT * FROM wf.document_list($1, $2, $3, $4, $5)`, [c.taskId, worker, c.fenceToken, kind, keyPrefix]);
    return r.rows.map((x) => ({ key: x.key, version: x.version, createdAt: new Date(x.created_at).toISOString() }));
  }

  async recordToolCost(c: Claim, worker: string, tool: string, costUsd: number, detail: Record<string, unknown> = {}): Promise<number> {
    const r = await this.w1(`SELECT wf.record_tool_cost($1, $2, $3, $4, $5, $6) AS id`, [c.taskId, worker, c.fenceToken, tool, costUsd.toFixed(8), JSON.stringify(detail)]);
    return Number(r.rows[0].id);
  }

  async objectiveSpend(c: Claim, worker: string): Promise<import("../tools/types.ts").ObjectiveSpend> {
    const r = await this.w1(`SELECT wf.objective_spend($1, $2, $3) AS s`, [c.taskId, worker, c.fenceToken]);
    return r.rows[0].s;
  }

  async objectiveVerdicts(c: Claim, worker: string): Promise<import("../tools/types.ts").ObjectiveVerdict[]> {
    const r = await this.w1(`SELECT wf.objective_verdicts($1, $2, $3) AS v`, [c.taskId, worker, c.fenceToken]);
    return r.rows[0].v;
  }

  // ---- worker: action approvals (ADR-0023) ---------------------------------
  async findActionApproval(c: Claim, worker: string, actionHash: string): Promise<import("../tools/types.ts").FoundApproval | null> {
    const r = await this.w1(`SELECT wf.find_action_approval($1, $2, $3, $4) AS a`, [c.taskId, worker, c.fenceToken, actionHash]);
    return r.rows[0].a;
  }

  /** Request approval of an exact action; the task then waits. Null at the approval cap (the task is escalated). */
  async requestActionApproval(c: Claim, worker: string, r: { tool: string; actionHash: string; contentHash: string; summary: string; view: Record<string, unknown>; requiredSignoffs?: number }): Promise<string | null> {
    const q = await this.w1(`SELECT wf.request_action_approval_scaled($1, $2, $3, $4, $5, $6, $7, $8, $9) AS id`, [c.taskId, worker, c.fenceToken, r.tool, r.actionHash, r.contentHash, r.summary, JSON.stringify(r.view), r.requiredSignoffs ?? 1]);
    return q.rows[0].id;
  }

  /** Batch 6: the active improvement artifacts for a project (its client notes only; global wording). */
  async activeImprovements(projectId: string): Promise<Array<{ class: string; key: string; version: number; content: string; source_label: string | null }>> {
    const r = await this.w((x) => x.query(`SELECT * FROM wf.active_improvements($1)`, [projectId]));
    return r.rows;
  }

  /** Batch 6: which artifact versions this task ran with. */
  async recordRunVersions(c: Claim, worker: string, versions: Record<string, number>): Promise<void> {
    await this.w1(`SELECT wf.record_run_versions($1, $2, $3, $4)`, [c.taskId, worker, c.fenceToken, JSON.stringify(versions)]);
  }

  /** Batch 6: the versions each task of this objective ran with. */
  async objectiveRunVersions(c: Claim, worker: string): Promise<Record<string, Record<string, number>>> {
    const r = await this.w1(`SELECT wf.objective_run_versions($1, $2, $3) AS v`, [c.taskId, worker, c.fenceToken]);
    return r.rows[0].v;
  }

  /** Batch 5.1: an agent's report of a problem, for a person (fenced to the lease holder). */
  async reportProblem(c: Claim, worker: string, kind: string, detail: string): Promise<number> {
    const q = await this.w1(`SELECT wf.report_problem($1, $2, $3, $4, $5) AS id`, [c.taskId, worker, c.fenceToken, kind, detail]);
    return Number(q.rows[0].id);
  }

  /** Void an approval of this objective whose content changed (ADR-0025). */
  async voidApproval(c: Claim, worker: string, approvalId: string, reason: string): Promise<void> {
    await this.w1(`SELECT wf.void_approval($1, $2, $3, $4, $5)`, [c.taskId, worker, c.fenceToken, approvalId, reason]);
  }

  /** Record the single use of an approved action (WF099 if used already or not approved). */
  async consumeApproval(c: Claim, worker: string, approvalId: string, result: unknown): Promise<void> {
    await this.w1(`SELECT wf.consume_approval($1, $2, $3, $4, $5)`, [c.taskId, worker, c.fenceToken, approvalId, JSON.stringify(result ?? null)]);
  }

  /** Ask a person to approve something. Returns the approval id, or null if the approval cap was reached (the task is then escalated). */
  async requestApproval(c: Claim, worker: string, kind: "accept_with_caveats" | "irreversible_action" | "deployment", summary: string): Promise<string | null> {
    const r = await this.w((x) => x.query(`SELECT wf.request_approval($1, $2, $3, $4, $5) AS id`, [c.taskId, worker, c.fenceToken, kind, summary]));
    return r.rows[0].id;
  }

  async recordUsage(u: {
    objectiveId: string;
    taskId: string | null;
    fenceToken: string | null;
    agent: string;
    model: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    costUsd: number;
    correlationId: string | null;
  }, as: "worker" | "orchestrator" = "worker"): Promise<number> {
    const run = as === "worker" ? this.w.bind(this) : this.o.bind(this);
    const r = await run((x) =>
      x.query(`SELECT wf.record_usage($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) AS remaining`, [
        u.objectiveId, u.taskId, u.fenceToken, u.agent, u.model, u.inputTokens, u.outputTokens, u.cacheReadTokens, u.cacheWriteTokens, u.costUsd.toFixed(8), u.correlationId,
      ]),
    );
    return Number(r.rows[0].remaining);
  }

  /** Record usage of a model without a verified price, even after the lease was lost. Returns whether it is still held. */
  async auditUnpricedUsage(c: Claim, worker: string, detail: Record<string, unknown>): Promise<boolean> {
    const r = await this.w1(`SELECT wf.audit_unpriced_usage($1, $2, $3, $4) AS held`, [c.taskId, worker, c.fenceToken, JSON.stringify(detail)]);
    return r.rows[0].held;
  }

  async audit(action: string, subject: string, detail: Record<string, unknown>, as: "worker" | "orchestrator" = "worker"): Promise<void> {
    const run = as === "worker" ? this.w.bind(this) : this.o.bind(this);
    await run((x) => x.query(`SELECT wf.audit_event($1, $2, $3)`, [action, subject, JSON.stringify(detail)]));
  }

  // ---- orchestrator -----------------------------------------------------
  async createObjective(o: {
    projectId: string;
    statement: string;
    hardConstraints: string[];
    maxCostUsd: number;
    maxTasks?: number;
    /** Agents running at once for this objective (the concurrency cap N). */
    maxConcurrentAgents?: number;
    /** Agent executions over the objective's life; at the cap the objective escalates. */
    maxAgentSpawns?: number;
    maxApprovalRequests?: number;
    deadline?: Date | null;
    /** Escalate when the same criteria fail this many correction rounds running (2-10, default 2). */
    repeatFailureLimit?: number;
  }): Promise<string> {
    const r = await this.o((x) =>
      x.query(
        `INSERT INTO wf.objectives (project_id, statement, hard_constraints, max_cost_usd, max_tasks, max_agents, max_agent_spawns, max_approval_requests, deadline, repeat_failure_limit)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
        [o.projectId, o.statement, JSON.stringify(o.hardConstraints), o.maxCostUsd, o.maxTasks ?? 50, o.maxConcurrentAgents ?? 5, o.maxAgentSpawns ?? 100, o.maxApprovalRequests ?? 5, o.deadline ?? null, o.repeatFailureLimit ?? 2],
      ),
    );
    return r.rows[0].id;
  }

  /** Count a non-task agent run (e.g. a planner) toward the spawn cap; refused with WF024 at the cap. */
  async registerSpawn(objectiveId: string, agent: string): Promise<number> {
    const r = await this.o((x) => x.query(`SELECT wf.register_spawn($1, $2) AS left`, [objectiveId, agent]));
    return r.rows[0].left;
  }

  async getObjective(id: string): Promise<{ id: string; projectId: string; statement: string; hardConstraints: string[]; status: string; maxTasks: number; maxCostUsd: number }> {
    const r = await this.o((x) => x.query(`SELECT * FROM wf.objectives WHERE id = $1`, [id]));
    const o = r.rows[0];
    return { id: o.id, projectId: o.project_id, statement: o.statement, hardConstraints: o.hard_constraints, status: o.status, maxTasks: o.max_tasks, maxCostUsd: Number(o.max_cost_usd) };
  }

  /** Persist a validated plan in one transaction and promote its root tasks. Returns key -> task id. */
  async persistPlan(objectiveId: string, plan: ValidatedPlan): Promise<Map<string, string>> {
    return this.o((x) => this.persistPlanIn(x, objectiveId, plan));
  }

  /**
   * Create an objective for a schedule period, once (ADR-0024). The run row and
   * the objective (with its plan) are written in one transaction; a second
   * call for the same project, schedule and period returns null and creates
   * nothing, across restarts and concurrent schedulers.
   */
  async createScheduledObjective(
    run: { projectId: string; scheduleId: string; periodKey: string },
    spec: Omit<Parameters<Queue["createObjective"]>[0], "projectId">,
    plan: ValidatedPlan,
  ): Promise<{ objectiveId: string; taskIds: Map<string, string> } | null> {
    const NOOP = Symbol("already scheduled");
    try {
      return await this.o(async (x) => {
        const obj = await x.query(
          `INSERT INTO wf.objectives (project_id, statement, hard_constraints, max_cost_usd, max_tasks, max_agents, max_agent_spawns, max_approval_requests, deadline, repeat_failure_limit)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
          [run.projectId, spec.statement, JSON.stringify(spec.hardConstraints), spec.maxCostUsd, spec.maxTasks ?? 50, spec.maxConcurrentAgents ?? 5, spec.maxAgentSpawns ?? 100, spec.maxApprovalRequests ?? 5, spec.deadline ?? null, spec.repeatFailureLimit ?? 2],
        );
        const objectiveId: string = obj.rows[0].id;
        const r = await x.query(
          `INSERT INTO wf.schedule_runs (project_id, schedule_id, period_key, objective_id) VALUES ($1, $2, $3, $4)
           ON CONFLICT (project_id, schedule_id, period_key) DO NOTHING RETURNING objective_id`,
          [run.projectId, run.scheduleId, run.periodKey, objectiveId],
        );
        if (r.rowCount === 0) throw NOOP; // rolls back the objective too
        const taskIds = await this.persistPlanIn(x, objectiveId, plan);
        return { objectiveId, taskIds };
      });
    } catch (err) {
      if (err === NOOP) return null;
      throw err;
    }
  }

  private async persistPlanIn(x: PoolClient, objectiveId: string, plan: ValidatedPlan): Promise<Map<string, string>> {
    {
      const obj = (await x.query(`SELECT project_id FROM wf.objectives WHERE id = $1`, [objectiveId])).rows[0];
      await x.query(
        `INSERT INTO wf.plans (objective_id, mode, delegation_reason, estimated_token_multiple, notes) VALUES ($1, $2, $3, $4, $5)`,
        [objectiveId, plan.mode, plan.delegationReason, plan.estimatedTokenMultiple, JSON.stringify(plan.notes)],
      );
      const ids = new Map<string, string>();
      for (const t of plan.tasks) {
        const r = await x.query(
          `INSERT INTO wf.tasks (objective_id, project_id, idempotency_key, description, instructions, agent_definition_id, priority, verification_method)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
          [objectiveId, obj.project_id, `plan:${t.key}`, t.description, t.instructions, t.agent, t.priority, t.verificationMethod],
        );
        ids.set(t.key, r.rows[0].id);
        await x.query(`INSERT INTO wf.acceptance_criteria (task_id, criteria) VALUES ($1, $2)`, [r.rows[0].id, JSON.stringify(t.criteria)]);
        for (const a of t.artifacts ?? []) await x.query(`SELECT wf.artifact_grant($1, $2, $3)`, [r.rows[0].id, a.name, a.access]);
      }
      for (const t of plan.tasks) {
        for (const d of t.dependsOn) await x.query(`INSERT INTO wf.task_dependencies (task_id, depends_on) VALUES ($1, $2)`, [ids.get(t.key), ids.get(d)]);
      }
      // Add-on D: every delegation records its reason, one audit entry per delegated task.
      for (const [key, d] of Object.entries(plan.notes.delegations ?? {})) {
        await x.query(`SELECT wf.audit_event('task_delegated', $1, $2)`, [ids.get(key), JSON.stringify({ objective: objectiveId, key, reason: d.reason, ...(d.note ? { note: d.note } : {}) })]);
      }
      await x.query(`SELECT wf.promote_roots($1)`, [objectiveId]);
      return ids;
    }
  }

  async tasksInReview(objectiveId?: string): Promise<Array<{ taskId: string; objectiveId: string; projectId: string; method: VerificationMethod }>> {
    const r = await this.o((x) =>
      x.query(`SELECT id, objective_id, project_id, verification_method FROM wf.tasks WHERE status = 'REVIEW' AND ($1::uuid IS NULL OR objective_id = $1) AND NOT wf.spend_review_held(id) AND NOT wf.is_stopped(project_id) ORDER BY updated_at, id`, [objectiveId ?? null]),
    );
    return r.rows.map((x) => ({ taskId: x.id, objectiveId: x.objective_id, projectId: x.project_id, method: x.verification_method }));
  }

  async latestOutput(taskId: string): Promise<{ version: number; content: unknown; trust: string } | null> {
    const r = await this.o((x) => x.query(`SELECT version, content, trust FROM wf.task_outputs WHERE task_id = $1 ORDER BY version DESC LIMIT 1`, [taskId]));
    return r.rows[0] ?? null;
  }

  async criteria(taskId: string): Promise<Criterion[]> {
    const r = await this.o((x) => x.query(`SELECT criteria FROM wf.acceptance_criteria WHERE task_id = $1`, [taskId]));
    return r.rows[0]?.criteria ?? [];
  }

  async review(taskId: string, decision: "pass" | "fail" | "escalate", method: VerificationMethod, reasons: string[]): Promise<TaskStatus> {
    const r = await this.o((x) => x.query(`SELECT wf.review_task($1, $2, $3, $4) AS s`, [taskId, decision, method, JSON.stringify(reasons)]));
    return r.rows[0].s;
  }

  /** The current deliverable of a task in REVIEW: output version plus the bound artifact versions and contents. */
  async deliverable(taskId: string): Promise<Deliverable | null> {
    return this.o(async (x) => {
      const o = (await x.query(`SELECT version, content, trust, artifact_versions FROM wf.task_outputs WHERE task_id = $1 ORDER BY version DESC LIMIT 1`, [taskId])).rows[0];
      if (!o) return null;
      const arts = await x.query(
        `SELECT a.name, v.version, v.content FROM jsonb_each_text($1::jsonb) b
           JOIN wf.artifacts a ON a.id::text = b.key JOIN wf.artifact_versions v ON v.artifact_id = a.id AND v.version = b.value::integer
          ORDER BY a.name`,
        [JSON.stringify(o.artifact_versions)],
      );
      return { taskId, version: o.version, content: o.content, trust: o.trust, artifactVersions: o.artifact_versions, artifacts: arts.rows };
    });
  }

  /** Batch 2.4: how each output of a task was verified (every verdict, enforcing or observing, with its checks). */
  async verificationStamps(taskId: string): Promise<VerificationStamp[]> {
    return this.o(async (x) => {
      const criteria = ((await x.query(`SELECT criteria FROM wf.acceptance_criteria WHERE task_id = $1`, [taskId])).rows[0]?.criteria ?? []) as Criterion[];
      const vs = await x.query(`SELECT output_version, gate, method, decision, enforced, artifact_versions, created_at FROM wf.verdicts WHERE task_id = $1 ORDER BY id`, [taskId]);
      return vs.rows.map((v) => stampFor(v, criteria));
    });
  }

  /** One stored output version of a task (its content only). */
  async outputVersion(taskId: string, version: number): Promise<{ content: unknown } | null> {
    const r = await this.o((x) => x.query(`SELECT content FROM wf.task_outputs WHERE task_id = $1 AND version = $2`, [taskId, version]));
    return r.rows[0] ? { content: r.rows[0].content } : null;
  }

  /**
   * The state before this task changed anything (improvement pass, batch 1):
   * for each artifact bound into its latest deliverable, the latest version
   * written before the task's first write to it. An artifact the task created
   * has no baseline.
   */
  async baselineArtifacts(taskId: string): Promise<Map<string, unknown>> {
    return this.o(async (x) => {
      const r = await x.query(
        `WITH o AS (SELECT artifact_versions FROM wf.task_outputs WHERE task_id = $1 ORDER BY version DESC LIMIT 1),
              b AS (SELECT key::uuid AS artifact_id FROM o, jsonb_each_text(o.artifact_versions))
         SELECT a.name, v.content FROM b JOIN wf.artifacts a ON a.id = b.artifact_id
           JOIN LATERAL (SELECT w.content FROM wf.artifact_versions w
                          WHERE w.artifact_id = b.artifact_id
                            AND w.version < COALESCE((SELECT min(x2.version) FROM wf.artifact_versions x2 WHERE x2.artifact_id = b.artifact_id AND x2.source_task = $1), 2147483647)
                          ORDER BY w.version DESC LIMIT 1) v ON true`,
        [taskId],
      );
      return new Map(r.rows.map((row) => [row.name as string, row.content as unknown]));
    });
  }

  /** An enforcing verdict on a specific output version through a gate (WF094 if the version is not current). */
  async reviewVersion(v: {
    taskId: string;
    outputVersion: number;
    gate: string;
    decision: "pass" | "fail" | "escalate";
    method: VerificationMethod;
    reasons: string[];
    failedCriteria: string[];
  }): Promise<TaskStatus> {
    const r = await this.o((x) =>
      x.query(`SELECT wf.review_task($1, $2, $3, $4, $5, $6, $7) AS s`, [v.taskId, v.outputVersion, v.gate, v.decision, v.method, JSON.stringify(v.reasons), v.failedCriteria]),
    );
    return r.rows[0].s;
  }

  /** Record what a gate concluded without acting on it. */
  async recordObservation(v: { taskId: string; outputVersion: number; gate: string; decision: "pass" | "fail" | "escalate"; reasons: string[]; failedCriteria: string[] }): Promise<number> {
    const r = await this.o((x) =>
      x.query(`SELECT wf.record_observation($1, $2, $3, $4, $5, $6) AS id`, [v.taskId, v.outputVersion, v.gate, v.decision, JSON.stringify(v.reasons), v.failedCriteria]),
    );
    return Number(r.rows[0].id);
  }

  async gateMode(gate: string): Promise<GateMode | null> {
    const r = await this.o((x) => x.query(`SELECT mode FROM wf.gates WHERE id = $1`, [gate]));
    return r.rows[0]?.mode ?? null;
  }

  /**
   * Add-on A (ADR-0028): one owner per (scope, project, key), with a lease and
   * a fence. claim returns the fence, or null while another owner's lease is
   * live (or the key is already complete). An owner silent past its lease is
   * replaced, and its later calls are refused.
   */
  async ownClaim(scope: string, project: string, key: string, owner: string, ttlSeconds: number): Promise<string | null> {
    const r = await this.w1(`SELECT wf.own_claim($1, $2, $3, $4, $5) AS f`, [scope, project, key, owner, Math.max(1, Math.ceil(ttlSeconds))]);
    return r.rows[0].f === null ? null : String(r.rows[0].f);
  }
  async ownCheck(scope: string, project: string, key: string, owner: string, fence: string): Promise<boolean> {
    const r = await this.w1(`SELECT wf.own_check($1, $2, $3, $4, $5) AS ok`, [scope, project, key, owner, fence]);
    return r.rows[0].ok === true;
  }
  async ownRenew(scope: string, project: string, key: string, owner: string, fence: string, ttlSeconds: number): Promise<boolean> {
    const r = await this.w1(`SELECT wf.own_renew($1, $2, $3, $4, $5, $6) AS ok`, [scope, project, key, owner, fence, Math.max(1, Math.ceil(ttlSeconds))]);
    return r.rows[0].ok === true;
  }
  async ownRelease(scope: string, project: string, key: string, owner: string, fence: string): Promise<boolean> {
    const r = await this.w1(`SELECT wf.own_release($1, $2, $3, $4, $5) AS ok`, [scope, project, key, owner, fence]);
    return r.rows[0].ok === true;
  }
  /** Complete once; refused (QueueRefusal WF105) for a stale owner and (WF106) a second time. */
  async ownComplete(scope: string, project: string, key: string, owner: string, fence: string, result: unknown): Promise<void> {
    await this.w1(`SELECT wf.own_complete($1, $2, $3, $4, $5, $6)`, [scope, project, key, owner, fence, JSON.stringify(result ?? null)]);
  }

  /** Add-on E: plant or rotate a client's honeytokens (the active set is retired; retired ones are still scanned for). */
  async rotateHoneytokens(project: string, tokens: Array<{ area: string; token: string }>, operator: string): Promise<number> {
    const r = await this.o((x) => x.query(`SELECT wf.rotate_honeytokens($1, $2, $3) AS n`, [project, JSON.stringify(tokens), operator]));
    return Number(r.rows[0].n);
  }
  /** Add-on E: every token ever planted, for the host's scanner (worker engines and the orchestrator). */
  async honeytokensForScan(): Promise<Array<{ project: string; area: string; token: string }>> {
    const r = await this.w1(`SELECT * FROM wf.honeytokens_for_scan()`, []);
    return r.rows.map((x) => ({ project: x.project_id, area: x.area, token: x.token }));
  }
  /** Add-on E: a task's run found a token: cancel the objective, alert, audit (hint only). */
  async honeytokenTripped(c: Claim, worker: string, area: string, hint: string, where: string): Promise<number> {
    const r = await this.w1(`SELECT wf.honeytoken_tripped($1, $2, $3, $4, $5, $6) AS n`, [c.taskId, worker, c.fenceToken, area, hint, where]);
    return Number(r.rows[0].n);
  }
  /** Add-on E: the same for the orchestrator's own runs (planner, verifier). */
  async honeytokenTrippedObjective(objectiveId: string, area: string, hint: string, where: string, agent: string): Promise<number> {
    const r = await this.o((x) => x.query(`SELECT wf.honeytoken_tripped_objective($1, $2, $3, $4, $5) AS n`, [objectiveId, area, hint, where, agent]));
    return Number(r.rows[0].n);
  }

  /** Add-on D: a client's concurrency setting (null: none set, the hard cap of 10 applies). */
  async projectConcurrency(project: string): Promise<number | null> {
    const r = await this.o((x) => x.query(`SELECT max_concurrent FROM wf.project_limits WHERE project_id = $1`, [project]));
    return r.rows[0]?.max_concurrent ?? null;
  }
  /** Add-on D: set a client's agents at once, 1 to 10 (WF112 outside that). */
  async setProjectConcurrency(project: string, max: number, note: string): Promise<void> {
    await this.o((x) => x.query(`SELECT wf.set_project_concurrency($1, $2, $3)`, [project, max, note]));
  }

  /** Add-on C: post raw evidence (a verbatim quote from an artifact version) to the objective's board. */
  async postEvidence(c: Claim, worker: string, artifact: string, version: number, quote: string): Promise<number> {
    const r = await this.w1(`SELECT wf.post_evidence($1, $2, $3, $4, $5, $6) AS id`, [c.taskId, worker, c.fenceToken, artifact, version, quote]);
    return Number(r.rows[0].id);
  }
  async board(c: Claim, worker: string): Promise<Array<{ id: number; artifact: string; version: number; quote: string; trust: string }>> {
    const r = await this.w1(`SELECT * FROM wf.board($1, $2, $3)`, [c.taskId, worker, c.fenceToken]);
    return r.rows.map((x) => ({ id: Number(x.id), artifact: x.artifact, version: x.version, quote: x.quote, trust: x.trust }));
  }

  /**
   * ADR-0034: call a domain's fenced function wf.d_<name>(task, worker, fence, trust, ...args).
   * The name is checked here; what the function may do is decided by its grants and its own checks.
   */
  async domainCall(c: Claim, worker: string, fn: string, trust: "trusted" | "untrusted", args: readonly unknown[]): Promise<unknown> {
    if (!DOMAIN_FN.test(fn)) throw new Error(`not a domain function: ${fn}`);
    if (args.length > 16) throw new Error("a domain function takes at most 16 arguments");
    const params = args.map((a) => (a !== null && typeof a === "object" && !(a instanceof Date) ? JSON.stringify(a) : a));
    const ph = params.map((_, i) => "$" + String(i + 5)).join(", ");
    const sql = "SELECT to_jsonb(wf." + fn + "($1, $2, $3, $4" + (ph ? ", " + ph : "") + ")) AS r";
    const r = await this.w1(sql, [c.taskId, worker, c.fenceToken, trust, ...params]);
    return r.rows[0].r;
  }

  /** Add-on B: a task's priority (above 0 = urgent at shared limits). */
  async taskPriority(taskId: string): Promise<number> {
    const r = await this.w1(`SELECT priority FROM wf.tasks WHERE id = $1`, [taskId]);
    return Number(r.rows[0]?.priority ?? 0);
  }

  /** Add-on D: the latest fingerprint a person locked under this name, or null. */
  async ruleLock(name: string): Promise<string | null> {
    const r = await this.o((x) => x.query(`SELECT wf.rule_lock($1) AS fp`, [name]));
    return r.rows[0]?.fp ?? null;
  }

  /** New gates always start in observe mode. */
  async registerGate(gate: string, method: VerificationMethod): Promise<void> {
    await this.o((x) => x.query(`SELECT wf.register_gate($1, $2)`, [gate, method]));
  }

  async grantArtifact(taskId: string, name: string, access: "read" | "write"): Promise<void> {
    await this.o((x) => x.query(`SELECT wf.artifact_grant($1, $2, $3)`, [taskId, name, access]));
  }

  async postMessage(m: { objectiveId: string; taskId: string | null; to: string; type: "answer" | "artifact_notice" | "handoff"; payload: Record<string, unknown>; correlationId?: string; inReplyTo?: number }): Promise<number> {
    const r = await this.o((x) =>
      x.query(`SELECT wf.orchestrator_message($1, $2, $3, $4, $5, $6, $7) AS id`, [m.objectiveId, m.taskId, m.to, m.type, JSON.stringify(m.payload), m.correlationId ?? null, m.inReplyTo ?? null]),
    );
    return Number(r.rows[0].id);
  }

  async messages(objectiveId: string, filter: { to?: string; type?: MessageType } = {}): Promise<Array<TaskMessage & { to: string; taskId: string | null; inReplyTo: number | null }>> {
    const r = await this.o((x) =>
      x.query(
        `SELECT id, task_id, sender, recipient, type, payload, correlation_id, in_reply_to FROM wf.messages
          WHERE objective_id = $1 AND ($2::text IS NULL OR recipient = $2) AND ($3::wf.message_type IS NULL OR type = $3) ORDER BY id`,
        [objectiveId, filter.to ?? null, filter.type ?? null],
      ),
    );
    return r.rows.map((m) => ({ id: Number(m.id), taskId: m.task_id, from: m.sender, to: m.recipient, type: m.type, payload: m.payload, correlationId: m.correlation_id, inReplyTo: m.in_reply_to === null ? null : Number(m.in_reply_to) }));
  }

  async cancelTask(taskId: string, reason: string): Promise<number> {
    const r = await this.o((x) => x.query(`SELECT wf.cancel_task($1, $2) AS n`, [taskId, reason]));
    return r.rows[0].n;
  }

  async cancelObjective(objectiveId: string, reason: string): Promise<number> {
    const r = await this.o((x) => x.query(`SELECT wf.cancel_objective($1, $2) AS n`, [objectiveId, reason]));
    return r.rows[0].n;
  }

  async reapExpired(limit = 100): Promise<Array<{ taskId: string; outcome: string }>> {
    const r = await this.o((x) => x.query(`SELECT * FROM wf.reap_expired($1)`, [limit]));
    return r.rows.map((x) => ({ taskId: x.task_id, outcome: x.outcome }));
  }

  async enforceObjectiveLimits(): Promise<Array<{ objectiveId: string; reason: string }>> {
    const r = await this.o((x) => x.query(`SELECT * FROM wf.enforce_objective_limits()`));
    return r.rows.map((x) => ({ objectiveId: x.objective_id, reason: x.reason }));
  }

  // ---- the monthly spending cap (ADR-0045) -----------------------------
  private as<T>(role: SpendRole, fn: (c: PoolClient) => Promise<T>) {
    return role === "worker" ? this.w(fn) : this.o(fn);
  }
  async spendReserve(c: SpendCall, as: SpendRole = "worker"): Promise<SpendReservation> {
    const r = await this.as(as, (x) => x.query(`SELECT * FROM wf.spend_reserve($1, $2, $3, $4, $5)`, [c.projectId, c.agent, c.model, c.worstUsd.toFixed(8), Math.ceil(c.ttlSeconds)]));
    const row = r.rows[0];
    return { allowed: row.allowed, id: row.reservation, usedUsd: Number(row.used_usd), capUsd: Number(row.cap_usd) };
  }
  async spendSettle(s: SpendSettlement, as: SpendRole = "worker"): Promise<void> {
    const u = s.usage;
    await this.as(as, (x) =>
      x.query(`SELECT wf.spend_settle($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`, [
        s.reservationId, s.projectId, s.objectiveId, s.taskId, s.fenceToken, s.agent, s.model, u.inputTokens, u.outputTokens, u.cacheReadTokens, u.cacheWriteTokens, s.costUsd.toFixed(8), s.correlationId,
      ]),
    );
  }
  async spendRelease(reservationId: string, as: SpendRole = "worker"): Promise<void> {
    await this.as(as, (x) => x.query(`SELECT wf.spend_release($1)`, [reservationId]));
  }
  /** A task the cap stopped waits for a person, keeping its checkpoint. */
  async blockSpendCap(c: Claim, worker: string, detail: string, providerAttempts = 0): Promise<void> {
    await this.w1(`SELECT wf.block_task_spend_cap($1, $2, $3, $4, $5)`, [c.taskId, worker, c.fenceToken, detail, providerAttempts]);
  }
  async spendReviewHold(taskId: string, detail: string): Promise<void> {
    await this.o((x) => x.query(`SELECT wf.spend_review_hold($1, $2)`, [taskId, detail]));
  }
  async spendHeldReviews(objectiveId: string): Promise<number> {
    const r = await this.o((x) => x.query(`SELECT wf.spend_held_reviews($1) AS n`, [objectiveId]));
    return r.rows[0].n;
  }

  /** Batch 4: spent by a task (all attempts) and by its client this month, and the spend_caps gate's mode. */
  async spendTotals(taskId: string, as: "worker" | "orchestrator" = "worker"): Promise<{ taskUsd: number; projectMonthUsd: number; mode: GateMode }> {
    const run = as === "worker" ? this.w.bind(this) : this.o.bind(this);
    const r = await run((x) => x.query(`SELECT * FROM wf.spend_totals($1)`, [taskId]));
    return { taskUsd: Number(r.rows[0].task_usd), projectMonthUsd: Number(r.rows[0].project_month_usd), mode: r.rows[0].caps_mode === "enforce" ? "enforce" : "observe" };
  }

  async objectiveBudget(objectiveId: string, as: "worker" | "orchestrator" = "orchestrator"): Promise<{ spentUsd: number; capUsd: number }> {
    const run = as === "worker" ? this.w.bind(this) : this.o.bind(this);
    const r = await run((x) => x.query(`SELECT * FROM wf.objective_budget($1)`, [objectiveId]));
    return { spentUsd: Number(r.rows[0].spent_usd), capUsd: Number(r.rows[0].cap_usd) };
  }

  async taskStatuses(objectiveId: string): Promise<Array<{ taskId: string; key: string; status: TaskStatus; completionKind: string | null; blockedReason: string | null }>> {
    const r = await this.o((x) =>
      x.query(`SELECT id, idempotency_key, status, completion_kind, blocked_reason FROM wf.tasks WHERE objective_id = $1 ORDER BY created_at, id`, [objectiveId]),
    );
    return r.rows.map((x) => ({ taskId: x.id, key: x.idempotency_key, status: x.status, completionKind: x.completion_kind, blockedReason: x.blocked_reason }));
  }

  /**
   * The objective, its tasks and its budget from ONE consistent snapshot.
   * Reading them in separate transactions could pair an old objective status
   * with newer task statuses (found when the suite ran over TCP: a FAILED task
   * under an ACTIVE objective that the database never held).
   */
  async objectiveSnapshot(objectiveId: string): Promise<{
    objective: { status: string };
    tasks: Array<{ taskId: string; key: string; status: TaskStatus; completionKind: string | null; blockedReason: string | null }>;
    budget: { spentUsd: number; capUsd: number };
  }> {
    const c = await this.pool.connect();
    let broken: Error | undefined;
    const onError = (err: Error) => {
      broken = err;
    };
    c.on("error", onError);
    try {
      await c.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      if (this.roles.orchestrator) await c.query(`SET LOCAL ROLE ${quoteIdent(this.roles.orchestrator)}`);
      const o = await c.query(`SELECT status FROM wf.objectives WHERE id = $1`, [objectiveId]);
      const t = await c.query(`SELECT id, idempotency_key, status, completion_kind, blocked_reason FROM wf.tasks WHERE objective_id = $1 ORDER BY created_at, id`, [objectiveId]);
      const b = await c.query(`SELECT * FROM wf.objective_budget($1)`, [objectiveId]);
      await c.query("COMMIT");
      return {
        objective: { status: o.rows[0].status },
        tasks: t.rows.map((x) => ({ taskId: x.id, key: x.idempotency_key, status: x.status, completionKind: x.completion_kind, blockedReason: x.blocked_reason })),
        budget: { spentUsd: Number(b.rows[0].spent_usd), capUsd: Number(b.rows[0].cap_usd) },
      };
    } catch (err) {
      if (!broken) await c.query("ROLLBACK").catch(() => {});
      throw translate(err);
    } finally {
      c.off("error", onError);
      c.release(broken);
    }
  }

  // ---- human ------------------------------------------------------------
  /** A person's decision. accept_with_caveats may name the version to accept (e.g. the proposed best attempt). */
  async resolveBlocked(taskId: string, decision: "retry" | "cancel" | "fail" | "accept_with_caveats", note: string, version?: number): Promise<TaskStatus> {
    const r = await this.tx(this.roles.human, (x) =>
      version === undefined
        ? x.query(`SELECT wf.resolve_blocked($1, $2, $3) AS s`, [taskId, decision, note])
        : x.query(`SELECT wf.resolve_blocked($1, $2, $3, $4) AS s`, [taskId, decision, note, version]),
    );
    return r.rows[0].s;
  }

  /** Only a person switches a gate between observe and enforce, with a note (e.g. the measured recall). */
  async setGateMode(gate: string, mode: GateMode, note: string): Promise<void> {
    await this.tx(this.roles.human, (x) => x.query(`SELECT wf.set_gate_mode($1, $2, $3)`, [gate, mode, note]));
  }

  async humanAnswer(questionId: number, answer: string): Promise<number> {
    const r = await this.tx(this.roles.human, (x) => x.query(`SELECT wf.human_answer($1, $2) AS id`, [questionId, answer]));
    return Number(r.rows[0].id);
  }
}

function quoteIdent(s: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`invalid role name ${s}`);
  return `"${s}"`;
}

function translate(err: unknown): unknown {
  const code = (err as { code?: string }).code;
  if (code === "WF070") return new StaleWriteError((err as Error).message, { cause: err });
  if (code === "WF091") {
    let current: number | null = null;
    try {
      current = JSON.parse((err as { detail?: string }).detail ?? "null")?.current_version ?? null;
    } catch {
      current = null;
    }
    return new ArtifactConflictError((err as Error).message, current, { cause: err });
  }
  if (code === "WF098") {
    let current: number | null = null;
    try {
      current = JSON.parse((err as { detail?: string }).detail ?? "null")?.current_version ?? null;
    } catch {
      current = null;
    }
    return new DocumentConflictError((err as Error).message, current, { cause: err });
  }
  if (code && /^WF\d{3}$/.test(code)) return new QueueRefusal(code, (err as Error).message, { cause: err });
  return err;
}
