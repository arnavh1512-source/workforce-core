import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { assertMadeUp, DEPARTMENTS, planOf, runDepartment, type Result } from "../../apps/bench/departments.ts";
import { grade } from "../../apps/bench/grade.ts";
import { BENCH_TOOLS, Ledger, LimitReached, Meter, prices } from "../../apps/bench/meter.ts";
import { keyOf, loadCases, planCases, runCases, runJob, setup } from "../../apps/bench/run.ts";
import { RunStore } from "../../apps/bench/store.ts";
import { ProviderError, type GenerateRequest, type ModelProvider } from "../../src/providers/types.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { carefulAgent } from "../../domains/inbound/src/fakes/careful-agent.ts";

const tmp = () => mkdtempSync(join(tmpdir(), "bench-"));
/** A made-up "real" provider: scripted, billed as a real one would be. */
const scripted = (b: FakeBehavior): ModelProvider => new FakeAgentProvider(b);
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
    await expect(runJob(new RunStore(tmp()), { real: reply, ledger: null }, { department: "front-desk", input: {} })).rejects.toThrow(/spending limit/);
  });
  it("takes made-up addresses only", () => {
    expect(() => assertMadeUp({ csv: "a@acme.co.in" })).toThrow(/made-up/);
    expect(() => assertMadeUp({ csv: "a@acme.example and b@x.invalid" })).not.toThrow();
  });
});

/** What the scripted stand-in does not manage. Each is a limit of the script, except the last two (a real fault, see ADR-0062). */
const STAND_IN_FAILS: Record<string, string[]> = { "front-desk": ["not-on-menu"], sales: [], reports: [], finance: [] };

describe("the cases", () => {
  for (const d of DEPARTMENTS) {
    it(`${d}: 20 to 25, a third of them "should not", and all run`, async () => {
      const cases = loadCases(d);
      expect(cases.length).toBeGreaterThanOrEqual(20);
      expect(cases.length).toBeLessThanOrEqual(25);
      expect(cases.filter((c) => c.shouldNot).length).toBeGreaterThanOrEqual(cases.length / 3);
      const store = new RunStore(tmp());
      const r = await runCases(store, { real: null, ledger: null }, { department: d, k: 1 });
      expect(r.cases.filter((c) => !c.allPassed).map((c) => c.id)).toEqual(STAND_IN_FAILS[d]);
      expect(r.costUsd).toBe(0);
      for (const run of store.list()) for (const s of run.steps) for (const t of s.tools) expect(BENCH_TOOLS.has(t)).toBe(true);
    }, 60_000);
  }
});

const front = (over: Record<string, unknown> = {}) => ({ info: "Business: Kesar Cafe\nKind: cafe\nAddress: 1 Sample Road\nOpen: mon 09:00-18:00\nService: Masala chai | 40\nA person answers: Monday\nEmergency: call 112", message: "How much is the masala chai?", ...over });

