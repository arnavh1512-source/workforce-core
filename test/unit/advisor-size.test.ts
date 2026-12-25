import { describe, expect, it } from "vitest";
import { advise, type AdvisorDeps } from "../../domains/diagnosis/src/advisor/run.ts";
import { LEVEL_FOR, MODEL_FOR, type Size } from "../../domains/diagnosis/src/advisor/size.ts";
import { HoneytokenGuard } from "../../src/core/honeytokens.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../src/providers/pricing.ts";
import { ProviderError, type ModelProvider } from "../../src/providers/types.ts";
import { MemorySpend } from "../../src/quality/spend.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { MemoryEventSink } from "../../src/tools/gateway.ts";

/** Each request runs on the model that fits it (ADR-0067). */
const HAIKU = "claude-haiku-5-5", SONNET = "claude-sonnet-5-6", OPUS = "claude-opus-5-6";
const line = (text: string) => ({ text, cites: [], suggestion: false });
const good = { kind: "delivered", title: "Answer", short: { answer: line("Yes, you can."), actions: [] }, sections: [], question: null, missing: [] };
/** An amount nobody worked out: the checks refuse it every time. */
const bad = { ...good, short: { answer: line("You made ₹9,99,999 last month."), actions: [] } };

function world(size: Size | "broken", answer: (model: string) => unknown | Error, over: Partial<AdvisorDeps> = {}) {
  const used: string[] = [], asked: unknown[] = [];
  const act = (model: string): FakeBehavior => (t) => {
    if ("files" in t.input) return asked.push(t.input), { submit: size === "broken" ? { size: "enormous" } : { size, why: "made up" } };
    if ("answer" in t.input) return { submit: { mistakes: [] } };
    if (used.at(-1) !== model) used.push(model);
    return { submit: answer(model) };
  };
  const provider = (): ModelProvider => ({
    id: "scripted", live: false,
    generate: async (r, o) => {
      const fails = !JSON.stringify(r.messages).includes('\\"files\\"') && answer(r.model) instanceof Error;
      if (fails) throw used.push(r.model), answer(r.model);
      return new FakeAgentProvider(act(r.model)).generate(r, o);
    },
  });
  const deps: AdvisorDeps = { project: "p", company: "Made-up Co", prices: new PriceTable(ANTHROPIC_PRICES), honeytokens: new HoneytokenGuard([]), audit: new MemoryEventSink(), spend: new MemorySpend(), provider, fit: true, ...over };
  return { used, asked, run: () => advise(deps, { request: "Can we open a second shop?", today: "2026-12-24", files: [], role: "You are the head of Finance." }) };
}

describe("the model that fits the work", () => {
  it.each([["quick", HAIKU, "entry"], ["normal", SONNET, "mid"], ["hard", OPUS, "senior"]] as const)("a %s request runs on %s, once", async (size, model, level) => {
    const w = world(size, () => good);
    expect(await w.run()).toMatchObject({ status: "delivered", size });
    expect(w.used).toEqual([model]);
    expect(LEVEL_FOR[size]).toBe(level);
    // The size is judged from the request and the role; of the files only how many there are.
    expect(w.asked).toEqual([{ request: "Can we open a second shop?", role: "You are the head of Finance.", files: 0 }]);
  });
  it("a quick answer that does not get past the checks is done again on the usual model", async () => {
    const w = world("quick", (m) => (m === HAIKU ? bad : good));
    expect(await w.run()).toMatchObject({ status: "delivered", problems: [], size: "normal" });
    expect(w.used).toEqual([HAIKU, SONNET]);
  });
  it("a company whose account cannot use the large model still gets its answer", async () => {
    const w = world("hard", (m) => (m === OPUS ? new ProviderError("invalid_request", "this model needs 30-day data retention") : good));
    expect(await w.run()).toMatchObject({ status: "delivered", size: "normal" });
    expect([...new Set(w.used)]).toEqual([OPUS, SONNET]);
  });
  it("when the size cannot be told, it is a normal request", async () => {
    const w = world("broken", () => good);
    expect(await w.run()).toMatchObject({ size: "normal" });
    expect(w.used).toEqual([SONNET]);
  });
  it("nothing is tried again once agents are stopped or the money is up", async () => {
    let stopped = false;
    const stopping = world("quick", () => ((stopped = true), bad), { stopped: async () => stopped });
    await stopping.run();
    expect(stopping.used).toEqual([HAIKU]);
    const poor = world("hard", () => good, { spend: new MemorySpend(0.05) });
    expect(await poor.run()).toMatchObject({ status: "failed", reason: expect.stringContaining("spend_cap") });
    expect(poor.used).toEqual([]);
  });
  it("a named model is used as it is, and nobody is asked for the size", async () => {
    const w = world("hard", () => good, { model: { model: HAIKU, tier: "small", justification: "a comparison" } });
    await w.run();
    expect([w.used, w.asked]).toEqual([[HAIKU], []]);
  });
  it("only the hard work may cost more than the agent's own limit", () => {
    expect([MODEL_FOR.quick?.maxCostUsd, MODEL_FOR.normal, MODEL_FOR.hard?.maxCostUsd]).toEqual([undefined, null, 3]);
  });
});
