import { describe, expect, it } from "vitest";
import { renderAnswer, type Answer } from "../../domains/diagnosis/src/advisor/answer.ts";
import { askTable, readLibrary, type Ask, type Library } from "../../domains/diagnosis/src/advisor/tables.ts";
import { aboutFiles } from "../../domains/diagnosis/src/advisor/trust.ts";
import { advisorState, advisorTools } from "../../domains/diagnosis/src/advisor/tools.ts";
import { MAX_ROWS } from "../../src/ingest/any-table.ts";
import { makeXlsx, makeZip } from "../../src/testing/office-fixtures.ts";
import { checkFile } from "../../src/workspace/file-check.ts";
import { checkSection } from "../../src/workspace/file-check-pages.ts";

/** Can this file be trusted (ADR-0093)? What real companies' files look like: totals, copies, sheets, Excel's own dates. */
const csv = (name: string, text: string) => ({ name, data: Buffer.from(text) });
const HEAD = "Date,Invoice,Customer,Amount\n";
const SALES = `${HEAD}2026-11-01,A1,Ravi,1000\n2026-11-02,A2,Meena,2000\n2026-11-03,A3,Asha,3000\n`;
const many = (n: number) => HEAD + Array.from({ length: n }, (_, i) => `2026-11-${String(1 + (i % 28)).padStart(2, "0")},INV-${i},Customer ${i},${1000 + i}\n`).join("");
const col = (column: string) => ({ expression: "a", names: [{ name: "a", column }] });
const ask = (over: Partial<Ask>): Ask => ({ file: "sales.csv", measure: "sum", value: col("Amount"), dividedBy: null, as: "money", matching: [], distinct: null, where: [], lookup: null, groupBy: [], order: "largest", limit: 60, ...over });
const sum = (lib: Library, over: Partial<Ask> = {}) => askTable(lib, ask(over)).figures[0]!.value;
const one = (text: string) => readLibrary([csv("sales.csv", text)]);
const kinds = (lib: Library, i = 0) => lib.tables[i]!.findings.map((f) => f.kind);

describe("rows that are totals", () => {
  it.each([
    ["in the customer column", ",,Total,6000\n"], ["in the date column", "Total,,,6000\n"], ["with other words", ",,GRAND TOTAL:,6000\n"],
    ["written as money", ",,Total (INR),\"₹6,000.00\"\n"], ["in Hindi", ",,कुल,6000\n"], ["with no word at all", ",,,6000\n"],
  ])("a total %s is not added to what it totals", (_n, row) => {
    const lib = one(SALES + row);
    expect(sum(lib)).toBe(600_000);
    expect(askTable(lib, ask({ measure: "count", value: null, as: "number" })).figures[0]!.value).toBe(3);
    expect(askTable(lib, ask({ measure: "average" })).figures[0]!.value).toBe(200_000);
    expect(kinds(lib)).toEqual(["total"]);
    // The word "Total" no longer turns the dates into text.
    expect(sum(lib, { where: [{ column: "Date", op: "from", value: "2026-11-02" }] })).toBe(500_000);
  });
  it("Excel's own subtotals, one for each customer, and the grand total", () => {
    const lib = one("Customer,Bill,Amount\nRavi,1,100\nRavi,2,200\nRavi Total,,300\nMeena,3,50\nMeena Total,,50\nGrand Total,,350\n");
    expect(sum(lib)).toBe(35_000);
    expect(lib.tables[0]!.leftOut.map((r) => r.row)).toEqual([4, 6, 7]);
  });
  it("a customer called Total, or Total Energies, stays a customer", () => {
    const lib = one(`${SALES}2026-11-04,A4,Total,500\n2026-11-05,A5,Total Energies,700\n`);
    expect(sum(lib)).toBe(720_000);
    expect(kinds(lib)).toEqual([]);
  });
  it("a number that happens to be the sum of the others stays, and so does a list of numbers", () => {
    expect(sum(one(`${SALES}2026-11-04,A4,Om,6000\n`))).toBe(1_200_000);
    expect(sum(one("Amount\n1000\n2000\n3000\n"))).toBe(600_000);
  });
  it("a row of an account that is asked for by its name is still found", () => {
    const lib = readLibrary([csv("accounts.csv", "Item,Amount\nCash,100\nStock,200\nTotal assets,300\nLoans,40\n")]);
    const get = (item: string) => sum(lib, { file: "accounts.csv", where: [{ column: "Item", op: "eq", value: item }] });
    expect([get("Total assets"), get("Cash"), get("Loans")]).toEqual([30_000, 10_000, 4_000]);
    expect(sum(lib, { file: "accounts.csv" })).toBe(34_000);
    // Only its name brings it back, not a filter that leaves nothing.
    expect(sum(lib, { file: "accounts.csv", where: [{ column: "Item", op: "eq", value: "Rent" }] })).toBeNull();
  });
  it("a total that is not the sum of its rows is left out and said", () => {
    const lib = one(`${SALES},,Total,9999\n`);
    expect(sum(lib)).toBe(600_000);
    expect(kinds(lib)).toEqual(["total", "total_wrong"]);
    expect(askTable(lib, ask({})).confidence.level).toBe("low");
  });
  it("headings pasted in again between the rows are no data", () => {
    const lib = one(`${SALES}${HEAD}2026-12-01,B1,Ravi,6000\n`);
    expect(sum(lib)).toBe(1_200_000);
    expect(kinds(lib)).toEqual(["headings"]);
  });
});

