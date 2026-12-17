/**
 * PROVENANCE: synthesized — hand-written, shape-checked against
 * @anthropic-ai/sdk types. Not recorded from a live API. See README.md.
 */
import type { ErrorResponse } from "@anthropic-ai/sdk/resources/shared";
import type { Message, MessageCreateParamsNonStreaming } from "@anthropic-ai/sdk/resources/messages/messages";

export const PROVENANCE = "synthesized" as const;
export const MODEL = "claude-haiku-5-5";

export type HttpFixture = {
  name: string;
  status: number;
  headers: Record<string, string>;
  body: Message | ErrorResponse;
};

const usage = (input: number, output: number): Message["usage"] => ({
  cache_creation: null,
  cache_creation_input_tokens: 0,
  cache_read_input_tokens: 0,
  inference_geo: null,
  input_tokens: input,
  output_tokens: output,
  output_tokens_details: null,
  server_tool_use: null,
  service_tier: "standard",
  speed: null,
});

export const textMessage = {
  id: "msg_synth_text_001",
  container: null,
  content: [{ type: "text", text: "The answer is 42.", citations: null }],
  diagnostics: null,
  model: MODEL,
  role: "assistant",
  stop_details: null,
  stop_reason: "end_turn",
  stop_sequence: null,
  type: "message",
  usage: usage(25, 7),
} satisfies Message;

export const toolUseMessage = {
  id: "msg_synth_tool_001",
  container: null,
  content: [
    { type: "text", text: "I will look that up.", citations: null },
    {
      type: "tool_use",
      id: "toolu_synth_001",
      name: "lookup_record",
      input: { record_id: "r-17" },
      caller: { type: "direct" },
    },
  ],
  diagnostics: null,
  model: MODEL,
  role: "assistant",
  stop_details: null,
  stop_reason: "tool_use",
  stop_sequence: null,
  type: "message",
  usage: usage(120, 31),
} satisfies Message;

export const maxTokensMessage = {
  ...textMessage,
  id: "msg_synth_max_001",
  content: [{ type: "text", text: "This answer was cut", citations: null }],
  stop_reason: "max_tokens",
  usage: usage(25, 16),
} satisfies Message;

export const refusalMessage = {
  ...textMessage,
  id: "msg_synth_refusal_001",
  content: [],
  stop_reason: "refusal",
  stop_details: { type: "refusal", category: null, explanation: null },
  usage: usage(25, 0),
} satisfies Message;

export const thinkingMessage = {
  ...textMessage,
  id: "msg_synth_thinking_001",
  content: [
    { type: "thinking", thinking: "", signature: "sig_synth_001" },
    { type: "redacted_thinking", data: "opaque-redacted" },
    { type: "text", text: "The answer is 42.", citations: null },
  ],
} satisfies Message;

/** A block type the runtime never enables (server tools); must still fail closed. */
export const serverToolMessage = {
  ...textMessage,
  id: "msg_synth_server_tool_001",
  content: [{ type: "server_tool_use", id: "srvtoolu_synth_001", name: "web_search", input: { query: "x" }, caller: { type: "direct" } }],
} satisfies Message;

const errBody = <E extends ErrorResponse["error"]>(error: E) =>
  ({ type: "error", request_id: "req_synth_err", error }) satisfies ErrorResponse;

export const errors = {
  rateLimit: { name: "rate_limit", status: 429, headers: { "retry-after": "7" }, body: errBody({ type: "rate_limit_error", message: "Rate limited" }) },
  overloaded: { name: "overloaded", status: 529, headers: {}, body: errBody({ type: "overloaded_error", message: "Overloaded" }) },
  apiError: { name: "api_error", status: 500, headers: {}, body: errBody({ type: "api_error", message: "Internal error" }) },
  auth: { name: "auth", status: 401, headers: {}, body: errBody({ type: "authentication_error", message: "invalid x-api-key" }) },
  invalid: { name: "invalid", status: 400, headers: {}, body: errBody({ type: "invalid_request_error", message: "max_tokens: field required" }) },
} satisfies Record<string, HttpFixture>;

/** The request body we expect the adapter to send for the tool-use case. */
export const expectedToolRequest = {
  model: MODEL,
  max_tokens: 256,
  system: "You are a careful assistant.",
  messages: [
    { role: "user", content: [{ type: "text", text: "Find record r-17." }] },
  ],
  tools: [
    {
      name: "lookup_record",
      description: "Look up a record by id.",
      input_schema: {
        type: "object",
        properties: { record_id: { type: "string" } },
        required: ["record_id"],
        additionalProperties: false,
      },
    },
  ],
  tool_choice: { type: "auto" },
} satisfies MessageCreateParamsNonStreaming;
