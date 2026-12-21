import { describe, expect, it } from "vitest";
import { AnthropicProvider, OFFICIAL_ENDPOINT } from "../../src/providers/anthropic.ts";
import { RecordingProvider } from "../../src/providers/replay.ts";
import { ProviderError, type GenerateRequest } from "../../src/providers/types.ts";
import * as fx from "../fixtures/synthesized/anthropic/fixtures.ts";

type Captured = { url: string; method: string; headers: Headers; body: unknown };

/** Serves fixtures in order at the HTTP layer, so the real SDK parses them. */
function fixtureFetch(responses: Array<{ status: number; headers?: Record<string, string>; body: unknown }>) {
  const captured: Captured[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    captured.push({ url: req.url, method: req.method, headers: req.headers, body: JSON.parse(await req.text()) });
    const next = responses.shift();
    if (!next) throw new Error("fixtureFetch: no more fixtures");
    return new Response(JSON.stringify(next.body), {
      status: next.status,
      headers: { "content-type": "application/json", "request-id": "req_synth_hdr", ...(next.headers ?? {}) },
    });
  }) as typeof fetch;
  return { fetchImpl, captured };
}

const provider = (f: typeof fetch, timeoutMs?: number) =>
  new AnthropicProvider({ apiKey: "synthetic-placeholder-not-a-key", fetch: f, timeoutMs });

const simpleRequest: GenerateRequest = {
  model: fx.MODEL,
  maxOutputTokens: 64,
  messages: [{ role: "user", content: [{ type: "text", text: "What is the answer?" }] }],
};

const toolRequest: GenerateRequest = {
  model: fx.MODEL,
  system: "You are a careful assistant.",
  maxOutputTokens: 256,
  messages: [{ role: "user", content: [{ type: "text", text: "Find record r-17." }] }],
  tools: [
    {
      name: "lookup_record",
      description: "Look up a record by id.",
      inputSchema: {
        type: "object",
        properties: { record_id: { type: "string" } },
        required: ["record_id"],
        additionalProperties: false,
      },
    },
  ],
  toolChoice: { type: "auto" },
};

