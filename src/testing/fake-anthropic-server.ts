/**
 * TEST INFRASTRUCTURE. A fake Anthropic Messages API for provider-fault
 * injection. Requests go through the real AnthropicProvider and SDK (with
 * baseURL pointing here, so the provider is never "live"). Faults are queued
 * per test; without one, it answers with a submit_result tool call.
 * Response bodies are typed with the SDK's own types.
 */
import type { ErrorResponse } from "@anthropic-ai/sdk/resources/shared";
import type { Message } from "@anthropic-ai/sdk/resources/messages/messages";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

export type Fault =
  | { kind: "status"; status: number; type: ErrorResponse["error"]["type"]; retryAfter?: string }
  | { kind: "hang" }
  | { kind: "malformed" }
  | { kind: "reset" };

export class FakeAnthropicServer {
  readonly faults: Fault[] = [];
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
        const body = JSON.parse(raw || "{}") as { model?: string };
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
        const msg = {
          id: `msg_fake_${this.requests}`,
          container: null,
          content: [{ type: "tool_use", id: `toolu_fake_${this.requests}`, name: "submit_result", input: this.result, caller: { type: "direct" } }],
          diagnostics: null,
          model: body.model ?? "claude-haiku-5-5",
          role: "assistant",
          stop_details: null,
          stop_reason: "tool_use",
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

  async stop(): Promise<void> {
    this.server?.closeAllConnections();
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }
}
