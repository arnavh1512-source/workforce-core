import { ZipError, zipEntries, zipRead } from "./zip.ts";

/**
 * Reading an uploaded .xlsx (ADR-0036): the first worksheet (or a named one)
 * as rows of text, the same shape parseCsv gives, so the shared mapping and
 * row reports apply. Values only: formulas are never evaluated (their cached
 * value is read), macros and external links are ignored. Dates stay Excel
 * serial numbers; excelSerialDate turns one into a day.
 */
export const XLSX_MAX_ROWS = 50_000;
export const XLSX_MAX_COLUMNS = 500;

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const xmlText = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => (e[0] === "#" ? String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : (ENT[e] ?? m)));
const textOf = (xml: string) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => xmlText(m[1]!)).join("");

const colIndex = (ref: string) => {
  const letters = /^([A-Z]+)/.exec(ref)?.[1] ?? "A";
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
};

export function readXlsx(buf: Buffer, opts: { sheet?: string; maxRows?: number } = {}): { sheets: string[]; rows: string[][]; truncated: boolean } {
  const entries = zipEntries(buf);
  const wb = zipRead(buf, "xl/workbook.xml", entries)?.toString("utf8");
  if (!wb) throw new ZipError("not an xlsx workbook");
  const sheets = [...wb.matchAll(/<sheet\b[^>]*\bname="([^"]*)"[^>]*\br:id="([^"]+)"/g)].map((m) => ({ name: xmlText(m[1]!), rid: m[2]! }));
  const rels = zipRead(buf, "xl/_rels/workbook.xml.rels", entries)?.toString("utf8") ?? "";
  const target = (rid: string) => {
    const m = new RegExp(`<Relationship\\b[^>]*\\bId="${rid}"[^>]*\\bTarget="([^"]+)"`).exec(rels) ?? new RegExp(`<Relationship\\b[^>]*\\bTarget="([^"]+)"[^>]*\\bId="${rid}"`).exec(rels);
    const t = m?.[1] ?? "";
    return t.startsWith("/") ? t.slice(1) : `xl/${t.replace(/^\.\//, "")}`;
  };
  const pick = opts.sheet ? sheets.find((s) => s.name === opts.sheet) : sheets[0];
  if (!pick) throw new ZipError(opts.sheet ? `no sheet named ${opts.sheet}` : "the workbook has no sheets");
  const path = target(pick.rid);
  if (!/^xl\/worksheets\/[A-Za-z0-9_.-]+\.xml$/.test(path)) throw new ZipError("unexpected worksheet path");
  const sheetXml = zipRead(buf, path, entries)?.toString("utf8");
  if (!sheetXml) throw new ZipError("the worksheet is missing");
  const sst = zipRead(buf, "xl/sharedStrings.xml", entries)?.toString("utf8") ?? "";
  const shared = [...sst.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => textOf(m[1]!));
  const maxRows = Math.min(opts.maxRows ?? XLSX_MAX_ROWS, XLSX_MAX_ROWS);
  const rows: string[][] = [];
  let truncated = false;
  for (const r of sheetXml.matchAll(/<row\b([^>]*)>([\s\S]*?)<\/row>/g)) {
    if (rows.length >= maxRows) {
      truncated = true;
      break;
    }
    const rowNo = Number(/\br="(\d+)"/.exec(r[1]!)?.[1] ?? rows.length + 1);
    // A row number is the file's own claim: past the cap it is not filled in (a tiny file could ask for millions of rows).
    if (rowNo > maxRows) {
      truncated = true;
      break;
    }
    while (rows.length < rowNo - 1) rows.push([]); // keep spreadsheet row numbers
    const cells: string[] = [];
    for (const c of r[2]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[1]!;
      const body = c[2] ?? "";
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const idx = ref ? colIndex(ref) : cells.length;
      if (idx >= XLSX_MAX_COLUMNS) throw new ZipError(`a cell is beyond column ${XLSX_MAX_COLUMNS}`);
      const t = /\bt="([a-zA-Z]+)"/.exec(attrs)?.[1] ?? "n";
      const v = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1];
      let value = "";
      if (t === "s") value = shared[Number(v)] ?? "";
      else if (t === "inlineStr") value = textOf(body);
      else if (t === "b") value = v === "1" ? "TRUE" : "FALSE";
      else value = v !== undefined ? xmlText(v) : "";
      while (cells.length < idx) cells.push("");
      cells[idx] = value;
    }
    rows.push(cells);
  }
  return { sheets: sheets.map((s) => s.name), rows, truncated };
}

/** Excel's serial day number (1900 date system) as YYYY-MM-DD. */
export function excelSerialDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2_958_465) return null;
  const ms = Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}
