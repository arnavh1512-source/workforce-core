import { describe, expect, it } from "vitest";
import { checkCsvFile, parseCsv } from "../../src/ingest/csv.ts";
import { detectHeaderRow, mapRows, suggestColumn, suggestMapping } from "../../src/ingest/mapping.ts";
import { normalisePhone, parseAmount, parseDate } from "../../src/ingest/values.ts";

/** ADR-0035: the shared, domain-neutral import helpers (moved from Shopify BI unchanged, plus mapping and row reports). */
describe("shared ingest", () => {
  it("CSV, amounts, dates and phones as before", () => {
    expect(parseCsv(`a,"b,c"\r\n"d ""q""",e\n`)).toEqual([["a", "b,c"], ['d "q"', "e"]]);
    expect(checkCsvFile({ fileName: "x.csv", contentType: "text/csv", data: Buffer.from("a,b") })).toBeNull();
    expect(checkCsvFile({ fileName: "x.csv", contentType: "text/csv", data: Buffer.from("a,b") }, 2)).toMatch(/over 2 bytes/);
    expect(parseAmount("₹1,50,000.50")).toBe(15000050);
    expect(parseDate("03/04/2026", "Asia/Kolkata")).toEqual({ ambiguous: true });
    expect(parseDate("16/11/2026 10:15", "Asia/Kolkata")).toMatchObject({ iso: "2026-11-16T04:45:00.000Z" });
    expect(normalisePhone("098765 43210")).toBe("+919876543210");
  });

  it.each([
    "2026-02-29T10:15:00Z",
    "2026-02-30 10:15:00 +0530",
    "2026-04-31T23:59:59.500-04:00",
    "2100-02-29T12:00:00+05:30",
  ])("rejects an impossible calendar day before zone conversion: %s", (value) => {
    expect(parseDate(value, "Asia/Kolkata")).toEqual({ error: "is not a date and time" });
  });

  it("keeps leap-day timestamps that cross a UTC date boundary", () => {
    expect(parseDate("2024-02-29 00:15:00 +0530", "UTC")).toEqual({ iso: "2024-02-28T18:45:00.000Z" });
    expect(parseDate("2024-02-29T23:59:59.500-04:00", "UTC")).toEqual({ iso: "2024-03-01T03:59:59.500Z" });
  });

  it("header detection skips title lines; suggestions never repeat a field", () => {
    const rows = parseCsv("Company Ltd\nPeriod: Nov\n\nDate,Amount,Narration,Amount\n1/1/2026,5,x,6\n");
    const tables = { variants: { date: "date", amount: "amount", narration: "text" } as const };
    expect(detectHeaderRow(rows, (h) => suggestColumn(h, tables) !== null)).toBe(2);
    expect(suggestMapping(rows[2]!, tables)).toEqual(["date", "amount", "text", "ignore"]);
    expect(detectHeaderRow([["x"], ["y"]], () => false)).toBe(-1);
  });

  it("mapRows: provenance on every record; a bad or throwing row is reported and the rest go on; blank rows skipped; cap", () => {
    const rows = [["h1", "h2"], ["1", "a"], ["", ""], ["bad", "b"], ["boom", "c"], ["4", "d"]];
    const r = mapRows<"n" | "s", { n: number; s: string }>(rows, 0, ["n", "s"], (c) => {
      if (c.n === "boom") throw new Error("exploded");
      const n = Number(c.n);
      return Number.isInteger(n) ? { ok: { n, s: c.s! } } : { error: "not a number", column: "n" };
    }, { file: "f.csv", rowCap: 100, label: (f) => f.toUpperCase() });
    expect(r.records).toEqual([{ n: 1, s: "a", source: { file: "f.csv", row: 2 } }, { n: 4, s: "d", source: { file: "f.csv", row: 6 } }]);
    expect(r.errors).toEqual([{ file: "f.csv", row: 4, column: "N", problem: "not a number" }, { file: "f.csv", row: 5, column: null, problem: "exploded" }]);
    expect(r.rowsRead).toBe(4);
    const capped = mapRows(rows, 0, ["n", "s"], () => ({ ok: {} }), { file: "f.csv", rowCap: 2 });
    expect(capped).toMatchObject({ rowsRead: 2, truncated: true });
  });
});
