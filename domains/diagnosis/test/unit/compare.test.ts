import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { selectModel } from "../../../../src/agents/model-selector.ts";
import type { AgentDefinition } from "../../../../src/agents/loader.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../../../src/providers/pricing.ts";
import { ProviderError, type GenerateRequest, type GenerateResponse, type ModelProvider } from "../../../../src/providers/types.ts";
import { FakeAgentProvider } from "../../../../src/testing/fake-agents.ts";
import { fileName, LIVE_PROVIDER, main, parse } from "../../src/cli/compare.ts";
import { comparePair, estimates, FAKE_LABEL, goldenCases, judge, LIVE_LABEL, renderComparison, runComparison, summarise, type BusinessRun, type CompareOptions, type Comparison, type MixResult } from "../../src/evals/compare.ts";
import { agentCost, ASSUMPTIONS, estimateMix, roleLimits } from "../../src/evals/estimate.ts";
import { runExample } from "../../src/evals/golden.ts";
import { isSingleModel, MIXES } from "../../src/evals/mixes.ts";
import { confirmationFor, LiveRefusedError, MeteredProvider, SpendLedger, type LiveApproval, type MeteredCall } from "../../src/evals/spend.ts";
import { carefulTeam } from "../../src/fakes/agents.ts";
import { ROLES, type Role } from "../../src/team/outputs.ts";

// Whole comparisons run here, on a machine that may be busy.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const prices = new PriceTable(ANTHROPIC_PRICES);
const two = goldenCases().slice(0, 2);
const haiku = MIXES["all-haiku"]!, mix = MIXES["plan-mix"]!, opus = MIXES["all-opus"]!, sonnet = MIXES["all-sonnet"]!;
const NONE = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };

/** Scripted agents that call themselves live, to test the gates. Nothing real is reached. */
function pretendLive(o: { seen?: GenerateRequest[]; before?: (q: GenerateRequest) => void } = {}) {
  const seen = o.seen ?? [];
  const providerFor = (role: Role): ModelProvider => {
    const fake = new FakeAgentProvider(carefulTeam[role]());
    return { id: "pretend", live: true, countTokens: async (q) => Math.ceil(JSON.stringify(q).length / 3), generate: async (q, opt) => { seen.push(q); o.before?.(q); return fake.generate(q, opt); } };
  };
  return { seen, providerFor };
}
/** 1 mix, 2 businesses, 3 runs, and everything the owner must give. */
const approved = (capUsd = 5, runs = 6): LiveApproval => ({ live: true, capUsd, ownerConfirmation: confirmationFor(capUsd, runs) });

describe("the mixes are data", () => {
  it("name a priced model, an effort and a reason for every role, and match the plan", () => {
    expect(Object.keys(MIXES)).toEqual(["all-haiku", "plan-mix", "all-opus", "all-sonnet"]);
    for (const [id, m] of Object.entries(MIXES)) {
      expect(m.id).toBe(id);
      expect(Object.keys(m.roles).sort()).toEqual([...ROLES].sort());
      for (const r of Object.values(m.roles)) expect([prices.has(r.model), !!r.effort, !!r.justification.trim()]).toEqual([true, true, true]);
    }
    expect(Object.fromEntries(ROLES.map((r) => [r, `${mix.roles[r].model} ${mix.roles[r].effort}`]))).toEqual({
      analyst: "claude-haiku-5-5 high", consolidator: "claude-haiku-5-5 high", challenger: "claude-opus-5-6 medium", verifier: "claude-opus-5-6 medium", synthesiser: "claude-opus-5-6 medium",
    });
    expect([haiku, mix, opus, sonnet].map(isSingleModel)).toEqual([true, false, true, true]);
  });
  it("leave the definitions on the owner's models: a mix applies to one run only", () => {
    const sonnetRoles: Role[] = ["analyst", "consolidator"];
    for (const r of ROLES) {
      const d = JSON.parse(readFileSync(join(import.meta.dirname, `../../agents/${r}.json`), "utf8"));
      expect([d.model.tiers, d.model.defaultTier]).toEqual(sonnetRoles.includes(r) ? [{ medium: "claude-sonnet-5-6" }, "medium"] : [{ large: "claude-opus-5-6" }, "large"]);
    }
  });
});

