import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import { made } from "../../src/workspace/outcome-routes.ts";
import { checkExport } from "../../src/workspace/export/check.ts";
import { toDocument, type Document, type ResultData } from "../../src/workspace/export/document.ts";
import { docx } from "../../src/workspace/export/docx.ts";
import { pdf, pdfCan } from "../../src/workspace/export/pdf.ts";
import { xlsx } from "../../src/workspace/export/xlsx.ts";
import { readXlsx } from "../../src/ingest/xlsx.ts";

/** A download is read back and compared before it is given out (ADR-0092). */
const WRITE = { pdf, docx, xlsx };
const FORMATS = ["pdf", "docx", "xlsx"] as const;
/** Why each format a document can have is refused; all null for a right file. */
const checked = (d: Document) => FORMATS.filter((f) => (f !== "pdf" || pdfCan(d)) && (f !== "xlsx" || d.table)).map((f) => [f, checkExport(d, f, WRITE[f](d))]);
const right = (d: Document) => { for (const [f, why] of checked(d)) expect([f, why]).toEqual([f, null]); };

const rupees = fc.integer({ min: -999_999_999, max: 999_999_999 }).map((n) => `₹${n.toLocaleString("en-IN")}`);
const western = fc.constantFrom("Courier", "paid", "Rs", "(20%)", "a|b", "<&\"'>", "\\", ")", "(", "–", "—", "…", "€", "’", "•", "café", "Ÿ", "→", "−", "\u00a0", "\u2009", "\u200b", "\u00ad", "&amp;", "Page 1 of 2", "The list", "=1+1", "  ", "\t", "x".repeat(150), "9".repeat(130));
const hindi = fc.constantFrom("भुगतान", "दो बार", "₹१२", "ગુજરાતી", "क्ष", "😀");
const figure = fc.oneof(rupees, fc.integer().map(String), fc.double({ noNaN: true, noDefaultInfinity: true, min: -1e9, max: 1e9 }).map((n) => n.toFixed(2)), fc.constantFrom("007", "1,16,30,000", "12.50", "0", "-0", "123456789012345678.25", "2026-12-24"));
const textOf = (words: fc.Arbitrary<string>) => fc.array(fc.oneof({ weight: 3, arbitrary: figure }, { weight: 3, arbitrary: words }, { weight: 1, arbitrary: fc.constantFrom("\n", "\r\n", "") }), { maxLength: 30 }).map((w) => w.join(" "));
const documents = (words: fc.Arbitrary<string>, rows: number): fc.Arbitrary<Document> => {
  const text = textOf(words);
  return fc.record({
    title: text, advice: text, sections: fc.array(fc.record({ heading: text, text }), { maxLength: 5 }),
    table: fc.option(fc.integer({ min: 1, max: 6 }).chain((n) => fc.record({ columns: fc.array(text, { minLength: n, maxLength: n }), rows: fc.array(fc.array(fc.oneof(figure, text), { minLength: n, maxLength: n }), { maxLength: rows }) })), { nil: null }),
  });
};

const result: ResultData & { id: string } = {
  id: "made-up", kind: "list", title: "Payments", answer: "Courier was ₹1,41,155 of ₹5,99,745.\nThe order is ₹1,16,30,000.", saving: "₹5,000 a month.", nextStep: "Ask.", departmentName: "Finance", agent: "Report writer", level: "mid",
  madeAt: "2026-12-01T10:00:00Z", status: "new", decidedBy: null, decidedAt: null, sources: [{ label: "bank.csv" }], sections: [{ heading: "Why", text: "Line 1\nLine 2: ₹20,000" }],
  table: { columns: ["Who", "Amount"], rows: [["A", "141155"], ["B", "₹1,16,30,000\nin two lines"]] }, edited: null,
};
const doc = toDocument(result);

