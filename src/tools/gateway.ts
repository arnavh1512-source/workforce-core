import { ConfigError } from "../core/errors.ts";
import type { HoneytokenGuard, HoneytokenMatch } from "../core/honeytokens.ts";
import { SIGNOFFS_FOR_RISK } from "./types.ts";
import type { CompiledSchema } from "../agents/schema.ts";
import { validateAgainst } from "../agents/schema.ts";
import { fingerprint } from "../core/canonical.ts";
import { isStoppedError, readStopped } from "../core/stop.ts";
import { SUBMIT_RESULT, type ToolRegistry } from "./registry.ts";
import type { ActionContent, ExecutionIdentity, GatewayEvent, GatewayEventSink, OperationLedger, OutputTrust, TaskServices, ToolAdapter, ToolContext, ToolOutcome } from "./types.ts";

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

  openSession(
    identity: ExecutionIdentity,
    boundTools: readonly string[],
    outputSchema: CompiledSchema,
    opts: { ledger?: OperationLedger; taintedBy?: string | null; services?: TaskServices; honeytokens?: HoneytokenGuard } = {},
  ): ToolSession {
    const frozen = Object.freeze({ ...identity, grantedPermissions: new Set(identity.grantedPermissions) });
    const session = new ToolSession(this.registry, this.sink, frozen, new Set(boundTools), outputSchema, opts.ledger ?? null, opts.services, opts.honeytokens);
    // Restoring taint from a checkpoint (ADR-0014): taint can be set, never cleared.
    if (opts.taintedBy) session.restoreTaint(opts.taintedBy);
    return session;
  }
}

const STOPPED = "Agents are stopped, so this was not run.";

/** Add-on A: how long a call waits for a busy lane, and the lease margin past the tool's timeout. */
export const LANE_WAIT_MS = 5_000;
/** The lane's lease, renewed every third of it while the action runs. Shorter than LANE_WAIT_MS, so a crashed holder never blocks the next one past the wait. */
export const LANE_LEASE_MS = 3_000;
export function needsLane(tool: Pick<ToolAdapter, "sideEffects" | "singleOwnerLane">): boolean {
  return tool.sideEffects === "irreversible" || tool.sideEffects === "external_write" || tool.singleOwnerLane === true;
}

