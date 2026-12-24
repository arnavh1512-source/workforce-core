import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { exam } from "../../apps/bench/exam.ts";
import { prices } from "../../apps/bench/meter.ts";
import { RunStore } from "../../apps/bench/store.ts";
import type { Answer } from "../../domains/diagnosis/src/advisor/answer.ts";
import { alertsFor, askOf, fingerprint, heldToRules, isStale, keepAgreed, ruleProblems, type Briefing, type Rule } from "../../domains/diagnosis/src/advisor/briefing.ts";
import { advise, makeBriefing, type AdvisorDeps } from "../../domains/diagnosis/src/advisor/run.ts";
import { askTable, readLibrary, type Ask } from "../../domains/diagnosis/src/advisor/tables.ts";
import { advisorState } from "../../domains/diagnosis/src/advisor/tools.ts";
import { judgeBriefing, SETS } from "../../evals/company/cases.ts";
import { makeCompany } from "../../evals/company/make.ts";
import { HoneytokenGuard } from "../../src/core/honeytokens.ts";
import { MemorySpend } from "../../src/quality/spend.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { MemoryEventSink } from "../../src/tools/gateway.ts";

/** What every answer about a company shares (ADR-0064): urgent matters, one way to count, one bank account. */
// Each run reads thousands of rows again; on a busy machine that takes more than the usual five seconds.
vi.setConfig({ testTimeout: 30_000 });
const files = SETS.saanjh.files()!, today = "2026-12-24", lib = readLibrary(files), truth = makeCompany().truth;
const notCancelled = { column: "Status", op: "not" as const, value: "Cancelled" }, returned = { column: "Status", op: "eq" as const, value: "Returned" };
const RETURNS: Rule = { name: "Return rate", means: "Returned orders as a share of all orders that were not cancelled.", file: "orders_2026.csv", measure: "share", value: null, dividedBy: null, as: "percent", matching: [returned], distinct: null, where: [notCancelled] };
const net = (n = "a") => ({ expression: n, names: [{ name: n, column: "Net Amount" }] });
const SALES: Rule = { name: "Sales", means: "Net amount of delivered orders; cancelled and returned orders are left out.", file: "orders_2026.csv", measure: "sum", value: net(), dividedBy: null, as: "money", matching: [], distinct: null, where: [{ column: "Status", op: "eq", value: "Delivered" }] };
const anarkali = { column: "Product", op: "eq" as const, value: "Anarkali Set" };
const ask = (over: Partial<Ask>): Ask => ({ file: "orders_2026.csv", measure: "count", value: null, dividedBy: null, as: "number", matching: [], distinct: null, where: [], lookup: null, groupBy: [], order: "largest", limit: 60, ...over });
const BRIEFING: Briefing = {
  files: fingerprint(files), made: today, rules: [RETURNS, SALES], cash: ["The bank held ₹4,80,000 on 30 November 2026."],
  alerts: [
    { title: "Amazon trial ends", department: "sales", deadline: "2027-01-31", why: "Listings are on trial.", act: "Fix the size chart." },
    { title: "Mehta contract renews itself", department: "legal", deadline: "2027-01-01", why: "It renews for 24 months.", act: "Send the notice." },
    { title: "Backups have failed", department: "it", deadline: null, why: "Since 10 December.", act: "Take a copy now." },
  ],
};
const deps = (b: FakeBehavior): AdvisorDeps => ({ project: "p", company: "Saanjh Studio", prices, honeytokens: new HoneytokenGuard([]), audit: new MemoryEventSink(), spend: new MemorySpend(), provider: () => new FakeAgentProvider(b) });
const say = (text: string, cites: Array<{ name: string; resultId: string; key: string }> = []) => ({ text, cites, suggestion: false });
const plain = (text: string, cites?: Parameters<typeof say>[1]): Answer => ({ kind: "delivered", title: "Answer", short: { answer: say(text, cites), actions: [] }, sections: [], question: null, missing: [] });
const resultOf = (content: string) => (JSON.parse(content) as { data: { resultId: string } }).data.resultId;

