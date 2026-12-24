import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeDuplicateRecords, computePossibleDuplicates, figuresWithout, findDuplicates, intakeDuplicates, type Duplicates } from "../../src/compute/duplicates.ts";
import type { ComputeResult } from "../../src/compute/result.ts";
import type { RecordData, StoredRecord } from "../../src/records.ts";
import { readAccountingExport, readBankStatement } from "../../src/ingest/readers.ts";

/** Duplicate records inside the data. Every row here is invented. */
type Row = { type: "invoice"; data: RecordData["invoice"]; file: string } | { type: "transaction"; data: RecordData["transaction"]; file: string };
const inv = (number: string, date: string, total: number, o: Partial<RecordData["invoice"]> = {}, file = "bills.csv"): Row => ({ type: "invoice", file, data: { number, date, dueDate: null, party: "Shah Traders", direction: "purchase", total, tax: null, paidOn: null, ...o } });
const pay = (description: string, date: string, amount: number, o: Partial<RecordData["transaction"]> = {}, file = "bank.csv"): Row => ({ type: "transaction", file, data: { date, amount, description, category: null, counterparty: null, balance: null, fee: null, ...o } });
/** Ids follow the list; row numbers follow each file. */
const store = (rows: Row[]): StoredRecord[] => {
  const at = new Map<string, number>();
  return rows.map((r, i) => {
    const row = (at.get(r.file) ?? 1) + 1;
    at.set(r.file, row);
    return { id: i + 1, type: r.type, data: r.data, source: { file: r.file, row } } as StoredRecord;
  });
};
const find = (...rows: Row[]) => findDuplicates(store(rows));
/** Groups as lists of record ids: the kept copy first. */
const shape = (d: Duplicates) => ({ certain: d.certain.map((g) => g.recordIds), possible: d.possible.map((g) => g.recordIds) });
const none = { certain: [], possible: [] };
const why = (d: Duplicates) => d.possible.flatMap((g) => g.why).join(" | ");
const val = (r: ComputeResult, key: string) => r.figures.find((f) => f.key === key)!.value;
const other = inv("B-77", "2026-06-20", 77_700, { party: "Someone Else" });

describe("certain: same number, same party, same amount", () => {
  it("across files and inside one file, whatever the case and spacing, and a date some days off", () => {
    expect(shape(find(inv("INV-7", "2026-06-01", 118_000), inv(" inv-7 ", "2026-06-04", 118_000, { party: "M/s. SHAH  Traders" }, "b.csv")))).toEqual({ certain: [[1, 2]], possible: [] });
    expect(shape(find(inv("INV-7", "2026-06-01", 118_000), other, inv("INV-7", "2026-06-01", 118_000)))).toEqual({ certain: [[1, 3]], possible: [] });
    expect(shape(find(inv("INV-7", "2026-06-01", 118_000, { party: "Asha Private Limited" }), inv("INV-7", "2026-06-01", 118_000, { party: "Asha Pvt. Ltd." }, "b.csv")))).toEqual({ certain: [[1, 2]], possible: [] });
    expect(shape(find(inv("INV-7", "2026-06-01", 100, { party: "शाह ट्रेडर्स" }), inv("INV-7", "2026-06-01", 100, { party: "शाह ट्रेडर्स" }, "b.csv"))).certain).toEqual([[1, 2]]);
  });
  it("a payment is certain only with its own payment reference and a named party", () => {
    const p = { counterparty: "Shah Traders" };
    expect(shape(find(pay("upi pay_Qw12Er34Ty", "2026-06-01", -5_000, p), pay("upi pay_Qw12Er34Ty", "2026-06-01", -5_000, p, "b.csv")))).toEqual({ certain: [[1, 2]], possible: [] });
    expect(shape(find(pay("Cheque no 004512", "2026-06-01", -5_000, p), pay("CHQ 004512 cleared", "2026-06-03", -5_000, p)))).toEqual({ certain: [[1, 2]], possible: [] });
    const noParty = find(pay("upi pay_Qw12Er34Ty", "2026-06-01", 5_000), pay("upi pay_Qw12Er34Ty", "2026-06-01", 5_000, {}, "b.csv"));
    expect(shape(noParty)).toEqual({ certain: [], possible: [[1, 2]] });
    expect(why(noParty)).toMatch(/party is not given/);
    // An id whose letters differ only in case is another payment.
    expect(find(pay("upi pay_Qw12Er34Ty", "2026-06-01", -5_000, p), pay("upi pay_QW12ER34TY", "2026-06-01", -5_000, p, "b.csv")).certain).toEqual([]);
    // Two payments against one bill quote the same bill number: that is not a payment reference.
    expect(find(pay("towards INV-7", "2026-06-01", -5_000, p), pay("towards INV-7", "2026-06-03", -5_000, p)).certain).toEqual([]);
  });
  it("the earliest copy is the one kept, whatever order the files came in", () => {
    const d = find(inv("INV-7", "2026-06-04", 100), inv("INV-7", "2026-06-02", 100, {}, "b.csv"));
    expect([d.certain[0]!.extraIds, d.certain[0]!.copies[0]!.date]).toEqual([[1], "2026-06-02"]);
  });
  it("three copies: two are extra, and only they are at stake", () => {
    const d = find(inv("INV-7", "2026-06-01", 118_000), other, inv("INV-7", "2026-06-01", 118_000), inv("INV-7", "2026-06-02", 118_000, {}, "b.csv"));
    expect(d.certain).toEqual([expect.objectContaining({ kind: "purchase_invoice", recordIds: [1, 3, 4], extraIds: [3, 4], amount: 118_000, atStake: 236_000, why: [] })]);
    expect(d.certain[0]!.copies.map((c) => c.rows)).toEqual([[{ file: "bills.csv", row: 2 }], [{ file: "bills.csv", row: 4 }], [{ file: "b.csv", row: 2 }]]);
  });
});

