import type { z } from "zod";

/**
 * Who is acting. Built by the host from the claimed task, never from model
 * output (ADR-0013, ADR-0016). Frozen once created.
 */
export type ExecutionIdentity = Readonly<{
  agentId: string;
  projectId: string;
  objectiveId: string;
  taskId: string;
  grantedPermissions: ReadonlySet<string>;
  /** Quarantined identities never get side-effecting tools (ADR-0007). */
  quarantined: boolean;
}>;

/** How a tool affects the world. Drives quarantine, taint and approval rules. */
export type SideEffects =
  | "none" //            pure read or compute
  | "internal_write" //   writes to state this system owns
  | "external_write" //   changes something outside this system
  | "irreversible"; //    cannot be undone; always needs human approval

/** How safe a retry is after an ambiguous outcome (ADR-0015). */
export type Idempotency = "not_applicable" | "native" | "reconcilable" | "none";

/** Whether the tool's output may carry instructions from outside (ADR-0007). */
export type OutputTrust = "trusted" | "untrusted";

/** Coarse purpose; tools are grouped by intent, not by narrow operation. */
export type ToolIntent = "read" | "search" | "compute" | "write" | "communicate" | "execute";

export type ToolContext = {
  readonly identity: ExecutionIdentity;
  readonly signal: AbortSignal;
  /**
   * Stable key for this logical operation, the same on every retry and resume
   * (ADR-0018). Natively idempotent adapters pass it to the external system.
   */
  readonly idempotencyKey?: string;
  /**
   * Host services bound to the claimed task (fenced shared-artifact and
   * message calls). Built by the worker engine, never by the model.
   */
  readonly services?: TaskServices;
  /** Set only for an approval-gated call that a person approved: the approval it runs under (single use). */
  readonly approval?: { readonly id: string };
};

/** Host capabilities a tool may use on behalf of the task that holds the lease. */
/** Batch 5.1: what an agent can report. Reading failures are "unreadable", never "nothing found". */
export const PROBLEM_KINDS = ["tool_broken", "data_missing", "unreadable", "instruction_unclear", "check_wrong", "source_unreachable"] as const;
export type ProblemKind = (typeof PROBLEM_KINDS)[number];

/** Batch 5.5: how many people must approve an action, set by the system from the tool's risk (never by an agent). */
export type ReviewRisk = "internal" | "client_facing" | "bulk_or_money";
export const SIGNOFFS_FOR_RISK: Record<ReviewRisk, number> = { internal: 0, client_facing: 1, bulk_or_money: 2 };

