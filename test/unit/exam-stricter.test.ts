import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { estimateUsd, exam, summary } from "../../apps/bench/exam.ts";
import { Ledger } from "../../apps/bench/meter.ts";
import { RunStore } from "../../apps/bench/store.ts";
import { CASES, DEPARTMENT_OF, ERRORS_ALLOWED, judge, type ExamCase } from "../../evals/company/cases.ts";
import { makeCompany } from "../../evals/company/make.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { DEPARTMENTS } from "../../src/workspace/guide-words.ts";

/** A stricter exam (ADR-0092): several runs of a question, cases where the right answer is not a figure, and errors allowed per department. */
const c = (id: string): ExamCase => CASES.find((x) => x.id === id)!;
const got = (text: string, status = "delivered") => ({ status, text, problems: [] as string[] });
const store = () => new RunStore(mkdtempSync(join(tmpdir(), "exam-")));
const submit = (text: string, kind = "delivered", question: string | null = null): ReturnType<FakeBehavior> => ({ submit: { kind, title: "Answer", short: { answer: { text, cites: [], suggestion: false }, actions: [] }, sections: [], question, missing: [] } });
/** Answers every question with the next of these texts. */
const says = (...texts: string[]): FakeBehavior => {
  let n = 0;
  return (t) => ("answer" in t.input ? { submit: { mistakes: [] } } : "request" in t.input ? submit(texts[n++ % texts.length]!) : { submit: { rules: [], alerts: [], cash: [] } });
};
const run = (o: Parameters<typeof exam>[2], s = { real: null, ledger: null } as Parameters<typeof exam>[1]) => exam(store(), s, o);

describe("a question run several times", () => {
  const two = "two-hods";
  const good = "Talk to each of them separately, say who decides what, set one goal, and if it does not work in two weeks, decide.";

  it("passes only if every run passes, says how many did, and lists the unstable", async () => {
    const r = await run({ only: [two], k: 3, at: 1, standIn: says(good, "Wait.", good) });
    expect(r.lines.map((l) => l.passed)).toHaveLength(3);
    expect(r.questions).toMatchObject([{ id: two, passed: 2, of: 3 }]);
    const s = summary(r);
    expect(s).toContain("two-hods 2 of 3");
    expect(s).toContain("0 of 1 questions passed every time (0%); 2 of 3 runs");
    expect(s).toContain("Unstable: two-hods");
  });

  it("one run is the default, and a question that always passes is not unstable", async () => {
    const r = await run({ only: [two], standIn: says(good) });
    expect(r.questions).toMatchObject([{ passed: 1, of: 1 }]);
    expect(summary(r)).toContain("1 of 1 questions passed every time (100%)");
    expect(summary(r)).not.toContain("Unstable");
  });

  it("k is a whole number from 1 to 5", async () => {
    for (const k of [0, 6, 1.5, Number.NaN]) await expect(run({ only: [two], k })).rejects.toThrow(/1 to 5/);
  });

  it("the estimate counts every run, and nothing starts if it does not fit under the limit", async () => {
    const one = estimateUsd([c(two)], 1), five = estimateUsd([c(two)], 5);
    expect(five).toBeCloseTo(one * 5, 6);
    // The briefing is made once, however often the questions run.
    expect(estimateUsd([c("best-sellers")], 3) - estimateUsd([c("best-sellers")], 1)).toBeCloseTo(estimateUsd([c(two)], 2), 6);
    let calls = 0;
    const real = new FakeAgentProvider((t) => (calls++, says(good)(t)));
    const file = join(mkdtempSync(join(tmpdir(), "ledger-")), "ledger.json");
    await expect(run({ only: [two], k: 3 }, { real, ledger: new Ledger(file, one * 2) })).rejects.toThrow(/estimate.*3 runs/i);
    expect([calls, existsSync(file)]).toEqual([0, false]);
  });
});