/** The batch 5.4 problem with a set of tools, or null. */
export function untrustedWithWrites(tools: ReadonlyArray<{ name: string; outputTrust: string; sideEffects: string }>): string | null {
  const readers = tools.filter((t) => t.outputTrust === "untrusted");
  if (!readers.length) return null;
  const writers = tools.filter((t) => t.sideEffects !== "none" && !readers.includes(t));
  return writers.length ? `reads untrusted text (${readers.map((t) => t.name).join(", ")}) and can also write or send (${writers.map((t) => t.name).join(", ")}): split it into a reading agent and a separate acting agent` : null;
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
  private readonly ledger: OperationLedger | null;
  private readonly services: TaskServices | undefined;
  private readonly honeytokens: HoneytokenGuard | null;
  /** Add-on E: set when a tool result carried a planted token; the run must stop. Never cleared. */
  honeytoken: HoneytokenMatch | null = null;

  constructor(
    registry: ToolRegistry,
    sink: GatewayEventSink,
    identity: ExecutionIdentity,
    bound: ReadonlySet<string>,
    outputSchema: CompiledSchema,
    ledger: OperationLedger | null = null,
    services?: TaskServices,
    honeytokens?: HoneytokenGuard,
  ) {
    this.honeytokens = honeytokens ?? null;
    this.services = services;
    this.registry = registry;
    this.sink = sink;
    this.identity = identity;
    this.bound = bound;
    this.outputSchema = outputSchema;
    this.ledger = ledger;
  }

  get tainted(): boolean {
    return this.taintedBy !== null;
  }

  /** What a checkpoint must carry so a resumed task keeps its taint. */
  get taint(): { tainted: boolean; by?: string } {
    return this.taintedBy ? { tainted: true, by: this.taintedBy } : { tainted: false };
  }

  restoreTaint(by: string): void {
    this.taintedBy ??= by;
  }

  /**
   * callId identifies the model's tool call. With a ledger, side-effecting
   * calls are recorded under a key derived from the task and callId, so a
   * resumed task that re-issues the same call (from its checkpoint) does not
   * repeat the effect.
   */
  async invoke(toolName: string, rawInput: unknown, options: { signal?: AbortSignal; callId?: string } = {}): Promise<ToolOutcome> {
    if (this.honeytoken) return this.refuse(toolName, "honeytoken", "This task was stopped: an earlier result came from a place agents must never reach.");
    const outcome = await this.invokeInner(toolName, rawInput, options);
    // Add-on E: every tool result (data, error text, refusal) is scanned before it can reach the model.
    if (this.honeytokens) {
      const m = this.honeytokens.scanValue(outcome);
      if (m) {
        this.honeytoken ??= m;
        await this.emit("honeytoken_tripped", toolName, { area: m.area, hint: m.hint, truncated: m.truncated, where: "tool_result" });
        return { status: "refused", refusal: { code: "honeytoken", message: "This result was withheld: it came from a place agents must never reach. The task is stopped and a person has been alerted." } };
      }
    }
    return outcome;
  }

  private async invokeInner(toolName: string, rawInput: unknown, options: { signal?: AbortSignal; callId?: string } = {}): Promise<ToolOutcome> {
    if (toolName === SUBMIT_RESULT) {
      return this.refuse(toolName, "use_submit", "Submit results through the submit_result step, not as an ordinary tool call.");
    }
    const tool = this.registry.get(toolName);
    if (!tool || !this.bound.has(toolName)) {
      return this.refuse(toolName, "unknown_tool", `There is no tool named "${toolName}" available to you.`);
    }
    // ADR-0051: no tool runs while stopped.
    if (await readStopped(this.services?.stopped)) return this.refuse(toolName, "stopped", STOPPED);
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
    const gated = tool.sideEffects === "irreversible" || tool.requiresApproval === true;
    if (gated && !this.services?.approvals) {
      // No approval path in this run. Fail closed rather than auto-approve.
      return this.refuse(toolName, "approval_required", `"${toolName}" needs human approval, which is not available, so it was not run.`);
    }
    const parsed = tool.inputSchema.safeParse(rawInput);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(input)"}: ${i.message}`).join("; ");
      return this.refuse(toolName, "invalid_input", `The input for "${toolName}" is invalid: ${issues}`);
    }
    // Add-on A: irreversible steps run one at a time per client. Without a lane, nothing runs (fail closed).
    if (needsLane(tool) && !this.services?.lane) {
      return this.refuse(toolName, "lane_unavailable", `"${toolName}" must run through the client's single-owner lane, which is not available, so it was not run.`);
    }
    if (options.signal?.aborted) return this.refuse(toolName, "cancelled", "The task was cancelled before this call ran.");

    const controller = new AbortController();
    const onAbort = () => controller.abort(options.signal?.reason);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    const useLedger = tool.sideEffects !== "none" && this.ledger !== null && options.callId !== undefined;
    const opKey = useLedger ? fingerprint({ task: this.identity.taskId, call: options.callId, tool: tool.name }) : undefined;
    let laneFence: string | null = null;
    let laneTimer: NodeJS.Timeout | undefined;
    let ctx: ToolContext = {
      identity: this.identity,
      signal: controller.signal,
      ...(opKey ? { idempotencyKey: opKey } : {}),
      ...(this.services ? { services: this.services } : {}),
    };
    try {
      const pre = await tool.checkPreconditions?.(parsed.data, ctx);
      if (pre) return this.refuse(toolName, pre.code, pre.message);
      // Approval gate (ADR-0023): the approval is for this exact action (tool
      // and arguments). Without an APPROVED, unused approval nothing runs.
      let approvalId: string | null = null;
      if (gated) {
        const approvals = this.services!.approvals!;
        const actionHash = fingerprint({ tool: tool.name, input: parsed.data });
        const ac: ActionContent = tool.actionContent
          ? await tool.actionContent(parsed.data, ctx)
          : (() => {
              const content = { tool: tool.name, input: parsed.data };
              return { content, view: content, summary: "" };
            })();
        if (!ac.summary) ac.summary = (await tool.describeAction?.(parsed.data, ctx)) ?? `${tool.name}: ${JSON.stringify(parsed.data)}`;
        const contentHash = fingerprint(ac.content);
        const found = await approvals.find(actionHash);
        if (found?.consumedAt) {
          // Already done under this approval: never again. Report what happened.
          await this.emit("approval_already_used", tool.name, { approvalId: found.id });
          return { status: "ok", data: found.result, trust: tool.outputTrust };
        }
        if (found && !found.voided && found.status === "APPROVED") {
          // ADR-0025: the approval is for the content the person saw. If what
          // would go out now differs, the approval is void and nothing is sent.
          if (found.decidedContentHash !== contentHash) {
            await approvals.void(found.id, "content changed after approval");
            await this.emit("approval_voided", tool.name, { approvalId: found.id });
            return this.refuse(toolName, "approval_void", `The content of this "${toolName}" action changed after it was approved (approval ${found.id}), so that approval is void and nothing was sent. A new approval is needed.`);
          }
          // Batch 5.3: re-check against the live source right before acting.
          const stale = await tool.recheck?.(parsed.data, ctx);
          if (stale) return this.refuse(toolName, stale.code, `${stale.message} Nothing was done; the approval is still unused.`);
          approvalId = found.id;
          ctx = { ...ctx, approval: { id: found.id } };
        } else if (found && !found.voided && found.status === "REJECTED" && found.contentHash === contentHash) {
          return this.refuse(toolName, "approval_rejected", `A person rejected this exact "${toolName}" action (approval ${found.id}). It was not run.`);
        } else {
          // Batch 5.5: how many people must approve is set here, by the system, from the tool's risk.
          const requiredSignoffs = Math.max(1, SIGNOFFS_FOR_RISK[tool.reviewRisk ?? "client_facing"]);
          const req = await approvals.request({ actionHash, contentHash, tool: tool.name, summary: ac.summary.slice(0, 4000), view: { ...ac.view, requiredSignoffs }, requiredSignoffs });
          await this.emit("approval_requested", tool.name, { approvalId: req.id, actionHash, contentHash });
          return {
            status: "awaiting_approval",
            approvalId: req.id,
            message: req.id ? `"${toolName}" needs a person's approval for this exact action; approval ${req.id} was requested and the task waits for it.` : `"${toolName}" needs approval, but the approval request cap was reached; the task was escalated.`,
          };
        }
      }
      if (useLedger && opKey) {
        const begun = await this.ledger!.begin(opKey, tool.name, fingerprint(parsed.data));
        if (begun.state === "done") {
          await this.emit("ledger_replayed", tool.name, { opKey });
          const trust = await this.applyTaint(tool, begun.result);
          return { status: "ok", data: begun.result, trust };
        }
        if (begun.state === "in_doubt") {
          if (tool.idempotency === "reconcilable" && tool.reconcile) {
            const r = await tool.reconcile(parsed.data, ctx);
            if (r.found) {
              await this.ledger!.finish(opKey, "SUCCEEDED", r.result, null);
              await this.emit("ledger_reconciled", tool.name, { opKey, found: true });
              const trust = await this.applyTaint(tool, r.result);
              return { status: "ok", data: r.result, trust };
            }
            await this.emit("ledger_reconciled", tool.name, { opKey, found: false });
          } else if (tool.idempotency !== "native") {
            // Cannot tell whether it happened and cannot safely repeat it: stop and escalate.
            await this.emit("ambiguous_outcome", tool.name, { opKey, reason: "in_doubt_without_reconciliation" });
            return {
              status: "ambiguous",
              message: `An earlier attempt of this "${toolName}" call may already have taken effect, and there is no way to check. It was not repeated.`,
              retryable: false,
            };
          }
          // native: safe to repeat with the same idempotency key.
        }
      }
      if (needsLane(tool)) {
        // Add-on A: after the ledger (a replay or an in-doubt result needs no lane), before the effect.
        const lane = this.services!.lane!;
        let got: { fence: string } | null;
        try {
          got = await lane.acquire(LANE_LEASE_MS, LANE_WAIT_MS);
        } catch (err) {
          // It did not run, so the ledger must not say it may have.
          if (useLedger && opKey) await this.ledger!.finish(opKey, "FAILED", null, "not run").catch(() => {});
          throw err;
        }
        if (!got) {
          if (useLedger && opKey) await this.ledger!.finish(opKey, "FAILED", null, "lane busy: not run").catch(() => {});
          await this.emit("tool_refused", tool.name, { code: "lane_busy" });
          return { status: "error", message: `Another irreversible action for this client is running; "${toolName}" did not run. Try again shortly.`, retryable: true };
        }
        laneFence = got.fence;
        // Keep the lease while the action runs; a crashed holder stops renewing and the lane frees within one lease.
        laneTimer = setInterval(() => void lane.renew(got.fence, LANE_LEASE_MS).catch(() => {}), Math.floor(LANE_LEASE_MS / 3));
        await this.emit("lane_acquired", tool.name, { fence: got.fence });
      }
      // A stop may have come while waiting for the lane (ADR-0051).
      if (await readStopped(this.services?.stopped)) {
        if (useLedger && opKey) await this.ledger!.finish(opKey, "FAILED", null, "stopped: not run").catch(() => {});
        return this.refuse(toolName, "stopped", STOPPED);
      }
      await this.emit("tool_started", tool.name);
      let data: unknown;
      try {
        data = await runWithTimeout(tool, parsed.data, ctx, controller, async () => {
          if (!tool.interruptible) await this.emit("uninterruptible_timeout", tool.name, { timeoutMs: tool.timeoutMs });
        });
      } catch (err) {
        if (useLedger && opKey) {
          const interrupted = err instanceof ToolTimeout || options.signal?.aborted === true;
          await this.ledger!.finish(opKey, interrupted ? "AMBIGUOUS" : "FAILED", null, (err as Error).message).catch(() => {});
        }
        throw err;
      }
      if (useLedger && opKey) await this.ledger!.finish(opKey, "SUCCEEDED", data ?? null, null);
      if (approvalId) {
        try {
          await this.services!.approvals!.consume(approvalId, data ?? null);
          await this.emit("approval_used", tool.name, { approvalId });
        } catch (err) {
          // Used by another run meanwhile: the action is done either way.
          if ((err as { sqlState?: string }).sqlState !== "WF099") throw err;
        }
      }
      const trust = await this.applyTaint(tool, data);
      await this.emit("tool_succeeded", tool.name);
      return { status: "ok", data, trust };
    } catch (err) {
      // Refused by the database, or the tool stopped between two steps (ADR-0051): nothing is in doubt.
      if (isStoppedError(err)) return this.refuse(toolName, "stopped", STOPPED);
      const timedOut = err instanceof ToolTimeout;
      const cancelled = !timedOut && options.signal?.aborted === true;
      if (cancelled && !tool.interruptible) {
        // The spec requires recording any operation that could not be interrupted.
        await this.emit("uninterruptible_cancel", tool.name, { sideEffects: tool.sideEffects });
      }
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
      clearInterval(laneTimer);
      if (laneFence !== null) await this.services!.lane!.release(laneFence).catch(() => {});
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

  /** Taint the session if this result is untrusted; returns the result's trust. */
  private async applyTaint(tool: ToolAdapter, data?: unknown): Promise<OutputTrust> {
    let trust: OutputTrust = tool.outputTrust;
    if (trust === "trusted" && tool.resultTrust && data !== undefined) {
      try {
        trust = tool.resultTrust(data);
      } catch {
        trust = "untrusted"; // cannot tell: fail closed
      }
    }
    if (trust === "untrusted" && !this.taintedBy) {
      this.taintedBy = tool.name;
      await this.emit("taint_applied", tool.name);
    }
    return trust;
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
  ctx: ToolContext,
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

/** In-memory ledger for unit tests; same semantics as the database ledger. */
export class MemoryLedger implements OperationLedger {
  readonly ops = new Map<string, { tool: string; argsHash: string; status: "STARTED" | "SUCCEEDED" | "FAILED" | "AMBIGUOUS"; result: unknown }>();
  async begin(opKey: string, tool: string, argsHash: string) {
    const op = this.ops.get(opKey);
    if (!op) {
      this.ops.set(opKey, { tool, argsHash, status: "STARTED", result: null });
      return { state: "new" as const, result: null };
    }
    if (op.argsHash !== argsHash) throw new Error(`operation ${opKey} replayed with different arguments`);
    if (op.status === "SUCCEEDED") return { state: "done" as const, result: op.result };
    const state = op.status === "FAILED" ? ("retry" as const) : ("in_doubt" as const);
    op.status = op.status === "FAILED" ? "STARTED" : "AMBIGUOUS";
    return { state, result: null };
  }
  async finish(opKey: string, status: "SUCCEEDED" | "FAILED" | "AMBIGUOUS", result: unknown) {
    const op = this.ops.get(opKey);
    if (!op) throw new Error(`unknown operation ${opKey}`);
    if (op.status === "SUCCEEDED") throw new Error(`operation ${opKey} already succeeded`);
    op.status = status;
    op.result = result;
  }
}