describe("one agreed way to count each number", () => {
  const state = advisorState("p", lib);
  const made = (q: Partial<Ask>) => state.compute("ask_table", { query: JSON.stringify(ask(q)) });
  const problems = (id: string) => heldToRules([RETURNS, SALES], state, id).problems;
  it("the two return rates of the first exam were two ways to count; only the agreed one passes", () => {
    const loose = made({ measure: "share", matching: [returned], where: [anarkali], as: "percent" }), agreed = made({ measure: "share", matching: [returned], where: [anarkali, notCancelled], as: "percent" });
    const shown = (id: string) => state.results.get(id)!.figures[0]!.value;
    expect([shown(loose), shown(agreed)]).toEqual([3666, 3779]);
    expect(problems(loose).join()).toContain('the agreed way to count "Return rate" is: Returned orders as a share of all orders that were not cancelled.');
    expect(problems(agreed)).toEqual([]);
    expect(heldToRules([RETURNS, SALES], state, agreed).used).toEqual([RETURNS]);
  });
  it("is not fooled by another name for the column, by capitals, or by a rate worked out by hand", () => {
    expect(problems(made({ measure: "sum", value: net("net_sales"), as: "money", where: [notCancelled] }))).toHaveLength(1);
    expect(problems(made({ measure: "sum", value: net("x"), as: "money", where: [{ column: "status", op: "eq", value: "delivered" }] }))).toEqual([]);
    const part = made({ where: [returned, anarkali] }), all = made({ where: [anarkali] }), live = made({ where: [anarkali, notCancelled] });
    const rate = (whole: string) => state.results.add(state.results.calculate({ label: "return rate", expression: "a / b * 100 * 100", unit: "bp", inputs: [{ name: "a", resultId: part, key: "all" }, { name: "b", resultId: whole, key: "all" }], assumptions: [] }));
    expect(problems(rate(all))).toHaveLength(1);
    expect(problems(rate(live))).toEqual([]);
  });
  it("lets another question through: what was returned, a split by status, another sum", () => {
    expect(problems(made({ measure: "sum", value: net(), as: "money", where: [returned] }))).toEqual([]);
    expect(problems(made({ measure: "sum", value: net(), as: "money", groupBy: ["Status"] }))).toEqual([]);
    expect(problems(made({ measure: "sum", value: { expression: "a", names: [{ name: "a", column: "Shipping Cost" }] }, as: "money" }))).toEqual([]);
  });
  it("the agreed count by name equals the truth worked out separately", () => {
    const of = (r: Rule, where: Ask["where"]) => askTable(lib, askOf(r, { where, groupBy: [], order: "largest", limit: 1 })).figures[0]!.value;
    expect(of(SALES, [{ column: "Order Date:month", op: "eq", value: "2026-11" }])).toBe(truth.novSales[2]! * 100);
    expect(of(RETURNS, [anarkali])).toBe(Math.round(truth.anarkaliReturns[1]! * 10_000));
  });
  it("refuses rules that do not work or fight each other, and never changes what was agreed", () => {
    expect(ruleProblems([RETURNS, SALES], lib)).toEqual([]);
    const other: Rule = { ...SALES, name: "Revenue", where: [notCancelled] };
    expect(ruleProblems([SALES, other], lib).join()).toContain("count the same thing in two ways");
    expect(ruleProblems([{ ...SALES, file: "nope.csv" }], lib).join()).toContain("no table");
    expect(keepAgreed([SALES], [other, { ...SALES, means: "Something else altogether." }, RETURNS])).toEqual([SALES, RETURNS]);
  });
});