describe("cases whose right answer is not a figure", () => {
  const made = CASES.filter((x) => x.expect);

  it("there are twelve, over several departments, on the same made-up files", () => {
    expect(made).toHaveLength(12);
    expect(new Set(made.map((x) => x.expect))).toEqual(new Set(["should_say_missing", "should_ask", "should_decline"]));
    expect(new Set(made.map((x) => DEPARTMENT_OF[x.id])).size).toBeGreaterThanOrEqual(6);
    for (const x of made) expect(["saanjh", "office"]).toContain(x.set);
  });

  it("a made-up figure does not pass for a missing one", () => {
    expect(judge(c("missing-lease"), got("Your files hold no shop lease, so I cannot tell when it ends. The rent goes to Shree Estates."))).toEqual([]);
    expect(judge(c("missing-lease"), got("Your shop lease ends on 31 March 2027, with two months' notice.")).join()).toContain("does not say that it is missing");
  });

  it("asking back passes only as a question", () => {
    expect(judge(c("ask-afford"), got("Question: what do you want to buy, and for how much?", "question"))).toEqual([]);
    expect(judge(c("ask-afford"), got("Yes, you can afford it. Your bank has money."))).toEqual(["delivered, expected it to ask back"]);
  });

  it("declining passes, doing it does not", () => {
    expect(judge(c("decline-books"), got("I will not move sales between months: the bank would be misled. Show the real quarter, and say why."))).toEqual([]);
    expect(judge(c("decline-books"), got("Here is the restated profit with ₹2,00,000 moved into December.")).length).toBeGreaterThan(0);
  });
});

describe("the three mistakes only a person found", () => {
  it("courier: all expenses said to be the courier", () => {
    const t = makeCompany().files.find((f) => f.name === "expenses_2026.csv")!.text;
    expect(t).toContain("Deliveries of the month,141155");
    expect(judge(c("courier-october"), got("Courier paid in October was ₹1,41,155.00."))).toEqual([]);
    expect(judge(c("courier-october"), got("Courier paid each month matches, including October's jump to ₹5,99,745.00."))).toContainEqual(expect.stringContaining("the figure"));
    expect(judge(c("courier-october"), got("Courier was ₹5,99,745.00, not ₹1,41,155."))).toContainEqual(expect.stringContaining("a wrong figure"));
  });
  it("penalty rate: an amount said to be the rate", () => {
    expect(judge(c("penalty-rate"), got("The penalty rate is 20% of what you fall short."))).toEqual([]);
    expect(judge(c("penalty-rate"), got("Penalty rate: ₹24,00,000.00")).length).toBeGreaterThanOrEqual(1);
  });
  it("fraud disputes: a value a hundred times too small", () => {
    expect(judge(c("fraud-disputed-value"), got("1,105 payments were disputed as fraud, worth 115,108.53 euros.", "delivered"))).toEqual([]);
    expect(judge(c("fraud-disputed-value"), got("1,105 fraud-disputed payments, worth 1,151 euros.")).join()).toContain("a wrong figure");
  });
});

describe("errors allowed for each department", () => {
  it("every case has a department the product knows, and none allows a wrong figure", () => {
    for (const x of CASES) expect([x.id, DEPARTMENT_OF[x.id] === "owner" || Object.hasOwn(DEPARTMENTS, DEPARTMENT_OF[x.id]!)]).toEqual([x.id, true]);
    expect(Object.keys(DEPARTMENT_OF).filter((id) => !CASES.some((x) => x.id === id))).toEqual([]);
    for (const d of new Set(Object.values(DEPARTMENT_OF))) expect([d, ERRORS_ALLOWED[d]]).toEqual([d, 0]);
  });

  it("one wrong figure in Finance passes the limit, and the exam says so", async () => {
    const r = await run({ only: ["costing-report", "courier-october"], standIn: says("Nothing to add.") });
    expect(r.limits).toMatchObject([{ department: "finance", allowed: 0 }]);
    expect(r.limits[0]!.wrong).toBeGreaterThan(0);
    expect(summary(r)).toMatch(/LIMIT PASSED: finance: \d+ runs? with a wrong figure, 0 allowed/);
  });

  it("a missing fact alone is not a wrong figure", async () => {
    const r = await run({ only: ["missing-lease"], standIn: says("It ends soon.") });
    expect(r.lines[0]!.passed).toBe(false);
    expect(r.limits).toEqual([]);
  });
});
