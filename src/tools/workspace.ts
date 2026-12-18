import { PROBLEM_KINDS } from "./types.ts";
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

const problemInput = z.strictObject({
  kind: z.enum(PROBLEM_KINDS),
  detail: z.string().min(1).max(2000),
});
/**
 * Batch 5.1: report a problem a person must see (Needs-me page): a broken
 * tool, missing data, data that could not be read ("unreadable", never
 * "nothing found"), an unclear instruction, a check that looks wrong, or an
 * unreachable source. When a check is wrong or a source is unreachable, stop
 * and report; never work around it. It changes nothing the agent acts on, so
 * it stays available after untrusted reads; the text is shown as untrusted.
 */
export const reportProblem: ToolAdapter<z.infer<typeof problemInput>, { id: number; reported: true }> = {
  name: "report_problem",
  description:
    "Report a problem to a person: tool_broken, data_missing, unreadable (the data could not be read: never report that as nothing found), instruction_unclear, check_wrong or source_unreachable. If a check looks wrong or a source cannot be reached, report it and stop (submit infeasible); never work around it.",
  intent: "communicate",
  inputSchema: problemInput,
  requiredPermissions: [],
  sideEffects: "none",
  idempotency: "not_applicable",
  outputTrust: "trusted",
  interruptible: true,
  timeoutMs: 10_000,
  async execute(input, ctx) {
    if (!ctx.services?.problems) throw new Error("problem reports are not available in this session");
    const r = await ctx.services.problems.report(input.kind, input.detail);
    return { id: r.id, reported: true };
  },
};

export const WORKSPACE_TOOLS = [artifactRead, artifactWrite, sendMessage, reportProblem] as const;

const evidenceInput = z.strictObject({
  artifact: NAME,
  version: z.number().int().min(1),
  quote: z.string().min(8).max(1000),
});
/**
 * Add-on C: the shared board takes raw evidence only: an artifact version and
 * a verbatim quote from it. The database checks the quote is really there; a
 * post has no field for a summary or a verdict. Posting writes, so it is
 * refused after untrusted reads, like any write.
 */
export const postEvidence: ToolAdapter<z.infer<typeof evidenceInput>, { id: number }> = {
  name: "post_evidence",
  description: "Post raw evidence to the shared board: the artifact name, its version, and a verbatim quote (8 to 1000 characters) copied exactly from that version. Never a summary, an opinion or a verdict: the board refuses anything that is not a quote from the artifact.",
  intent: "communicate",
  inputSchema: evidenceInput,
  requiredPermissions: ["board:post"],
  sideEffects: "internal_write",
  idempotency: "none",
  outputTrust: "trusted",
  interruptible: false,
  timeoutMs: 10_000,
  async execute(input, ctx) {
    if (!ctx.services?.board) throw new Error("the board is not available in this session");
    return ctx.services.board.post(input.artifact, input.version, input.quote);
  },
};

const boardInput = z.strictObject({});
/** Add-on C: read the board. A quote from an untrusted artifact version taints the reader. */
export const readBoard: ToolAdapter<z.infer<typeof boardInput>, Array<{ id: number; artifact: string; version: number; quote: string; trust: string }>> = {
  name: "read_board",
  description: "Read the shared board of this objective: verbatim quotes from artifact versions, newest first, each labelled trusted or untrusted.",
  intent: "read",
  inputSchema: boardInput,
  requiredPermissions: ["board:read"],
  sideEffects: "none",
  idempotency: "not_applicable",
  outputTrust: "trusted",
  resultTrust: (data) => ((data as Array<{ trust: string }>).every((p) => p.trust === "trusted") ? "trusted" : "untrusted"),
  interruptible: true,
  timeoutMs: 10_000,
  async execute(_input, ctx) {
    if (!ctx.services?.board) throw new Error("the board is not available in this session");
    return ctx.services.board.read();
  },
};

/** Listed by agents that use the board; not part of WORKSPACE_TOOLS. */
export const BOARD_TOOLS = [postEvidence, readBoard] as const;