describe("rows entered twice", () => {
  it("are counted, and said with their row numbers", () => {
    const lib = one(`${SALES}2026-11-03,A3,Asha,3000\n`);
    expect(sum(lib)).toBe(900_000);
    expect(lib.tables[0]!.findings).toMatchObject([{ kind: "twice", problem: true }]);
    expect(lib.tables[0]!.findings[0]!.text).toContain("Row 5 is");
    expect(askTable(lib, ask({})).confidence).toMatchObject({ level: "medium" });
  });
  it("two alike sales in a till's list, which has nothing to tell them apart, are no mistake", () => {
    expect(kinds(readLibrary([csv("sales.csv", `Day,Product,Amount\n${"2026-11-01,Chai,40\n2026-11-01,Coffee,60\n".repeat(20)}`)]))).toEqual([]);
  });
});

describe("two files with the same rows", () => {
  it("each names the other, and no figure is changed", () => {
    const lib = readLibrary([csv("sales.csv", many(40)), csv("sales final v2.csv", `${many(41)}`), csv("other.csv", many(40).replaceAll("INV-", "Z-"))]);
    expect(lib.tables.map((t) => t.findings.map((f) => f.kind))).toEqual([["same_rows"], ["same_rows"], []]);
    expect(lib.tables[0]!.findings[0]!.text).toContain("sales final v2.csv");
  });
  it("two months of the same kind are two files", () => {
    const lib = readLibrary([csv("oct.csv", many(30).replaceAll("2026-11", "2026-10").replaceAll("INV-", "O-")), csv("nov.csv", many(30))]);
    expect(lib.tables.flatMap((t) => t.findings)).toEqual([]);
  });
});

/** An Excel file as Excel writes one: dates are numbers with a style. */
const styled = (sheet: string, o: { more?: Record<string, string>; pr?: string } = {}) => makeZip({
  "xl/workbook.xml": `<workbook xmlns:r="r">${o.pr ?? ""}<sheets><sheet name="Nov" sheetId="1" r:id="rId1"/>${Object.keys(o.more ?? {}).map((n, i) => `<sheet name="${n}" sheetId="${i + 2}" r:id="m${i}"/>`).join("")}</sheets></workbook>`,
  "xl/_rels/workbook.xml.rels": `<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/>${Object.keys(o.more ?? {}).map((_n, i) => `<Relationship Id="m${i}" Target="worksheets/more${i}.xml"/>`).join("")}</Relationships>`,
  "xl/styles.xml": `<styleSheet><numFmts count="3"><numFmt numFmtId="164" formatCode="dd\\-mmm\\-yyyy"/><numFmt numFmtId="165" formatCode="[$₹-4009] #,##0.00;[Red]0"/><numFmt numFmtId="166" formatCode="0 &quot;days&quot;"/></numFmts><cellStyleXfs count="1"><xf numFmtId="14"/></cellStyleXfs><cellXfs count="5"><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/><xf numFmtId="165"/><xf numFmtId="166"/></cellXfs></styleSheet>`,
  "xl/worksheets/sheet1.xml": `<worksheet><sheetData>${sheet}</sheetData></worksheet>`,
  ...Object.fromEntries(Object.values(o.more ?? {}).map((x, i) => [`xl/worksheets/more${i}.xml`, `<worksheet><sheetData>${x}</sheetData></worksheet>`])),
});
const text = (ref: string, v: string) => `<c r="${ref}" t="inlineStr"><is><t>${v}</t></is></c>`;
const num = (ref: string, v: number, s = 0) => `<c r="${ref}" s="${s}"><v>${v}</v></c>`;
const HEADS = `<row r="1">${text("A1", "Date")}${text("B1", "Amount")}${text("C1", "Credit")}</row>`;
const rowsX = (dates: number[], s = 1) => dates.map((d, i) => `<row r="${i + 2}">${num(`A${i + 2}`, d, s)}${num(`B${i + 2}`, i === 0 ? 101.69491525423729 : 200.1, 3)}${num(`C${i + 2}`, 45000 + i, 4)}</row>`).join("");
const book = (data: Buffer) => readLibrary([{ name: "book.xlsx", data }]);

