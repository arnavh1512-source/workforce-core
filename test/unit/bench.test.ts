import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BENCH_TOOLS, Ledger, LimitReached, Meter, prices } from "../../apps/bench/meter.ts";
import { exam } from "../../apps/bench/exam.ts";
import { setup } from "../../apps/bench/run.ts";
import { RunStore } from "../../apps/bench/store.ts";
import { ProviderError, type GenerateRequest, type ModelProvider } from "../../src/providers/types.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "bench-"));
const request = (tools: string[] = []): GenerateRequest => ({ model: "claude-sonnet-5-6", maxOutputTokens: 1000, messages: [{ role: "user", content: [{ type: "text", text: "hello" }] }], tools: tools.map((name) => ({ name, description: name, inputSchema: { type: "object" } })) });
const reply: ModelProvider = { id: "made-up", live: false, generate: async (r) => ({ model: r.model, content: [{ type: "text", text: "ok" }], stopReason: "end", rawStopReason: null, usage: { inputTokens: 100, outputTokens: 50, cacheReadTokens: 300, cacheWriteTokens: 0 }, providerRequestId: null }) };

describe("the session's spending limit", () => {
  it("holds the worst case before the call and writes what it cost after", async () => {
    const file = join(tmp(), "spend.json");
    let during = 0;
    const meter = new Meter(new Ledger(file));
    await meter.wrap("a", { ...reply, generate: async (r) => ((during = new Ledger(file).spentUsd()), reply.generate(r)) }).generate(request());
    const actual = prices.cost("claude-sonnet-5-6", { inputTokens: 100, outputTokens: 50, cacheReadTokens: 300, cacheWriteTokens: 0 });
    expect(during).toBeGreaterThan(prices.cost("claude-sonnet-5-6", { inputTokens: 0, outputTokens: 1000, cacheReadTokens: 0, cacheWriteTokens: 0 }));
    expect(new Ledger(file).spentUsd()).toBeCloseTo(actual, 10);
    expect(meter.totals()).toMatchObject({ turns: 1, costUsd: actual, cacheHitRate: 0.75 });
  });
  it("sends nothing that could pass the limit, over several runs", async () => {
    const file = join(tmp(), "spend.json");
    const full = new Ledger(file);
    full.settle(full.reserve("claude-sonnet-5-6", 9.999), 9.999);
    let sent = 0;
    const meter = new Meter(new Ledger(file));
    await expect(meter.wrap("a", { ...reply, generate: async (r) => (sent++, reply.generate(r)) }).generate(request())).rejects.toThrow(/session limit of \$10.00/);
    expect(sent).toBe(0);
    expect(meter.limitHit).toMatch(/would be passed/);
    expect(() => new Ledger(file, 1).reserve("m", 0)).toThrow(LimitReached);
  });
  it("can be lowered, never raised", () => {
    expect(() => new Ledger("x", 10.01)).toThrow(/between 0 and 10/);
    expect(() => new Ledger("x", Number.NaN)).toThrow();
  });
  it("gives the money back only when the provider did not bill", async () => {
    for (const [kind, kept] of [["rate_limit", false], ["auth", false], ["timeout", true], ["outage", true], ["unknown", true]] as const) {
      const file = join(tmp(), "spend.json");
      const failing: ModelProvider = { ...reply, generate: async () => { throw new ProviderError(kind, "no"); } };
      await expect(new Meter(new Ledger(file)).wrap("a", failing).generate(request())).rejects.toThrow("no");
      expect(new Ledger(file).spentUsd() > 0, kind).toBe(kept);
    }
  });
  it("refuses a file it cannot read instead of counting from zero", () => {
    const file = join(tmp(), "spend.json");
    writeFileSync(file, "not json");
    expect(() => new Ledger(file).reserve("m", 0.1)).toThrow();
  });
  it("waits for no one else's lock for ever", () => {
    const file = join(tmp(), "spend.json");
    writeFileSync(`${file}.lock`, "");
    expect(() => new Ledger(file).reserve("m", 0.1)).toThrow(/locked/);
  }, 20_000);
  it("refuses a model without a known price", async () => {
    await expect(new Meter(new Ledger(join(tmp(), "s.json"))).wrap("a", reply).generate({ ...request(), model: "claude-unknown" })).rejects.toThrow(/no verified price/);
  });
});

describe("no tool that sends", () => {
  it("is offered to a model, whatever a pipeline asks for", async () => {
    let sent = 0;
    const p = new Meter(null).wrap("a", { ...reply, generate: async (r) => (sent++, reply.generate(r)) });
    for (const name of ["send_message", "send_whatsapp", "send_email", "publish_report"]) await expect(p.generate(request([name]))).rejects.toThrow(/does not offer/);
    expect(sent).toBe(0);
    expect([...BENCH_TOOLS].filter((t) => /send|publish|email|whatsapp|pay/i.test(t))).toEqual([]);
  });
});

describe("real AI only with the owner's switch", () => {
  it("is the stand-in without it, even with a key", () => {
    expect(setup(new RunStore(tmp()), { ANTHROPIC_API_KEY: "k" })).toEqual({ real: null, ledger: null });
    expect(setup(new RunStore(tmp()), { WF_AGENTS_REAL_AI: "true", ANTHROPIC_API_KEY: "k" }).real).toBeNull();
  });
  it("needs a key, and always comes with the spending file", () => {
    const dir = tmp();
    expect(() => setup(new RunStore(dir), { WF_AGENTS_REAL_AI: "1" })).toThrow(/ANTHROPIC_API_KEY/);
    const s = setup(new RunStore(dir), { WF_AGENTS_REAL_AI: "1", ANTHROPIC_API_KEY: "made-up" });
    expect(s.ledger!.file).toBe(join(dir, "spend.json"));
    expect(s.ledger!.limitUsd).toBe(10);
  });
  it("never calls a real provider without one", async () => {
    await expect(exam(new RunStore(tmp()), { real: reply, ledger: null }, {})).rejects.toThrow(/spending limit/);
  });
});
