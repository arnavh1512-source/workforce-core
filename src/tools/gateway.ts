import type { CompiledSchema } from "../agents/schema.ts";
import { validateAgainst } from "../agents/schema.ts";
import { SUBMIT_RESULT, type ToolRegistry } from "./registry.ts";
import type { ExecutionIdentity, GatewayEvent, GatewayEventSink, ToolAdapter, ToolOutcome } from "./types.ts";

/**
 * Every tool call passes through here. Permissions, quarantine, taint,
 * approval and input validation are enforced outside the model; the model
 * only ever supplies a tool name and an input object.
 */
export class ToolGateway {
  private readonly registry: ToolRegistry;
  private readonly sink: GatewayEventSink;
  constructor(registry: ToolRegistry, sink: GatewayEventSink) {
    this.registry = registry;
    this.sink = sink;
  }

  openSession(identity: ExecutionIdentity, boundTools: readonly string[], outputSchema: CompiledSchema): ToolSession {
    const frozen = Object.freeze({ ...identity, grantedPermissions: new Set(identity.grantedPermissions) });
    return new ToolSession(this.registry, this.sink, frozen, new Set(boundTools), outputSchema);
  }
}

export type SubmitOutcome =
  | { status: "accepted"; value: unknown; trust: "trusted" | "untrusted" }
  | { status: "rejected"; issues: string[] };

export class ToolSession {
  /** Set once the session has read untrusted output; never cleared. */
  private taintedBy: string | null = null;
  private readonly registry: ToolRegistry;
  private readonly sink: GatewayEventSink;
  readonly identity: ExecutionIdentity;
  private readonly bound: ReadonlySet<string>;
  private readonly outputSchema: CompiledSchema;

  constructor(
    registry: ToolRegistry,
    sink: GatewayEventSink,
    identity: ExecutionIdentity,
    bound: ReadonlySet<string>,
    outputSchema: CompiledSchema,
  ) {
    this.registry = registry;
    this.sink = sink;
    this.identity = identity;
    this.bound = bound;
    this.outputSchema = outputSchema;
  }

  get tainted(): boolean {
    return this.taintedBy !== null;
  }

  async invoke(toolName: string, rawInput: unknown, options: { signal?: AbortSignal } = {}): Promise<ToolOutcome> {
    if (toolName === SUBMIT_RESULT) {
      return this.refuse(toolName, "use_submit", "Submit results through the submit_result step, not as an ordinary tool call.");
    }
    const tool = this.registry.get(toolName);
    if (!tool || !this.bound.has(toolName)) {
      return this.refuse(toolName, "unknown_tool", `There is no tool named "${toolName}" available to you.`);
    }
    const missing = tool.requiredPermissions.filter((p) => !this.identity.grantedPermissions.has(p));
    if (missing.length) {
      return this.refuse(toolName, "permission_denied", `You do not have permission to use "${toolName}" (missing: ${missing.join(", ")}).`);
    }
    if (tool.sideEffects !== "none" && this.identity.quarantined) {
      return this.refuse(toolName, "quarantined", `"${toolName}" changes state, and this agent is quarantined, so it cannot change state.`);
    }
    if (tool.sideEffects !== "none" && this.taintedBy) {
      return this.refuse(
        toolName,
        "tainted",
        `"${toolName}" changes state. This task has read untrusted content (from "${this.taintedBy}"), so state-changing tools are disabled for the rest of it.`,
      );
    }
    if (tool.sideEffects === "irreversible" || tool.requiresApproval) {
      // No approval path exists yet. Fail closed rather than auto-approve.
      return this.refuse(toolName, "approval_required", `"${toolName}" needs human approval, which is not available, so it was not run.`);
    }
    const parsed = tool.inputSchema.safeParse(rawInput);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(input)"}: ${i.message}`).join("; ");
      return this.refuse(toolName, "invalid_input", `The input for "${toolName}" is invalid: ${issues}`);
    }
    if (options.signal?.aborted) return this.refuse(toolName, "cancelled", "The task was cancelled before this call ran.");

