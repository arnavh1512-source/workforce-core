import { describe, expect, it } from "vitest";
import { advise, type AdvisorDeps } from "../../domains/diagnosis/src/advisor/run.ts";
import { requestBook } from "../../domains/diagnosis/src/advisor/requests.ts";
import { advisorJson, ADVISOR_INSTRUCTIONS } from "../../domains/diagnosis/agents/build-advisor.ts";
import { BENCH_TOOLS } from "../../apps/bench/meter.ts";
import { HoneytokenGuard } from "../../src/core/honeytokens.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../src/providers/pricing.ts";
import type { ModelProvider } from "../../src/providers/types.ts";
import { MemorySpend } from "../../src/quality/spend.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { MemoryEventSink } from "../../src/tools/gateway.ts";

/** The advisor can note a wish for another department's file; it reads and sends nothing (ADR-0074). */
const DEPARTMENTS = [{ slug: "marketing", name: "Marketing" }, { slug: "hr", name: "HR" }];
type Call = { department: string | null; what: string };
type Got = Record<string, unknown>;

async function run(rounds: Call[][], o: { mayAsk?: typeof DEPARTMENTS; review?: (n: number) => object[]; files?: Array<{ name: string; data: Buffer }>; /** Wrong in every round. */ wrong?: boolean } = {}) {
  const w = { offered: [] as string[][], got: [] as Got[], problems: [] as string[][] };
  let round = -1, reviews = 0;
  const act: FakeBehavior = (t) => {
    if ("answer" in t.input) return { submit: { mistakes: o.review?.(++reviews) ?? [] } };
    if (t.turn === 0) {
      round++;
      w.problems.push(t.input.problems as string[]);
      if (rounds[round]?.length) return { call: rounds[round]!.map((c) => ({ name: "request_file", input: c as never })) };
    } else w.got.push(...t.lastResults.filter((r) => r.callId).map((r) => (JSON.parse(r.content) as { data: Got }).data));
    // A figure typed by hand in the first round sends it back once.
    const text = o.wrong || (o.review && round === 0) ? "You need 12345 of them." : "I need the file from Marketing to finish this.";
    return { submit: { kind: "delivered", title: "Logo", short: { answer: { text, cites: [], suggestion: false }, actions: [] }, sections: [], question: null, missing: [] } };
  };
  const provider = (): ModelProvider => ({
    id: "scripted", live: false,
    generate: async (r, opts) => {
      if (!JSON.stringify(r.messages).includes('\\"answer\\":')) w.offered.push((r.tools ?? []).map((x) => x.name));
      return new FakeAgentProvider(act).generate(r, opts);
    },
  });
  const deps: AdvisorDeps = { project: "p", company: "Made-up Co", prices: new PriceTable(ANTHROPIC_PRICES), honeytokens: new HoneytokenGuard([]), audit: new MemoryEventSink(), spend: new MemorySpend(), provider, mayAsk: o.mayAsk ?? DEPARTMENTS };
  const out = await advise(deps, { request: "Make a banner with our logo.", today: "2026-12-25", files: o.files ?? [], role: "You are the head of Sales." });
  return { ...w, out };
}
const requests = (w: Awaited<ReturnType<typeof run>>) => (w.out.status === "failed" ? [] : (w.out.requests ?? []));

describe("request_file", () => {
  it("is offered only where departments may be asked", async () => {
    expect((await run([[]])).offered[0]).toContain("request_file");
    const none = await run([[]], { mayAsk: [] });
    expect(none.offered.flat()).not.toContain("request_file");
    expect(requests(none)).toEqual([]);
  });
  it("notes the wish, by slug or name, and says nothing about any file", async () => {
    const w = await run([[{ department: "Marketing", what: "the company logo" }, { department: null, what: "a price list" }]]);
    expect(requests(w)).toEqual([{ department: "marketing", what: "the company logo" }, { department: null, what: "a price list" }]);
    expect(w.got[0]).toMatchObject({ noted: "Marketing will be asked" });
    expect(w.got[1]).toMatchObject({ noted: "it will be asked around" });
  });
  it("an unknown department is refused with the list; the same wish twice is one; three at most", async () => {
    const w = await run([[{ department: "payroll", what: "x" }, { department: "hr", what: "salaries" }, { department: "hr", what: "salaries" }, { department: "hr", what: "b" }, { department: "hr", what: "c" }, { department: "hr", what: "d" }]]);
    expect(w.got[0]!.refused).toContain("marketing, hr");
    expect(requests(w).map((r) => r.what)).toEqual(["salaries", "b", "c"]);
    expect(w.got[5]!.refused).toContain("at most 3");
  });
  it("keeps the wish into a second round, which is told not to ask again", async () => {
    const w = await run([[{ department: "marketing", what: "logo" }]], { review: () => [] });
    expect(w.problems[1]!.join()).toContain("do not ask again");
    expect(requests(w)).toEqual([{ department: "marketing", what: "logo" }]);
  });
  it("an answer that was refused asks nobody for anything", async () => {
    const w = await run([[{ department: "hr", what: "all salaries" }]], { wrong: true });
    expect(w.out).toMatchObject({ status: "delivered" });
    expect((w.out as { problems: string[] }).problems).not.toEqual([]);
    expect(requests(w)).toEqual([]);
  });
  it("answers the same for any words: it looks at nothing", async () => {
    const tool = requestBook(DEPARTMENTS).tool("p");
    const ask = (what: string) => tool.execute({ department: "hr", what } as never, { identity: { projectId: "p" } } as never);
    expect(await ask("salary of everybody")).toEqual(await ask("a file that is not there"));
    await expect(tool.execute({ department: "hr", what: "x" } as never, { identity: { projectId: "other" } } as never)).rejects.toThrow("another client");
    expect(tool.inputSchema.safeParse({ department: null, what: "a".repeat(501) }).success).toBe(false);
    expect(tool.inputSchema.safeParse({ department: null, what: "x", file: "y" }).success).toBe(false);
    expect(tool.sideEffects).toBe("none");
  });
  it("is an extra of the definition, with its rules, and the bench knows it", () => {
    expect(advisorJson().tools).not.toContain("request_file");
    expect(ADVISOR_INSTRUCTIONS).toContain("request_file");
    expect(BENCH_TOOLS.has("request_file")).toBe(true);
  });
});
