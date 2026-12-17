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
};

/** Host capabilities a tool may use on behalf of the task that holds the lease. */
export type TaskServices = {
  artifacts?: {
    create(name: string, content: unknown): Promise<{ version: number }>;
    /** expectedVersion: the version the caller read. Rejects with a conflict if it moved. */
    write(name: string, expectedVersion: number, content: unknown): Promise<{ version: number }>;
    read(name: string, version?: number): Promise<{ name: string; version: number; headVersion: number; content: unknown; trust: OutputTrust }>;
  };
  messages?: {
    send(m: { to: string; type: "question" | "answer" | "handoff" | "artifact_notice"; payload: Record<string, unknown>; inReplyTo?: number }): Promise<{ id: number }>;
  };
};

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
  /** Optional extra checks; return a plain-language refusal to stop the call. */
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
  | { status: "ambiguous"; message: string; retryable: false };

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
    | "ledger_reconciled";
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
