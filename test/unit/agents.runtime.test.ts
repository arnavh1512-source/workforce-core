import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { loadDefinitions, type AgentDefinition } from "../../src/agents/loader.ts";
import { selectModel } from "../../src/agents/model-selector.ts";
import { LeaseLostError, runAgent, type RunOptions, type RuntimeState } from "../../src/agents/runtime.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../src/providers/pricing.ts";
import { ProviderError } from "../../src/providers/types.ts";
import { FAKE_MODEL, FAKE_PRICES, FakeAgentProvider, echoWorker, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { MemoryEventSink, MemoryLedger, ToolGateway } from "../../src/tools/gateway.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import type { ToolAdapter } from "../../src/tools/types.ts";

let effects = 0;
const sendMail: ToolAdapter<{ to: string }> = {
  name: "send_mail", description: "Send a message.", intent: "communicate", inputSchema: z.strictObject({ to: z.string() }),
  requiredPermissions: [], sideEffects: "internal_write", idempotency: "none", outputTrust: "trusted", interruptible: true, timeoutMs: 1000,
  execute: async ({ to }) => ({ sent: to, n: ++effects }),
};
const readWeb: ToolAdapter<{ url: string }> = {
  name: "read_web", description: "Read a page.", intent: "read", inputSchema: z.strictObject({ url: z.string() }),
  requiredPermissions: [], sideEffects: "none", idempotency: "not_applicable", outputTrust: "untrusted", interruptible: true, timeoutMs: 1000,
  execute: async () => "page text",
};
const registry = new ToolRegistry().register(sendMail).register(readWeb);
const defs = await loadDefinitions(join(import.meta.dirname, "../../definitions/agents"), { registry });
const base = defs.get("worker")!;
const worker: AgentDefinition = Object.freeze({
  ...base,
  model: { ...base.model, tiers: { small: FAKE_MODEL, large: "fake-large" }, defaultTier: "small" as const },
  tools: ["send_mail", "read_web"],
  resolvedTools: [sendMail, readWeb] as never,
  retryPolicy: { ...base.retryPolicy, backoff: { baseMs: 100, maxMs: 1000, jitter: "full" as const } },
});

const input = { objective: "o", hardConstraints: ["c"], task: "t", acceptanceCriteria: [{ id: "c1", text: "x" }], inputs: [] };
const ok = { status: "completed", result: "fine" };

function run(behavior: FakeBehavior, over: Partial<RunOptions> & { def?: AgentDefinition; ledger?: MemoryLedger; taintedBy?: string } = {}) {
  const def = over.def ?? worker;
  const provider = new FakeAgentProvider(behavior);
  const session = new ToolGateway(registry, new MemoryEventSink()).openSession(
    { agentId: def.id, projectId: "p", objectiveId: "o", taskId: "task-1", grantedPermissions: new Set(), quarantined: false },
    def.tools, def.outputSchema, { ledger: over.ledger, taintedBy: over.taintedBy ?? null },
  );
  const sleeps: number[] = [];
  const p = runAgent({
    definition: def, input, provider, session, model: selectModel(def), prices: FAKE_PRICES,
    sleep: async (ms) => { sleeps.push(ms); }, random: () => 0.5, ...over,
  });
  return { p, provider, sleeps, session };
}

describe("generic runtime", () => {
  it("add-on F: sends the run's effort (or the definition's) with every model call; none when unset", async () => {
    const seen: Array<string | undefined> = [];
    const { p } = run((t) => (seen.push(t.request.effort), { submit: ok }), { effort: "high" });
    expect((await p).status).toBe("submitted");
    const fromDef = run((t) => (seen.push(t.request.effort), { submit: ok }), { def: { ...worker, effort: "low" } as never });
    await fromDef.p;
    const none = run((t) => (seen.push(t.request.effort), { submit: ok }));
    await none.p;
    expect(seen).toEqual(["high", "low", undefined]);
  });

  it("add-on B: takes one model_api unit from the shared allocator before each model call, with the task's priority", async () => {
    const seen: string[] = [];
    const allocator = { acquire: async (r: string, agent: string, o: { priority?: string }) => void seen.push(`${r}:${agent}:${o.priority}`) };
    const { p } = run((t) => (t.turn === 0 ? { call: [{ name: "read_web", input: { url: "u" } }] } : { submit: ok }), { allocator, priority: "urgent" });
    expect((await p).status).toBe("submitted");
    expect(seen).toEqual(["model_api:worker:urgent", "model_api:worker:urgent"]);
  });

  it("runs a definition to a validated submission and accounts usage and cost", async () => {
    const { p } = run(() => ({ submit: ok }));
    const r = await p;
    expect(r).toMatchObject({ status: "submitted", output: ok, trust: "trusted" });
    expect(r.state.turns).toBe(1);
    expect(r.state.costUsd).toBeGreaterThan(0);
    expect(r.model).toEqual({ provider: "anthropic", model: FAKE_MODEL, tier: "small", justification: null });
  });

  it("shows the agent its budget in the system prompt and after every tool result", async () => {
    let seen: { system?: string; lastText?: string } = {};
    const { p } = run((t) => {
      seen = { system: t.request.system, lastText: t.lastResults.find((x) => x.text)?.text };
      return t.turn === 0 ? { call: [{ name: "read_web", input: { url: "u" } }] } : { submit: ok };
    });
    await p;
    expect(seen.system).toMatch(/Up to 8 model turns and 20 tool calls/);
    expect(seen.system).toMatch(/Up to \$0\.5 in model cost/);
    expect(seen.lastText).toMatch(/^Budget remaining: 7 turns, 19 tool calls, \d+ input tokens, \d+ output tokens, \$0\.\d{4}\.$/);
  });

  it("rejects input that does not match the definition's input schema, without calling the model", async () => {
    const { p, provider } = run(() => ({ submit: ok }), { input: { nope: 1 } });
    expect(await p).toMatchObject({ status: "failed", reason: "invalid_input", retryable: false });
    expect(provider.calls).toBe(0);
  });

  it("re-asks on invalid output (charged to provider attempts), then accepts a valid one", async () => {
    const { p } = run((t) => (t.turn < 2 ? { submit: { status: "done?" } } : { submit: ok }));
    const r = await p;
    expect(r.status).toBe("submitted");
    expect(r.state).toMatchObject({ schemaReasks: 2, providerAttempts: 2, turns: 3 });
  });

  it("gives up after the bounded re-asks: a turn without submit_result counts as invalid too", async () => {
    const { p } = run((t) => (t.turn === 0 ? { text: "I think I'm done" } : { submit: { wrong: true } }));
    const r = await p;
    expect(r).toMatchObject({ status: "failed", reason: "schema_reasks_exhausted", retryable: true });
    expect(r.state.turns).toBe(3);
  });

  it("retries retryable provider failures with full-jitter backoff, honouring retry-after", async () => {
    const fails = [new ProviderError("rate_limit", "slow", { retryAfterMs: 5000 }), new ProviderError("overloaded", "busy")];
    const { p, sleeps } = run(() => (fails.length ? { fail: fails.shift()! } : { submit: ok }));
    const r = await p;
    expect(r.status).toBe("submitted");
    expect(r.state.providerAttempts).toBe(2);
    expect(sleeps).toEqual([5000, 0.5 * 200]); // max(jitter, retry-after); then 0.5 * min(1000, 100 * 2^1)
  });

  it("stops with provider_exhausted when provider attempts run out, and fails fast on non-retryable errors", async () => {
    const a = run(() => ({ fail: new ProviderError("outage", "down") }));
    expect(await a.p).toMatchObject({ status: "provider_exhausted" });
    expect(a.provider.calls).toBe(5);
    const b = run(() => ({ fail: new ProviderError("auth", "bad key") }));
    expect(await b.p).toMatchObject({ status: "failed", reason: "provider_error", retryable: false });
    expect(b.provider.calls).toBe(1);
  });

  it("refuses a call whose worst case could exceed the run's cap or the objective's remaining budget", async () => {
    const tiny = { ...worker, limits: { ...worker.limits, maxCostUsd: 0.00001 } } as AgentDefinition;
    const a = run(() => ({ submit: ok }), { def: tiny });
    expect(await a.p).toMatchObject({ status: "budget_exhausted" });
    expect(a.provider.calls).toBe(0);
    const b = run(() => ({ submit: ok }), { remainingBudgetUsd: () => 0.00001 });
    expect(await b.p).toMatchObject({ status: "budget_exhausted" });
    expect(b.provider.calls).toBe(0);
  });

  it("refuses to run a model without a verified price", async () => {
    const { p, provider } = run(() => ({ submit: ok }), { prices: new PriceTable(ANTHROPIC_PRICES) });
    expect(await p).toMatchObject({ status: "failed", reason: "internal_error", retryable: false });
    expect(provider.calls).toBe(0);
  });

  it("enforces the turn limit and the tool-call limit", async () => {
    const a = run(() => ({ call: [{ name: "read_web", input: { url: "u" } }] }));
    expect(await a.p).toMatchObject({ status: "failed", reason: "turn_limit" });
    expect(a.provider.calls).toBe(8);
    const many = Array.from({ length: 25 }, () => ({ name: "read_web", input: { url: "u" } }));
    let results: string[] = [];
    const b = run((t) => {
      if (t.turn === 1) results = t.lastResults.map((x) => x.content);
      return t.turn === 0 ? { call: many } : { submit: ok };
    });
    expect((await b.p).state.toolCalls).toBe(20);
    expect(results.filter((c) => c.includes("Tool call limit (20) reached"))).toHaveLength(5);
  });

  it("stops on cancellation and on its own timeout, distinguishing the two", async () => {
    const ac = new AbortController();
    const a = run(() => ({ hang: true }), { signal: ac.signal });
    setTimeout(() => ac.abort("cancelled"), 20);
    expect((await a.p).status).toBe("cancelled");
    const fast = { ...worker, timeoutMs: 30 } as AgentDefinition;
    expect((await run(() => ({ hang: true }), { def: fast }).p).status).toBe("timeout");
  });

  it("checkpoints after every model response, and stops at once when the lease is lost", async () => {
    const cps: RuntimeState[] = [];
    const a = run((t) => (t.turn === 0 ? { call: [{ name: "read_web", input: { url: "u" } }] } : { submit: ok }), { onCheckpoint: async (s) => void cps.push(s) });
    await a.p;
    expect(cps.map((c) => c.turns)).toEqual([1, 2]);
    const b = run(() => ({ call: [{ name: "send_mail", input: { to: "x" } }] }), { onCheckpoint: async () => { throw new LeaseLostError(); } });
    const before = effects;
    expect((await b.p).status).toBe("lost");
    expect(effects).toBe(before); // nothing ran after the lease was lost
  });

  it("resumes from a checkpoint by re-issuing the pending call; the ledger prevents a second effect", async () => {
    const ledger = new MemoryLedger();
    let crashed: RuntimeState | null = null;
    const first = run((t) => (t.turn === 0 ? { call: [{ name: "send_mail", input: { to: "bob" } }] } : { hang: true }), {
      ledger,
      onCheckpoint: async (s) => { if (s.turns === 1) crashed = s; },
      def: { ...worker, timeoutMs: 200 } as AgentDefinition,
    });
    const before = effects;
    await first.p; // turn 0 sent the mail; turn 1 hangs until the timeout ("crash")
    expect(effects).toBe(before + 1);
    const resumed = run(() => ({ submit: ok }), { ledger, resume: crashed });
    expect((await resumed.p).status).toBe("submitted");
    expect(effects).toBe(before + 1); // replayed from the ledger, not sent again
  });

  it("a session restored from a tainted checkpoint keeps write tools disabled", async () => {
    let result = "";
    const { p } = run((t) => {
      if (t.turn === 1) result = t.lastResults[0]!.content;
      return t.turn === 0 ? { call: [{ name: "send_mail", input: { to: "x" } }] } : { submit: ok };
    }, { taintedBy: "read_web" });
    const r = await p;
    expect(result).toMatch(/"code":"tainted"/);
    expect(r).toMatchObject({ status: "submitted", trust: "untrusted" });
  });
});

describe("model selection and pricing", () => {
  it("a costlier tier than the default needs a justification, which is recorded", () => {
    expect(() => selectModel(worker, { tier: "large" })).toThrow(/needs a justification/);
    expect(selectModel(worker, { tier: "large", justification: "long multi-file reasoning failed at small" })).toMatchObject({ model: "fake-large", justification: "long multi-file reasoning failed at small" });
  });

  it("prices Haiku 5.5 by prompt length, with the verified rates", () => {
    const t = new PriceTable(ANTHROPIC_PRICES);
    const u = (input: number, output: number) => ({ inputTokens: input, outputTokens: output, cacheReadTokens: 0, cacheWriteTokens: 0 });
    expect(t.cost("claude-haiku-5-5", u(100_000, 0))).toBeCloseTo(0.01); // $0.10/MTok up to 100K prompt tokens
    expect(t.cost("claude-haiku-5-5", u(1_000_000, 0))).toBeCloseTo(0.5); // a 1M-token prompt is on the higher card
    expect(t.cost("claude-haiku-5-5", u(0, 1_000_000))).toBeCloseTo(0.5);
    expect(t.cost("claude-haiku-5-5", u(100_000, 1000))).toBeCloseTo(0.0105);
    expect(t.cost("claude-haiku-5-5", u(100_001, 1000))).toBeCloseTo(0.0525005);
    expect(() => t.cost("claude-unknown", u(1, 1))).toThrow(/no verified price/);
  });
});
