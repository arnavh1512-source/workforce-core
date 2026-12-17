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
};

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
    | "ambiguous_outcome";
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
