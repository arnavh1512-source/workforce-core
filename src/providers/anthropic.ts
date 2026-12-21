import Anthropic, {
  CredentialsError,
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError,
} from "@anthropic-ai/sdk";
import type {
  ContentBlock,
  ContentBlockParam,
  Message,
  MessageCreateParamsNonStreaming,
  MessageParam,
  StopReason as AnthropicStopReason,
  Tool,
  ToolChoice as AnthropicToolChoice,
} from "@anthropic-ai/sdk/resources/messages/messages";
import {
  ProviderError,
  type ChatMessage,
  type ContentPart,
  type GenerateRequest,
  type GenerateResponse,
  type ModelProvider,
  type AssistantPart,
  type ProviderErrorKind,
  type StopReason,
  type ToolChoice,
} from "./types.ts";

export const OFFICIAL_ENDPOINT = "https://api.anthropic.com";

export type AnthropicProviderOptions = {
  /** Optional: absent in M0. The SDK reads ANTHROPIC_API_KEY when omitted. */
  apiKey?: string;
  baseURL?: string;
  /** Per-request timeout in ms. Hard backstop; budgets are enforced above. */
  timeoutMs?: number;
  /** Injected for fixture replay at the HTTP layer. */
  fetch?: typeof globalThis.fetch;
};

/**
 * Anthropic Messages API adapter. SDK retries are disabled: retry decisions
 * belong to the runtime's provider_attempt counter, never to the SDK.
 */
export class AnthropicProvider implements ModelProvider {
  readonly id = "anthropic";
  /**
   * Live only when requests go, unmodified, to the official endpoint. An
   * injected fetch or any other base URL (passed in, or inherited by the SDK
   * from a profile) may be a fake, so its output can never be "recorded" (R5).
   */
  readonly live: boolean;
  /** The base URL the SDK actually resolved. */
  readonly endpoint: string;
  private readonly client: Anthropic;

  constructor(options: AnthropicProviderOptions = {}) {
    this.client = new Anthropic({
      apiKey: options.apiKey ?? process.env.ANTHROPIC_API_KEY ?? null,
      // Explicit null stops the SDK from reading ANTHROPIC_BASE_URL silently.
      baseURL: options.baseURL ?? null,
      timeout: options.timeoutMs ?? 120_000,
      maxRetries: 0,
      fetch: options.fetch,
    });
    this.endpoint = this.client.baseURL.replace(/\/+$/, "");
    this.live = options.fetch === undefined && this.endpoint === OFFICIAL_ENDPOINT;
  }

  async generate(request: GenerateRequest, options?: { signal?: AbortSignal }): Promise<GenerateResponse> {
    const params = toAnthropicParams(request);
    try {
      const { data, request_id } = await this.client.messages
        .create(params, { signal: options?.signal })
        .withResponse();
      return fromAnthropicMessage(data, request_id ?? null);
    } catch (err) {
      throw toProviderError(err);
    }
  }
}

export function toAnthropicParams(req: GenerateRequest): MessageCreateParamsNonStreaming {
  const params: MessageCreateParamsNonStreaming = {
    model: req.model,
    max_tokens: req.maxOutputTokens,
    messages: req.messages.map(toMessageParam),
  };
  if (req.system !== undefined) params.system = req.system;
  if (req.effort !== undefined) params.output_config = { effort: req.effort };
  if (req.stopSequences?.length) params.stop_sequences = req.stopSequences;
  if (req.tools?.length) {
    params.tools = req.tools.map(
      (t): Tool => ({ name: t.name, description: t.description, input_schema: t.inputSchema as Tool.InputSchema }),
    );
  }
  if (req.toolChoice) params.tool_choice = toToolChoice(req.toolChoice);
  return params;
}

function toToolChoice(choice: ToolChoice): AnthropicToolChoice {
  switch (choice.type) {
    case "auto":
      return { type: "auto" };
    case "any":
      return { type: "any" };
    case "none":
      return { type: "none" };
    case "tool":
      return { type: "tool", name: choice.name };
  }
}

function toMessageParam(msg: ChatMessage): MessageParam {
  return { role: msg.role, content: msg.content.map((p) => toBlockParam(p, msg.role)) };
}

function toBlockParam(part: ContentPart, role: ChatMessage["role"]): ContentBlockParam {
  switch (part.type) {
    case "text":
      return { type: "text", text: part.text };
    case "tool_call":
      if (role !== "assistant") throw new ProviderError("invalid_request", "tool_call parts are only valid in assistant messages");
      return { type: "tool_use", id: part.id, name: part.name, input: part.input };
    case "tool_result":
      if (role !== "user") throw new ProviderError("invalid_request", "tool_result parts are only valid in user messages");
      return { type: "tool_result", tool_use_id: part.callId, content: part.content, is_error: part.isError };
    case "opaque":
      if (role !== "assistant") throw new ProviderError("invalid_request", "opaque parts are only valid in assistant messages");
      if (part.provider !== "anthropic") throw new ProviderError("invalid_request", `cannot send a ${part.provider} block to Anthropic`);
      return thinkingParam(part.data);
  }
}