export type TaskServices = {
  /** "Stop everything" (ADR-0051): true while this client's agents may not act. An error counts as true. */
  stopped?: () => Promise<boolean>;
  artifacts?: {
    create(name: string, content: unknown): Promise<{ version: number }>;
    /** expectedVersion: the version the caller read. Rejects with a conflict if it moved. */
    write(name: string, expectedVersion: number, content: unknown): Promise<{ version: number }>;
    read(name: string, version?: number): Promise<{ name: string; version: number; headVersion: number; content: unknown; trust: OutputTrust }>;
  };
  messages?: {
    send(m: { to: string; type: "question" | "answer" | "handoff" | "artifact_notice"; payload: Record<string, unknown>; inReplyTo?: number }): Promise<{ id: number }>;
  };
  /** Versioned documents of the task's own project (the project is never a parameter). */
  documents?: {
    put(kind: string, key: string, expectedVersion: number, content: unknown): Promise<{ version: number }>;
    get(kind: string, key: string, version?: number): Promise<ProjectDocument | null>;
    list(kind: string, keyPrefix?: string): Promise<Array<{ key: string; version: number; createdAt: string }>>;
  };
  /** Outside-call costs, and the spend of the task's own objective. */
  costs?: {
    record(tool: string, costUsd: number, detail?: Record<string, unknown>): Promise<void>;
    objectiveSpend(): Promise<ObjectiveSpend>;
  };
  /** Verdicts on the task's own objective. */
  verdicts?: { objective(): Promise<ObjectiveVerdict[]> };
  /** Batch 6: the improvement artifact versions each task of this objective ran with. */
  runVersions?(): Promise<Record<string, Record<string, number>>>;
  /** Add-on C: the objective's shared board (raw evidence only). */
  board?: {
    post(artifact: string, version: number, quote: string): Promise<{ id: number }>;
    read(): Promise<Array<{ id: number; artifact: string; version: number; quote: string; trust: string }>>;
  };
  /**
   * ADR-0034: a domain's own database functions. Only functions named
   * wf.d_<name> can be called; the engine passes the task, worker, fence and
   * the write trust first, so the function derives the client from the task
   * and the caller can never name another client. Results come back as JSON.
   * opts.untrusted marks the written data untrusted even in a clean task.
   */
  domain?: { call<T = unknown>(fn: string, args: readonly unknown[], opts?: { untrusted?: boolean }): Promise<T> };
  /** Batch 5.1: report a problem to a person (Needs-me page). */
  problems?: { report(kind: ProblemKind, detail: string): Promise<{ id: number }> };
  /**
   * Add-on A (ADR-0028): the client's single-owner lane for irreversible
   * actions. At most one holder per client at a time; a holder that goes
   * silent past its lease is replaced. acquire waits up to waitMs and returns
   * null if the lane stayed busy.
   */
  lane?: {
    acquire(ttlMs: number, waitMs: number): Promise<{ fence: string } | null>;
    /** Extend the lease while the action runs; false if the lane was lost. */
    renew(fence: string, ttlMs: number): Promise<boolean>;
    release(fence: string): Promise<void>;
  };
  /** Approvals for actions of this task's objective (ADR-0023). */
  approvals?: {
    find(actionHash: string): Promise<FoundApproval | null>;
    /** Request approval of this action with this exact content (content hash and the view a person is shown). */
    request(r: { actionHash: string; contentHash: string; tool: string; summary: string; view: Record<string, unknown>; requiredSignoffs?: number }): Promise<{ id: string | null }>;
    consume(approvalId: string, result: unknown): Promise<void>;
    /** Void an approval whose content changed (ADR-0025). */
    void(approvalId: string, reason: string): Promise<void>;
  };
};

export type FoundApproval = {
  id: string;
  status: "PENDING" | "APPROVED" | "REJECTED";
  consumedAt: string | null;
  result: unknown;
  /** Hash of the content the approval was requested for, and of the content the person approved. */
  contentHash: string | null;
  decidedContentHash: string | null;
  voided: boolean;
};

/**
 * The exact content of an approval-gated action. `content` is everything
 * that will actually go out (full recipients, exact bodies, pinned
 * versions): its hash binds the approval. `view` and `summary` are what a
 * person is shown (recipients masked).
 */
export type ActionContent = { content: unknown; view: Record<string, unknown>; summary: string };

export type ProjectDocument = { kind: string; key: string; version: number; content: unknown; checksum: string; trust: OutputTrust; objectiveId: string; sourceTask: string; createdAt: string };
export type ObjectiveSpend = { objectiveId: string; usage: Array<{ id: number; agent: string; model: string; costUsd: string }>; toolCosts: Array<{ id: number; tool: string; costUsd: string }> };
export type ObjectiveVerdict = { id: number; taskId: string; outputVersion: number; gate: string | null; enforced: boolean; decision: string | null; failedCriteria: string[]; reasons: string[]; createdAt: string };

/** Result of checking whether an in-doubt operation already took effect. */
export type Reconciliation = { found: true; result: unknown } | { found: false };

export type Refusal = { code: string; message: string };