describe("Excel files", () => {
  it.each([[1], [2]])("a date is a date, by its style (%i), and a number of days or rupees is not", (s) => {
    const lib = book(styled(HEADS + rowsX([45992, 45993.5, 46023], s)));
    expect(lib.tables[0]!.columns.map((c) => [c.name, c.type])).toEqual([["Date", "date"], ["Amount", "money"], ["Credit", "money"]]);
    expect(lib.tables[0]!.rows.map((r) => r.values.Date)).toEqual(["2025-12-01", "2025-12-02", "2026-01-01"]);
    expect(sum(lib, { file: "book.xlsx", where: [{ column: "Date", op: "to", value: "2025-12" }] })).toBe(10_169 + 20_010);
  });
  it("the older way of Macs to count days", () => {
    expect(book(styled(HEADS + rowsX([44530]), { pr: '<workbookPr date1904="1"/>' })).tables[0]!.rows[0]!.values.Date).toBe("2025-12-01");
  });
  it("an amount worked out by a formula, with many decimals, is an amount", () => {
    const lib = book(styled(HEADS + rowsX([45992, 45993])));
    expect(lib.tables[0]!.columns[1]).toMatchObject({ type: "money", unreadable: 0 });
    expect(sum(lib, { file: "book.xlsx" })).toBe(10_169 + 20_010);
  });
  it("sheets that were not read are named; empty ones are not", () => {
    const lib = book(styled(HEADS + rowsX([45992]), { more: { Dec: HEADS + rowsX([46000]), Sheet3: "" } }));
    expect(lib.tables[0]!.findings).toMatchObject([{ kind: "sheets", problem: true }]);
    expect(lib.tables[0]!.findings[0]!.text).toMatch(/"Nov".*"Dec"/);
    expect(lib.tables[0]!.findings[0]!.text).not.toContain("Sheet3");
  });
  it("a broken style table does not stop the reading", () => {
    expect(book(makeXlsx([["Bill", "Amount"], ["B1", 5]])).tables[0]!.rows).toHaveLength(1);
  });
});

describe("amounts that cannot be read", () => {
  it("are said with their rows, and lower the trust only of figures that need them", () => {
    const lib = one(`${many(20)}2026-11-04,X1,Om,5OO\n`);
    expect(lib.tables[0]!.findings).toMatchObject([{ kind: "unreadable", column: "Amount" }]);
    expect(lib.tables[0]!.findings[0]!.text).toContain("row 22");
    expect(askTable(lib, ask({})).confidence.level).toBe("medium");
    expect(askTable(lib, ask({ measure: "count", value: null, as: "number" })).confidence.level).toBe("high");
  });
  it("a column of amounts that are mostly unreadable is said, not passed over as words", () => {
    expect(kinds(readLibrary([csv("p.csv", "Item,Amount\nA,1.200,50 EUR\nB,500\nC,700\nD,12-\nE,about 5\n".replaceAll("1.200,50", "1.200"))]))).toEqual(["not_amounts"]);
  });
  it("a file that is longer than we read lowers the trust", () => {
    const lib = one(`N,Amount\n${"x,1\n".repeat(MAX_ROWS + 5)}`);
    expect(kinds(lib)).toContain("cut");
    expect(askTable(lib, ask({})).confidence.level).toBe("low");
  });
});

