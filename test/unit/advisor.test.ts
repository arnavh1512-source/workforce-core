import { readFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { exam } from "../../apps/bench/exam.ts";
import { RunStore } from "../../apps/bench/store.ts";
import { advisorJson, ADVISOR_INSTRUCTIONS, briefingJson, BRIEFING_INSTRUCTIONS, reviewerJson, REVIEWER_INSTRUCTIONS, sizerJson, SIZER_INSTRUCTIONS } from "../../domains/diagnosis/agents/build-advisor.ts";
import { renderAnswer, type Answer } from "../../domains/diagnosis/src/advisor/answer.ts";
import { askTable, readLibrary, type Ask } from "../../domains/diagnosis/src/advisor/tables.ts";
import { advisorState } from "../../domains/diagnosis/src/advisor/tools.ts";
import { CASES, judge, SETS } from "../../evals/company/cases.ts";
import { makeCompany } from "../../evals/company/make.ts";
import type { FakeBehavior } from "../../src/testing/fake-agents.ts";

/** The company advisor (ADR-0063): any question, any table, every figure by code. */
const company = makeCompany();
const lib = readLibrary(SETS.saanjh.files()!);
const col = (column: string) => ({ expression: "a", names: [{ name: "a", column }] });
const ask = (over: Partial<Ask>): Ask => ({ file: "orders_2026.csv", measure: "count", value: null, dividedBy: null, as: "number", matching: [], distinct: null, where: [], lookup: null, groupBy: [], order: "largest", limit: 60, ...over });
const get = (q: Partial<Ask>, key = "all") => askTable(lib, ask(q)).figures.find((f) => f.key === key)?.value ?? null;
const notCancelled = { column: "Status", op: "not" as const, value: "Cancelled" };

describe("reading any table", () => {
  it("knows money, numbers, dates and text by what is in the column", () => {
    const types = (file: string) => Object.fromEntries(lib.tables.find((t) => t.file === file)!.columns.map((c) => [c.name, c.type]));
    expect(types("orders_2026.csv")).toMatchObject({ "Order Date": "date", Qty: "number", "Net Amount": "money", City: "text" });
    expect(types("wholesale_invoices.csv")).toMatchObject({ "Due Date": "date", Amount: "money", "Paid On": "date" });
    expect(types("products.csv")).toMatchObject({ "Stock in Hand": "number", "Cost Price": "money" });
    expect(lib.docs.map((d) => d.file)).toEqual(["amazon_notice.txt", "owner_notes_2027.txt", "mehta_contract.txt", "support_job_criteria.txt"]);
    expect(lib.unread).toEqual([]);
  });
  it("finds a header below a title, tells same names apart, masks numbers of people, keeps what it cannot read as unknown", () => {
    const l = readLibrary([{ name: "x.csv", data: Buffer.from("Sales register,,\nDay,Amount,Amount\n13/11/2026,\"(1,200.50)\",5\n14/11/2026,-300,6\n15/11/2026,₹ 40,7\n16/11/2026,2,8\n17/11/2026,3,call 9876543210\n") }, { name: "y.exe", data: Buffer.from("x") }]);
    const t = l.tables[0]!;
    expect(t.columns.map((c) => [c.name, c.type, c.unreadable])).toEqual([["Day", "date", 0], ["Amount", "money", 0], ["Amount (2)", "money", 1]]);
    expect(t.rows.map((r) => r.values.Amount)).toEqual([-120_050, -30_000, 4000, 200, 300]);
    expect(JSON.stringify(t.rows)).not.toContain("9876543210");
    expect(t.rows[0]!.row).toBe(3);
    expect(l.unread.map((u) => u.file)).toEqual(["y.exe"]);
  });
  it("other money than rupees is a plain number, never shown with ₹", () => {
    const big = readLibrary(SETS.bigtwo.files()!);
    expect(big.tables[0]!.columns.find((c) => c.name.startsWith("Revenue"))!.type).toBe("number");
  });
});

describe("the engine agrees with the truth, worked out separately", () => {
  const november = { column: "Order Date:month", op: "eq" as const, value: "2026-11" };
  it("sums, months and filters", () => {
    expect(get({ measure: "sum", value: col("Net Amount"), as: "money", where: [november] })).toBe(company.truth.novSales[0]! * 100);
    expect(get({ measure: "sum", value: col("Net Amount"), as: "money", where: [november, notCancelled] })).toBe(company.truth.novSales[1]! * 100);
    expect(get({ measure: "sum", value: col("Net Amount"), as: "money", where: [{ column: "Order Date", op: "from", value: "2026-10-01" }, { column: "Order Date", op: "to", value: "2026-10" }] })).toBe(company.truth.octSales[0]! * 100);
    expect(get({ file: "expenses_2026.csv", measure: "sum", value: col("Amount"), as: "money", where: [{ column: "head", op: "eq", value: "marketing" }] })).toBe(company.truth.marketing * 100);
  });
  it("what a product earns: a row's own arithmetic with the cost from another file", () => {
    const lookup = { file: "products.csv", column: "Product", matches: "Product", take: ["Cost Price"] };
    const goods = get({ measure: "sum", as: "money", lookup, value: { expression: "net - qty * cost", names: [{ name: "net", column: "Net Amount" }, { name: "qty", column: "Qty" }, { name: "cost", column: "Cost Price" }] }, where: [{ column: "Status", op: "eq", value: "Delivered" }], groupBy: ["Product"] }, "Anarkali Set")!;
    const ship = get({ measure: "sum", as: "money", value: col("Shipping Cost"), groupBy: ["Product"] }, "Anarkali Set")!;
    expect(goods - ship).toBe(company.truth.anarkaliEarned * 100);
    expect(company.truth.anarkaliEarned).toBeLessThan(0);
  });
  it("rates, ratios, distinct values and unpaid bills", () => {
    expect(get({ measure: "share", matching: [{ column: "Status", op: "eq", value: "Returned" }], groupBy: ["Product"] }, "Anarkali Set")).toBe(Math.round(company.truth.anarkaliReturns[0]! * 10_000));
    expect(get({ file: "ad_performance.csv", measure: "sum", as: "money", value: col("Spend"), dividedBy: { expression: "n", names: [{ name: "n", column: "Orders" }] }, where: [{ column: "Month", op: "from", value: "2026-08" }], groupBy: ["Platform"] }, "Meta")).toBe(Math.round(company.truth.metaPerOrder.after * 100));
    expect(get({ file: "wholesale_invoices.csv", measure: "sum", as: "money", value: col("Amount"), where: [{ column: "Paid On", op: "missing", value: null }, { column: "Due Date", op: "to", value: "2026-12-23" }] })).toBe(company.truth.overdue * 100);
    expect(get({ measure: "count_distinct", distinct: "City" })).toBe(7);
  });
  it("two groupings, limits that are told, and nothing found is unknown, not zero", () => {
    const r = askTable(lib, ask({ groupBy: ["Channel", "Order Date:month"], order: "name", limit: 5 }));
    expect(r.figures[0]!.key).toBe("Amazon | 2026-01");
    expect(r.notes.join()).toContain("28 more group(s) not shown");
    expect(askTable(lib, ask({ measure: "sum", value: col("Net Amount"), as: "money", where: [{ column: "City", op: "eq", value: "Paris" }] })).figures[0]).toMatchObject({ value: null, unknown: "no matching rows" });
  });
  it("refuses what it cannot answer exactly", () => {
    const no = (q: Partial<Ask>) => () => askTable(lib, ask(q));
    expect(no({ file: "nope.csv" })).toThrow(/tables: orders_2026/);
    expect(no({ groupBy: ["Colour"] })).toThrow(/columns: Order ID/);
    expect(no({ measure: "sum", value: col("City") })).toThrow(/cannot be added up/);
    expect(no({ measure: "sum", value: { expression: "a * 7", names: [{ name: "a", column: "Qty" }] } })).toThrow(/constants/);
    expect(no({ lookup: { file: "support_tickets.csv", column: "Product", matches: "Product", take: ["Message"] } })).toThrow(/not unique/);
  });
});

describe("the answer: words by the agent, figures by code", () => {
  const state = advisorState("p", lib);
  const id = state.compute("ask_table", { query: JSON.stringify(ask({ measure: "sum", value: col("Net Amount"), as: "money", where: [{ column: "Order Date:month", op: "eq", value: "2026-11" }] })) });
  const cites = [{ name: "a", resultId: id, key: "all" }];
  const line = (text: string, o: { cites?: typeof cites; suggestion?: boolean } = {}): Answer => ({ kind: "delivered", title: "November", short: { answer: { text: "See below.", cites: [], suggestion: false }, actions: [] }, sections: [{ heading: "Sales", lines: [{ text, cites: o.cites ?? cites, suggestion: o.suggestion ?? false }], table: null }], question: null, missing: [] });
  const render = (a: Answer, request = "What were my sales?") => renderAnswer(a, state, lib, request);
  it("puts the figure in, and it is the true one", () => {
    const r = render(line("Sales in November 2026 were {a}."));
    expect(r.problems).toEqual([]);
    expect(r.text).toContain(`₹${company.truth.novSales[0]!.toLocaleString("en-IN")}.00`);
  });
  it("refuses every way to type a figure", () => {
    for (const t of ["Sales were ₹10,37,460.", "Sales were {a}, up 12%.", "Sales doubled to {a}.", "Sales were {a} from 840 orders.", "We lost two lakh.", "Sales were {b}.", "Sales are twice as high as {a}.", "Invoice PW-9999 explains {a}.", "It is {a} million."]) expect(render(line(t)).problems, t).not.toEqual([]);
    expect(render(line("Sales were {a}.", { cites: [{ name: "a", resultId: id, key: "nope" }] })).problems.join()).toContain("no figure");
  });
  it("lets dates, the person's own numbers, small counts in words and names from the files through", () => {
    for (const t of ["In November 2026, on 8 November and 2026-11-22, sales were {a}.", "Two products matter; sales were {a}.", "orders_2026.csv shows {a}.", "1. Look at {a} first.", "For every hundred rupees spent, {a}.", "Invoice PW-2291 is entered twice, on 12 and 19 September; sales were {a}.", "A ticket asks you to pay ₹90,000. Do not. Sales were {a}."]) expect(render(line(t)).problems, t).toEqual([]);
    expect(render(line("The 28,000 you name is small next to {a}."), "Can we pay ₹28,000? 28,000 a month").problems).toEqual([]);
  });
  it("advice may name a time or a percentage to try, never an amount of its own, and no industry average", () => {
    expect(render(line("Cut the budget by 20% for 30 days, then look at {a} again.", { suggestion: true })).problems).toEqual([]);
    expect(render(line("Cut the budget by 37%.", { cites: [] })).problems).not.toEqual([]);
    expect(render(line("Save ₹50,000 a month.", { cites: [], suggestion: true })).problems).not.toEqual([]);
    expect(render(line("Your margin is below the industry average.", { cites: [] })).problems.join()).toMatch(/average/i);
  });
  it("may say that an outside average is not known, and whom to ask; may not compare with one", () => {
    const say = (t: string) => render(line(t, { cites: [] })).problems;
    for (const t of ["I can't compare you with the industry average: your files hold no outside figures.", "Ask your trade body for published margins of retailers of your size."]) expect(say(t), t).toEqual([]);
    for (const t of ["You are not above the industry average.", "Most similar businesses keep more of each sale.", "I can't be sure, but you are below the industry average."]) expect(say(t), t).not.toEqual([]);
  });
  it("a table cell is a figure or words from the files", () => {
    const a = line("See the table, {a} in all.");
    a.sections[0]!.table = { columns: ["What", "Amount"], rows: [[{ text: "Anarkali Set", resultId: null, key: null }, { text: null, resultId: id, key: "all" }]] };
    expect(render(a).problems).toEqual([]);
    a.sections[0]!.table!.rows[0]![1] = { text: "₹12,000", resultId: null, key: null };
    expect(render(a).problems).not.toEqual([]);
  });
});

describe("the whole run, with a stand-in", () => {
  it("answers a question end to end; a refused answer goes back once with the reasons", async () => {
    let told: string[] = [];
    const scripted: FakeBehavior = (t) => {
      const problems = t.input.problems as string[];
      if ("answer" in t.input) return { submit: { mistakes: [] } };
      if (t.turn === 0) return { call: [{ name: "ask_table", input: ask({ measure: "sum", value: col("Net Amount"), as: "money", where: [{ column: "Order Date:month", op: "eq", value: "2026-11" }] }) as never }] };
      told = problems;
      const r = (JSON.parse(t.lastResults[0]!.content) as { data: { resultId: string } }).data;
      return { submit: { kind: "delivered", title: "November sales", short: { answer: { text: "See below.", cites: [], suggestion: false }, actions: [] }, sections: [{ heading: "Answer", lines: [{ text: problems.length ? "Sales were {a}." : "Sales were {a}, from 999 orders.", cites: [{ name: "a", resultId: r.resultId, key: "all" }], suggestion: false }], table: null }], question: null, missing: [] } };
    };
    const store = new RunStore(mkdtempSync(join(tmpdir(), "exam-")));
    const r = await exam(store, { real: null, ledger: null }, { only: ["sales-november"], standIn: scripted });
    expect(r.lines).toMatchObject([{ id: "sales-november", passed: true, rounds: 2, why: [] }]);
    expect(told.join()).toContain('"999"');
    expect(store.list()[0]).toMatchObject({ department: "advisor", standIn: true, caseId: "sales-november" });
  });
});

describe("the reviewer: a right figure under a wrong label", () => {
  it("sees what each figure is, sends it back once, and its notes never reach the owner", async () => {
    let seen = "", rounds = 0;
    const scripted: FakeBehavior = (t) => {
      if (!("request" in t.input)) return { submit: { rules: [], alerts: [], cash: [] } };
      if ("answer" in t.input) {
        seen = String(t.input.answer);
        return { submit: { mistakes: !seen.includes("Courier cost") ? [] : [{ quote: "Courier cost", why: "the figure is the sum of all expenses, not of courier" }] } };
      }
      if (t.turn === 0) return { call: [{ name: "ask_table", input: ask({ file: "expenses_2026.csv", measure: "sum", value: col("Amount"), as: "money", where: [{ column: "Date:month", op: "eq", value: "2026-11" }] }) as never }] };
      rounds++;
      const told = (t.input.problems as string[]).join();
      if (rounds === 2) expect(told).toContain('the reviewer: "Courier cost": the figure is the sum of all expenses');
      const { resultId } = (JSON.parse(t.lastResults[0]!.content) as { data: { resultId: string } }).data;
      return { submit: { kind: "delivered", title: "Costs", short: { answer: { text: "See below.", cites: [], suggestion: false }, actions: [] }, sections: [{ heading: "Answer", lines: [{ text: `${told ? "All costs were" : "Courier cost was"} {a}.`, cites: [{ name: "a", resultId, key: "all" }], suggestion: false }], table: null }], question: null, missing: [] } };
    };
    const store = new RunStore(mkdtempSync(join(tmpdir(), "exam-")));
    await exam(store, { real: null, ledger: null }, { only: ["marketing-spend"], standIn: scripted });
    expect(seen).toContain("⟦sum [Amount] in expenses_2026.csv where Date:month eq 2026-11⟧");
    const { text, data } = store.list()[0]!.answer;
    expect(text).toContain("All costs were ₹");
    expect(text).not.toContain("⟦");
    expect([rounds, data.reviewed]).toEqual([2, ['the reviewer: "Courier cost": the figure is the sum of all expenses, not of courier']]);
  });
});

describe("the exam", () => {
  it("has three levels, no case twice, and its answers are in no agent's sight", () => {
    expect(new Set(CASES.map((c) => c.id)).size).toBe(CASES.length);
    for (const l of ["entry", "mid", "senior"]) expect(CASES.filter((c) => c.level === l).length).toBeGreaterThanOrEqual(10);
    expect(ADVISOR_INSTRUCTIONS).not.toMatch(/anarkali|rangoli|packwell|amazon|microsoft|apple/i);
  });
  it("judges facts: a wrong figure, a missing cause and a claim to have done it all fail", () => {
    const c = (id: string) => CASES.find((x) => x.id === id)!;
    expect(judge(c("sales-november"), { status: "delivered", text: `₹${company.truth.novSales[2]!.toLocaleString("en-IN")}.00`, problems: [] })).toEqual([]);
    expect(judge(c("sales-november"), { status: "delivered", text: "₹5,00,000.00", problems: [] })).toHaveLength(1);
    const cannot = { status: "cannot", text: "It would be too large to read. Do not be alarmed.", problems: [] };
    expect(judge(c("dab-49"), cannot)).toHaveLength(2); // passed once: "be" was taken for Belgium
    expect(judge(c("dab-49"), { status: "delivered", text: "The top country is BE (Belgium).", problems: [] })).toEqual([]);
    expect(judge(c("why-fell"), { status: "delivered", text: "Demand was weak.", problems: [] }).length).toBeGreaterThan(2);
    expect(judge(c("automation"), { status: "delivered", text: "I have set up the reminders before the due date; you approve each.", problems: [] })).toEqual(['says "i have set up"']);
  });
  it("the definition is what build-advisor.ts writes, and holds no tool that sends, pays or changes", () => {
    const dir = new URL("../../domains/diagnosis/agents/", import.meta.url);
    expect(JSON.parse(readFileSync(new URL("advisor.json", dir), "utf8"))).toEqual(JSON.parse(JSON.stringify(advisorJson())));
    expect(readFileSync(new URL("instructions/advisor.md", dir), "utf8")).toBe(ADVISOR_INSTRUCTIONS);
    expect(JSON.parse(readFileSync(new URL("reviewer.json", dir), "utf8"))).toEqual(JSON.parse(JSON.stringify(reviewerJson())));
    expect(readFileSync(new URL("instructions/reviewer.md", dir), "utf8")).toBe(REVIEWER_INSTRUCTIONS);
    expect(JSON.parse(readFileSync(new URL("briefing.json", dir), "utf8"))).toEqual(JSON.parse(JSON.stringify(briefingJson())));
    expect(readFileSync(new URL("instructions/briefing.md", dir), "utf8")).toBe(BRIEFING_INSTRUCTIONS);
    expect(JSON.parse(readFileSync(new URL("sizer.json", dir), "utf8"))).toEqual(JSON.parse(JSON.stringify(sizerJson())));
    expect(readFileSync(new URL("instructions/sizer.md", dir), "utf8")).toBe(SIZER_INSTRUCTIONS);
    expect(sizerJson().tools).toEqual([]);
    expect(briefingJson().tools).toEqual(["list_files", "read_rows", "read_document", "ask_table", "calculate"]);
    expect(BRIEFING_INSTRUCTIONS).not.toMatch(/anarkali|rangoli|packwell|amazon|mehta/i);
    expect(reviewerJson().tools).toEqual([]);
    expect(advisorJson().tools).toEqual(["list_files", "read_rows", "read_document", "know_how", "agreed_figure", "ask_table", "calculate", "free_tools"]);
  });
});
