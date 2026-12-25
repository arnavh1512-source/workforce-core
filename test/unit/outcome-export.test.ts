import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { extractMasked } from "../../src/workspace/extract.ts";
import { draftText, toDocument, toText, type ResultData } from "../../src/workspace/export/document.ts";
import { docx } from "../../src/workspace/export/docx.ts";
import { pdf, pdfCan } from "../../src/workspace/export/pdf.ts";
import { xlsx } from "../../src/workspace/export/xlsx.ts";

/** The downloads of a result (ADR-0055), opened by real parsers when the machine has them. */
const dir = mkdtempSync(join(tmpdir(), "wf-export-"));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
const has = (cmd: string, args: string[]) => {
  try {
    execFileSync(cmd, args, { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
};
const PDFTOTEXT = has("pdftotext", ["-v"]);
const PY = has("python3", ["-I", "-c", "import openpyxl, docx, pypdf"]);
const file = (name: string, data: Buffer) => {
  writeFileSync(join(dir, name), data);
  return join(dir, name);
};
const python = (code: string, ...args: string[]) => execFileSync("python3", ["-I", "-c", code, ...args], { encoding: "utf8" });

const ACCOUNT = "501001234567";
const result: ResultData = {
  kind: "list", title: `Payments to check <&"> (${ACCOUNT})`, answer: `One payment of ₹45,000 to account ${ACCOUNT} looks doubled.`, saving: "Cannot be said yet, because nothing is confirmed.",
  nextStep: "Ask the supplier.", departmentName: "Finance", agent: "Report writer", level: "mid", madeAt: "2026-12-01T10:00:00Z", status: "accepted", decidedBy: "Fay", decidedAt: "2026-12-02T10:00:00Z",
  sources: [{ label: `bank.csv, account ${ACCOUNT}` }], sections: [{ heading: "What we saw", text: "Line one\nLine two (with a ) bracket \\ and a very " + "long ".repeat(80) }],
  table: { columns: ["Who", "Note"], rows: [["=HYPERLINK(\"http://x\")", "+1+1"], ["@SUM(A1)", "-2+3"], ["007", "-12.5"], [ACCOUNT, "\tcmd"]] }, edited: null,
};

describe("what leaves the site", () => {
  const d = toDocument(result);
  it("masks long numbers in every part and says who checked it", () => {
    expect(toText(result)).not.toContain(ACCOUNT);
    expect(toText({ ...result, sections: [{ heading: "Why", text: "=1+1\n- a point" }] })).toContain("'=1+1\n- a point");
    expect(JSON.stringify(d)).not.toContain(ACCOUNT);
    expect(d.advice).toBe("Advice, checked by Fay on 2026-12-02. Made by Report writer (mid-level job) on 2026-12-01, Finance.");
    expect(toDocument({ ...result, status: "new" }).advice).toContain("not yet checked by a person");
  });
  it("copied text holds no cell that a spreadsheet would run as a formula", () => {
    const table = { columns: ["Who", "=Sum", "Note"], rows: [["=1+1", "+1+1", "@SUM(A1)"], ["-2+3", "\tcmd", "\rcmd"], ["-12.5", "007", "a\t=2+2"]] };
    const lines = toText({ ...result, table }).split("\n\n").at(-1)!.split("\n");
    expect(lines).toEqual(["Who\t'=Sum\tNote", "'=1+1\t'+1+1\t'@SUM(A1)", "'-2+3\t' cmd\t' cmd", "-12.5\t007\ta =2+2"]);
  });
  it("uses the person's words where they changed them, and masks those too", () => {
    const changed = toText({ ...result, edited: { answer: "Mine.", text: `Pay ${ACCOUNT}` } });
    expect(changed).toContain("Mine.");
    expect(changed).not.toContain("Line one");
    expect(changed).not.toContain(ACCOUNT);
  });
  it("Word: text runs only", () => {
    const text = extractMasked("docx", docx(d)).text!;
    expect(text).toContain("Payments to check <&\">");
    expect(text).toContain("checked by Fay");
    expect(text).not.toContain(ACCOUNT);
  });
  it("PDF refuses a script its font cannot write, and writes the rupee as Rs", () => {
    expect(pdfCan(d)).toBe(true);
    expect(pdfCan(toDocument({ ...result, answer: "भुगतान दो बार" }))).toBe(false);
  });
  it.skipIf(!PDFTOTEXT)("PDF opens in a real reader", () => {
    const path = file("a.pdf", pdf(d));
    const text = execFileSync("pdftotext", ["-layout", path, "-"], { encoding: "utf8" });
    expect(text).toContain("Payments to check");
    expect(text).toContain("Rs 45,000");
    expect(text).toContain("with a ) bracket \\");
    expect(text).not.toContain(ACCOUNT);
  });
  it.skipIf(!PY)("PDF, Word and Excel open in Python's parsers; no cell is a formula", () => {
    expect(Number(python("import sys, pypdf; print(len(pypdf.PdfReader(sys.argv[1], strict=True).pages))", file("b.pdf", pdf(toDocument({ ...result, sections: Array(30).fill(result.sections[0]) })))))).toBeGreaterThan(1);
    expect(python("import sys, docx; d = docx.Document(sys.argv[1]); print(d.paragraphs[0].text); print(len(d.tables[0].rows))", file("a.docx", docx(d)))).toContain("\n5\n");
    const cells = JSON.parse(python("import sys, json, openpyxl; ws = openpyxl.load_workbook(sys.argv[1]).active; print(json.dumps([[c.value, c.data_type, bool(c.quotePrefix)] for r in ws.iter_rows() for c in r if c.value is not None]))", file("a.xlsx", xlsx(d)))) as Array<[unknown, string, boolean]>;
    expect(cells.filter((c) => c[1] === "f")).toEqual([]);
    for (const risky of ['=HYPERLINK("http://x")', "+1+1", "@SUM(A1)", "-2+3", "\tcmd"]) expect(cells.find((c) => c[0] === risky), risky).toEqual([risky, "s", true]);
    expect(cells.find((c) => c[0] === "007")![1]).toBe("s");
    expect(cells.find((c) => c[0] === -12.5)![1]).toBe("n");
    expect(JSON.stringify(cells)).not.toContain(ACCOUNT);
  });
  it.skipIf(!has("soffice", ["--version"]))("LibreOffice opens Word and Excel", () => {
    file("o.docx", docx(d));
    file("s.xlsx", xlsx(d));
    const convert = (to: string, name: string) => execFileSync("soffice", ["--headless", `-env:UserInstallation=file://${dir}/profile`, "--convert-to", to, "--outdir", dir, join(dir, name)], { stdio: "ignore", timeout: 90_000 });
    convert("txt:Text", "o.docx");
    convert("csv:Text - txt - csv (StarCalc):44,34,76", "s.xlsx");
    expect(readFileSync(join(dir, "o.txt"), "utf8")).toContain("Payments to check");
    expect(readFileSync(join(dir, "s.csv"), "utf8")).toContain("HYPERLINK");
  }, 120_000);
});

it("the draft is the writing, not the sample under a sorted list", () => {
  const sample = { heading: "Sorted by AI, sample of column Text of file a.csv", text: "| Row |" };
  expect(draftText({ ...result, sections: [sample, { heading: "The message", text: "Dear customer" }] })).toBe("Dear customer");
  expect(draftText({ ...result, answer: "Short.", sections: [sample] })).toBe("Short.");
});