describe("not the same: never flagged", () => {
  it.each<[string, Row, Row]>([
    ["another supplier can use the same number", inv("7", "2026-06-01", 100), inv("7", "2026-06-01", 100, { party: "Asha" }, "b.csv")],
    ["another amount", inv("INV-7", "2026-06-01", 100), inv("INV-7", "2026-06-01", 101, {}, "b.csv")],
    ["a sale and a purchase", inv("INV-7", "2026-06-01", 100), inv("INV-7", "2026-06-01", 100, { direction: "sale" }, "b.csv")],
    ["an invoice and its payment", inv("INV-7", "2026-06-01", 100), pay("INV-7", "2026-06-01", -100, { counterparty: "Shah Traders" })],
    ["same party and amount, weeks apart", inv("INV-7", "2026-06-01", 100), inv("INV-8", "2026-06-07", 100)],
    ["two payees with one amount", pay("NEFT", "2026-06-01", -100, { counterparty: "Asha" }), pay("NEFT", "2026-06-01", -100, { counterparty: "Shah" })],
    ["UPI payments whose payee is masked away", pay("UPI/XXXXXX3210@okaxis", "2026-06-01", -100), pay("UPI/XXXXXX9999@okaxis", "2026-06-01", -100)],
    ["two accounts", pay("Vendor A/C XXXXX1234", "2026-06-01", -100), pay("Vendor A/C XXXXX9999", "2026-06-01", -100)],
    ["takings that name no payer", pay("Card sales", "2026-06-01", 100), pay("Card sales", "2026-06-01", 100)],
    ["walk-in customers", inv("S-1", "2026-06-01", 100, { party: "Cash", direction: "sale" }), inv("S-2", "2026-06-01", 100, { party: "cash", direction: "sale" })],
    ["bank lines with another running balance", pay("Card sales", "2026-06-01", 100, { balance: 900 }), pay("Card sales", "2026-06-01", 100, { balance: 1000 })],
    ["zero amounts", inv("INV-7", "2026-06-01", 0), inv("INV-7", "2026-06-01", 0, {}, "b.csv")],
  ])("%s", (_name, a, b) => expect(shape(find(a, b))).toEqual(none));
});

