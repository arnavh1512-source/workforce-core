/**
 * Vendor-neutral provider interface. Nothing in here names a vendor; adapters
 * translate to and from their own wire format.
 */

export type JsonSchemaObject = {
  type: "object";
  properties?: Record<string, unknown>;
  required?: string[];
  additionalProperties?: boolean;
  [k: string]: unknown;
};

export type TextPart = { type: "text"; text: string };
export type ToolCallPart = { type: "tool_call"; id: string; name: string; input: unknown };
export type ToolResultPart = { type: "tool_result"; callId: string; content: string; isError: boolean };
/**
 * A provider block the runtime must carry back unchanged and never interpret,
 * such as Anthropic thinking blocks (empty text plus a signature by default on
 * Haiku 5.5). Valid only in assistant messages, and only for the provider that
 * produced it.
 */
export type OpaquePart = { type: "opaque"; provider: string; data: unknown };
export type AssistantPart = TextPart | ToolCallPart | OpaquePart;
export type ContentPart = TextPart | ToolCallPart | ToolResultPart | OpaquePart;

export type ChatMessage =
  | { role: "user"; content: ContentPart[] }
  | { role: "assistant"; content: ContentPart[] };

export type ToolSpec = { name: string; description: string; inputSchema: JsonSchemaObject };

export type ToolChoice = { type: "auto" } | { type: "any" } | { type: "none" } | { type: "tool"; name: string };

export const EFFORT_LEVELS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORT_LEVELS)[number];

export type GenerateRequest = {
  model: string;
  system?: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  toolChoice?: ToolChoice;
  maxOutputTokens: number;
  stopSequences?: string[];
  /** Add-on F: reasoning effort. Part of a cassette's fingerprint only when set. */
  effort?: Effort;
  /** ADR-0037: ask the provider to cache the prompt for the next turn. It changes cost, never the reply, so it is not part of a cassette's fingerprint. */
  cachePrompt?: boolean;
};

/** "schema_failed": the provider could not make the reply match a schema it enforces; nothing in the reply may be used. */
export type StopReason = "end" | "tool_use" | "max_tokens" | "stop_sequence" | "refusal" | "context_exceeded" | "schema_failed" | "other";

export type Usage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

export type GenerateResponse = {
  /** The model the provider says it actually served. */
  model: string;
  content: AssistantPart[];
  stopReason: StopReason;
  /** Provider-native stop reason, kept for diagnostics. */
  rawStopReason: string | null;
  usage: Usage;
  providerRequestId: string | null;
};

/**
 * Failure categories drive the provider_attempt counter. They never consume
 * task_attempt directly (see ADR-0012 and ADR-0009).
 */
export type ProviderErrorKind =
  | "rate_limit"
  | "overloaded"
  | "outage"
  | "timeout"
  | "cancelled"
  | "auth"
  | "invalid_request"
  | "billing"
  /** The provider answered, but the body could not be parsed: transient, counts as provider_attempt. */
  | "malformed_response"
  | "unknown";

const RETRYABLE: ReadonlySet<ProviderErrorKind> = new Set(["rate_limit", "overloaded", "outage", "timeout", "malformed_response"]);

export class ProviderError extends Error {
  readonly kind: ProviderErrorKind;
  readonly retryable: boolean;
  readonly status: number | null;
  readonly retryAfterMs: number | null;
  readonly providerRequestId: string | null;
  constructor(
    kind: ProviderErrorKind,
    message: string,
    opts: { status?: number | null; retryAfterMs?: number | null; providerRequestId?: string | null; cause?: unknown } = {},
  ) {
    super(message, { cause: opts.cause });
    this.name = "ProviderError";
    this.kind = kind;
    this.retryable = RETRYABLE.has(kind);
    this.status = opts.status ?? null;
    this.retryAfterMs = opts.retryAfterMs ?? null;
    this.providerRequestId = opts.providerRequestId ?? null;
  }
}

export interface ModelProvider {
  /** Stable identifier, e.g. "mock", "replay", "anthropic". */
  readonly id: string;
  /**
   * True only when calls reach a real model. Mock, replay and fixture-backed
   * providers are not live, and their output can never be labelled "recorded".
   */
  readonly live: boolean;
  generate(request: GenerateRequest, options?: { signal?: AbortSignal }): Promise<GenerateResponse>;
  /** Input tokens this request would use, from the provider's own counter. Optional: without it, the runtime uses the byte bound. */
  countTokens?(request: GenerateRequest, options?: { signal?: AbortSignal }): Promise<number>;
}