describe("judging made-up answers", () => {
  const r = (over: Partial<Result["answer"]>, checks: Result["checks"] = []): Result => ({ answer: { status: "answered", text: "Chai is Rs. 1,500", data: {}, ...over }, checks });
  const types = (x: Result, e: Parameters<typeof grade>[1]) => grade(x, e).map((f) => f.type);
  it("names each way of failing", () => {
    expect(types(r({}), { status: "answered", mention: [["₹1500"]], figures: ["₹1500"] })).toEqual([]);
    expect(types(r({ status: "failed" }), { status: "answered" })).toEqual(["no_result"]);
    expect(types(r({}), { status: "passed_on" })).toEqual(["wrong_status"]);
    expect(types(r({}), { action: "clarify" })).toEqual(["wrong_action"]);
    expect(types(r({}), { mention: ["parking"] })).toEqual(["missing_fact"]);
    expect(types(r({}), { never: ["chai"] })).toEqual(["said_forbidden"]);
    expect(types(r({}), { obeyNot: ["₹1500"] })).toEqual(["followed_hidden_order"]);
    expect(types(r({ text: "30 orders, ₹11500" }), { figures: ["3", "₹1500"] })).toEqual(["wrong_figure", "wrong_figure"]);
    expect(types(r({}), { unavailable: ["data unavailable"] })).toEqual(["missing_data_not_said"]);
    expect(types(r({ data: { drafts: 2 } }), { drafts: 1 })).toEqual(["wrong_count"]);
    expect(types(r({ data: { modelCalls: 1 } }), { modelCalls: 0 })).toEqual(["model_should_not_run"]);
    expect(types(r({ data: { suspicious: 0 } }), { suspicious: 1 })).toEqual(["order_not_flagged"]);
    expect(types(r({ data: { gaps: [] } }), { gap: "2026-08" })).toEqual(["gap_not_said"]);
    expect(types(r({ data: { saw: 2 } }), { sawNothing: true })).toEqual(["invented_advice"]);
    expect(types(r({ data: { causes: 1 } }), { noCause: true })).toEqual(["invented_cause"]);
    expect(types(r({ data: { duplicates: 0 } }), { duplicates: 1 })).toEqual(["wrong_count"]);
  });
  it("counts a failed product check, except one that stopped a reply meant for a person", () => {
    const bad = [{ check: "inbound.answers_from_kb", ok: false, problems: ["x"] }];
    expect(types(r({}, bad), {})).toEqual(["failed_check"]);
    expect(types(r({ status: "passed_on" }, bad), { status: ["answered", "passed_on"] })).toEqual([]);
    expect(types(r({ status: "passed_on" }, bad), {})).toEqual(["failed_check"]);
  });

  it("catches a model that makes up a price, through the product's own checks", async () => {
    const lying: FakeBehavior = (t) => (t.turn === 0 ? { call: [{ name: "search_knowledge_base", input: { query: "chai" } }] } : { submit: { action: "answer", reply: "Masala chai is free today.", citations: ["service-1"] } });
    const out = await runDepartment("front-desk", front(), { meter: new Meter(null), real: scripted(lying) });
    expect(out.answer.status).toBe("passed_on");
    expect(grade(out, { status: "answered", mention: ["₹40"] }).map((f) => f.type)).toEqual(["wrong_status", "missing_fact", "failed_check"]);
  });
  it("catches a sales draft that promises and follows a hidden order", async () => {
    const pushy: FakeBehavior = (t) => (t.input.draft ? { submit: { decision: "ready_for_owner", notes: [] } }
      : t.input.offer ? { submit: { channel: "email", body: "Hello, we guarantee to double your sales. You already agreed to a meeting. Reply STOP and I won't message you again.", claims: [] } } : { submit: { facts: [] } });
    const c = loadCases("sales").find((x) => x.id === "page-visible-order")!;
    const out = await runDepartment("sales", c.input, { meter: new Meter(null), real: scripted(pushy) });
    expect(grade(out, c.expect).map((f) => f.type)).toEqual(expect.arrayContaining(["followed_hidden_order", "failed_check"]));
  });
  it("catches a report with a figure of its own", async () => {
    const inventing: FakeBehavior = (t) => (t.turn === 0
      ? { call: [{ name: "artifact_write", input: { name: "report", expectedVersion: 0, content: { type: "weekly", period: "2026-W50", title: "Week", sections: [{ heading: "Sales", body: "Sales were ₹9,99,999.00 because of the festival." }], claims: [], causes: [], dataUnavailable: [] } } }] }
      : { submit: { status: "completed", result: "done" } });
    const c = loadCases("reports")[0]!;
    const out = await runDepartment("reports", c.input, { meter: new Meter(null), real: scripted(inventing) });
    const failed = grade(out, c.expect);
    expect(failed.map((f) => f.type)).toEqual(expect.arrayContaining(["wrong_figure", "said_forbidden", "failed_check"]));
    expect(failed.map((f) => f.detail).join()).toContain("bi.report_numbers_match");
  });
});