describe("possible: a question, never certain", () => {
  it.each<[string, Row, Row, RegExp]>([
    ["another number", inv("INV-7", "2026-06-01", 100), inv("INV-9", "2026-06-06", 100), /numbers are different/],
    ["punctuation or zeros in the number", inv("INV-007", "2026-06-01", 100), inv("INV/7", "2026-06-01", 100, {}, "b.csv"), /only in punctuation or zeros/],
    ["no party on one side", inv("INV-7", "2026-06-01", 100), inv("INV-7", "2026-06-01", 100, { party: null }, "b.csv"), /party is not given/],
    ["a party written in another way", inv("INV-7", "2026-06-01", 100), inv("INV-7", "2026-06-01", 100, { party: "Shah Traders LLP" }, "b.csv"), /party is written differently/],
    ["a masked number: only 4 characters are known", inv("XXXXX6789", "2026-06-01", 100), inv("XXXXX6789", "2026-06-01", 100, {}, "b.csv"), /masked/],
    ["a masked party", inv("INV-7", "2026-06-01", 100, { party: "XXXXXX3210@okaxis" }), inv("INV-7", "2026-06-01", 100, { party: "XXXXXX3210@okaxis" }, "b.csv"), /masked/],
    ["the same number in another year", inv("7", "2025-06-01", 100), inv("7", "2026-06-01", 100), /365 days apart/],
    ["the same number a week later", inv("AGR-7", "2026-06-01", 100), inv("AGR-7", "2026-06-08", 100), /7 days apart/],
    ["a payment with no number", pay("NEFT Shah", "2026-06-01", -100, { counterparty: "Shah" }), pay("IMPS Shah", "2026-06-02", -100, { counterparty: "Shah" }), /no document number/],
    ["the same narration, other reference", pay("NEFT/XXXX1111/RAMESH TRADERS", "2026-06-01", -100), pay("NEFT/XXXX2222/RAMESH TRADERS", "2026-06-02", -100), /narration/],
    ["the same bank line in two exports", pay("Card sales", "2026-06-01", 100, { balance: 900 }), pay("Card sales", "2026-06-01", 100, { balance: 900 }, "b.csv"), /running balance/],
  ])("%s", (_name, a, b, reason) => {
    const d = find(a, b);
    expect(shape(d)).toEqual({ certain: [], possible: [[1, 2]] });
    expect(why(d)).toMatch(reason);
  });
  it("a possible copy beside a certain one: the certain money is not counted again", () => {
    const d = find(inv("INV-7", "2026-06-01", 100), other, inv("INV-7", "2026-06-01", 100), inv("INV-8", "2026-06-02", 100));
    expect(shape(d)).toEqual({ certain: [[1, 3]], possible: [[1, 4]] });
    expect([d.certain[0]!.atStake, d.possible[0]!.atStake]).toEqual([100, 100]);
  });
});

