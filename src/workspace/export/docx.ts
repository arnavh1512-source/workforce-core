import type { Document } from "./document.ts";
import { xml, zip } from "./zip.ts";

/** A Word file of a result. Every piece of text is a text run: nothing in it can be a field, a link or a macro. */
const run = (text: string, props = "") => `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ""}<w:t xml:space="preserve">${xml(text)}</w:t></w:r>`;
const para = (text: string, props = "") => `<w:p>${run(text, props)}</w:p>`;
const lines = (text: string) => text.split("\n").map((l) => para(l)).join("");
const BORDERS = ["top", "left", "bottom", "right", "insideH", "insideV"].map((s) => `<w:${s} w:val="single" w:sz="4" w:color="999999"/>`).join("");

export function docx(d: Document): Buffer {
  const table = d.table
    ? `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${BORDERS}</w:tblBorders></w:tblPr><w:tblGrid>${d.table.columns.map(() => "<w:gridCol/>").join("")}</w:tblGrid>`
      + [d.table.columns, ...d.table.rows].map((row, i) => `<w:tr>${d.table!.columns.map((_, j) => `<w:tc>${para(row[j] ?? "", i === 0 ? "<w:b/>" : "")}</w:tc>`).join("")}</w:tr>`).join("")
      + `</w:tbl><w:p/>`
    : "";
  const body = para(d.title, '<w:b/><w:sz w:val="36"/>') + para(d.advice, "<w:i/>")
    + d.sections.map((s) => para(s.heading, '<w:b/><w:sz w:val="26"/>') + lines(s.text)).join("") + table;
  return zip([
    ["[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`],
    ["_rels/.rels", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`],
    ["word/document.xml", `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="0" w:footer="0" w:gutter="0"/></w:sectPr></w:body></w:document>`],
  ]);
}