describe("selectModel with a named model", () => {
  const def = { id: "a", model: { provider: "anthropic", tiers: { small: "claude-haiku-5-5" }, defaultTier: "small" } } as unknown as AgentDefinition;
  it("needs a reason, even when the caller calls a large model small, and records it", () => {
    expect(() => selectModel(def, { model: "claude-opus-5-6", tier: "small" })).toThrow(/needs a justification/);
    expect(() => selectModel(def, { model: "claude-opus-5-6", tier: "large", justification: "  " })).toThrow(/needs a justification/);
    expect(selectModel(def, opus.roles.verifier)).toEqual({ provider: "anthropic", model: "claude-opus-5-6", tier: "large", justification: opus.roles.verifier.justification });
    expect(selectModel(def, { model: "claude-haiku-5-5" })).toEqual(selectModel(def));
  });
});

describe("one business on a mix", () => {
  it("sends each role's model and effort, and records them with the reason", async () => {
    const seen: Array<[Role, GenerateRequest]> = [];
    const r = await runExample(two[0]!, carefulTeam, {
      models: mix.roles,
      providerFor: (role) => { const f = new FakeAgentProvider(carefulTeam[role]()); return { id: "f", live: false, countTokens: async () => 1000, generate: (q) => (seen.push([role, q]), f.generate(q)) }; },
    });
    expect(r.ok).toBe(true);
    expect(new Set(seen.map(([role]) => role)).size).toBeGreaterThan(2);
    for (const [role, q] of seen) expect([q.model, q.effort]).toEqual([mix.roles[role].model, mix.roles[role].effort]);
    // The verifier's own model is what the mix names, so nothing needs justifying; the analyst's is not.
    const v = r.agentRuns.find((a) => a.role === "verifier")!;
    expect(v).toMatchObject({ effort: "medium", status: "submitted", model: { model: "claude-opus-5-6", tier: "large", justification: null } });
    const a = r.agentRuns.find((x) => x.role === "analyst")!;
    expect(a).toMatchObject({ effort: "high", model: { model: "claude-haiku-5-5", tier: "small", justification: mix.roles.analyst.justification } });
  });
  it("without a mix, nothing changes", async () => {
    const r = await runExample(two[0]!);
    expect(new Set(r.agentRuns.map((a) => `${a.role} ${a.model.model} ${a.effort} ${a.model.justification}`))).toEqual(new Set([
      "analyst claude-sonnet-5-6 medium null", "consolidator claude-sonnet-5-6 medium null", "challenger claude-opus-5-6 medium null",
      "verifier claude-opus-5-6 medium null", "synthesiser claude-opus-5-6 medium null",
    ].filter((line) => r.agentRuns.some((a) => line.startsWith(`${a.role} `)))));
  });
  it("a cost cap in the mix replaces the definition's, for that run", async () => {
    const run = (maxCostUsd: number) => runExample(two[0]!, carefulTeam, { models: { analyst: { ...haiku.roles.analyst, maxCostUsd } } });
    expect((await run(0.0001)).agentRuns[0]!.status).toBe("budget_exhausted");
    expect((await run(0.25)).ok).toBe(true);
  });
});