describe("recurring items, instalments and reversals are never certain", () => {
  const months = ["01", "02", "03", "04", "05", "06"];
  it("rent, salary and subscriptions at regular intervals are left alone, also with one agreement number", () => {
    expect(shape(find(...months.map((m) => pay("Rent", `2026-${m}-05`, -8_000_000))))).toEqual(none);
    const agreement = find(...months.map((m) => inv("RENT-AGR", `2026-${m}-05`, 8_000_000)));
    expect(shape(agreement)).toEqual(none);
    expect(agreement.recurring).toBe(1);
    expect(shape(find(...["01", "02", "04", "05"].map((m) => inv("RENT-AGR", `2026-${m}-05`, 8_000_000))))).toEqual(none); // one month missing
    expect(shape(find(...["01", "08", "15"].map((x) => inv("SUB-1", `2026-06-${x}`, 500))))).toEqual(none);
    expect(shape(find(...["01", "02", "03", "04", "05"].map((x, i) => inv(`MILK-${i}`, `2026-06-${x}`, 500))))).toEqual(none);
  });
  it("one extra payment inside a monthly series is a question", () => {
    expect(shape(find(...["01-05", "02-05", "02-06", "03-05"].map((d) => pay("Rent", `2026-${d}`, -100)))).possible).toEqual([[2, 3]]);
    expect(shape(find(...["01-05", "02-05", "02-05", "03-05"].map((d) => pay("Rent", `2026-${d}`, -100)))).possible).toEqual([[2, 3]]);
    // The number is reused every month, so it does not name one document.
    expect(shape(find(...["01-05", "02-05", "03-05", "04-05"].map((d) => inv("AGR", `2026-${d}`, 100)), other, inv("AGR", "2026-04-05", 100, {}, "b.csv")))).toEqual({ certain: [], possible: [[4, 6]] });
  });
  it("equal salaries paid on one day are different people, unless the same person is named twice", () => {
    const d = find(pay("Salary", "2026-06-07", -1_500_000), pay("Salary", "2026-06-07", -1_500_000), pay("Staff wages", "2026-06-07", -1_500_000));
    expect(shape(d)).toEqual(none);
    expect(d.notes.join()).toMatch(/3 salary or wage rows/);
    expect(shape(find(pay("Salary June Meena", "2026-06-07", -1_500_000), pay("Salary June Meena", "2026-06-08", -1_500_000), pay("Salary June Ravi", "2026-06-07", -1_500_000)))).toEqual({ certain: [], possible: [[1, 2]] });
    const named = { counterparty: "Meena K" };
    expect(shape(find(pay("Salary", "2026-06-07", -1_500_000, named), pay("Salary", "2026-06-08", -1_500_000, named)))).toEqual({ certain: [], possible: [[1, 2]] });
  });
  it.each(["EMI", "2nd instalment", "part payment", "instalment 2 of 6", "refund", "reversal", "cheque returned"])("a payment described as %s stays possible, even with one reference", (word) => {
    const p = { counterparty: "Shah" };
    const d = find(pay(`${word} pay_Qw12Er34Ty`, "2026-06-01", -100, p), pay(`${word} pay_Qw12Er34Ty`, "2026-06-01", -100, p, "b.csv"));
    expect(shape(d)).toEqual({ certain: [], possible: [[1, 2]] });
    expect(why(d)).toMatch(/instalment|refund or reversal/);
  });
  it("credit notes stay possible; a reversal on file makes a certain one possible", () => {
    expect(shape(find(inv("CN-7", "2026-06-01", 100), inv("CN-7", "2026-06-01", 100, {}, "b.csv"))).certain).toEqual([]);
    expect(shape(find(inv("INV-7", "2026-06-01", -100), inv("INV-7", "2026-06-01", -100, {}, "b.csv"))).certain).toEqual([]);
    expect(shape(find(inv("INV-7", "2026-06-01", 100), inv("INV-7", "2026-06-01", -100)))).toEqual(none);
    const fixed = find(inv("INV-7", "2026-06-01", 100), inv("INV-7", "2026-06-01", 100, {}, "b.csv"), inv("X-1", "2026-06-20", -100));
    expect(shape(fixed)).toEqual({ certain: [], possible: [[1, 2]] });
    expect(why(fixed)).toMatch(/may already be corrected/);
    const p = { counterparty: "Shah" };
    const bounced = find(pay("Cheque no 004512", "2026-06-01", -100, p), pay("Cheque no 004512", "2026-06-02", 100, p), pay("Cheque no 004512", "2026-06-04", -100, p));
    expect(shape(bounced)).toEqual({ certain: [], possible: [[1, 3]] });
  });
});