    const controller = new AbortController();
    const onAbort = () => controller.abort(options.signal?.reason);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const ctx = { identity: this.identity, signal: controller.signal };
    try {
      const pre = await tool.checkPreconditions?.(parsed.data, ctx);
      if (pre) return this.refuse(toolName, pre.code, pre.message);
      await this.emit("tool_started", tool.name);
      const data = await runWithTimeout(tool, parsed.data, ctx, controller, async () => {
        if (!tool.interruptible) await this.emit("uninterruptible_timeout", tool.name, { timeoutMs: tool.timeoutMs });
      });
      await this.applyTaint(tool);
      await this.emit("tool_succeeded", tool.name);
      return { status: "ok", data, trust: tool.outputTrust };
    } catch (err) {
      const timedOut = err instanceof ToolTimeout;
      const cancelled = !timedOut && options.signal?.aborted === true;
      // Error text from an untrusted source can carry injected content too.
      await this.applyTaint(tool);
      await this.emit("tool_failed", tool.name, { message: (err as Error).message, timedOut, cancelled });
      if ((timedOut || cancelled) && tool.sideEffects !== "none") {
        // R2: the effect may still land. Retrying could duplicate it, so this is
        // never retryable, whatever the tool's idempotency class: no stable
        // idempotency key is passed until the ledger exists (M2).
        await this.emit("ambiguous_outcome", tool.name, { timedOut, cancelled, idempotency: tool.idempotency });
        return {
          status: "ambiguous",
          message: `"${toolName}" was ${timedOut ? "timed out" : "cancelled"} after it started, so it may or may not have taken effect. Do not retry it; its outcome has to be checked first.`,
          retryable: false,
        };
      }
      if (cancelled) return this.refuse(toolName, "cancelled", "The task was cancelled while this call was running.");
      // Only side-effect-free calls reach here on timeout, so retrying them is safe.
      return { status: "error", message: timedOut ? `"${toolName}" timed out` : `"${toolName}" failed: ${(err as Error).message}`, retryable: timedOut };
    } finally {
      options.signal?.removeEventListener("abort", onAbort);
    }
  }

  /**
   * submit_result is available even after taint (ADR-0007). Its payload is
   * marked untrusted when the session is tainted, so downstream consumers
   * treat it as data, never as instructions.
   */
  submit(rawResult: unknown): SubmitOutcome {
    const v = validateAgainst(this.outputSchema, rawResult);
    if (!v.ok) return { status: "rejected", issues: v.issues };
    return { status: "accepted", value: v.value, trust: this.taintedBy ? "untrusted" : "trusted" };
  }

  private async applyTaint(tool: ToolAdapter): Promise<void> {
    if (tool.outputTrust === "untrusted" && !this.taintedBy) {
      this.taintedBy = tool.name;
      await this.emit("taint_applied", tool.name);
    }
  }

  private async refuse(tool: string, code: string, message: string): Promise<ToolOutcome> {
    await this.emit("tool_refused", tool, { code });
    return { status: "refused", refusal: { code, message } };
  }

  private async emit(type: GatewayEvent["type"], tool: string, detail?: Record<string, unknown>): Promise<void> {
    const { agentId, projectId, objectiveId, taskId } = this.identity;
    await this.sink.record({ type, at: new Date().toISOString(), agentId, projectId, objectiveId, taskId, tool, ...(detail ? { detail } : {}) });
  }
}

class ToolTimeout extends Error {}

async function runWithTimeout(
  tool: ToolAdapter,
  input: unknown,
  ctx: { identity: ExecutionIdentity; signal: AbortSignal },
  controller: AbortController,
  onTimeout: () => Promise<void>,
): Promise<unknown> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort(new ToolTimeout("timeout"));
      void onTimeout().finally(() => reject(new ToolTimeout(`timed out after ${tool.timeoutMs}ms`)));
    }, tool.timeoutMs);
  });
  const cancelled = new Promise<never>((_, reject) => {
    if (ctx.signal.aborted) reject(new Error("cancelled"));
    ctx.signal.addEventListener("abort", () => {
      if (!(ctx.signal.reason instanceof ToolTimeout)) reject(new Error("cancelled"));
    }, { once: true });
  });
  try {
    return await Promise.race([tool.execute(input, ctx), timeout, cancelled]);
  } finally {
    clearTimeout(timer);
  }
}

export class MemoryEventSink implements GatewayEventSink {
  readonly events: GatewayEvent[] = [];
  record(event: GatewayEvent): void {
    this.events.push(event);
  }
}
