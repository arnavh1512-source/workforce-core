/**
 * TEST INFRASTRUCTURE. A fake Anthropic Messages API for provider-fault
 * injection. Requests go through the real AnthropicProvider and SDK (with
 * baseURL pointing here, so the provider is never "live"). Faults are queued
 * per test; without one, it answers with a submit_result tool call.
 * Response bodies are typed with the SDK's own types.
 */
import type { ErrorResponse } from "@anthropic-ai/sdk/resources/shared";
import type { ContentBlock, Message, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/messages/messages";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type Fault =
  | { kind: "status"; status: number; type: ErrorResponse["error"]["type"]; retryAfter?: string }
  | { kind: "hang" }
  | { kind: "malformed" }
  | { kind: "reset" };

/** Scripted reply: the content blocks and stop reason of the next message. */
export type ScriptedReply = { content: ContentBlock[]; stop_reason: Message["stop_reason"] };

export class FakeAnthropicServer {
  readonly faults: Fault[] = [];
  /** When set, replies come from this script (called with the parsed request and its 1-based number). */
  script: ((body: MessageCreateParamsNonStreaming, n: number) => ScriptedReply) | null = null;
  /** Every request body received, in order. */
  readonly bodies: MessageCreateParamsNonStreaming[] = [];
  /**
   * Thinking blocks issued with each response, keyed by that response's
   * tool_use ids. Like the real API, a request whose assistant turn carries one
   * of those tool_use ids must carry that response's thinking blocks too,
   * unchanged; otherwise it is answered 400 invalid_request_error.
   */
  readonly issuedThinking = new Map<string, unknown[]>();
  thinkingViolations = 0;
  /** Faults applied to every request while set (a persistent outage). */
  persistent: Fault | null = null;
  requests = 0;
  result: unknown = { status: "completed", result: "done via the fake HTTP provider" };
  private server: Server | null = null;
  url = "";

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      let raw = "";
      req.on("data", (c) => (raw += c));
      req.on("end", () => {
        this.requests++;
        const body = JSON.parse(raw || "{}") as MessageCreateParamsNonStreaming;
        this.bodies.push(body);
        const violation = this.checkThinkingEcho(body);
        if (violation) {
          this.thinkingViolations++;
          const err = { type: "error", request_id: "req_fake", error: { type: "invalid_request_error", message: violation } } as ErrorResponse;
          res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify(err));
          return;
        }
        const fault = this.persistent ?? this.faults.shift();
        if (fault?.kind === "hang") return; // never answers; the client times out
        if (fault?.kind === "reset") return req.socket.destroy();
        if (fault?.kind === "malformed") {
          res.writeHead(200, { "content-type": "application/json" }).end('{"id": "msg_x", "content": [');
          return;
        }
        if (fault?.kind === "status") {
          const err = { type: "error", request_id: "req_fake", error: { type: fault.type, message: `injected ${fault.status}` } } as ErrorResponse;
          res.writeHead(fault.status, { "content-type": "application/json", ...(fault.retryAfter ? { "retry-after": fault.retryAfter } : {}) }).end(JSON.stringify(err));
          return;
        }
        const scripted = this.script?.(body, this.requests);
        if (scripted) {
          const blocks = scripted.content.filter((b) => b.type === "thinking" || b.type === "redacted_thinking");
          for (const b of scripted.content) if (b.type === "tool_use" && blocks.length) this.issuedThinking.set(b.id, blocks);
        }
        const msg = {
          id: `msg_fake_${this.requests}`,
          container: null,
          content: scripted?.content ?? [{ type: "tool_use", id: `toolu_fake_${this.requests}`, name: "submit_result", input: this.result, caller: { type: "direct" } }],
          diagnostics: null,
          model: body.model ?? "claude-haiku-5-5",
          role: "assistant",
          stop_details: null,
          stop_reason: scripted?.stop_reason ?? "tool_use",
          stop_sequence: null,
          type: "message",
          usage: { cache_creation: null, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, inference_geo: null, input_tokens: 400, output_tokens: 40, output_tokens_details: null, server_tool_use: null, service_tier: "standard", speed: null },
        } satisfies Message;
        res.writeHead(200, { "content-type": "application/json", "request-id": `req_fake_${this.requests}` }).end(JSON.stringify(msg));
      });
    });
    await new Promise<void>((r) => this.server!.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
    return this.url;
  }

  /** Returns a reason if a thinking block that belongs with a returned tool_use is missing or altered. */
  private checkThinkingEcho(body: MessageCreateParamsNonStreaming): string | null {
    for (const msg of body.messages) {
      if (msg.role !== "assistant" || !Array.isArray(msg.content)) continue;
      for (const c of msg.content) {
        if (c.type !== "tool_use") continue;
        const blocks = this.issuedThinking.get(c.id);
        if (!blocks) continue;
        for (const b of blocks) {
          if (!msg.content.some((x) => JSON.stringify(x) === JSON.stringify(b))) {
            return `messages: a thinking block issued with tool_use ${c.id} was missing or modified`;
          }
        }
      }
    }
    return null;
  }

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}