describe("one GST invoice on several rows", () => {
  const line = (n: string, total: number, tax: number | null = null, file = "gst.csv") => inv(n, "2026-06-01", total, { tax }, file);
  it("value, CGST and SGST lines are one invoice, together or spread over the file", () => {
    expect(shape(find(line("INV-7", 1000), line("INV-7", 90), line("INV-7", 90)))).toEqual(none);
    expect(shape(find(line("INV-7", 1000), line("INV-8", 500), line("INV-7", 90), line("INV-8", 45), line("INV-7", 90), line("INV-8", 45)))).toEqual(none);
    expect(shape(find(line("INV-7", 1000, 50), line("INV-8", 7, 1), line("INV-7", 1000, 120)))).toEqual(none); // two tax rates
  });
  it("the whole invoice again, line by line or as one total, is certain and counted as a whole", () => {
    const d = find(line("INV-7", 1000), line("INV-7", 90), line("INV-7", 90), line("INV-7", 1000, null, "b.csv"), line("INV-7", 90, null, "b.csv"), line("INV-7", 90, null, "b.csv"));
    expect(d.certain).toEqual([expect.objectContaining({ recordIds: [1, 2, 3, 4, 5, 6], extraIds: [4, 5, 6], atStake: 1180 })]);
    expect(find(line("INV-7", 1000), line("INV-7", 90), line("INV-7", 90), line("INV-7", 1180, null, "b.csv")).certain).toEqual([expect.objectContaining({ extraIds: [4], atStake: 1180 })]);
    expect(find(line("INV-7", 500), line("INV-7", 500), line("INV-7", 500, null, "b.csv"), line("INV-7", 500, null, "b.csv")).certain).toEqual([expect.objectContaining({ extraIds: [3, 4], atStake: 1000 })]);
  });
  it("equal rows side by side, tax-only rows, and a file that lists every invoice twice may be lines: possible", () => {
    const beside = find(line("INV-7", 500), line("INV-7", 500), other);
    expect(shape(beside)).toEqual({ certain: [], possible: [[1, 2]] });
    expect(why(beside)).toMatch(/lines of one invoice/);
    expect(shape(find(line("INV-7", 90, 90), line("INV-9", 7), line("INV-7", 90, 90)))).toEqual({ certain: [], possible: [[1, 3]] });
    const layout = find(line("INV-7", 90), line("INV-8", 45), line("INV-7", 90), line("INV-8", 45));
    expect(layout.certain).toEqual([]);
    expect(layout.possible).toHaveLength(2);
    expect(why(layout)).toMatch(/lines of one invoice/);
  });
});