describe("AnthropicProvider against synthesized fixtures", () => {
  it("fixtures are labelled synthesized and the fixture-backed adapter is not live", () => {
    expect(fx.PROVENANCE).toBe("synthesized");
    const { fetchImpl } = fixtureFetch([]);
    expect(provider(fetchImpl).live).toBe(false);
  });

  it.each(["low", "medium", "high"] as const)("sends %s effort on the wire", async (effort) => {
    const { fetchImpl, captured } = fixtureFetch([{ status: 200, body: fx.textMessage }]);
    await provider(fetchImpl).generate({ ...simpleRequest, effort });
    expect(captured[0]!.body).toHaveProperty("output_config.effort", effort);
  });

  it("maps a text response, usage and request id", async () => {
    const { fetchImpl, captured } = fixtureFetch([{ status: 200, body: fx.textMessage }]);
    const res = await provider(fetchImpl).generate(simpleRequest);
    expect(res).toEqual({
      model: fx.MODEL,
      content: [{ type: "text", text: "The answer is 42." }],
      stopReason: "end",
      rawStopReason: "end_turn",
      usage: { inputTokens: 25, outputTokens: 7, cacheReadTokens: 0, cacheWriteTokens: 0 },
      providerRequestId: "req_synth_hdr",
    });
    expect(captured).toHaveLength(1);
    expect(captured[0]!.method).toBe("POST");
    expect(captured[0]!.body).not.toHaveProperty("output_config");
    expect(new URL(captured[0]!.url).pathname).toBe("/v1/messages");
  });

  it("sends the expected wire request for tools and maps tool_use", async () => {
    const { fetchImpl, captured } = fixtureFetch([{ status: 200, body: fx.toolUseMessage }]);
    const res = await provider(fetchImpl).generate(toolRequest);
    expect(captured[0]!.body).toEqual(fx.expectedToolRequest);
    // SDK 1.22.0 sends the key in the authorization header (observed, not assumed).
    expect(captured[0]!.headers.get("authorization")).toContain("synthetic-placeholder-not-a-key");
    expect(captured[0]!.headers.get("x-stainless-retry-count")).toBe("0");
    expect(captured[0]!.headers.get("anthropic-version")).toBeTruthy();
    expect(res.stopReason).toBe("tool_use");
    expect(res.content).toEqual([
      { type: "text", text: "I will look that up." },
      { type: "tool_call", id: "toolu_synth_001", name: "lookup_record", input: { record_id: "r-17" } },
    ]);
  });

  it("round-trips tool results in the follow-up request", async () => {
    const { fetchImpl, captured } = fixtureFetch([{ status: 200, body: fx.textMessage }]);
    await provider(fetchImpl).generate({
      ...toolRequest,
      messages: [
        ...toolRequest.messages,
        { role: "assistant", content: [{ type: "tool_call", id: "toolu_synth_001", name: "lookup_record", input: { record_id: "r-17" } }] },
        { role: "user", content: [{ type: "tool_result", callId: "toolu_synth_001", content: "{\"status\":\"open\"}", isError: false }] },
      ],
    });
    const body = captured[0]!.body as { messages: unknown[] };
    expect(body.messages[1]).toEqual({
      role: "assistant",
      content: [{ type: "tool_use", id: "toolu_synth_001", name: "lookup_record", input: { record_id: "r-17" } }],
    });
    expect(body.messages[2]).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_synth_001", content: "{\"status\":\"open\"}", is_error: false }],
    });
  });

  it("maps max_tokens and refusal stop reasons", async () => {
    const { fetchImpl } = fixtureFetch([
      { status: 200, body: fx.maxTokensMessage },
      { status: 200, body: fx.refusalMessage },
    ]);
    const p = provider(fetchImpl);
    expect((await p.generate(simpleRequest)).stopReason).toBe("max_tokens");
    const refusal = await p.generate(simpleRequest);
    expect(refusal.stopReason).toBe("refusal");
    expect(refusal.content).toEqual([]);
  });

  it("maps thinking and redacted_thinking blocks to opaque parts, exactly as received", async () => {
    const { fetchImpl } = fixtureFetch([{ status: 200, body: fx.thinkingMessage }]);
    const res = await provider(fetchImpl).generate(simpleRequest);
    expect(res.content).toEqual([
      { type: "opaque", provider: "anthropic", data: { type: "thinking", thinking: "", signature: "sig_synth_001" } },
      { type: "opaque", provider: "anthropic", data: { type: "redacted_thinking", data: "opaque-redacted" } },
      { type: "text", text: "The answer is 42." },
    ]);
  });

  it("sends opaque parts back unchanged, and refuses altered, foreign or misplaced ones", async () => {
    const thinking = { type: "opaque" as const, provider: "anthropic", data: { type: "thinking", thinking: "", signature: "sig_synth_001" } };
    const { fetchImpl, captured } = fixtureFetch([{ status: 200, body: fx.textMessage }]);
    await provider(fetchImpl).generate({ ...simpleRequest, messages: [...simpleRequest.messages, { role: "assistant", content: [thinking, { type: "text", text: "ok" }] }, { role: "user", content: [{ type: "text", text: "go on" }] }] });
    expect((captured[0]!.body as { messages: Array<{ content: unknown[] }> }).messages[1]!.content[0]).toEqual({ type: "thinking", thinking: "", signature: "sig_synth_001" });
    const bad = [
      { ...thinking, data: { ...thinking.data, extra: 1 } },
      { ...thinking, provider: "other" },
    ];
    for (const part of bad) {
      const { fetchImpl: f, captured: c } = fixtureFetch([]);
      await expect(provider(f).generate({ ...simpleRequest, messages: [...simpleRequest.messages, { role: "assistant", content: [part] }, { role: "user", content: [{ type: "text", text: "x" }] }] })).rejects.toMatchObject({ kind: "invalid_request" });
      expect(c).toHaveLength(0);
    }
    const { fetchImpl: f2 } = fixtureFetch([]);
    await expect(provider(f2).generate({ ...simpleRequest, messages: [{ role: "user", content: [thinking] }] })).rejects.toMatchObject({ kind: "invalid_request" });
  });

  it("still fails closed on block types it does not support", async () => {
    const { fetchImpl } = fixtureFetch([{ status: 200, body: fx.serverToolMessage }]);
    await expect(provider(fetchImpl).generate(simpleRequest)).rejects.toMatchObject({ kind: "unknown", retryable: false });
  });

  it.each([
    ["rateLimit", "rate_limit", true, 429],
    ["overloaded", "overloaded", true, 529],
    ["apiError", "outage", true, 500],
    ["auth", "auth", false, 401],
    ["invalid", "invalid_request", false, 400],
  ] as const)("maps HTTP error %s to %s (retryable=%s) with a single attempt", async (key, kind, retryable, status) => {
    const f = fx.errors[key];
    const { fetchImpl, captured } = fixtureFetch([{ status: f.status, headers: f.headers, body: f.body }]);
    const err = await provider(fetchImpl).generate(simpleRequest).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect(err).toMatchObject({ kind, retryable, status });
    // SDK retries are disabled: retry decisions belong to provider_attempt.
    expect(captured).toHaveLength(1);
  });

  it("parses retry-after into milliseconds", async () => {
    const f = fx.errors.rateLimit;
    const { fetchImpl } = fixtureFetch([{ status: f.status, headers: f.headers, body: f.body }]);
    const err = (await provider(fetchImpl).generate(simpleRequest).catch((e: unknown) => e)) as ProviderError;
    expect(err.retryAfterMs).toBe(7000);
  });

  it("maps a connection failure to a retryable outage", async () => {
    const failing = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    await expect(provider(failing).generate(simpleRequest)).rejects.toMatchObject({ kind: "outage", retryable: true });
  });

  it("maps a timeout to a retryable timeout", async () => {
    const hanging = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })) as typeof fetch;
    await expect(provider(hanging, 50).generate(simpleRequest)).rejects.toMatchObject({ kind: "timeout", retryable: true });
  });

  it("maps caller cancellation to cancelled, not retryable", async () => {
    const hanging = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })) as typeof fetch;
    const ac = new AbortController();
    const pending = provider(hanging, 10_000).generate(simpleRequest, { signal: ac.signal });
    ac.abort();
    await expect(pending).rejects.toMatchObject({ kind: "cancelled", retryable: false });
  });

  it("rejects tool parts in the wrong role before any network call", async () => {
    const { fetchImpl, captured } = fixtureFetch([]);
    await expect(
      provider(fetchImpl).generate({
        ...simpleRequest,
        messages: [{ role: "user", content: [{ type: "tool_call", id: "x", name: "y", input: {} }] }],
      }),
    ).rejects.toMatchObject({ kind: "invalid_request" });
    expect(captured).toHaveLength(0);
  });

  it("R5: only the unmodified official endpoint is live; a base-URL override can never be recorded", () => {
    const official = new AnthropicProvider({ apiKey: "synthetic-placeholder-not-a-key" });
    expect(official.endpoint).toBe(OFFICIAL_ENDPOINT);
    expect(official.live).toBe(true);
    const fake = new AnthropicProvider({ apiKey: "synthetic-placeholder-not-a-key", baseURL: "http://127.0.0.1:9" });
    expect(fake.live).toBe(false);
    expect(() => new RecordingProvider(fake)).toThrow(/non-live/);
  });

  it("R5: ANTHROPIC_BASE_URL in the environment is ignored rather than silently used", () => {
    const saved = process.env.ANTHROPIC_BASE_URL;
    process.env.ANTHROPIC_BASE_URL = "http://127.0.0.1:9";
    try {
      const p = new AnthropicProvider({ apiKey: "synthetic-placeholder-not-a-key" });
      expect(p.endpoint).toBe(OFFICIAL_ENDPOINT);
    } finally {
      if (saved === undefined) delete process.env.ANTHROPIC_BASE_URL;
      else process.env.ANTHROPIC_BASE_URL = saved;
    }
  });

  it("R8: missing credentials are an auth error, and nothing is sent", async () => {
    const saved = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const { fetchImpl, captured } = fixtureFetch([{ status: 200, body: fx.textMessage }]);
      const err = await new AnthropicProvider({ fetch: fetchImpl }).generate(simpleRequest).catch((e: unknown) => e);
      expect(err).toMatchObject({ kind: "auth", retryable: false });
      expect(captured).toHaveLength(0);
    } finally {
      if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
    }
  });

  it("a body that is not valid JSON is a retryable malformed_response, not an unknown failure", async () => {
    const truncated = (async () => new Response('{"id": "msg_x", "content": [', { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
    await expect(provider(truncated).generate(simpleRequest)).rejects.toMatchObject({ kind: "malformed_response", retryable: true });
  });
});