describe("on the answer", () => {
  const answer = (id: string, key: string): Answer => ({ kind: "delivered", title: "Sales", short: { answer: { text: "Sales were {s}.", cites: [{ name: "s", resultId: id, key }], suggestion: false }, actions: [] }, sections: [], question: null, missing: [] });
  const about = (files: Array<{ name: string; data: Buffer }>, today = "2026-11-30", through = false) => {
    const lib = readLibrary(files), s = advisorState("p", lib);
    let id = s.compute("ask_table", { query: JSON.stringify(ask({})) });
    if (through) id = s.results.add(s.results.calculate({ label: "twice it", expression: "a", inputs: [{ name: "a", resultId: id, key: "all" }], assumptions: [], unit: "paise" } as never));
    const r = renderAnswer(answer(id, through ? "value" : "all"), s, lib, "What were sales?");
    expect(r.problems).toEqual([]);
    return aboutFiles(r.cited, s, lib, today);
  };
  it("says what was left out and what is doubtful, in the file the figure came from, and in no other", () => {
    const lines = about([csv("sales.csv", `${SALES}2026-11-03,A3,Asha,3000\n,,Total,9000\n`), csv("else.csv", "Item,Amount\nA,1\nTotal,1\n")]);
    expect(lines).toHaveLength(2);
    expect(lines.join("\n")).toMatch(/sales\.csv: Row 6 is a total/);
    expect(lines.join("\n")).not.toContain("else.csv");
  });
  it("also when the figure was worked out from it", () => {
    expect(about([csv("sales.csv", `${SALES},,Total,6000\n`)], "2026-11-30", true)).toHaveLength(1);
  });
  it("says how old the newest date is, once it is old; a clean new file says nothing", () => {
    expect(about([csv("sales.csv", SALES)])).toEqual([]);
    expect(about([csv("sales.csv", SALES)], "2027-02-28").join()).toMatch(/newest date .* 2026-11-03, 117 days/);
  });
  it("the agent is told before it works", async () => {
    const lib = one(`${SALES},,Total,6000\n`), s = advisorState("p", lib);
    const list = advisorTools(s, lib).find((t) => t.name === "list_files")!;
    const seen = JSON.stringify(await list.execute({}, { identity: { projectId: "p" } } as never));
    expect(seen).toContain("Row 5 is a total");
  });
});

describe("what the person who adds a file is told", () => {
  const key = Buffer.alloc(32, 7);
  const check = (name: string, data: Buffer | string) => checkFile(name.split(".").at(-1) as never, Buffer.from(data as string), key);
  it("the same as the agents are told", () => {
    const file = `${SALES}2026-11-03,A3,Asha,3000\n,,Total,9000\n`;
    expect(check("sales.csv", file).findings).toEqual(one(file).tables[0]!.findings);
    expect(check("sales.csv", SALES)).toMatchObject({ readable: true, findings: [], rows: 3, period: { column: "Date", from: "2026-11-01", to: "2026-11-03" } });
  });
  it("a scan, a picture and a damaged file cannot be read by the agents", () => {
    for (const [n, d] of [["a.png", "x"], ["a.pdf", "%PDF-1.4 nothing"], ["a.xlsx", "PK\u0003\u0004no"], ["a.csv", ""]] as const) expect(check(n, d), n).toMatchObject({ readable: false, findings: [{ kind: "unread", problem: true }] });
  });
  it("what is kept to compare files says nothing about their rows without the key", () => {
    const a = check("a.csv", many(600)), b = checkFile("csv", Buffer.from(many(600)), Buffer.alloc(32, 8));
    expect(a.sketch).toHaveLength(256);
    expect(a.sketch).toEqual([...a.sketch].sort());
    expect(a.sketch.some((x) => b.sketch.includes(x))).toBe(false);
    expect(a.head).not.toBe(b.head);
    expect(JSON.stringify(a)).not.toContain("Customer 1");
  });
  it("its words are escaped, and never hold a cell's content", () => {
    const c = check("a.csv", `Name,"<b>Amount</b>"\n${"a,1\n".repeat(20)}secret-person,secret-value\n`);
    const page = String(checkSection(c, [], "2026-12-01"));
    expect(page).not.toContain("<b>Amount");
    expect(page).toContain("&lt;b&gt;Amount");
    expect(page).not.toContain("secret");
  });
  it("says so when nothing is wrong, and how old it is", () => {
    expect(String(checkSection(check("a.csv", SALES), [], "2026-11-10"))).toMatch(/No problem found/);
    expect(String(checkSection(check("a.csv", SALES), [], "2027-02-28"))).toMatch(/117 days/);
    expect(String(checkSection(check("a.csv", SALES), [{ id: "1", name: "b <x>.csv", share: 100 }], "2026-11-10"))).toMatch(/b &lt;x&gt;\.csv/);
  });
  it("a file made to be slow is read in time that grows with its length", () => {
    const time = (n: number) => { const t = performance.now(); check("a.csv", `Total,Amount\n${"Total total total,1\n".repeat(n)}`); return performance.now() - t; };
    time(2000);
    expect(time(40_000)).toBeLessThan(5000);
  });
});
