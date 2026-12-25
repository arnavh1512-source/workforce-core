import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { AgentDefinitionFile } from "../../src/agents/definition.ts";
import { loadDefinitions, type AgentDefinition } from "../../src/agents/loader.ts";
import { runAgent, type RunOptions, type RuntimeState } from "../../src/agents/runtime.ts";
import { HoneytokenGuard } from "../../src/core/honeytokens.ts";
import { AnthropicProvider, requestTimeoutMs, toAnthropicParams } from "../../src/providers/anthropic.ts";
import { requestFingerprint } from "../../src/providers/cassette.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../src/providers/pricing.ts";
import { RecordingProvider } from "../../src/providers/replay.ts";
import { ProviderError, type GenerateRequest, type GenerateResponse, type ModelProvider, type StopReason } from "../../src/providers/types.ts";
import { FAKE_MODEL, FAKE_PRICES } from "../../src/testing/fake-agents.ts";
import { MemoryEventSink, ToolGateway } from "../../src/tools/gateway.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import type { ToolAdapter } from "../../src/tools/types.ts";

/** ADR-0037: what the adapter and runtime need for the current Claude models. Fakes only; no real model call. */
const base: GenerateRequest = { model: "claude-opus-5-6", maxOutputTokens: 100, messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] };

function http(replies: Array<{ status?: number; body: unknown }>) {
  const seen: Array<{ path: string; body: any }> = [];
  const f = (async (i: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(i, init);
    seen.push({ path: new URL(req.url).pathname, body: JSON.parse(await req.text()) });
    const r = replies.shift()!;
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { provider: new AnthropicProvider({ apiKey: "synthetic-placeholder-not-a-key", fetch: f }), seen };
}

describe("adapter: wire format", () => {
  it("sends effort inside output_config, for every level, and nothing when unset", () => {
    for (const effort of ["low", "medium", "high", "xhigh", "max"] as const) expect(toAnthropicParams({ ...base, effort }).output_config).toEqual({ effort });
    expect(toAnthropicParams(base)).not.toHaveProperty("output_config");
  });

  it("asks for the 5-minute prompt cache only when the request does", () => {
    expect(toAnthropicParams({ ...base, cachePrompt: true }).cache_control).toEqual({ type: "ephemeral" });
    expect(toAnthropicParams(base)).not.toHaveProperty("cache_control");
    expect(toAnthropicParams({ ...base, cachePrompt: false })).not.toHaveProperty("cache_control");
  });

  it("caching does not change what the model sees, so it is not part of a cassette's fingerprint", () => {
    expect(requestFingerprint({ ...base, cachePrompt: true })).toBe(requestFingerprint(base));
  });

  it("sends tool arguments with sorted keys, so a transcript that went through jsonb is byte-identical", () => {
    const withInput = (input: unknown) => JSON.stringify(toAnthropicParams({ ...base, messages: [...base.messages, { role: "assistant", content: [{ type: "tool_call", id: "t", name: "n", input }] }] }));
    expect(withInput({ zebra: 1, a: { d: 1, c: [{ y: 1, x: 2 }] } })).toBe(withInput({ a: { c: [{ x: 2, y: 1 }], d: 1 }, zebra: 1 }));
  });

  it("maps schema_enforcement_failed to its own stop reason", async () => {
    const { provider } = http([{ body: { id: "m", type: "message", role: "assistant", model: base.model, content: [], stop_reason: "schema_enforcement_failed", usage: { input_tokens: 1, output_tokens: 1 } } }]);
    expect(await provider.generate(base)).toMatchObject({ stopReason: "schema_failed", rawStopReason: "schema_enforcement_failed" });
  });

  it("counts tokens on the counting endpoint with the same prompt, and without max_tokens", async () => {
    const { provider, seen } = http([{ body: { input_tokens: 321 } }]);
    const tools = [{ name: "t", description: "d", inputSchema: { type: "object" as const } }];
    expect(await provider.countTokens({ ...base, system: "s", tools, toolChoice: { type: "auto" }, effort: "high", cachePrompt: true })).toBe(321);
    expect(seen[0]!.path).toBe("/v1/messages/count_tokens");
    expect(seen[0]!.body).toMatchObject({ model: base.model, system: "s", tools: [{ name: "t" }], tool_choice: { type: "auto" }, output_config: { effort: "high" } });
    expect(seen[0]!.body).not.toHaveProperty("max_tokens");
    const bad = http([{ status: 529, body: { type: "error", error: { type: "overloaded_error", message: "busy" } } }]);
    await expect(bad.provider.countTokens(base)).rejects.toMatchObject({ kind: "overloaded" });
  });

  it("gives long replies more time, and never less than two minutes", () => {
    expect(requestTimeoutMs(100)).toBe(120_000);
    expect(requestTimeoutMs(16_000)).toBe(400_000);
  });

  it("the recorder passes token counting through, and only when the wrapped provider has it", async () => {
    const inner: ModelProvider = { id: "x", live: true, generate: async () => { throw new Error("unused"); }, countTokens: async () => 7 };
    expect(await new RecordingProvider(inner).countTokens!(base)).toBe(7);
    const { countTokens: _, ...without } = inner;
    expect(new RecordingProvider(without).countTokens).toBeUndefined();
  });
});

describe("prices", () => {
  const t = new PriceTable(ANTHROPIC_PRICES);
  const M = 1_000_000;
  it("prices Opus 5.6 and Sonnet 5.6 at the published rates, with no long-prompt surcharge", () => {
    const each = (m: string) => [
      t.cost(m, { inputTokens: M, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }),
      t.cost(m, { inputTokens: 0, outputTokens: M, cacheReadTokens: 0, cacheWriteTokens: 0 }),
      t.cost(m, { inputTokens: 0, outputTokens: 0, cacheReadTokens: M, cacheWriteTokens: 0 }),
      t.cost(m, { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: M }),
    ];
    expect(each("claude-opus-5-6")).toEqual([4, 20, 0.2, 5]);
    expect(each("claude-sonnet-5-6")).toEqual([2, 10, 0.1, 2.5]);
  });

  it("the worst case covers a prompt that is written to the cache in full", () => {
    for (const { model } of ANTHROPIC_PRICES) {
      for (const n of [1000, 100_000, 100_001]) {
        const written = t.cost(model, { inputTokens: 0, outputTokens: 500, cacheReadTokens: 0, cacheWriteTokens: n });
        expect(t.worstCase(model, n, 500)).toBeGreaterThanOrEqual(written);
      }
    }
    expect(t.worstCase("claude-opus-5-6", M, 0)).toBe(5);
  });
});

// --- runtime ---
let effects = 0;
const write: ToolAdapter<{ to: string }> = {
  name: "write_it", description: "Write.", intent: "communicate", inputSchema: z.strictObject({ to: z.string() }),
  requiredPermissions: [], sideEffects: "internal_write", idempotency: "none", outputTrust: "trusted", interruptible: true, timeoutMs: 1000,
  execute: async () => ({ n: ++effects }),
};
const registry = new ToolRegistry().register(write);
const defs = await loadDefinitions(join(import.meta.dirname, "../../definitions/agents"), { registry });
const w = defs.get("worker")!;
// Its playbooks are left off: these tests are sized around a small prompt.
const def: AgentDefinition = Object.freeze({ ...w, playbookText: undefined, playbookVersions: undefined, model: { ...w.model, tiers: { small: FAKE_MODEL }, defaultTier: "small" as const, maxOutputTokensPerCall: 1000 }, limits: { ...w.limits, maxOutputTokens: 100_000 }, tools: ["write_it"], resolvedTools: [write] as never });
const input = { objective: "o", hardConstraints: ["c"], task: "t", acceptanceCriteria: [{ id: "c1", text: "x" }], inputs: [] };
const submit = { name: "submit_result", input: { status: "completed", result: "fine" } };
type Reply = { stop: StopReason; call?: { name: string; input: unknown }; out?: number; cached?: number };

function run(replies: Reply[], over: Partial<RunOptions> & { count?: () => Promise<number> } = {}) {
  const requests: GenerateRequest[] = [];
  const { count, ...opts } = over;
  let counted = 0;
  const provider: ModelProvider = {
    id: "scripted", live: false,
    generate: async (r): Promise<GenerateResponse> => {
      requests.push(structuredClone(r));
      const s = replies[Math.min(requests.length, replies.length) - 1]!;
      return { model: r.model, content: s.call ? [{ type: "tool_call", id: `c${requests.length}`, ...s.call }] : [], stopReason: s.stop, rawStopReason: null, usage: { inputTokens: 10, outputTokens: s.out ?? 10, cacheReadTokens: s.cached ?? 0, cacheWriteTokens: s.cached ?? 0 }, providerRequestId: null };
    },
    ...(count ? { countTokens: async () => (counted++, count()) } : {}),
  };
  const d = opts.definition ?? def;
  const session = new ToolGateway(registry, new MemoryEventSink()).openSession({ agentId: d.id, projectId: "p", objectiveId: "o", taskId: "t", grantedPermissions: new Set(), quarantined: false }, d.tools, d.outputSchema);
  const p = runAgent({ definition: d, input, provider, session, model: { provider: "fake", model: FAKE_MODEL, tier: "small", justification: null }, prices: FAKE_PRICES, ...opts });
  return { p, requests, counts: () => counted };
}
const act = { name: "write_it", input: { to: "x" } };

describe("runtime: replies that must not be acted on", () => {
  for (const stop of ["max_tokens", "schema_failed", "refusal", "context_exceeded", "other", "end"] as const) {
    it(`never runs a tool call from a reply that stopped with "${stop}"`, async () => {
      const before = effects;
      const saved: RuntimeState[] = [];
      const { p } = run([{ stop, call: act }, { stop: "tool_use", call: submit }], { onCheckpoint: async (s) => void saved.push(s) });
      const r = await p;
      expect(effects).toBe(before);
      // Nor is it saved: a run resumed from this checkpoint would re-issue it.
      expect(JSON.stringify(saved)).not.toContain("write_it\",\"input");
      expect(saved[0]!.usage.outputTokens).toBe(10); // it is still paid for, and counted
      expect(r.state.turns).toBe(saved.length);
    });
  }

  it("does run the same call when the reply is complete", async () => {
    const before = effects;
    await run([{ stop: "tool_use", call: act }, { stop: "tool_use", call: submit }]).p;
    expect(effects).toBe(before + 1);
  });

  it("asks again with twice the room after a cut-off reply, with the conversation unchanged", async () => {
    const { p, requests } = run([{ stop: "max_tokens", call: submit }, { stop: "max_tokens" }, { stop: "tool_use", call: submit }]);
    expect((await p).status).toBe("submitted");
    expect(requests.map((r) => r.maxOutputTokens)).toEqual([1000, 2000, 4000]);
    expect(requests[2]!.messages).toEqual(requests[0]!.messages);
  });

  it("stops growing at 16,000 tokens and after the bounded number of tries, as a retryable token_limit", async () => {
    const big = { ...def, model: { ...def.model, maxOutputTokensPerCall: 10_000 } } as AgentDefinition;
    const a = run([{ stop: "max_tokens" }], { definition: big });
    expect(await a.p).toMatchObject({ status: "failed", reason: "token_limit", retryable: true });
    expect(a.requests.map((r) => r.maxOutputTokens)).toEqual([10_000, 16_000]);
    const b = run([{ stop: "max_tokens" }]);
    expect(await b.p).toMatchObject({ status: "failed", reason: "token_limit", retryable: true });
    expect(b.requests).toHaveLength(1 + def.retryPolicy.maxSchemaReasks);
  });

  it("never pays for another try that could not have more room, whatever is left of the run's total", async () => {
    // per call, total, tokens each cut-off reply used -> the room actually sent
    for (const [per, total, sent] of [[2048, 4000, [2048]], [2048, 8000, [2048, 4096]], [4000, 16_000, [4000, 8000]], [1024, 3000, [1024, 1976]], [4096, 4000, [4000]]] as const) {
      const requests: number[] = [];
      const d = { ...def, model: { ...def.model, maxOutputTokensPerCall: per }, limits: { ...def.limits, maxOutputTokens: total } } as AgentDefinition;
      const session = new ToolGateway(registry, new MemoryEventSink()).openSession({ agentId: d.id, projectId: "p", objectiveId: "o", taskId: "t", grantedPermissions: new Set(), quarantined: false }, d.tools, d.outputSchema);
      const provider: ModelProvider = { id: "s", live: false, generate: async (r) => (requests.push(r.maxOutputTokens), { model: r.model, content: [], stopReason: "max_tokens", rawStopReason: null, usage: { inputTokens: 1, outputTokens: r.maxOutputTokens, cacheReadTokens: 0, cacheWriteTokens: 0 }, providerRequestId: null }) };
      const r = await runAgent({ definition: d, input, provider, session, model: { provider: "fake", model: FAKE_MODEL, tier: "small", justification: null }, prices: FAKE_PRICES });
      expect(r).toMatchObject({ status: "failed", reason: "token_limit", retryable: true });
      expect(requests).toEqual(sent);
    }
  });

  it("goes back to the normal room when only the larger one is over budget, but not right after a cut-off", async () => {
    // 1,000 output tokens = $0.005; the ~3.5 KB prompt is under $0.007 in the worst case.
    let left = 1;
    const later = run([{ stop: "max_tokens" }, { stop: "tool_use", call: act }, { stop: "tool_use", call: submit }], { remainingBudgetUsd: () => left, onUsage: async (u) => { if (u.turn === 2) left = 0.0135; } });
    expect((await later.p).status).toBe("submitted");
    expect(later.requests.map((r) => r.maxOutputTokens)).toEqual([1000, 2000, 1000]);
    left = 1;
    const atOnce = run([{ stop: "max_tokens" }, { stop: "tool_use", call: submit }], { remainingBudgetUsd: () => left, onUsage: async () => { left = 0.0135; } });
    expect((await atOnce.p).status).toBe("budget_exhausted");
    expect(atOnce.requests).toHaveLength(1);
  });

  it("keeps the larger room after a crash", async () => {
    let cp: RuntimeState | null = null;
    await run([{ stop: "max_tokens" }, { stop: "tool_use", call: submit }], { onCheckpoint: async (s) => void (cp ??= s) }).p;
    const again = run([{ stop: "tool_use", call: submit }], { resume: cp });
    await again.p;
    expect(again.requests[0]!.maxOutputTokens).toBe(2000);
  });

  it("asks again, bounded, when the schema could not be enforced", async () => {
    const ok = run([{ stop: "schema_failed", call: submit }, { stop: "tool_use", call: submit }]);
    expect((await ok.p).status).toBe("submitted");
    expect(ok.requests[1]).toEqual(ok.requests[0]);
    const never = run([{ stop: "schema_failed" }]);
    expect(await never.p).toMatchObject({ status: "failed", reason: "schema_reasks_exhausted", retryable: true });
    expect(never.requests).toHaveLength(1 + def.retryPolicy.maxSchemaReasks);
  });
});

describe("runtime: caching, stable prefix and budgets", () => {
  it("asks for caching when the agent can take more than one turn, and not for single-turn agents", async () => {
    const many = run([{ stop: "tool_use", call: submit }]);
    await many.p;
    expect(many.requests[0]!.cachePrompt).toBe(true);
    const one = run([{ stop: "tool_use", call: submit }], { definition: { ...def, limits: { ...def.limits, maxTurns: 1 } } as AgentDefinition });
    await one.p;
    expect(one.requests[0]!.cachePrompt).toBeUndefined();
  });

  it("cached prompt tokens count towards the input limit, and the agent is told what is really left", async () => {
    const d = { ...def, limits: { ...def.limits, maxInputTokens: 5000 } } as AgentDefinition;
    const r = run([{ stop: "tool_use", call: act, cached: 1500 }], { definition: d });
    expect(await r.p).toMatchObject({ status: "failed", reason: "token_limit" });
    expect(r.requests).toHaveLength(2); // 3,010 a turn: over 5,000 after two
    expect(JSON.stringify(r.requests[1]!.messages)).toContain(", 1990 input tokens,");
  });

  it("a resumed run keeps the system prompt it started with, even if the guidance changed meanwhile", async () => {
    let cp: RuntimeState | null = null;
    const first = run([{ stop: "tool_use", call: act }, { stop: "tool_use", call: submit }], { promptAddendum: "old guidance", onCheckpoint: async (s) => void (cp ??= s) });
    await first.p;
    const again = run([{ stop: "tool_use", call: submit }], { promptAddendum: "new guidance", resume: cp });
    await again.p;
    expect(again.requests[0]!.system).toBe(first.requests[0]!.system);
    expect(again.requests[0]!.system).toContain("old guidance");
  });

  // The request is ~3.5 KB. FAKE_PRICES: input 1.25 worst case, output 5 per million, so 1,000 output tokens = $0.005.
  const tight = { remainingBudgetUsd: () => 0.0085 };
  it("counts tokens exactly only when the byte estimate alone would refuse the call", async () => {
    const roomy = run([{ stop: "tool_use", call: submit }], { count: async () => 100 });
    expect((await roomy.p).status).toBe("submitted");
    expect(roomy.counts()).toBe(0);
    const saved = run([{ stop: "tool_use", call: submit }], { ...tight, count: async () => 100 });
    expect((await saved.p).status).toBe("submitted");
    expect(saved.counts()).toBe(1);
  });

  it("still refuses when the exact count does not fit, when counting fails, or when it is not a number", async () => {
    for (const count of [undefined, async () => 1_000_000, async () => { throw new Error("down"); }, async () => NaN, async () => -5000]) {
      const r = run([{ stop: "tool_use", call: submit }], { ...tight, ...(count ? { count } : {}) });
      expect((await r.p).status).toBe("budget_exhausted");
      expect(r.requests).toHaveLength(0);
    }
  });

  it("a busy token counter is a reason to try later, not a spent budget", async () => {
    const r = run([{ stop: "tool_use", call: submit }], { ...tight, count: async () => { throw new ProviderError("overloaded", "busy"); } });
    expect(await r.p).toMatchObject({ status: "failed", reason: "provider_error", retryable: true });
    expect(r.requests).toHaveLength(0);
  });

  it("scans for planted tokens before the prompt is sent to be counted", async () => {
    const guard = { scanValue: () => ({ hint: "h***" }) } as unknown as HoneytokenGuard;
    const r = run([{ stop: "tool_use", call: submit }], { ...tight, count: async () => 1, honeytokens: guard });
    expect(await r.p).toMatchObject({ status: "failed", reason: "honeytoken" });
    expect(r.counts()).toBe(0);
  });
});

it("definitions accept every effort level and refuse others", () => {
  const effort = AgentDefinitionFile.shape.effort;
  for (const e of ["low", "medium", "high", "xhigh", "max", undefined]) expect(effort.safeParse(e).success).toBe(true);
  expect(effort.safeParse("extreme").success).toBe(false);
});