describe("the dry run", () => {
  let c: Comparison;
  beforeAll(async () => { c = await runComparison({ cases: two }); });
  it("runs every mix at least 3 times on every business, and passes with the careful team", () => {
    expect(c.mixes.map((m) => [m.id, m.tried, m.planned, m.passed, m.finished, m.complete])).toEqual(Object.keys(MIXES).map((id) => [id, 6, 6, 6, 6, true]));
    expect(goldenCases()).toHaveLength(12);
  });
  it("is labelled as fakes, in Markdown and in JSON, and never judged", () => {
    expect([c.label, c.live, c.verdict.judged]).toEqual([FAKE_LABEL, false, false]);
    expect(FAKE_LABEL).toBe("fakes: not a benchmark");
    const md = renderComparison(c);
    expect(md.split("\n")[0]).toContain(FAKE_LABEL);
    expect(md).toContain("not money spent");
    expect(md).not.toMatch(/beats every|Do not keep/);
  });
  it("the role costs add up to the mix, and the mixes to the total", () => {
    for (const m of c.mixes) expect(m.perRole.reduce((n, r) => n + r.costUsd, 0)).toBeCloseTo(m.costUsd, 9);
    expect(c.mixes.reduce((n, m) => n + m.costUsd, 0)).toBeCloseTo(c.spentUsd, 9);
    // Same scripted usage, so the costs differ only by price: Opus is twice Sonnet.
    expect(c.mixes[2]!.costUsd / c.mixes[3]!.costUsd).toBeCloseTo(2, 6);
  });
  it("refuses fewer than 3 runs, and a cap per agent that is not above zero", async () => {
    await expect(runComparison({ cases: two, runs: 2 })).rejects.toThrow(/at least 3 runs/);
    for (const agentCapUsd of [0, -1, NaN, Infinity]) await expect(runComparison({ cases: two, agentCapUsd })).rejects.toThrow(/above zero/);
  });
});

