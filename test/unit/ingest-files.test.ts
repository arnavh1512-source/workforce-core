import { deflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { extractPdfText } from "../../src/ingest/pdf.ts";
import { hasSensitive, maskSensitive } from "../../src/ingest/sensitive.ts";
import { excelSerialDate, readXlsx } from "../../src/ingest/xlsx.ts";
import { ZIP_LIMITS, zipEntries, zipRead } from "../../src/ingest/zip.ts";
import { makePdf, makeXlsx, makeZip } from "../../src/testing/office-fixtures.ts";

/** ADR-0036: xlsx, pdf text and sensitive-number masking, added to the shared ingest. Synthetic files only. */
describe("zip", () => {
  it("reads stored and deflated entries; refuses non-zips and bombs", () => {
    for (const store of [true, false]) {
      const z = makeZip({ "a.txt": "hello", "b/c.xml": "<x/>" }, { store });
      expect(zipEntries(z).map((e) => e.name)).toEqual(["a.txt", "b/c.xml"]);
      expect(zipRead(z, "a.txt")!.toString()).toBe("hello");
      expect(zipRead(z, "missing")).toBeNull();
    }
    expect(() => zipEntries(Buffer.from("not a zip at all, just text here"))).toThrow(/not a zip/);
    const bomb = makeZip({ "big.xml": "0".repeat(5_000_000) });
    expect(() => zipEntries(bomb)).toThrow(/zip bomb|too large/);
    expect(ZIP_LIMITS.maxRatio).toBeLessThanOrEqual(200);
    expect(deflateRawSync(Buffer.from("x")).length).toBeGreaterThan(0);
  });
});

describe("xlsx", () => {
  it("rows as text, keeping spreadsheet row numbers, shared strings and numbers; formulas never run", () => {
    const x = makeXlsx([["Date", "Narration", "Amount"], [46000, "UPI/ravi@okaxis/rent", 25000.5], [], ["", "=HYPERLINK(\"http://evil\")", 1]]);
    const r = readXlsx(x);
    expect(r.sheets).toEqual(["Sheet1"]);
    expect(r.rows[0]).toEqual(["Date", "Narration", "Amount"]);
    expect(r.rows[1]).toEqual(["46000", "UPI/ravi@okaxis/rent", "25000.5"]);
    expect(r.rows[2]).toEqual([]);
    expect(r.rows[3]![1]).toBe('=HYPERLINK("http://evil")'); // text, not evaluated
    expect(excelSerialDate(46000)).toBe("2025-12-09");
    expect(excelSerialDate(-1)).toBeNull();
    expect(readXlsx(makeXlsx([["a"], ["b"], ["c"]]), { maxRows: 2 })).toMatchObject({ truncated: true, rows: [["a"], ["b"]] });
    // A tiny file that claims a huge row or column costs nothing.
    const claims = (cell: string, row: number) => makeZip({ "xl/workbook.xml": '<workbook><sheets><sheet name="S" r:id="rId1"/></sheets></workbook>', "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>', "xl/worksheets/sheet1.xml": `<worksheet><sheetData><row r="1"><c r="A1"><v>1</v></c></row><row r="${row}"><c r="${cell}"><v>2</v></c></row></sheetData></worksheet>` });
    expect(readXlsx(claims("A20000000", 20_000_000))).toEqual({ sheets: ["S"], rows: [["1"]], truncated: true });
    expect(() => readXlsx(claims("ZZZ2", 2))).toThrow(/beyond column/);
    expect(() => readXlsx(makeZip({ "x.txt": "x" }))).toThrow(/not an xlsx/);
  });
});

describe("pdf text", () => {
  it("reads text from compressed and plain content streams; refuses non-PDFs and encrypted files", () => {
    for (const compress of [true, false]) {
      const p = extractPdfText(makePdf(["TAX INVOICE No. INV-0042", "Total (Rs.) 12,500.00", "Paren (test) \\ ok"], { compress }));
      expect(p.pages).toBe(1);
      expect(p.text.split("\n")).toEqual(["TAX INVOICE No. INV-0042", "Total (Rs.) 12,500.00", "Paren (test) \\ ok"]);
    }
    expect(() => extractPdfText(Buffer.from("hello"))).toThrow(/not a PDF/);
    expect(() => extractPdfText(Buffer.from("%PDF-1.4\n<< /Encrypt 5 0 R >>"))).toThrow(/encrypted/);
    expect(extractPdfText(Buffer.from("%PDF-1.4\n1 0 obj << /Type /Page >> endobj")).text).toBe("");
  });
});

describe("sensitive numbers", () => {
  it("masks account, card and ID numbers to the last 4; leaves amounts, dates, IFSC and invoice numbers", () => {
    const t = "A/c 50100123456789 IFSC HDFC0001234 card 4111 1111 1111 1111 Aadhaar 2345 6789 0123 PAN ABCPE1234F GSTIN 24ABCPE1234F1Z5 UPI ravi.shah@okaxis amount 1,25,000.00 on 2026-12-10 INV-2026-0042 total 150000.00";
    const m = maskSensitive(t);
    for (const raw of ["50100123456789", "4111 1111 1111 1111", "2345 6789 0123", "ABCPE1234F", "24ABCPE1234F1Z5", "ravi.shah@"]) expect(m).not.toContain(raw);
    expect(m).toContain("XXXXXXXXXX6789");
    expect(m).toContain("XXXXXXXXXXXX1111");
    expect(m).toContain("HDFC0001234");
    expect(m).toContain("1,25,000.00");
    expect(m).toContain("2026-12-10");
    expect(m).toContain("INV-2026-0042");
    expect(m).toContain("150000.00");
    expect(m).toContain("@okaxis");
    expect(maskSensitive(m)).toBe(m); // masking twice changes nothing
    expect(hasSensitive("card 4111111111111111")).toBe(true);
    expect(hasSensitive("4111 1111 1111 1112 is not a card")).toBe(false); // fails Luhn, 16 digits with spaces
    expect(maskSensitive("a/c 912345678 and 30211234567")).toBe("a/c XXXXX5678 and XXXXXXX4567"); // 9 and 11 digits: no card rule helps
    // Beside punctuation, at the end of a sentence, in lower case, and phones with a gap.
    for (const raw of ["NEFT-912345678-RENT", "a/c 912345678, branch", "to 912345678.", "pan abcpe1234f", "24abcpe1234f1z5", "call 98765 43210", "+91 98765-43210"]) {
      const m = maskSensitive(raw);
      expect(m, raw).toMatch(/X{4,}/);
      expect(m, raw).not.toMatch(/91234|abcpe|98765/i);
    }
    for (const fine of ["₹123456789", "1234567890.50", "12,34,56,789.00", "2026-12-10 10:00", "INV-2026-0042", "10001 12345"]) expect(maskSensitive(fine)).toBe(fine);
    expect(maskSensitive("email info@clinic.in")).toBe("email info@clinic.in");
    expect(maskSensitive("card 4111 1111 1111 1111 1234 end")).toBe("card XXXXXXXXXXXX1111 1234 end");
  });
});
