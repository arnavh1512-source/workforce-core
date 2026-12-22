import { deflateSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { maskPhones } from "../../src/console/html.ts";
import { CSV_MAX_CELLS, CSV_MAX_COLUMNS, parseCsv } from "../../src/ingest/csv.ts";
import { extractPdfText, PDF_LIMITS } from "../../src/ingest/pdf.ts";
import { dropLongRuns, parseDate } from "../../src/ingest/values.ts";
import { readXlsx, XLSX_MAX_CELL_CHARS, XLSX_MAX_CELLS, XLSX_MAX_CHARS } from "../../src/ingest/xlsx.ts";
import { makeZip } from "../../src/testing/office-fixtures.ts";
import { quick } from "../../src/testing/quick.ts";

/** Security review H1: a small hostile file must not hold up the process. Synthetic text only. */
const xlsx = (sheet: string, over: Record<string, string> = {}) => makeZip({
  "xl/workbook.xml": '<workbook><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>',
  "xl/_rels/workbook.xml.rels": '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  "xl/worksheets/sheet1.xml": sheet, ...over,
}, { store: true });
const pdf = (...streams: string[]) => Buffer.from(`%PDF-1.4\n${streams.map((s) => `<</Length ${s.length}>>stream\n${s}\nendstream\n`).join("")}`, "latin1");
const text = (content: string) => extractPdfText(pdf(content)).text;

describe("hostile xlsx", { timeout: 120_000 }, () => {
  it("a relationship id is compared, never run as a pattern", () => {
    const wb = (rid: string) => ({ "xl/workbook.xml": `<sheet name="S" r:id="${rid}"/>` });
    quick("rid", () => expect(() => readXlsx(xlsx("", { ...wb("(a+)+!"), "xl/_rels/workbook.xml.rels": `<Relationship Id="${"a".repeat(29)}" Target="x"/>` }))).toThrow(/unexpected worksheet path/));
    // A pattern that would match every id finds nothing.
    expect(() => readXlsx(xlsx("<row/>", wb(".*")))).toThrow(/unexpected worksheet path/);
    // Either order of attributes, and the right one of several.
    const rels = '<Relationships><Relationship Target="worksheets/other.xml" Id="rId10"/><Relationship Target="/xl/worksheets/sheet1.xml" Type="t" Id="rId1"/></Relationships>';
    expect(readXlsx(xlsx("<row><c><v>7</v></c></row>", { "xl/_rels/workbook.xml.rels": rels })).rows).toEqual([["7"]]);
  });
  it("tags that are never closed, in every part, take time in step with their length", () => {
    const n = 100_000;
    for (const s of ["<row", "<row>", "<row><c"]) quick(s, () => expect(readXlsx(xlsx(s.repeat(n))).rows).toEqual([]));
    for (const s of ["<c", "<c>", '<c t="inlineStr"><t>']) quick(`row ${s}`, () => readXlsx(xlsx(`<row>${s.repeat(n)}</row>`)));
    quick("shared strings", () => readXlsx(xlsx("<row/>", { "xl/sharedStrings.xml": "<si>".repeat(n) })));
    quick("shared text", () => readXlsx(xlsx("<row/>", { "xl/sharedStrings.xml": `<si>${"<t>".repeat(n)}</si>` })));
    quick("workbook", () => expect(() => readXlsx(xlsx("", { "xl/workbook.xml": `<sheet ${' name=""'.repeat(30_000)}>` }))).toThrow(/no sheets/));
    quick("rels", () => expect(() => readXlsx(xlsx("", { "xl/_rels/workbook.xml.rels": '<Relationship Id="rId1" '.repeat(1_200) }))).toThrow(/unexpected/));
  });
  it("a character number that does not exist is left as written, never an error", () => {
    const cell = (v: string) => readXlsx(xlsx(`<row><c t="inlineStr"><is><t>${v}</t></is></c></row>`)).rows[0]![0];
    expect(cell("a&#99999999;b")).toBe("a&#99999999;b");
    expect(cell("&#x110000;")).toBe("&#x110000;");
    expect(cell("&#x10FFFF;&#8377;")).toBe("\u{10FFFF}\u20B9");
  });
  it("cells and text are capped for the whole sheet, and the result says so", () => {
    const wide = readXlsx(xlsx(Array.from({ length: 6_000 }, (_, i) => `<row r="${i + 1}"><c r="SF${i + 1}"><v>1</v></c></row>`).join("")));
    expect(wide.truncated).toBe(true);
    expect(wide.rows.reduce((s, r) => s + r.length, 0)).toBeLessThanOrEqual(XLSX_MAX_CELLS);
    const big = readXlsx(xlsx('<row><c t="s"><v>0</v></c></row>'.repeat(1_000), { "xl/sharedStrings.xml": `<si><t>${"x".repeat(100_000)}</t></si>` }));
    expect(big.truncated).toBe(true);
    expect(big.rows[0]![0]!.length).toBe(XLSX_MAX_CELL_CHARS);
    expect(big.rows.reduce((s, r) => s + r[0]!.length, 0)).toBeLessThanOrEqual(XLSX_MAX_CHARS);
    // The limit is on the whole cell, however many runs its text comes in.
    const runs = readXlsx(xlsx('<row><c t="s"><v>0</v></c></row>', { "xl/sharedStrings.xml": `<si>${`<t>${"x".repeat(20_000)}</t>`.repeat(3)}</si>` }));
    expect(runs.rows[0]![0]!.length).toBe(XLSX_MAX_CELL_CHARS);
  });
  it("an empty row or string written as <row/> or <si/> does not swallow the next one", () => {
    expect(readXlsx(xlsx('<row r="1"/><row r="2"><c t="s"><v>1</v></c></row>', { "xl/sharedStrings.xml": "<sst><si/><si><r><t>a</t></r><r><t xml:space=\"preserve\"> b</t></r></si></sst>" })).rows).toEqual([[], ["a b"]]);
  });
});

describe("hostile pdf", { timeout: 120_000 }, () => {
  it("no repeated token makes reading slow, in the file or in a stream", () => {
    const n = 200_000;
    quick("dictionaries", () => { extractPdfText(Buffer.from(`%PDF-1.4\n${"<<>> ".repeat(30_000)}`)); });
    for (const s of ["<<", ">>stream\n"]) quick(`file ${s}`, () => { extractPdfText(Buffer.from(`%PDF-1.4\n${s.repeat(n)}`)); });
    for (const s of ["BT ", "[", "(", "1", "1 ", "[(a)"]) quick(`stream ${s}`, () => text(`BT ${s.repeat(n)}`));
  });
  it("many streams that unpack large, or that overlap, stop at one total", () => {
    const s = `<</Length ${PDF_LIMITS.maxStreamBytes - 1}>>stream\n`;
    const r = quick("overlap", () => extractPdfText(Buffer.from(`%PDF-1.4\n${s.repeat(1_000)}${" ".repeat(PDF_LIMITS.maxStreamBytes)}`)), 30_000);
    expect(r.truncated).toBe(true);
    expect(r.streams).toBeLessThan(10);
  });
  it("streams that fail to unpack count towards the total too", () => {
    // Cut short: each one is unpacked nearly in full before the error.
    const z = deflateSync(Buffer.alloc(PDF_LIMITS.maxStreamBytes - 10)).subarray(0, -8);
    const one = Buffer.concat([Buffer.from(`<</Length ${z.length}/Filter/FlateDecode>>stream\n`), z, Buffer.from("\nendstream\n")]);
    const r = extractPdfText(Buffer.concat([Buffer.from("%PDF-1.4\n"), ...Array.from({ length: 20 }, () => one)]));
    expect(r.truncated).toBe(true);
    expect(r.streams).toBeLessThan(10);
  });
  it("streams with no length and no end are not each searched to the end of the file", () => {
    const file = `%PDF-1.4\n${"<<>>stream\n".repeat(PDF_LIMITS.maxStreams)}${"endstrea".repeat(1_200_000)}`;
    quick("no endstream", () => expect(extractPdfText(Buffer.from(file)).text).toBe(""));
  });
  it("reads what real files use: nested and escaped parentheses, words that look like operators, kerning, hex, images", () => {
    expect(text("BT (Total \\(INR\\) (net) 5) Tj ET")).toBe("Total (INR) (net) 5");
    expect(text("BT (PAY BT OR ET NOW) Tj T* [(In) -300 (voice) 20 (s)] TJ 0 -14 Td <4142> Tj 5 0 Td (c) Tj ET (outside) Tj")).toBe("PAY BT OR ET NOW\nIn voices\nAB c");
    expect(text("BI /W 1 ID (((x EI BT (after) Tj (next) ' ET")).toBe("after\nnext");
    const indirect = "%PDF-1.4\n<</Length 9 0 R>>\nstream\nBT (indirect) Tj ET\nendstream\n9 0 obj 19 endobj";
    expect(extractPdfText(Buffer.from(indirect)).text).toBe("indirect");
  });
});

describe("hostile csv and values", { timeout: 120_000 }, () => {
  it("columns and cells are capped with a plain message", () => {
    expect(() => parseCsv(",".repeat(CSV_MAX_COLUMNS))).toThrow(/more than 1000 columns/);
    expect(parseCsv(",".repeat(CSV_MAX_COLUMNS - 1))[0]).toHaveLength(CSV_MAX_COLUMNS);
    expect(() => parseCsv("\n".repeat(CSV_MAX_CELLS + 1))).toThrow(/more than 2000000 cells/);
  });
  it("a very long date is refused at once", () => {
    quick("date", () => expect(parseDate(`1 Jan 2026${" ".repeat(150_000)}\nx`, "UTC")).toEqual({ error: "is not a date and time" }));
    expect(parseDate(" 1 Jan 2026, 3:30 PM ", "UTC")).toEqual({ iso: "2026-01-01T15:30:00.000Z" });
  });
  it("an unbroken run past 512 characters is cut out whole; shorter ones stay", () => {
    expect(dropLongRuns(`a ${"9".repeat(513)} b`)).toBe("a [long text left out] b");
    const url = `see ${"x".repeat(512)} ${"word ".repeat(100)}`;
    expect(dropLongRuns(url)).toBe(url);
  });
  it("phone masking gives the same text as before, without rescanning", () => {
    expect(maskPhones("call +91 98123 45678. or 9812345678, order 12345")).toBe("call +xx xxxxx x5678. or xxxxxx5678, order 12345");
    quick("digits", () => expect(maskPhones("1 ".repeat(25_000)).replace(/[x ]/g, "")).toBe("1111"));
  });
});