describe("a live provider is refused", () => {
  const attempt = async (o: CompareOptions) => {
    const { seen, providerFor } = pretendLive();
    const error = await runComparison({ mixes: [haiku], cases: two, providerFor, ...o }).then(() => null, (e: unknown) => e);
    return { calls: seen.length, error };
  };
  const ok = approved();
  it.each<[string, CompareOptions, RegExp]>([
    ["with no approval at all", {}, /--live/],
    ["without the flag", { approval: { ...ok, live: false } }, /--live/],
    ["without a cap", { approval: { ...ok, capUsd: null } }, /spend cap/],
    ["with a cap of zero", { approval: { live: true, capUsd: 0, ownerConfirmation: confirmationFor(0, 6) } }, /spend cap/],
    ["with an endless cap", { approval: { live: true, capUsd: Infinity, ownerConfirmation: confirmationFor(Infinity, 6) } }, /spend cap/],
    ["without the owner's words", { approval: { ...ok, ownerConfirmation: null } }, /owner's own confirmation/],
    ["with words such as yes", { approval: { ...ok, ownerConfirmation: "yes" } }, /owner's own confirmation/],
    ["with words for a smaller cap", { approval: { ...ok, ownerConfirmation: confirmationFor(4, 6) } }, /owner's own confirmation/],
    ["with words for fewer runs", { approval: { ...ok, ownerConfirmation: confirmationFor(5, 5) } }, /owner's own confirmation/],
    ["with a cap per agent the words do not name", { approval: ok, agentCapUsd: 0.5 }, /owner's own confirmation/],
    ["when the expected cost is above the cap", { approval: approved(0.01) }, /expected cost/],
    ["when the cap per agent would stop the model", { mixes: [opus], agentCapUsd: 0.25, approval: { live: true, capUsd: 50, ownerConfirmation: confirmationFor(50, 6, 0.25) } }, /--agent-cap-usd of at least 0\.\d\d/],
  ])("%s, before any call", async (_, o, why) => {
    const r = await attempt(o);
    expect(r.error).toBeInstanceOf(LiveRefusedError);
    expect((r.error as Error).message).toMatch(why);
    expect(r.calls).toBe(0);
  });
  it("one live role among fakes is enough to refuse", async () => {
    const live = pretendLive();
    const providerFor = (r: Role) => (r === "synthesiser" ? live.providerFor(r) : new FakeAgentProvider(carefulTeam[r]()));
    await expect(runComparison({ mixes: [haiku], cases: two, providerFor })).rejects.toThrow(LiveRefusedError);
    expect(live.seen).toHaveLength(0);
  });
  it("with everything given it runs, is labelled as real, and saves after every business", async () => {
    const saved: number[] = [];
    const { providerFor } = pretendLive();
    const c = await runComparison({ mixes: [haiku], cases: two, providerFor, approval: ok, onProgress: (p) => void saved.push(p.businessRuns.length) });
    expect([c.label, c.live, c.stopped]).toEqual([LIVE_LABEL, true, null]);
    expect(saved.at(-1)).toBe(6);
    expect(saved).toHaveLength(6);
    expect(JSON.stringify(c)).not.toContain("I, the owner");
  });
  it("Opus runs once the owner has approved a higher cap per agent", async () => {
    const { seen, providerFor } = pretendLive();
    const c = await runComparison({ mixes: [opus], cases: two, providerFor, agentCapUsd: 0.5, approval: { live: true, capUsd: 50, ownerConfirmation: confirmationFor(50, 6, 0.5) } });
    expect(c.mixes[0]!.passed).toBe(6);
    expect(seen.length).toBeGreaterThan(0);
  });
});

describe("the total spend cap", () => {
  it("holds across all mixes: the comparison stops, and the cut business counts as neither pass nor failure", async () => {
    let calls = 0;
    const providerFor = (r: Role): ModelProvider => { const f = new FakeAgentProvider(carefulTeam[r]()); return { id: "f", live: false, generate: (q) => (calls++, f.generate(q)) }; };
    const c = await runComparison({ cases: two, providerFor, mixes: [haiku, sonnet], approval: { live: false, capUsd: 0.3, ownerConfirmation: null } });
    expect(c.stopped).toMatch(/total spend cap/);
    expect(c.spentUsd).toBeLessThanOrEqual(0.3);
    const inResults = c.businessRuns.reduce((n, b) => n + b.costUsd, 0);
    expect(c.spentUsd).toBeGreaterThan(inResults);
    expect(c.businessRuns.length).toBeLessThan(12);
    expect(c.businessRuns.every((b) => b.passed)).toBe(true);
    expect(c.mixes.some((m) => !m.complete)).toBe(true);
    expect(judge(c.mixes, true)).toMatchObject({ judged: false, why: expect.stringContaining("not every run was made") });
    expect(renderComparison(c)).toContain("Stopped early");
    const before = calls;
    await new Promise((r) => setTimeout(r, 20));
    expect(calls).toBe(before);
  });
  it("counts calls in flight, and never reopens", () => {
    const l = new SpendLedger(1);
    expect([l.reserve(0.6), l.reserve(0.6)]).toEqual([true, false]);
    l.settle(0.6, 0.1);
    expect([l.spentUsd, l.reserve(0.9)]).toEqual([0.1, true]);
    l.settle(0.9, 0, 0.9);
    expect(l.reserve(0.01)).toBe(false);
    l.stop("a"); l.stop("b");
    expect(l.stopped).toBe("a");
    const roomy = new SpendLedger(10);
    roomy.stop("a");
    expect(roomy.reserve(0.01)).toBe(false);
    for (const bad of [0, -1, NaN]) expect(() => new SpendLedger(bad)).toThrow();
  });

  const q: GenerateRequest = { model: "claude-opus-5-6", messages: [{ role: "user", content: [{ type: "text", text: "x".repeat(3000) }] }], maxOutputTokens: 1000 };
  const reply: GenerateResponse = { model: "claude-opus-5-6", content: [], stopReason: "end", rawStopReason: null, usage: { inputTokens: 100, outputTokens: 10, cacheReadTokens: 1000, cacheWriteTokens: 200 }, providerRequestId: null };
  const meter = (generate: () => Promise<GenerateResponse>, cap = 10, countTokens?: () => Promise<number>) => {
    const ledger = new SpendLedger(cap), calls: MeteredCall[] = [];
    let t = 0;
    return { ledger, calls, p: new MeteredProvider({ inner: { id: "x", live: false, generate, ...(countTokens ? { countTokens } : {}) }, role: "analyst", ledger, prices, calls, now: () => (t += 50) }) };
  };
  it("records tokens, cache reads and writes, cost and time of a call", async () => {
    const m = meter(async () => reply);
    await m.p.generate(q);
    const cost = (100 * 4 + 10 * 20 + 1000 * 0.2 + 200 * 5) / 1e6;
    expect(m.calls).toEqual([{ role: "analyst", model: q.model, usage: reply.usage, costUsd: expect.closeTo(cost, 12), unknownUsd: 0, ms: 50 }]);
    expect(m.ledger.spentUsd).toBeCloseTo(cost, 12);
  });
  it("a call that may have been billed counts at its worst case; one refused at the door counts nothing", async () => {
    for (const [kind, billed] of [["timeout", true], ["unknown", true], ["malformed_response", true], ["rate_limit", false], ["overloaded", false]] as const) {
      const m = meter(async () => { throw new ProviderError(kind, "no"); });
      await expect(m.p.generate(q)).rejects.toThrow("no");
      expect(m.ledger.unknownUsd > 0.02, kind).toBe(billed);
      expect(m.ledger.stopped).toBeNull();
    }
  });
  it("a refused account stops everything: later calls never reach the provider", async () => {
    let n = 0, counted = 0;
    const m = meter(async () => { n++; throw new ProviderError("auth", "no"); }, 10, async () => ++counted);
    await expect(m.p.generate(q)).rejects.toThrow("no");
    await expect(m.p.generate(q)).rejects.toThrow(/refused the account/);
    expect([n, counted]).toEqual([1, 0]);
  });
  it("asks for the real token count before stopping on the byte estimate", async () => {
    let n = 0;
    const send = async () => (n++, reply);
    await meter(send, 0.03, async () => 500).p.generate(q);
    expect(n).toBe(1);
    const failing = meter(send, 0.03, async () => { throw new Error("down"); });
    await expect(failing.p.generate(q)).rejects.toThrow(/total spend cap/);
    expect(n).toBe(1);
  });
});

/** Results by hand: passes and cost of each of 3 runs of 12 businesses. All are finished unless told. */
const result = (m: typeof haiku, passes: number[], costs: number[], over: Partial<BusinessRun> = {}): MixResult => summarise(m, passes.flatMap((p, run) =>
  Array.from({ length: 12 }, (_, i): BusinessRun => ({ mix: m.id, run, caseId: `c${i}`, finished: true, passed: i < p, failure: i < p ? null : "finished, but the report was wrong", problems: [], latencyMs: 1000 * (run + 1), costUsd: costs[run]! / 12, unknownUsd: 0, calls: [], ...(i < p ? {} : over) }))), 3, 12);

describe("results per mix", () => {
  it("the cost per finished report includes what failed runs cost; pass rate and time have a spread", () => {
    const r = result(haiku, [12, 9, 6], [1.2, 1.2, 1.2], { finished: false, failure: "analyst: refusal", problems: ["declined"] });
    expect(r).toMatchObject({ finished: 27, passed: 27, tried: 36, failures: [{ reason: "analyst: refusal", count: 9, example: "declined", cases: ["c9", "c10", "c11", "c6", "c7", "c8"] }] });
    expect(r.costPerFinishedUsd).toBeCloseTo(3.6 / 27, 9);
    expect(r.costPerFinished!.runs.map((x) => +x.toFixed(4))).toEqual([0.1, 0.1333, 0.2]);
    expect(r.passRate.mean).toBeCloseTo(0.75, 9);
    expect(r.passRate.spread).toBeCloseTo(0.5, 9);
    expect(r.latencyS).toMatchObject({ mean: 2, spread: 2 });
  });
  it("a mix that finished nothing has no cost per report, and never beats one that did", () => {
    const none = result(opus, [0, 0, 0], [1, 1, 1], { finished: false, failure: "analyst: refusal" });
    expect([none.costPerFinishedUsd, none.costPerFinished]).toEqual([null, null]);
    expect(comparePair(none, result(haiku, [6, 6, 6], [9, 9, 9]))).toMatchObject({ cost: "worse", beats: false });
  });
  it("failures are grouped by the agent and reason that ended the run", async () => {
    const providerFor = (r: Role): ModelProvider => (r === "analyst" ? { id: "f", live: false, generate: async (x) => ({ model: x.model, content: [], stopReason: "refusal", rawStopReason: null, usage: { ...NONE, inputTokens: 1000 }, providerRequestId: null }) } : new FakeAgentProvider(carefulTeam[r]()));
    const m = (await runComparison({ mixes: [haiku], cases: two, providerFor })).mixes[0]!;
    expect(m.failures).toMatchObject([{ reason: "analyst: refusal", count: 6, cases: two.map((x) => x.id) }]);
    expect([m.finished, m.passed, m.costPerFinishedUsd]).toEqual([0, 0, null]);
    expect(m.costUsd).toBeGreaterThan(0);
  });
});

describe("the verdict", () => {
  const singles = [result(haiku, [6, 6, 6], [1, 1.1, 1]), result(opus, [11, 11, 11], [30, 31, 30]), result(sonnet, [8, 8, 8], [15, 15, 16])];
  it("keeps the mix only if it beats every single-model option", () => {
    const good = judge([...singles.slice(1), result(haiku, [6, 6, 6], [20, 20, 21]), result(mix, [11, 11, 11], [10, 10, 11])], true);
    expect(good).toMatchObject({ judged: true, keep: ["plan-mix"] });
    // Better than Haiku on pass rate but dearer: not a win, and it says why.
    const dearer = judge([...singles, result(mix, [11, 11, 11], [10, 10, 11])], true);
    expect(dearer).toMatchObject({ judged: true, keep: [] });
    expect(dearer.judged && dearer.text[0]).toBe("Do not keep plan-mix: it does not beat all-haiku (pass rate: better; cost: worse).");
  });
  it("claims no winner when the difference is within the spread, or is a single business", () => {
    const a = result(mix, [11, 7, 9], [10, 14, 12]), b = result(sonnet, [9, 6, 6], [12, 15, 13]);
    expect(comparePair(a, b)).toMatchObject({ passRate: "no real difference", cost: "no real difference", beats: false });
    expect(comparePair(result(mix, [9, 9, 9], [1, 1, 1]), result(sonnet, [8, 8, 8], [1, 1, 1]))).toMatchObject({ passRate: "no real difference", beats: false });
    expect(comparePair(result(mix, [10, 10, 10], [1, 1, 1]), result(sonnet, [8, 8, 8], [1, 1, 1]))).toMatchObject({ passRate: "better", beats: true });
    const same = judge([haiku, opus, sonnet, mix].map((m) => result(m, [9, 9, 9], [1, 1, 1])), true);
    expect(same).toMatchObject({ judged: true, keep: [] });
    expect(same.judged && same.text[1]).toMatch(/^No single-model option beats/);
  });
  it("is not given on fakes, without every single-model option, or when our own limits stopped agents", () => {
    const all = [...singles, result(mix, [12, 12, 12], [0.1, 0.1, 0.1])];
    expect(judge(all, true)).toMatchObject({ judged: true, keep: ["plan-mix"] });
    expect(judge(all, false)).toMatchObject({ judged: false });
    expect(judge(all.filter((m) => m.id !== "all-opus"), true)).toMatchObject({ judged: false, why: expect.stringContaining("all-opus") });
    for (const limit of ["budget_exhausted", "token_limit"]) {
      const capped = result(opus, [5, 5, 5], [30, 30, 30], { finished: false, failure: `synthesiser: ${limit}` });
      expect(judge([all[0]!, capped, all[2]!, all[3]!], true)).toMatchObject({ judged: false, why: expect.stringContaining("our own cost or token limits stopped agents in all-opus") });
    }
  });
});

describe("the estimate, before any run", () => {
  it("one agent run: each turn reads the earlier prompt from cache, writes the new part and pays for its output", () => {
    // 300 + 286 tokens written; then two extra turns of 1500 + 1000 thinking; then 100 + 1000 more. 3 bytes a token.
    const t = { role: "analyst" as const, turns: [{ promptBytes: 900, outputBytes: 30 }, { promptBytes: 1200, outputBytes: 300 }] };
    const steps = [[0, 586, 1010], [586, 2500, 1150], [3086, 2500, 1150], [5586, 1100, 1100]] as const;
    const by = steps.map(([read, write, out]) => (read * 0.2 + write * 5 + out * 20) / 1e6);
    const r = agentCost(t, "claude-opus-5-6", "medium", prices);
    expect(r.usd).toBeCloseTo(by.reduce((a, b) => a + b), 12);
    expect(r.beforeLast).toBeCloseTo(by[0]! + by[1]! + by[2]!, 12);
    expect(r.lastPrompt).toBe(6686);
  });
  it("adds up roles, runs and the margin; the worst case is every possible agent run at its cap", () => {
    const cases = two, traces = [{ role: "verifier" as const, turns: [{ promptBytes: 900, outputBytes: 30 }] }];
    const e = estimateMix(haiku, { cases, runs: 3, traces, limits: roleLimits(), prices });
    expect(e.expectedUsd).toBeCloseTo(agentCost(traces[0]!, "claude-haiku-5-5", "medium", prices).usd * ASSUMPTIONS.margin * 3, 12);
    expect(e.perBusinessUsd).toBeCloseTo(e.expectedUsd / 6, 12);
    const one = estimateMix(haiku, { cases, runs: 3, traces, limits: roleLimits(0.25), prices });
    const doubled = estimateMix(haiku, { cases, runs: 3, traces, limits: roleLimits(0.5), prices });
    expect(doubled.worstUsd).toBeCloseTo(one.worstUsd * 2, 9);
    expect(e.worstUsd).toBeGreaterThan(e.expectedUsd);
  });
  it("covers all 12 businesses, warns where a cost cap is too small, and is cured by a higher one", async () => {
    const es = await estimates();
    expect(es.map((e) => [e.mix, e.businessRuns])).toEqual(Object.keys(MIXES).map((id) => [id, 36]));
    const usd = Object.fromEntries(es.map((e) => [e.mix, e.expectedUsd]));
    expect(usd["all-haiku"]!).toBeLessThan(usd["plan-mix"]!);
    expect(usd["plan-mix"]!).toBeLessThan(usd["all-sonnet"]!);
    expect(usd["all-sonnet"]!).toBeLessThan(usd["all-opus"]!);
    // Each definition's own cap has room for every mix; a small one shared by all does not.
    expect(es.flatMap((e) => e.tightCaps)).toEqual([]);
    expect((await estimates({ agentCapUsd: 0.25 })).filter((e) => e.tightCaps.length).map((e) => e.mix)).toEqual(["plan-mix", "all-opus", "all-sonnet"]);
    expect((await estimates({ agentCapUsd: 0.6 })).flatMap((e) => e.tightCaps)).toEqual([]);
  });
});

describe("the command", () => {
  const io = () => { const out: string[] = [], files: Record<string, string> = {}; return { out, files, print: (s: string) => void out.push(s), save: async (n: string, t: string) => void (files[n] = t) }; };
  it("has no real provider while M1 is on hold: --live is refused whatever else is given", async () => {
    expect(LIVE_PROVIDER).toBeNull();
    const o = io();
    await expect(main(["--live", "--cap-usd", "100", "--owner-confirmation", confirmationFor(100, 144)], o)).rejects.toThrow(/M1 is on hold/);
    expect([o.out, o.files]).toEqual([[], {}]);
  });
  it("no file of the comparison reads a key, the environment, or the real adapter", () => {
    for (const f of ["cli/compare.ts", "evals/compare.ts", "evals/estimate.ts", "evals/mixes.ts", "evals/spend.ts"]) {
      expect(readFileSync(join(import.meta.dirname, "../../src", f), "utf8"), f).not.toMatch(/process\.env|api_?key|providers\/anthropic/i);
    }
  });
  it("reads its arguments strictly", () => {
    expect(parse(["--", "--mixes", "plan-mix,all-haiku", "--runs", "4", "--cap-usd", "9.5", "--agent-cap-usd", "0.45"])).toEqual({ mixes: [mix, haiku], runs: 4, write: false, estimate: false, agentCapUsd: 0.45, approval: { live: false, capUsd: 9.5, ownerConfirmation: null } });
    for (const bad of [["--mixes", "all-gpt"], ["--mixes", "toString"], ["--mixes", "all-haiku,all-haiku"], ["--cap-usd", "0"], ["--cap-usd", "1e9"], ["--cap-usd", "lots"], ["--agent-cap-usd", "-1"], ["--yes"], ["extra"]]) expect(() => parse(bad), bad.join(" ")).toThrow();
  });
  it("--estimate prints the estimates only", async () => {
    const o = io();
    expect(await main(["--estimate", "--agent-cap-usd", "0.25"], o)).toBe(0);
    expect(o.out.join("\n")).toMatch(/What a real run would cost[\s\S]*\*\*All\*\* \| 144[\s\S]*A real run would be refused/);
    expect(o.out.join("\n")).not.toContain("## Results");
  });
  it("a dry run writes only with --write, as fakes", async () => {
    const quiet = io(), o = io();
    await main(["--mixes", "all-haiku"], quiet);
    expect(quiet.files).toEqual({});
    await main(["--mixes", "all-haiku", "--write"], o);
    expect(Object.keys(o.files).sort()).toEqual(["diagnosis-model-comparison-fakes.json", "diagnosis-model-comparison-fakes.md"]);
    expect(JSON.parse(o.files["diagnosis-model-comparison-fakes.json"]!)).toMatchObject({ label: FAKE_LABEL, live: false });
  });
  it("a live run shows its estimate before the first call, and has a file name of its own", async () => {
    const o = io();
    let printedFirst: string | undefined;
    const live = pretendLive({ before: () => { printedFirst ??= o.out[0] ?? "nothing"; } });
    let turn = 0;
    // main asks for a provider without naming the role; answer with the role the definition names.
    const provider = (): ModelProvider => ({ id: "pretend", live: true, generate: async (q) => { turn++; const role = ROLES.find((r) => q.system?.toLowerCase().includes(`diagnosis-${r}`)) ?? "analyst"; return live.providerFor(role).generate(q); } });
    await main(["--mixes", "all-haiku", "--live", "--cap-usd", "5", "--owner-confirmation", confirmationFor(5, 36)], o, provider);
    expect(turn).toBeGreaterThan(0);
    expect(printedFirst).toContain("What a real run would cost");
    expect(Object.keys(o.files)).toHaveLength(2);
    for (const f of Object.keys(o.files)) expect(f).toMatch(/^diagnosis-model-comparison-live-\d{4}-\d\d-\d\dT\d{6}\.(md|json)$/);
    expect(fileName(true, new Date(0))).not.toBe(fileName(true, new Date(1000)));
  });
});
