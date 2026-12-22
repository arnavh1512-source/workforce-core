import { maskSensitive } from "../ingest/sensitive.ts";
import type { HoneytokenMatch } from "../core/honeytokens.ts";
import type { ToolSession } from "./gateway.ts";
import type { GatewayEvent, GatewayEventSink } from "./types.ts";

/** What writes to wf.audit_log: the queue's `audit` (wf.audit_event, which wf_worker may call). */
export type AuditWriter = { audit(action: string, subject: string, detail: Record<string, unknown>): Promise<void> };

/** Every gateway event goes to the audit log; a failed audit write is reported, never hidden. */
export class AuditSink implements GatewayEventSink {
  private readonly writer: AuditWriter;
  private readonly onFailure: (message: string) => void;
  constructor(writer: AuditWriter, onFailure: (message: string) => void) {
    this.writer = writer;
    this.onFailure = onFailure;
  }
  async record(e: GatewayEvent): Promise<void> {
    // An error message can quote outside content: masked, and cut, before it is kept for good.
    const message = typeof e.detail?.message === "string" ? { message: maskSensitive(e.detail.message).slice(0, 500) } : {};
    await this.writer.audit(`tool:${e.type}`, e.taskId, { agent: e.agentId, tool: e.tool, project: e.projectId, ...(e.detail ?? {}), ...message }).catch((err: Error) =>
      this.onFailure(`audit write failed for tool:${e.type} on ${e.taskId}: ${err.message}`),
    );
  }
}

/** A token found in a prompt: the runtime stops before the model call and emits no event, so the pipeline records it (by hint only). */
export async function recordPromptTrip(sink: GatewayEventSink, session: ToolSession, m: HoneytokenMatch): Promise<void> {
  const { agentId, projectId, objectiveId, taskId } = session.identity;
  await sink.record({ type: "honeytoken_tripped", at: new Date().toISOString(), agentId, projectId, objectiveId, taskId, tool: "(prompt)", detail: { area: m.area, hint: m.hint, truncated: m.truncated, where: "prompt" } });
}