/** Re-create a thinking block exactly as it was received; anything else is refused. */
function thinkingParam(data: unknown): ContentBlockParam {
  const d = data as Record<string, unknown> | null;
  if (d?.type === "thinking" && typeof d.thinking === "string" && typeof d.signature === "string" && Object.keys(d).length === 3) {
    return { type: "thinking", thinking: d.thinking, signature: d.signature };
  }
  if (d?.type === "redacted_thinking" && typeof d.data === "string" && Object.keys(d).length === 2) {
    return { type: "redacted_thinking", data: d.data };
  }
  throw new ProviderError("invalid_request", "opaque Anthropic part is not an unchanged thinking or redacted_thinking block");
}

const STOP_REASONS: Record<AnthropicStopReason, StopReason> = {
  end_turn: "end",
  tool_use: "tool_use",
  max_tokens: "max_tokens",
  stop_sequence: "stop_sequence",
  refusal: "refusal",
  model_context_window_exceeded: "context_exceeded",
  pause_turn: "other",
};

export function fromAnthropicMessage(msg: Message, requestId: string | null): GenerateResponse {
  const content: AssistantPart[] = msg.content.map(fromContentBlock);
  return {
    model: msg.model,
    content,
    stopReason: msg.stop_reason ? STOP_REASONS[msg.stop_reason] ?? "other" : "other",
    rawStopReason: msg.stop_reason,
    usage: {
      inputTokens: msg.usage.input_tokens,
      outputTokens: msg.usage.output_tokens,
      cacheReadTokens: msg.usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: msg.usage.cache_creation_input_tokens ?? 0,
    },
    providerRequestId: requestId,
  };
}

function fromContentBlock(block: ContentBlock): AssistantPart {
  if (block.type === "text") return { type: "text", text: block.text };
  if (block.type === "tool_use") return { type: "tool_call", id: block.id, name: block.name, input: block.input };
  // Thinking blocks must go back unchanged with the next request (ADR-0019, A7).
  // Copy exactly the declared fields; the text may be empty (display "omitted").
  if (block.type === "thinking") return { type: "opaque", provider: "anthropic", data: { type: "thinking", thinking: block.thinking, signature: block.signature } };
  if (block.type === "redacted_thinking") return { type: "opaque", provider: "anthropic", data: { type: "redacted_thinking", data: block.data } };
  // We never enable server tools, so anything else is unexpected.
  // Fail closed instead of dropping content the caller cannot see.
  throw new ProviderError("unknown", `unsupported content block type from provider: ${block.type}`);
}

const SPEND_LIMIT_CODES = new Set(["contract_spend_limit_reached", "enforced_spend_limit_reached", "ramp_limit_exceeded"]);

export function toProviderError(err: unknown): ProviderError {
  if (err instanceof ProviderError) return err;
  // R8: no usable credentials is an auth problem, not an unknown one.
  if (err instanceof CredentialsError) return new ProviderError("auth", err.message, { cause: err });
  if (err instanceof APIUserAbortError) return new ProviderError("cancelled", "request aborted", { cause: err });
  if (err instanceof APIConnectionTimeoutError) return new ProviderError("timeout", "request timed out", { cause: err });
  if (err instanceof APIConnectionError) return new ProviderError("outage", "connection error", { cause: err });
  if (err instanceof APIError) {
    const status = typeof err.status === "number" ? err.status : null;
    const kind = classify(err.type, err.errorCode, status);
    return new ProviderError(kind, err.apiMessage ?? err.message, {
      status,
      retryAfterMs: parseRetryAfter(err.headers),
      providerRequestId: err.requestID ?? null,
      cause: err,
    });
  }
  // A body that is not valid JSON (truncated or corrupted in transit) is a
  // transient provider fault, not a bug in the request (found by M3 fault tests).
  if (err instanceof SyntaxError) return new ProviderError("malformed_response", `provider response could not be parsed: ${err.message}`, { cause: err });
  return new ProviderError("unknown", err instanceof Error ? err.message : String(err), { cause: err });
}

function classify(type: string | null, errorCode: string | null, status: number | null): ProviderErrorKind {
  if (errorCode && SPEND_LIMIT_CODES.has(errorCode)) return "billing";
  switch (type) {
    case "rate_limit_error":
      return "rate_limit";
    case "overloaded_error":
      return "overloaded";
    case "timeout_error":
      return "timeout";
    case "api_error":
      return "outage";
    case "authentication_error":
    case "permission_error":
      return "auth";
    case "billing_error":
      return "billing";
    case "invalid_request_error":
    case "not_found_error":
    case "conflict_error":
      return "invalid_request";
  }
  if (status === null) return "unknown";
  if (status === 429) return "rate_limit";
  if (status === 529) return "overloaded";
  if (status === 408 || status === 504) return "timeout";
  if (status >= 500) return "outage";
  if (status === 401 || status === 403) return "auth";
  if (status === 402) return "billing";
  if (status >= 400) return "invalid_request";
  return "unknown";
}

function parseRetryAfter(headers: Headers | undefined): number | null {
  const v = headers?.get("retry-after");
  if (!v) return null;
  const seconds = Number(v);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const date = Date.parse(v);
  return Number.isNaN(date) ? null : Math.max(0, date - Date.now());
}