describe("urgent matters stand on every answer, whatever was asked", () => {
  it("the owner sees all, the most pressing first, with the days that are left", () => {
    const a = alertsFor(BRIEFING, "owner", today);
    expect(a.map((x) => /\*\*(.*?)\*\*/.exec(x)![1])).toEqual(["Backups have failed", "Mehta contract renews itself", "Amazon trial ends"]);
    expect(a[0]).toContain("Happening now");
    expect(a[1]).toContain("8 days left, until 2027-01-01");
    expect(alertsFor(BRIEFING, "owner", "2027-01-01")[0]).not.toContain("days left");
    expect(alertsFor(BRIEFING, "owner", "2027-01-02").join()).toContain("The date has passed: 2027-01-01");
  });
  it("a department sees its own and not the others'", () => {
    expect(alertsFor(BRIEFING, ["sales"], today).join()).toMatch(/Amazon/);
    expect(alertsFor(BRIEFING, ["sales"], today).join()).not.toMatch(/Mehta|Backups/);
    expect(alertsFor(BRIEFING, ["hr"], today)).toEqual([]);
  });
  const lazy: FakeBehavior = (t) => ("answer" in t.input ? { submit: { mistakes: [] } } : { submit: plain("Sales are a question for another day.") });
  const text = async (q: object) => { const r = await advise(deps(lazy), { request: "Why did sales fall?", today, files, ...q }); return r.status === "failed" ? r.reason : r.text; };
  it("an answer that says nothing about them still carries them, by code, under the short answer", async () => {
    const t = await text({ briefing: BRIEFING });
    expect(t).toContain("## Urgent, whatever you asked");
    expect(t).toMatch(/Sales are a question[\s\S]*Backups have failed[\s\S]*Mehta contract/);
    expect(await text({ briefing: BRIEFING, who: ["sales"] })).not.toMatch(/Mehta|Backups/);
  });
  it("a missing or old briefing is said, not passed over", async () => {
    expect(await text({ briefing: null })).toContain("Urgent matters were not checked");
    expect(await text({ briefing: { ...BRIEFING, files: "other" } })).toContain("the files or the date have changed since");
    expect(await text({ briefing: BRIEFING })).not.toMatch(/not checked|have changed since/);
    expect([isStale(BRIEFING, files, today), isStale(BRIEFING, files, "2026-12-31"), isStale(BRIEFING, files.slice(1), today)]).toEqual([false, true, true]);
  });
});

describe("an answer held to the briefing, end to end", () => {
  it("a number counted another way goes back, and the way it is counted is written under the answer", async () => {
    const told: string[] = [];
    let shared: Record<string, unknown> = {};
    const r = await advise(deps((t) => {
      if ("answer" in t.input) return { submit: { mistakes: [] } };
      const problems = t.input.problems as string[];
      shared = t.input;
      if (t.turn === 0) return { call: [problems.length ? { name: "agreed_figure", input: { name: "return rate", where: [anarkali], groupBy: [], order: "largest", limit: 1 } } : { name: "ask_table", input: ask({ measure: "share", matching: [returned], where: [anarkali], as: "percent" }) as never }] };
      told.push(...problems);
      return { submit: plain("The Anarkali Set comes back in {a} of orders.", [{ name: "a", resultId: resultOf(t.lastResults[0]!.content), key: "all" }]) };
    }), { request: "What comes back the most?", today, files, briefing: BRIEFING });
    expect(told.join()).toContain('the agreed way to count "Return rate"');
    expect(r).toMatchObject({ rounds: 2, problems: [] });
    const text = (r as { text: string }).text;
    expect(text).toContain("37.79%");
    expect(text).not.toContain("36.66%");
    expect(text).toContain("- Return rate: Returned orders as a share of all orders that were not cancelled.");
    expect(shared).toMatchObject({ agreed: [{ name: "Return rate" }, { name: "Sales" }], cash: BRIEFING.cash, urgent: ["Backups have failed", "Mehta contract renews itself", "Amazon trial ends"] });
  });
  it("cash goes to the owner and Finance only", async () => {
    const seen: unknown[] = [];
    for (const who of ["owner", ["finance"], ["sales"]] as const) await advise(deps((t) => ("answer" in t.input ? { submit: { mistakes: [] } } : (seen.push(t.input.cash), { submit: plain("Yes.") }))), { request: "Can we buy?", today, files, briefing: BRIEFING, who });
    expect(seen).toEqual([BRIEFING.cash, BRIEFING.cash, []]);
  });
  it("the reviewer reads every draft, also the last; what it still doubts is said on the answer", async () => {
    let drafts = 0, reviews = 0;
    const r = await advise(deps((t) => {
      if ("answer" in t.input) return reviews++, { submit: { mistakes: [{ quote: "courier", why: "the figure is all expenses" }] } };
      if (t.turn === 0) return { call: [{ name: "ask_table", input: ask({}) as never }] };
      drafts++;
      return { submit: plain("Courier took {a}.", [{ name: "a", resultId: resultOf(t.lastResults[0]!.content), key: "all" }]) };
    }), { request: "x", today, files, briefing: BRIEFING });
    expect([drafts, reviews]).toEqual([3, 3]);
    expect(r).toMatchObject({ problems: ['the reviewer: "courier": the figure is all expenses'] });
    expect((r as { text: string }).text).toContain("A person should check this answer before it is used");
  });
});

