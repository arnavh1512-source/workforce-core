import type { Pool, PoolClient } from "pg";
import { WorkforceError } from "../core/errors.ts";
import type { ValidatedPlan } from "../orchestrator/plan.ts";
import type { Criterion } from "../verification/checks.ts";

/** A write was refused because the caller no longer holds the task (WF070). */
export class StaleWriteError extends WorkforceError {
  constructor(message: string, options?: { cause?: unknown }) {
    super("stale_write", message, options);
    this.name = "StaleWriteError";
  }
}

/** Any refusal from a database guard, with its WF code. */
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
  inputs: Array<{ fromTask: string; description: string; trust: "trusted" | "untrusted"; content: unknown }>;
  lastVerdict: { outputVersion: number; passed: boolean; reasons: string[] } | null;
  checkpoint: { seq: number; state: unknown; taint: { tainted: boolean; by?: string }; fromFence: string } | null;
};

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
  }): Promise<string> {
    const r = await this.o((x) =>
      x.query(
        `INSERT INTO wf.objectives (project_id, statement, hard_constraints, max_cost_usd, max_tasks, max_agents, max_agent_spawns, max_approval_requests, deadline)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [o.projectId, o.statement, JSON.stringify(o.hardConstraints), o.maxCostUsd, o.maxTasks ?? 50, o.maxConcurrentAgents ?? 5, o.maxAgentSpawns ?? 100, o.maxApprovalRequests ?? 5, o.deadline ?? null],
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
    return this.o(async (x) => {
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
      }
      for (const t of plan.tasks) {
        for (const d of t.dependsOn) await x.query(`INSERT INTO wf.task_dependencies (task_id, depends_on) VALUES ($1, $2)`, [ids.get(t.key), ids.get(d)]);
      }
      await x.query(`SELECT wf.promote_roots($1)`, [objectiveId]);
      return ids;
    });
  }

  async tasksInReview(objectiveId?: string): Promise<Array<{ taskId: string; objectiveId: string; method: VerificationMethod }>> {
    const r = await this.o((x) =>
      x.query(`SELECT id, objective_id, verification_method FROM wf.tasks WHERE status = 'REVIEW' AND ($1::uuid IS NULL OR objective_id = $1) ORDER BY updated_at, id`, [objectiveId ?? null]),
    );
    return r.rows.map((x) => ({ taskId: x.id, objectiveId: x.objective_id, method: x.verification_method }));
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
  async resolveBlocked(taskId: string, decision: "retry" | "cancel" | "fail" | "accept_with_caveats", note: string): Promise<TaskStatus> {
    const r = await this.tx(this.roles.human, (x) => x.query(`SELECT wf.resolve_blocked($1, $2, $3) AS s`, [taskId, decision, note]));
    return r.rows[0].s;
  }
}

function quoteIdent(s: string): string {
  if (!/^[a-z_][a-z0-9_]*$/.test(s)) throw new Error(`invalid role name ${s}`);
  return `"${s}"`;
}

function translate(err: unknown): unknown {
  const code = (err as { code?: string }).code;
  if (code === "WF070") return new StaleWriteError((err as Error).message, { cause: err });
  if (code && /^WF\d{3}$/.test(code)) return new QueueRefusal(code, (err as Error).message, { cause: err });
  return err;
}