describe("a right file is never refused", () => {
  it("over many made-up results, in Western letters, as all three", () => {
    fc.assert(fc.property(documents(western, 30), (d) => (right(d), true)), { numRuns: 300, seed: 92 });
  });
  it("in Hindi and Gujarati, as Word and Excel (a PDF is not offered)", () => {
    fc.assert(fc.property(documents(fc.oneof(hindi, western), 30), (d) => (right(d), true)), { numRuns: 200, seed: 92 });
    expect(checked(toDocument({ ...result, answer: "भुगतान ₹1,16,30,000" })).map((c) => c[0])).toEqual(["docx", "xlsx"]);
  });
  it("with long lists, also ones that repeat so much that they pack very small", () => {
    fc.assert(fc.property(documents(western, 3), fc.array(figure, { minLength: 1, maxLength: 5 }), fc.integer({ min: 500, max: 3000 }), (d, cells, n) => {
      right({ ...d, table: { columns: cells.map((_, i) => `c${i}`), rows: Array(n).fill(cells) } });
      return true;
    }), { numRuns: 8, seed: 92 });
  });
  it("after masking, edits and a result made without real AI", () => {
    right(doc);
    right(toDocument({ ...result, standIn: true, edited: { text: "Account 501001234567, ₹45,000.\n\nThanks" } }));
  });
  it("a number too long for Excel stays text there, so that it does not open changed", () => {
    const d = { ...doc, table: { columns: ["n"], rows: [["123456789012345678.25"], ["0.000000001"]] } };
    expect(readXlsx(xlsx(d)).rows.slice(-2)).toEqual([["123456789012345678.25"], ["0.000000001"]]);
    right(d);
  });
});

describe("a broken file is refused", () => {
  const swap = (d: Document, from: string, to: string): Document => JSON.parse(JSON.stringify(d).replace(from, to));
  const broken: Array<[string, (d: Document) => Document]> = [
    ["a figure changed in the answer", (d) => swap(d, "1,41,155", "1,41,156")],
    ["a figure lost in a section", (d) => swap(d, "₹20,000", "₹")],
    ["a figure changed in the table", (d) => swap(d, "141155", "14115")],
    ["a row of the table lost", (d) => ({ ...d, table: { ...d.table!, rows: d.table!.rows.slice(0, 1) } })],
    ["something added", (d) => ({ ...d, table: { ...d.table!, rows: [...d.table!.rows, ["C", "1"]] } })],
  ];
  it.each(broken)("%s: every format says no", (_name, change) => {
    const answer = { ...doc, table: doc.table };
    for (const f of FORMATS) {
      const lies = WRITE[f](change(answer));
      // Excel holds the list, not the answer and sections.
      const inFile = f !== "xlsx" || JSON.stringify(change(answer).table) !== JSON.stringify(answer.table);
      expect([f, checkExport(answer, f, lies) !== null]).toEqual([f, inFile]);
    }
  });
  it("cut off, or no such file at all", () => {
    for (const f of FORMATS) for (const bytes of [WRITE[f](doc).subarray(0, 300), Buffer.from("nothing"), Buffer.alloc(0)]) expect([f, checkExport(doc, f, bytes)]).not.toEqual([f, null]);
  });
});

describe("the download", () => {
  afterEach(() => vi.restoreAllMocks());
  it("gives a right file, and for a wrong one none, a plain code and a line in the log without the figures", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(made(result, "docx")!.data.length).toBeGreaterThan(100);
    expect(log).not.toHaveBeenCalled();
    const wrong = { pdf, xlsx, docx: (d: Document) => docx({ ...d, sections: [] }) };
    expect(() => made(result, "docx", wrong)).toThrow(expect.objectContaining({ code: "export_differs" }));
    expect(log.mock.calls.join()).toMatch(/refused, result made-up as docx/);
    expect(log.mock.calls.join()).not.toMatch(/1,41,155|Courier/);
  });
  it("a list with a row longer than its columns is not handed out as Word, which would drop the figure", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => made({ ...result, table: { columns: ["Who"], rows: [["A", "₹9,999"]] } }, "docx")).toThrow(/differs/);
  });
});
