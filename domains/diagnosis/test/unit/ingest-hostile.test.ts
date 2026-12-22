import { describe, expect, it } from "vitest";
import { readPdfInvoice, readReviews, readSpreadsheet } from "../../src/ingest/readers.ts";
import { makePdf } from "../../../../src/testing/office-fixtures.ts";
import { quick } from "../../../../src/testing/quick.ts";

/** Security review H1, through the readers the console and the agents call. Synthetic files only. */
const invoice = (...lines: string[]) => readPdfInvoice({ fileName: "a.pdf", data: makePdf(["Some text to be a readable page", ...lines]) });
const csv = (s: string) => readSpreadsheet({ fileName: "a.csv", data: Buffer.from(s) }, { as: "transactions" });

// Generous per test: other suites share the machine. quick() is what bounds the reading.
describe("hostile files through the readers", { timeout: 120_000 }, () => {
  it("a very long line in an invoice is not searched, and does not join the lines around it", () => {
    for (const s of ["1", "1a", "1,"]) for (const label of ["Invoice no", "Total"]) quick(`${label} ${s}`, () => expect(invoice(`${label} ${s.repeat(60_000)}!`).records).toEqual([]));
    const ok = ["Invoice no INV-7", "Date 16/11/2026", "Total 500.00"];
    expect(invoice(...ok).records).toHaveLength(1);
    // "Supplier" alone, then an unreadable line, then another: the party stays unknown, never the wrong line.
    expect(invoice(...ok, "Supplier", "x".repeat(600), "Asha Traders").records[0]!.data).toMatchObject({ number: "INV-7", total: 50_000, party: null });
    expect(invoice(...ok, "Supplier", "Asha Traders").records[0]!.data).toMatchObject({ party: "Asha Traders" });
  });
  it("cells made of one unbroken run are not masked character by character", () => {
    const r = quick("dotted cells", () => csv(`Date,Amount,Description\n${`2026-01-02,5,${"a.".repeat(1_995)}\n`.repeat(1_200)}`), 12_000);
    expect(r.records).toHaveLength(1_200);
    expect(r.records[0]!.data).toMatchObject({ description: "[long text left out]" });
  });
  it("a header with very many columns is refused; every row would pay for each", () => {
    const r = quick("wide", () => csv(`Date,Amount${",".repeat(300_000)}\n${"x\n".repeat(20_000)}`));
    expect(r.records).toEqual([]);
    expect(r.errors[0]!.problem).toMatch(/more than 1000 columns/);
  });
  it("a JSON list longer than the row cap is read up to the cap and reported as cut short", () => {
    const list = Array.from({ length: 5 }, () => ({ date: "2026-01-02", rating: 5 }));
    const read = (rowCap: number) => readReviews({ fileName: "r.json", data: Buffer.from(JSON.stringify(list)) }, { rowCap });
    expect(read(3)).toMatchObject({ rowsRead: 3, truncated: true });
    expect(read(5)).toMatchObject({ rowsRead: 5, truncated: false });
  });
});
