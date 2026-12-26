import type { Document } from "./document.ts";
import { xml, zip } from "./zip.ts";

/**
 * An Excel file of a result's list. No cell is ever a formula: text is stored as
 * text, and a value that starts like a formula also gets Excel's "this is text"
 * mark, so that editing the cell or saving it as CSV does not wake it.
 */
const NUMBER = /^-?(0|[1-9]\d{0,14})(\.\d{1,10})?$/;
const RISKY = /^[\s]*[=+\-@]|^[\t\r\n]/;
const column = (i: number): string => (i >= 26 ? column(Math.floor(i / 26) - 1) : "") + String.fromCharCode(65 + (i % 26));

function cell(ref: string, value: string, bold: boolean): string {
  // Excel keeps fifteen figures of a number; a longer one stays text, or it would open changed.
  if (!bold && NUMBER.test(value) && value.replace(/^-?[0.]*|\./g, "").length <= 15) return `<c r="${ref}"><v>${value}</v></c>`;
  const style = RISKY.test(value) ? 2 : bold ? 1 : 0;
  return `<c r="${ref}" t="inlineStr"${style ? ` s="${style}"` : ""}><is><t xml:space="preserve">${xml(value.slice(0, 32_000))}</t></is></c>`;
}

export function xlsx(d: Document): Buffer {
  const table = d.table ?? { columns: ["Part", "Text"], rows: d.sections.map((s) => [s.heading, s.text]) };
  const all: Array<{ cells: string[]; bold: boolean }> = [
    { cells: [d.title], bold: true }, { cells: [d.advice], bold: false }, { cells: [], bold: false },
    { cells: table.columns, bold: true }, ...table.rows.map((cells) => ({ cells, bold: false })),
  ];
  const sheet = all.map((r, i) => `<row r="${i + 1}">${r.cells.map((v, j) => cell(`${column(j)}${i + 1}`, v, r.bold)).join("")}</row>`).join("");
  const head = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>`;
  const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const pkg = "http://schemas.openxmlformats.org/package/2006/relationships";
  const type = "application/vnd.openxmlformats-officedocument.spreadsheetml";
  return zip([
    ["[Content_Types].xml", `${head}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${type}.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${type}.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="${type}.styles+xml"/></Types>`],
    ["_rels/.rels", `${head}<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
    ["xl/workbook.xml", `${head}<workbook xmlns="${main}" xmlns:r="${rel}"><sheets><sheet name="Result" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ["xl/_rels/workbook.xml.rels", `${head}<Relationships xmlns="${pkg}"><Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${rel}/styles" Target="styles.xml"/></Relationships>`],
    ["xl/styles.xml", `${head}<styleSheet xmlns="${main}"><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="3"><xf xfId="0"/><xf xfId="0" fontId="1" applyFont="1"/><xf xfId="0" quotePrefix="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`],
    ["xl/worksheets/sheet1.xml", `${head}<worksheet xmlns="${main}"><cols><col min="1" max="1" width="48" customWidth="1"/><col min="2" max="10" width="28" customWidth="1"/></cols><sheetData>${sheet}</sheetData></worksheet>`],
  ]);
}