describe("the two results", () => {
  const rows = store([inv("INV-7", "2026-06-01", 118_000), other, inv("INV-7", "2026-06-01", 118_000), pay("NEFT Shah", "2026-06-01", -5_000, { counterparty: "Shah" }), pay("NEFT Shah", "2026-06-02", -5_000, { counterparty: "Shah" })]);
  it("keep certain and possible apart, cite the rows and state the settings", () => {
    const c = computeDuplicateRecords(rows, {}), p = computePossibleDuplicates(rows, {});
    expect([val(c, "certain_groups"), val(c, "certain_at_stake"), val(p, "possible_groups"), val(p, "possible_at_stake")]).toEqual([1, 118_000, 1, 5_000]);
    expect(c.figures.find((f) => f.key === "certain:1:at_stake")).toMatchObject({ value: 118_000, unit: "paise", recordIds: [1, 3] });
    expect(p.figures.find((f) => f.key === "possible:4:at_stake")).toMatchObject({ value: 5_000, recordIds: [4, 5], label: expect.stringMatching(/^Possible/) });
    expect([c.params, p.params]).toEqual([{ nearDays: 5 }, { nearDays: 5 }]);
    expect(JSON.stringify(c)).not.toMatch(/possible_/);
    expect(p.confidence.level).toBe("low"); // so the report checks demand a caveat
    expect(c.confidence.level).toBe("high");
    expect(c.assumptions.join()).toMatch(/Nothing was removed/);
  });
  it("say why when they cannot be worked out, and never answer zero then", () => {
    const all = (r: ComputeResult) => r.figures.map((f) => [f.value, f.unknown]);
    for (const f of [computeDuplicateRecords, computePossibleDuplicates]) {
      expect(all(f([], {}))).toEqual([[null, "No invoices or payments on file"], [null, "No invoices or payments on file"]]);
      for (const nearDays of [-1, 7, 1.5]) expect(all(f(rows, { nearDays }))[0]).toEqual([null, "nearDays must be a whole number from 0 to 6"]);
    }
    const bare = store([pay("Rent", "2026-06-01", -100), pay("Power", "2026-06-02", -200)]);
    expect(all(computeDuplicateRecords(bare, {}))[0]).toEqual([null, expect.stringMatching(/both a document number and a named party/)]);
    expect(val(computePossibleDuplicates(bare, {}), "possible_groups")).toBe(0);
    expect(val(computeDuplicateRecords(store([other]), {}), "certain_groups")).toBe(0);
  });
  it("an impossible row is skipped with a reason; the rest is used", () => {
    const bad = { ...rows[0]!, id: 99, data: { ...rows[0]!.data, date: "2026-02-31" } } as StoredRecord;
    const r = computeDuplicateRecords([bad, ...rows], {});
    expect(r.figures).toEqual(computeDuplicateRecords(rows, {}).figures);
    expect(r.skipped).toEqual([{ recordId: 99, why: "The date is not a real calendar day" }]);
  });
  it("more groups than are listed: the totals still count all, and it says so", () => {
    const many = store(Array.from({ length: 60 }, (_, i) => [inv(`N-${i}`, "2026-06-01", 100 + i, {}, "a.csv"), inv(`N-${i}`, "2026-06-01", 100 + i, {}, "b.csv")]).flat());
    const r = computeDuplicateRecords(many, {});
    expect(val(r, "certain_groups")).toBe(60);
    expect(r.figures).toHaveLength(2 + 20);
    expect(r.notes.join()).toMatch(/40 more/);
    const i = intakeDuplicates(many, []);
    expect([i.certain.groups, i.certain.list.length, i.certain.atStake]).toEqual([60, 50, 60 * 100 + (59 * 60) / 2]);
  });
  it("one entry on file many times: the report keeps the first ten rows and the real count", () => {
    const i = intakeDuplicates(store(Array.from({ length: 14 }, (_, n) => inv("INV-7", "2026-06-01", 100, {}, `f${n}.csv`))), []);
    expect(i.certain.list).toEqual([expect.objectContaining({ onFile: 14, atStake: 1300 })]);
    expect(i.certain.list[0]!.copies).toHaveLength(10);
  });
  it("properties: order never matters, ids are real, a possible group is never also certain, and extras are counted once", async () => {
    const day = fc.integer({ min: 1, max: 9 }).map((d) => `2026-06-0${d}`);
    const party = fc.constantFrom("Shah", "Asha", null, "XXXX1234");
    const row = fc.oneof(
      fc.tuple(fc.constantFrom("1", "2", "XXXX5678"), day, fc.constantFrom(100, 90, -100), party, fc.constantFrom("a", "b")).map(([n, d, t, p, f]) => inv(n, d, t, { party: p }, f)),
      fc.tuple(fc.constantFrom("Rent", "cheque no 12345", "EMI", ""), day, fc.constantFrom(100, -100), party, fc.constantFrom("a", "b"), fc.constantFrom(null, 7)).map(([n, d, t, p, f, balance]) => pay(n, d, t, { counterparty: p, balance }, f)),
    );
    await fc.assert(fc.property(fc.array(row, { maxLength: 24 }).map(store).chain((rs) => fc.tuple(fc.constant(rs), fc.shuffledSubarray(rs, { minLength: rs.length, maxLength: rs.length }))), ([rs, mixed]) => {
      const d = findDuplicates(rs);
      expect(findDuplicates(mixed)).toEqual(d);
      const extras = [...d.certain, ...d.possible].flatMap((g) => g.extraIds);
      expect(new Set(extras).size).toBe(extras.length);
      for (const g of [...d.certain, ...d.possible]) {
        expect(g.recordIds.every((i) => i >= 1 && i <= rs.length)).toBe(true);
        expect(g.recordIds.length).toBeGreaterThan(g.extraIds.length);
        expect(g.atStake).toBeGreaterThan(0);
      }
      expect(d.possible.every((g) => g.why.length > 0)).toBe(true);
      for (const f of [computeDuplicateRecords, computePossibleDuplicates]) for (const x of f(rs, {}).figures) expect(x.value === null ? x.unknown : x.recordIds.length).toBeTruthy();
    }), { numRuns: 200 });
  });
});