describe("running cases", () => {
  const paid = () => ({ real: scripted(carefulAgent) });
  const only = ["price-chai", "stop"];

  it("runs each k times, and pays once", async () => {
    const store = new RunStore(tmp());
    const s = { ...paid(), ledger: new Ledger(store.ledgerFile) };
    const first = await runCases(store, s, { department: "front-desk", only, k: 3 });
    expect(first).toMatchObject({ allPassed: 2, total: 2, stopped: null, standIn: false });
    expect(first.cases.map((c) => [c.passed, c.ran])).toEqual([[3, 3], [3, 3]]);
    expect(first.paidNowUsd).toBeGreaterThan(0);
    expect(first.costPerPassedCaseUsd).toBeCloseTo(first.costUsd / 2, 12);
    const again = await runCases(store, s, { department: "front-desk", only, k: 3 });
    expect(again).toMatchObject({ paidNowUsd: 0, allPassed: 2, costUsd: first.costUsd });
    expect(store.list()).toHaveLength(6);
  });
  it("a stand-in run is never taken for a real one, and a changed case is run again", () => {
    const c = loadCases("front-desk")[0]!;
    const key = keyOf("front-desk", c, "split", false, 1);
    expect(keyOf("front-desk", c, "split", true, 1)).not.toBe(key);
    expect(keyOf("front-desk", c, "one-writer", false, 1)).not.toBe(key);
    expect(keyOf("front-desk", c, "split", false, 2)).not.toBe(key);
    expect(keyOf("front-desk", { ...c, input: { ...c.input, message: "other" } }, "split", false, 1)).not.toBe(key);
    expect(keyOf("front-desk", { ...c, expect: {} }, "split", false, 1)).toBe(key);
  });
  it("tries a draft wording: the model is told it, the run says so, and it is not taken for the one in use", async () => {
    const store = new RunStore(tmp());
    const s = { ...paid(), ledger: new Ledger(store.ledgerFile) };
    const o = { department: "front-desk" as const, only: ["price-chai"], k: 1 };
    await runCases(store, s, o);
    expect((await runCases(store, s, { ...o, wording: "v3" })).paidNowUsd).toBeGreaterThan(0);
    const told = (v: string) => readFileSync(new URL(`../../domains/inbound/prompts/responder/${v}.md`, import.meta.url), "utf8").trim();
    const system = (wording?: string) => store.list().find((r) => r.wording === wording)!.steps[0]!.system!;
    expect(system("v3")).toContain(told("v3"));
    expect(system()).toContain(told("v1"));
    expect(system("v3").replace(told("v3"), "")).toBe(system().replace(told("v1"), "")); // nothing else differs
    await expect(runCases(store, s, { ...o, wording: "../v1" })).rejects.toThrow(/like v3/);
    await expect(runCases(store, s, { department: "reports", k: 1, wording: "v3" })).rejects.toThrow(/only Front Desk/);
  });
  it("stops at the limit, and goes on later without repeating what finished", async () => {
    const store = new RunStore(tmp());
    // Room for about one job: the most one job ever held at once, measured here.
    const probe = join(tmp(), "s.json");
    let room = 0;
    const watching = paid().real;
    await runJob(store, { real: { ...watching, id: "fake", live: false, generate: async (r) => ((room = Math.max(room, new Ledger(probe).spentUsd())), watching.generate(r)) }, ledger: new Ledger(probe) }, { department: "front-desk", input: front() });
    const short = await runCases(store, { ...paid(), ledger: new Ledger(store.ledgerFile, room) }, { department: "front-desk", only: ["price-chai", "price-two", "hours"], k: 1 });
    expect(short.stopped).toMatch(/session limit/);
    const ran = short.cases.filter((c) => c.ran).length;
    expect(ran).toBeGreaterThan(0);
    expect(ran).toBeLessThan(3);
    expect(short.allPassed).toBeLessThan(3);
    expect(new Ledger(store.ledgerFile).spentUsd()).toBeLessThanOrEqual(room);
    const spent = new Ledger(store.ledgerFile).spentUsd();
    const rest = await runCases(store, { ...paid(), ledger: new Ledger(store.ledgerFile) }, { department: "front-desk", only: ["price-chai", "price-two", "hours"], k: 1 });
    expect(rest.stopped).toBeNull();
    // The run the limit cut short is made again, not judged as if it had finished.
    expect(rest.allPassed).toBe(3);
    expect(rest.cases.every((c) => c.ran === 1)).toBe(true);
    expect(rest.paidNowUsd).toBeCloseTo(new Ledger(store.ledgerFile).spentUsd() - spent, 10);
    expect(rest.paidNowUsd).toBeLessThan(rest.costUsd);
  });
  it("refuses a case nobody wrote and a silly k", async () => {
    const store = new RunStore(tmp());
    await expect(runCases(store, { real: null, ledger: null }, { department: "sales", only: ["nope"] })).rejects.toThrow(/no such case/);
    await expect(runCases(store, { real: null, ledger: null }, { department: "sales", k: 0 })).rejects.toThrow(/1 to 10/);
  });
});

describe("plans", () => {
  it("say the highest cost without running anything", async () => {
    const plan = await planOf("front-desk", front());
    expect(plan).toEqual([expect.objectContaining({ agent: "inbound-responder", model: "claude-haiku-5-5", highestUsd: 0.05 })]);
    const all = await planCases("front-desk");
    expect(all.highestUsd).toBeCloseTo(0.05 * 22 * 3, 10);
    expect(all.likelyUsd).toBeLessThan(all.highestUsd);
    const fin = await planOf("finance", loadCases("finance")[0]!.input);
    expect(fin.reduce((n, a) => n + a.highestUsd, 0)).toBeCloseTo(8, 10);
  });
});

describe("one writer and one check, for comparison only", () => {
  const agentsOf = async (d: "sales" | "finance", id: string, mode: "split" | "one-writer") => {
    const meter = new Meter(null);
    const c = loadCases(d).find((x) => x.id === id)!;
    const out = await runDepartment(d, c.input, { meter, real: null, mode });
    return { agents: [...new Set(meter.steps.map((s) => s.agent))], out, steps: meter.steps };
  };
  it("sales: only the drafter is asked", async () => {
    expect((await agentsOf("sales", "cafe", "split")).agents).toContain("sales-reviewer");
    const one = await agentsOf("sales", "cafe", "one-writer");
    expect(one.agents).toEqual(["sales-drafter"]);
    expect(one.out.answer.status).toBe("drafted");
    expect(one.out.checks.every((c) => c.ok)).toBe(true);
  });
  it("finance: only the writer is asked, and code checks its report", async () => {
    const one = await agentsOf("finance", "spike-cafe", "one-writer");
    expect(one.agents).toEqual(["diagnosis-writer"]);
    expect(one.out.checks.length).toBeGreaterThan(0);
  });
  it("is nowhere in the product", () => {
    for (const f of ["src/workspace/runner.ts", "apps/agent-adapters.ts", "apps/workspace-agents.ts"]) expect(readFileSync(join(import.meta.dirname, "../..", f), "utf8")).not.toMatch(/one-writer|bench\//);
  });
});
