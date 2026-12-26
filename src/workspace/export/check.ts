import { extractPdfText, PDF_LIMITS } from "../../ingest/pdf.ts";
import { readXlsx } from "../../ingest/xlsx.ts";
import { ZIP_LIMITS, zipEntries, zipRead } from "../../ingest/zip.ts";
import type { Document } from "./document.ts";
import { plain, WIN } from "./pdf.ts";
import { clean } from "./zip.ts";

/**
 * A download is read back before it is given out (ADR-0092): what a reader finds in the file must be
 * what was put in, every figure of it. Excel is compared cell by cell, Word paragraph by paragraph.
 * A PDF's lines are wrapped, also inside a long word, so its text is compared in the order written,
 * without any space. The caps for uploads do not apply: this program has just written the file, and
 * a long, repetitive list must not be refused for them.
 */
const ZIP: typeof ZIP_LIMITS = { maxEntries: 50, maxTotalBytes: 200 * 1024 * 1024, maxEntryBytes: 100 * 1024 * 1024, maxRatio: Infinity };
const PDF: typeof PDF_LIMITS = { maxBytes: 100 * 1024 * 1024, maxStreams: 100_000, maxStreamBytes: 8 * 1024 * 1024, maxTotalBytes: 200 * 1024 * 1024, maxChars: 100_000_000 };

/** The first place two lists differ, counted from 1. It names no figure: it goes into a log. */
const differ = (want: readonly string[], got: readonly string[], what: string): string | null => {
  for (let i = 0; i < Math.max(want.length, got.length); i++) if (want[i] !== got[i]) return `${what} ${i + 1} of ${want.length} is missing or different`;
  return null;
};
const asXml = (s: string) => clean(s).replaceAll("\r", "");

function excel(d: Document, data: Buffer): string | null {
  if (!d.table) return "there is no list to compare";
  const got = readXlsx(data, { zip: ZIP });
  if (got.truncated) return "the file could not be read to its end";
  // One line per row, each cell kept apart from the next.
  const row = (cells: readonly string[]) => JSON.stringify(cells.map(asXml));
  return differ([[d.title], [d.advice], [], d.table.columns, ...d.table.rows].map(row), got.rows.map(row), "row");
}

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"' };
function word(d: Document, data: Buffer): string | null {
  const xml = zipRead(data, "word/document.xml", zipEntries(data, ZIP), ZIP)?.toString("utf8") ?? "";
  // Only what stands in a text run is shown by Word.
  const got = xml.split("</w:p>").flatMap((p) => {
    const runs = [...p.matchAll(/<w:t(?: [^<>]*)?>([^<]*)<\/w:t>/g)];
    return runs.length ? [runs.map((m) => m[1]!).join("").replace(/&(amp|lt|gt|quot);/g, (_, e: string) => ENTITY[e]!).replaceAll("\r", "")] : [];
  });
  const t = d.table;
  const cells = t ? [t.columns, ...t.rows].flatMap((r) => Array.from({ length: Math.max(t.columns.length, r.length) }, (_, j) => r[j] ?? "")) : [];
  return differ([d.title, d.advice, ...d.sections.flatMap((s) => [s.heading, ...s.text.split("\n")]), ...cells].map(asXml), got, "paragraph");
}

// The reader gives each byte as one Latin-1 letter; the font's extra letters are turned back.
const FROM_WIN = new Map(Object.entries(WIN).map(([letter, byte]) => [String.fromCharCode(byte), letter]));
function paper(d: Document, data: Buffer): string | null {
  const read = extractPdfText(data, PDF);
  if (read.truncated) return "the file could not be read to its end";
  const bare = (s: string) => plain(s).replace(/\s/g, "");
  let got = "";
  for (const [i, part] of read.parts.entries()) {
    const lines = part.split("\n");
    if (lines.pop() !== `Page ${i + 1} of ${read.parts.length}`) return `page ${i + 1} has no page number`;
    got += lines.join("").replace(/[\u0080-\u009f]/g, (c) => FROM_WIN.get(c) ?? c).replace(/\s/g, "");
  }
  const parts = [d.title, d.advice, ...d.sections.flatMap((s) => [s.heading, s.text]), ...(d.table ? ["The list", ...[d.table.columns, ...d.table.rows].map((r) => r.join("  |  "))] : [])];
  let at = 0;
  for (const [i, part] of parts.entries()) {
    const want = bare(part);
    if (!got.startsWith(want, at)) return `part ${i + 1} of ${parts.length} is missing or different`;
    at += want.length;
  }
  return at === got.length ? null : "the file holds more than was put in";
}

/** Null: the file holds what was put in. Otherwise why it is not given out. */
export function checkExport(d: Document, format: "pdf" | "docx" | "xlsx", data: Buffer): string | null {
  try {
    return (format === "pdf" ? paper : format === "docx" ? word : excel)(d, data);
  } catch (err) {
    return `the file could not be read back (${(err as Error).name})`;
  }
}
