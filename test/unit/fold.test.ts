import { describe, expect, it } from "vitest";
import { foldTest, SynthesizingProvider, type FoldCase, type Variant } from "../../src/quality/fold.ts";
import { FAKE_MODEL, FAKE_PRICES, FakeAgentProvider, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import type { GenerateRequest, ModelProvider } from "../../src/providers/types.ts";

/**
 * Add-on D: the fold test runs a proposed sub-agent design against the folded
 * (single-loop) version on the replay provider, from synthesized cassettes.
 */
const req = (system: string, text: string): GenerateRequest => ({
  model: FAKE_MODEL, system, maxOutputTokens: 200,
  messages: [{ role: "user", content: [{ type: "text", text: `Your task input, as JSON:\n${JSON.stringify({ text })}` }] }],
});
async function ask(p: ModelProvider, system: string, text: string): Promise<{ text: string; cost: number }> {
  const r = await p.generate(req(system, text));
  const out = r.content.map((x) => (x.type === "text" ? x.text : "")).join("");
  return { text: out, cost: FAKE_PRICES.cost(FAKE_MODEL, r.usage) };
}
/** Two agents: one adds, one judges. */
const subAgent: Variant = async (p, c) => {
  const a = await ask(p, "You add numbers.", c.input);
  const b = await ask(p, "You judge totals against 100.", a.text);
  return { output: `${a.text} ${b.text}`, calls: 2, costUsd: a.cost + b.cost };
};
/** One loop does both. */
const folded: Variant = async (p, c) => {
  const a = await ask(p, "You add numbers and judge the total against 100.", c.input);
  return { output: a.text, calls: 1, costUsd: a.cost };
};
const CASES: FoldCase[] = [
  { id: "c1", input: "40, 70" },
  { id: "c2", input: "10, 20" },
  { id: "c3", input: "99, 2" },
];
const total = (s: string) => s.split(",").reduce((a, x) => a + Number(x), 0);
const score = (c: FoldCase, out: string) => {
  const t = total(c.input);
  return (out.includes(`Total: ${t}`) ? 0.5 : 0) + (out.includes(t > 100 ? "above 100" : "not above 100") ? 0.5 : 0);
};
const text = (s: string) => ({ text: s });
const subBehaviour: FakeBehavior = (t) => {
  const input = t.input.text as string;
  if ((t.request.system ?? "").startsWith("You add")) return text(`Total: ${total(input)}`);
  const n = Number(/Total: (\d+)/.exec(input)?.[1]);
  return text(n > 100 ? "above 100" : "not above 100");
};
const foldedGood: FakeBehavior = (t) => {
  const n = total(t.input.text);
  return text(`Total: ${n}, ${n > 100 ? "above 100" : "not above 100"}`);
};
const foldedForgets: FakeBehavior = (t) => text(`Total: ${total(t.input.text)}`); // one loop drops the judging step

async function cassette(behaviour: FakeBehavior, run: Variant, note: string) {
  const p = new SynthesizingProvider(new FakeAgentProvider(behaviour));
  for (const c of CASES) await run(p, c);
  return p.cassette(note);
}

describe("add-on D: the fold test", () => {
  it("folds a sub-agent in when one loop scores as well (cheaper, fewer calls)", async () => {
    const d = await foldTest({
      cases: CASES, score,
      subAgent: { run: subAgent, cassette: await cassette(subBehaviour, subAgent, "sub-agent design") },
      folded: { run: folded, cassette: await cassette(foldedGood, folded, "folded design") },
    });
    expect(d.keepSubAgent).toBe(false);
    expect(d.folded.score.runs).toHaveLength(3); // at least 3 runs, on fresh replays
    expect(d.subAgent.calls).toBe(6);
    expect(d.folded.calls).toBe(3);
    expect(d.reasons[0]).toMatch(/^fold it in/);
  });

  it("keeps the sub-agent only when the folded version scores worse", async () => {
    const d = await foldTest({
      cases: CASES, score, runs: 4,
      subAgent: { run: subAgent, cassette: await cassette(subBehaviour, subAgent, "sub-agent design") },
      folded: { run: folded, cassette: await cassette(foldedForgets, folded, "folded design") },
    });
    expect(d.keepSubAgent).toBe(true);
    expect(d.subAgent.score.mean).toBe(1);
    expect(d.folded.score.mean).toBe(0.5);
    expect(d.folded.score.runs).toHaveLength(4);
  });

  it("runs on the replay provider: synthesized cassettes, never a live provider", async () => {
    const c = await cassette(foldedGood, folded, "x");
    expect(c.provenance).toBe("synthesized");
    expect(() => new SynthesizingProvider({ id: "live", live: true, generate: async () => { throw new Error("no"); } })).toThrow(/fakes only/);
    // A design that asks something the cassette does not hold fails: replay never invents an answer.
    await expect(foldTest({ cases: [{ id: "new", input: "1, 1" }], score, subAgent: { run: subAgent, cassette: c }, folded: { run: folded, cassette: c } })).rejects.toThrow(/no cassette entry/);
  });
});