describe("what would change", () => {
  it("lists each computed figure with and without the extra rows, and changes no record", () => {
    const rows = store([pay("cheque no 12345", "2026-11-02", -50_000, { counterparty: "Shah", category: "Stock" }), pay("cheque no 12345", "2026-11-02", -50_000, { counterparty: "Shah", category: "Stock" }, "b.csv"), pay("Power", "2026-11-05", -10_000, { category: "Power" }), inv("INV-7", "2026-06-01", 100), inv("INV-7", "2026-06-01", 100, {}, "b.csv")]);
    const before = structuredClone(rows);
    /** A small total of a month's outgoings, to see what changes in it without the copies. */
    const outgoing = (rs: StoredRecord[]): ComputeResult => {
      const out = rs.filter((r) => r.type === "transaction" && (r.data as RecordData["transaction"]).amount < 0);
      return { tool: "compute_expense_anomalies", params: { month: "2026-11" }, figures: [{ key: "total_outgoing", label: "Total outgoing in 2026-11", unit: "paise", value: out.reduce((n, r) => n - (r.data as RecordData["transaction"]).amount, 0), recordIds: out.map((r) => r.id) }], sampleSize: out.length, confidence: "high", notes: [] } as unknown as ComputeResult;
    };
    const plan = [{ tool: "compute_expense_anomalies", params: { month: "2026-11" }, compute: outgoing as never }];
    const all = figuresWithout(rows, [2, 5], plan);
    expect(all).toContainEqual({ tool: "compute_expense_anomalies", key: "total_outgoing", label: "Total outgoing in 2026-11", unit: "paise", now: 110_000, without: 60_000 });
    expect(all).toContainEqual({ tool: "records", key: "total:purchase_invoice", label: "Total of purchase invoices on file", unit: "paise", now: 200, without: 100 });
    expect(all.map((c) => c.label).join()).not.toMatch(/power/i);
    expect(figuresWithout(rows, [], plan)).toEqual([]);
    expect(rows).toEqual(before);
    const i = intakeDuplicates(rows, plan);
    expect(i.certain.changes).toEqual(all);
    expect(i.possible.changes).toEqual([]);
  });
});

describe("from real file layouts, masked", () => {
  const csv = (fileName: string, ...lines: string[]) => ({ fileName, data: Buffer.from(lines.join("\n")) });
  it("Tally rows: the same voucher twice is certain; a credit note is not an invoice", () => {
    const r = readAccountingExport(csv("tally.csv", "Date,Particulars,Voucher Type,Voucher No,Gross Total", '01/06/2026,Shah Traders,Purchase,25-26/014,"1,18,000.00"', "02/06/2026,Asha,Purchase,9,500.00", '01/06/2026,SHAH TRADERS,Purchase,25-26/014,"1,18,000.00 Cr"', '03/06/2026,Shah Traders,Credit Note,25-26/014,"1,18,000.00"'), { preset: "tally", dateOrder: "dmy" });
    const d = findDuplicates(r.records.map((x, i) => ({ ...x, id: i + 1 }) as StoredRecord));
    expect(d.certain).toEqual([expect.objectContaining({ number: "25-26/014", party: "Shah Traders", atStake: 11_800_000 })]);
    expect(d.certain[0]!.copies.map((c) => c.rows[0]!.row)).toEqual([2, 4]);
  });
  it("no account, card or phone number leaves, even from a record stored unmasked", () => {
    const account = "123456789012", phone = "9876543210", card = "4111111111111111";
    const rows = store([inv(account, "2026-06-01", 100, { party: `A/C ${account}` }, `bank ${account}.csv`), inv(account, "2026-06-01", 100, { party: `A/C ${account}` }, "b.csv"), pay(`UPI ${phone} card ${card}`, "2026-06-01", -100, { counterparty: `Ravi ${phone}` }), pay("UPI", "2026-06-02", -100, { counterparty: `Ravi ${phone}` }), pay(`UTR ${account}`, "2026-06-01", -900, { counterparty: "Shah" }), pay(`UTR ${account}`, "2026-06-01", -900, { counterparty: "Shah" }, "b.csv")]);
    const out = JSON.stringify([findDuplicates(rows), computeDuplicateRecords(rows, {}), computePossibleDuplicates(rows, {}), intakeDuplicates(rows, [])]);
    for (const n of [account, phone, card]) expect(out).not.toContain(n);
    expect(out).toContain("9012");
    expect(findDuplicates(rows).certain).toEqual([]);
    const b = readBankStatement(csv("bank.csv", "Date,Narration,Withdrawal,Deposit,Balance", `01/06/2026,NEFT ${account} RAMESH,500.00,,1000.00`, `02/06/2026,NEFT ${phone} RAMESH,500.00,,500.00`), { dateOrder: "dmy" });
    expect(findDuplicates(b.records.map((x, i) => ({ ...x, id: i + 1 }) as StoredRecord)).possible).toHaveLength(1);
  });
});