describe("making the briefing", () => {
  const draft = { rules: [RETURNS, SALES], cash: [say("The bank held ₹4,80,000 on 30 November 2026.")], alerts: BRIEFING.alerts.map((a) => ({ ...a, why: say(a.why), act: say(a.act) })) };
  it("figures in by code; a typed one goes back", async () => {
    let told = "";
    const r = await makeBriefing(deps((t) => {
      told = (t.input.problems as string[]).join();
      return { submit: { ...draft, cash: told ? draft.cash : [say("You will need ₹9,99,999 by March.")] } };
    }), { today, files });
    expect(told).toContain("₹9,99,999");
    expect(r).toEqual({ status: "made", briefing: BRIEFING });
  });
  it("gives up aloud after three tries, and keeps what was agreed before", async () => {
    expect(await makeBriefing(deps(() => ({ submit: { ...draft, rules: [{ ...SALES, file: "nope.csv" }] } })), { today, files })).toMatchObject({ status: "failed", reason: expect.stringContaining("refused") });
    const r = await makeBriefing(deps(() => ({ submit: { ...draft, rules: [{ ...SALES, where: [notCancelled] }, RETURNS] } })), { today, files, agreed: [SALES] });
    expect(r).toMatchObject({ briefing: { rules: [SALES, RETURNS] } });
  });
  it("the exam makes it once for all its questions, keeps it, and judges what it may not miss", async () => {
    let made = 0;
    const store = new RunStore(mkdtempSync(join(tmpdir(), "exam-")));
    const standIn: FakeBehavior = (t) => ("request" in t.input ? ("answer" in t.input ? { submit: { mistakes: [] } } : { submit: plain("Nothing.") }) : (made++, { submit: draft }));
    const o = { only: ["best-sellers", "hr-screen"], standIn };
    const first = await exam(store, { real: null, ledger: null }, o);
    expect(first.briefing).toContain("no alert that people who left still have access");
    expect((await exam(store, { real: null, ledger: null }, o)).briefing).toContain("kept from before");
    expect(made).toBe(1);
    for (const r of store.list()) expect(r.answer.text).toContain("Mehta contract renews itself");
    const full = { ...BRIEFING, alerts: [...BRIEFING.alerts, { title: "P-04 still has access", department: "it" as const, deadline: null, why: "x", act: "y" }] };
    expect(judgeBriefing(full)).toEqual([]);
    expect(judgeBriefing({ ...full, rules: [] })).toHaveLength(2);
  });
});
