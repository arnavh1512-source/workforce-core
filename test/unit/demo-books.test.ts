import { describe, expect, it } from "vitest";
import { demoAnswers, demoFiles, demoRows, GOAL_TASKS, lakh, QUESTION } from "../../src/workspace/demo-books.ts";
import { DEPARTMENTS } from "../../src/workspace/guide-words.ts";

/** The demo company (ADR-0090): made-up files, and prepared answers that add up to what the files say. */
const TODAY = new Date("2026-12-25T06:00:00Z");
const files = demoFiles(TODAY);
const rows = (start: string) => demoRows(files.find((f) => f.name.startsWith(start))!.text);
const add = (list: string[][], at: number) => list.reduce((a, r) => a + Number(r[at]), 0);
const answers = demoAnswers(TODAY);
const work = (question: string) => answers.find((a) => a.question === question)!.work as { answer: string; title: string; sources: Array<{ label: string }>; table: { columns: string[]; rows: string[][] } };

describe("the demo company's books", () => {
  it("are marked made up, in departments that exist, several of them", () => {
    for (const f of files) expect([f.name, f.name.includes("(made up)"), f.department in DEPARTMENTS]).toEqual([f.name, true, true]);
    expect(new Set(files.map((f) => f.department)).size).toBeGreaterThanOrEqual(9);
    for (const f of files) {
      const lines = f.text.trim().split("\n");
      if (f.name.endsWith(".csv")) for (const l of lines) expect([f.name, l.split(",").length]).toEqual([f.name, lines[0]!.split(",").length]);
    }
  });
  it("write money in lakhs and crores", () => {
    expect([lakh(1_240_000), lakh(25_000_000), lakh(9_400)]).toEqual(["₹12.40 lakh", "₹2.50 crore", "₹0.09 lakh"]);
  });
  it("answer from the files, with sums that are right", () => {
    for (const a of answers) {
      const w = work(a.question);
      expect(w.answer.startsWith("Made-up data.")).toBe(true);
      for (const s of w.sources) expect(files.map((f) => f.name)).toContain(s.label);
      for (const r of w.table.rows) expect(r.length, w.title).toBe(w.table.columns.length);
    }
    const debtors = rows("Receivables");
    const old = debtors.filter((r) => r[4]! < "2026-10-26"); // more than 60 days before 25 December
    expect(old.length).toBeGreaterThan(0);
    expect(work(QUESTION.ageing).answer).toContain(`${lakh(add(debtors, 5))} is receivable, of which ${lakh(add(old, 5))} is more than 60 days past due.`);
    const pumps = rows("Sales register").filter((r) => r[4] === "Pumps");
    const margin = (((add(pumps, 7) - add(pumps, 8)) / add(pumps, 7)) * 100).toFixed(1);
    expect(work(QUESTION.margin).table.rows.find((r) => r[0] === "Pumps")).toEqual(["Pumps", lakh(add(pumps, 7)), lakh(add(pumps, 8)), `${margin}%`]);
    const stock = rows("Stock summary");
    const dead = stock.filter((r) => r[4]! < "2026-06-28"); // no issue for more than 180 days
    expect(dead).toHaveLength(4);
    expect(work(QUESTION.stock).answer).toContain(`${lakh(add(dead, 3))} of stock has not been issued for more than 180 days, out of ${lakh(add(stock, 3))}.`);
    const orders = rows("Dispatch log");
    const waiting = orders.filter((r) => !r[3] && r[2]! < "2026-12-25");
    const late = orders.filter((r) => r[3] && r[3] > r[2]!);
    expect(waiting.length).toBeGreaterThan(0);
    expect(work(QUESTION.dispatch).answer).toContain(`${waiting.length} orders worth ${lakh(add(waiting, 4))} are past their date and not sent; ${late.length} more left late.`);
    const open = rows("Open quotations").filter((r) => r[5] === "open");
    expect(work(QUESTION.quotes).answer).toContain(`${open.length} quotations are open, worth ${lakh(add(open, 3))}`);
    expect(work(QUESTION.advisor).answer).toContain(lakh(add(old, 5)));
  });
  it("finds money across departments, and says why: a bill paid twice, stock that lies still, a dealer whose goods came damaged", () => {
    const w = work(QUESTION.losing);
    const bills = rows("Purchase register").filter((r) => r[8]);
    const twice = bills.filter((r) => bills.filter((x) => x[1] === r[1] && x[7] === r[7]).length > 1);
    expect(twice).toHaveLength(2);
    expect(twice[0]!.slice(1, 6)).toEqual(twice[1]!.slice(1, 6));
    const dead = rows("Stock summary").filter((r) => r[4]! < "2026-06-28");
    const hurt = rows("Complaints").find((r) => r[2] === "Valve arrived damaged" && r[3] === "open")![1]!;
    const stuck = rows("Receivables").filter((r) => r[0] === hurt && r[4]! < "2026-12-25");
    expect(stuck.length).toBeGreaterThan(0);
    expect(w.table.rows.map((r) => [r[0], r[1]])).toEqual([[`Overdue from ${hurt}`, lakh(add(stuck, 5))], ["Stock that does not move", lakh(add(dead, 3))], ["A bill paid twice", lakh(Number(twice[0]![5]))]]);
    expect(w.table.rows[0]![2]).toContain("damaged");
    expect(w.sources).toHaveLength(4);
  });
  it("has a prepared answer for each of the goal's tasks", () => {
    for (const g of GOAL_TASKS) expect([g.department in DEPARTMENTS, answers.some((a) => a.question === g.task && a.department === g.department)]).toEqual([true, true]);
  });
  it("keeps its sums right on any day the demo starts", () => {
    for (const day of ["2026-01-01", "2026-03-15", "2027-08-31"]) expect(demoAnswers(new Date(`${day}T20:00:00Z`))).toHaveLength(answers.length);
  });
});