export interface ToolAdapter<I = unknown, O = unknown> {
  readonly name: string;
  readonly description: string;
  readonly intent: ToolIntent;
  /** Strict Zod object; unknown keys are rejected. */
  readonly inputSchema: z.ZodType<I>;
  readonly requiredPermissions: readonly string[];
  readonly sideEffects: SideEffects;
  readonly idempotency: Idempotency;
  readonly outputTrust: OutputTrust;
  /** False if the operation cannot be stopped once started; such calls are logged. */
  readonly interruptible: boolean;
  readonly timeoutMs: number;
  /** Needs a recorded human approval before it runs. Forced on for irreversible tools. */
  readonly requiresApproval?: boolean;
  /** For approval-gated tools: the exact action, in words a person can check before approving. */
  describeAction?(input: I, ctx: ToolContext): Promise<string> | string;
  /**
   * For approval-gated tools: the exact content that would go out, computed
   * again at send time. If it differs from what was approved, the approval is
   * void and nothing is sent (ADR-0025).
   */
  actionContent?(input: I, ctx: ToolContext): Promise<ActionContent>;
  /** Optional extra checks; return a plain-language refusal to stop the call. */
  /**
   * Batch 5.3: re-check the item against the live source right before acting
   * (after the approval check, before execute). A refusal means nothing is
   * done. Required for approval-gated tools that write outside.
   */
  recheck?(input: I, ctx: ToolContext): Promise<Refusal | null> | Refusal | null;
  /**
   * Add-on A: run through the client's single-owner lane (one at a time per
   * client). Always on for irreversible and external_write tools; set it for
   * internal steps that must not run twice at once (mark sent, status to booked).
   */
  readonly singleOwnerLane?: boolean;
  /** Batch 5.5: the action's risk, which sets how many people must approve it. Default client_facing. */
  reviewRisk?: ReviewRisk;
  checkPreconditions?(input: I, ctx: ToolContext): Promise<Refusal | null> | Refusal | null;
  execute(input: I, ctx: ToolContext): Promise<O>;
  /**
   * Trust of one particular result, for tools whose results vary (for example
   * a shared artifact written from untrusted content). Can only lower trust:
   * a tool declared untrusted stays untrusted.
   */
  resultTrust?(output: O): OutputTrust;
  /** For idempotency "reconcilable": look up whether the operation already happened. */
  reconcile?(input: I, ctx: ToolContext): Promise<Reconciliation>;
}

/**
 * Durable record of side-effecting operations (ADR-0018). The queue-backed
 * implementation is fenced; an in-memory one exists for unit tests.
 */
export interface OperationLedger {
  begin(opKey: string, tool: string, argsHash: string): Promise<{ state: "new" | "done" | "retry" | "in_doubt"; result: unknown }>;
  finish(opKey: string, status: "SUCCEEDED" | "FAILED" | "AMBIGUOUS", result: unknown, error: string | null): Promise<void>;
}

export type ToolOutcome =
  | { status: "ok"; data: unknown; trust: OutputTrust }
  | { status: "refused"; refusal: Refusal }
  | { status: "error"; message: string; retryable: boolean }
  /**
   * A side-effecting call was interrupted (timeout or cancellation) after it
   * started. It may or may not have taken effect, so it is never retryable:
   * the outcome must be reconciled first, or the task escalated (ADR-0018).
   */
  | { status: "ambiguous"; message: string; retryable: false }
  /**
   * An approval-gated call has no approval yet (or it is still pending): the
   * request is recorded, the task is blocked waiting for it, and the run stops.
   * approvalId is null when the approval cap was reached (the task is escalated).
   */
  | { status: "awaiting_approval"; message: string; approvalId: string | null };

export type GatewayEvent = {
  type:
    | "tool_refused"
    | "tool_started"
    | "tool_succeeded"
    | "tool_failed"
    | "taint_applied"
    | "uninterruptible_timeout"
    | "ambiguous_outcome"
    | "uninterruptible_cancel"
    | "ledger_replayed"
    | "ledger_reconciled"
    | "approval_requested"
    | "approval_used"
    | "approval_already_used"
    | "approval_voided"
    | "lane_acquired"
    | "honeytoken_tripped";
  at: string;
  agentId: string;
  projectId: string;
  objectiveId: string;
  taskId: string;
  tool: string;
  detail?: Record<string, unknown>;
};

export interface GatewayEventSink {
  record(event: GatewayEvent): void | Promise<void>;
}
