import { z } from "zod";
import type { Reconciliation, ToolAdapter, ToolContext } from "./types.ts";

/**
 * Shared-artifact and messaging tools (M4). They act through the host
 * services bound to the claimed task (ToolContext.services), so every call is
 * fenced by the database and stamped with the task that holds the lease; the
 * model never supplies an identity.
 */

const NAME = z.string().regex(/^[a-z0-9][a-z0-9._/-]{0,127}$/);

function services(ctx: ToolContext) {
  const s = ctx.services;
  if (!s?.artifacts || !s.messages) throw new Error("workspace tools need task services; this run has none");
  return { artifacts: s.artifacts, messages: s.messages };
}

/** The error a conflicting write returns, so the model can re-read and redo its change. */
export class ArtifactWriteConflict extends Error {
  readonly currentVersion: number | null;
  constructor(message: string, currentVersion: number | null) {
    super(message);
    this.name = "ArtifactWriteConflict";
    this.currentVersion = currentVersion;
  }
}

const readInput = z.strictObject({ name: NAME, version: z.number().int().min(1).optional() });
export const artifactRead: ToolAdapter<z.infer<typeof readInput>, { name: string; version: number; headVersion: number; content: unknown; trust: "trusted" | "untrusted" }> = {
  name: "artifact_read",
  description: "Read a shared artifact: the current version, or a specific version. Returns its content, version and the current head version.",
  intent: "read",
  inputSchema: readInput,
  requiredPermissions: ["artifacts:read"],
  sideEffects: "none",
  idempotency: "not_applicable",
  // Trusted by default; a version written from untrusted content taints the reader.
  outputTrust: "trusted",
  resultTrust: (out) => out.trust,
  interruptible: true,
  timeoutMs: 10_000,
  async execute(input, ctx) {
    return services(ctx).artifacts.read(input.name, input.version);
  },
};

const writeInput = z.strictObject({
  name: NAME,
  /** The version you read and are changing; 0 to create the artifact. */
  expectedVersion: z.number().int().min(0),
  content: z.union([z.string().max(100_000), z.record(z.string(), z.unknown())]),
});
export const artifactWrite: ToolAdapter<z.infer<typeof writeInput>, { name: string; version: number }> = {
  name: "artifact_write",
  description:
    "Write a shared artifact. Give expectedVersion = the version you read (0 to create it). If someone else wrote it since, nothing is written and the call fails with the current version: read it again and redo your change.",
  intent: "write",
  inputSchema: writeInput,
  requiredPermissions: ["artifacts:write"],
  sideEffects: "internal_write",
  // A timed-out write can be checked: did a version with this content land
  // right after the one we expected?
  idempotency: "reconcilable",
  outputTrust: "trusted",
  interruptible: false, // one database transaction: it commits or it does not
  timeoutMs: 10_000,
  async execute(input, ctx) {
    const { artifacts } = services(ctx);
    if (input.expectedVersion === 0) {
      const r = await artifacts.create(input.name, input.content);
      return { name: input.name, version: r.version };
    }
    const r = await artifacts.write(input.name, input.expectedVersion, input.content);
    return { name: input.name, version: r.version };
  },
  async reconcile(input, ctx): Promise<Reconciliation> {
    const { artifacts } = services(ctx);
    try {
      const next = await artifacts.read(input.name, input.expectedVersion + 1);
      if (JSON.stringify(next.content) === JSON.stringify(input.content)) return { found: true, result: { name: input.name, version: next.version } };
    } catch {
      // no such version: the write did not land
    }
    return { found: false };
  },
};

const sendInput = z.strictObject({
  to: z.string().regex(/^(task:[0-9a-f-]{36}|orchestrator|human)$/),
  type: z.enum(["question", "answer", "handoff", "artifact_notice"]),
  payload: z.record(z.string(), z.unknown()),
  inReplyTo: z.number().int().min(1).optional(),
});
export const sendMessage: ToolAdapter<z.infer<typeof sendInput>, { id: number }> = {
  name: "send_message",
  description:
    "Send a typed message: question {question, options?}, answer {answer} (with inReplyTo), handoff {summary, artifacts?}, or artifact_notice {artifact, version}. Free-form chatter is refused.",
  intent: "communicate",
  inputSchema: sendInput,
  requiredPermissions: ["messages:send"],
  sideEffects: "internal_write",
  // Not deduplicated by the database: an interrupted send is ambiguous and is escalated, never repeated blindly.
  idempotency: "none",
  outputTrust: "trusted",
  interruptible: false,
  timeoutMs: 10_000,
  async execute(input, ctx) {
    return services(ctx).messages.send({ to: input.to, type: input.type, payload: input.payload, ...(input.inReplyTo ? { inReplyTo: input.inReplyTo } : {}) });
  },
};

export const WORKSPACE_TOOLS = [artifactRead, artifactWrite, sendMessage] as const;
