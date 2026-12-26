import { ZIP_LIMITS, ZipError, zipEntries, zipRead } from "./zip.ts";

/**
 * Reading an uploaded .xlsx (ADR-0036): the first worksheet (or a named one)
 * as rows of text, the same shape parseCsv gives, so the shared mapping and
 * row reports apply. Values only: formulas are never evaluated (their cached
 * value is read), macros and external links are ignored. Dates stay Excel
 * serial numbers; excelSerialDate turns one into a day.
 */
export const XLSX_MAX_ROWS = 50_000;
export const XLSX_MAX_COLUMNS = 500;
/** Whole-sheet limits: reading stops there and the result says it was cut short. */
export const XLSX_MAX_CELLS = 2_000_000;
export const XLSX_MAX_CHARS = 10_000_000;
/** Excel's own limit for one cell. */
export const XLSX_MAX_CELL_CHARS = 32_767;

const ENT: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
/** A character by its number; one that does not exist is left as written (fromCodePoint would throw). */
const charOf = (n: number, raw: string) => (n <= 0x10ffff ? String.fromCodePoint(n) : raw);
const xmlText = (s: string) => s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e: string) => (e[0] === "#" ? charOf(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : Number(e.slice(1)), m) : (ENT[e] ?? m)));

/**
 * The elements of one name, in order, found with indexOf only: an uploaded
 * file controls this text, so no pattern with a lazy or repeated part may run
 * over it (security review H1). An element that is never closed ends the scan.
 */
function* elements(xml: string, name: string): Generator<{ attrs: string; body: string }> {
  const open = `<${name}`;
  const close = `</${name}>`;
  for (let at = xml.indexOf(open); at >= 0; at = xml.indexOf(open, at)) {
    const from = at + open.length;
    if (!/[\s/>]/.test(xml[from] ?? "")) {
      at = from; // a longer name, such as <rowBreaks>
      continue;
    }
    const gt = xml.indexOf(">", from);
    if (gt < 0) return;
    if (xml[gt - 1] === "/") {
      yield { attrs: xml.slice(from, gt - 1), body: "" };
      at = gt + 1;
      continue;
    }
    const end = xml.indexOf(close, gt + 1);
    if (end < 0) return;
    yield { attrs: xml.slice(from, gt), body: xml.slice(gt + 1, end) };
    at = end + close.length;
  }
}
/** The attributes of each start tag of one name, whether or not it is ever closed. */
function* startTags(xml: string, name: string): Generator<string> {
  const open = `<${name}`;
  for (let at = xml.indexOf(open); at >= 0; at = xml.indexOf(open, at)) {
    at += open.length;
    if (!/[\s/>]/.test(xml[at] ?? "")) continue;
    const gt = xml.indexOf(">", at);
    if (gt < 0) return;
    yield xml.slice(at, gt);
    at = gt + 1;
  }
}
/** An attribute's value by its exact name, as written. */
function attr(attrs: string, name: string): string | undefined {
  const key = `${name}="`;
  for (let at = attrs.indexOf(key); at >= 0; at = attrs.indexOf(key, at + 1)) {
    if (at > 0 && !/\s/.test(attrs[at - 1]!)) continue;
    const end = attrs.indexOf('"', at + key.length);
    return end < 0 ? undefined : attrs.slice(at + key.length, end);
  }
  return undefined;
}
const textOf = (xml: string) => [...elements(xml, "t")].map((e) => xmlText(e.body).slice(0, XLSX_MAX_CELL_CHARS)).join("").slice(0, XLSX_MAX_CELL_CHARS);

const colIndex = (ref: string) => {
  let n = 0;
  for (const ch of ref) {
    if (ch < "A" || ch > "Z") break;
    n = n * 26 + (ch.charCodeAt(0) - 64);
  }
  return n - 1;
};

/** Excel's own number formats that show a day. The ones that show only a time of day are not among them. */
const DAY_FORMAT = (id: number) => (id >= 14 && id <= 17) || id === 22 || (id >= 27 && id <= 31) || id === 36 || (id >= 50 && id <= 58);
/** Does a format written by a person show a day, month or year? Quoted words, colours and escaped signs say nothing about it. */
function showsDay(code: string): boolean {
  let plain = "";
  for (let i = 0; i < code.length && i < 300; i++) {
    const ch = code[i]!;
    if (ch === "\\" || ch === "_" || ch === "*") i++;
    else if (ch === '"' || ch === "[") {
      const end = code.indexOf(ch === "[" ? "]" : '"', i + 1);
      if (end < 0) break;
      i = end;
    } else plain += ch;
  }
  return /[dy]|mmm/i.test(plain) && !/general/i.test(plain);
}
/** Which cell styles show a day: a date in Excel is a plain number, and only its style says so. */
function dayStyles(xml: string): Set<number> {
  const own = new Map([...startTags(xml, "numFmt")].map((a) => [Number(attr(a, "numFmtId")), showsDay(xmlText(attr(a, "formatCode") ?? ""))]));
  const days = new Set<number>();
  let i = 0;
  for (const part of elements(xml, "cellXfs")) for (const a of startTags(part.body, "xf")) {
    const id = Number(attr(a, "numFmtId"));
    if (own.get(id) ?? DAY_FORMAT(id)) days.add(i);
    i++;
  }
  return days;
}

/**
 * `dates`: a number whose style shows a day is written as that day (with the
 * time, if it has one), and the noise of Excel's own arithmetic is taken off.
 * `unread` names the other sheets that hold something.
 */
export function readXlsx(buf: Buffer, opts: { sheet?: string; maxRows?: number; zip?: typeof ZIP_LIMITS; dates?: boolean } = {}): { sheets: string[]; rows: string[][]; truncated: boolean; unread?: string[] } {
  const limits = opts.zip ?? ZIP_LIMITS;
  const entries = zipEntries(buf, limits);
  const read = (name: string) => zipRead(buf, name, entries, limits);
  const wb = read("xl/workbook.xml")?.toString("utf8");
  if (!wb) throw new ZipError("not an xlsx workbook");
  const sheets = [...startTags(wb, "sheet")].flatMap((a) => {
    const name = attr(a, "name"), rid = attr(a, "r:id");
    return name !== undefined && rid ? [{ name: xmlText(name), rid }] : [];
  });
  const rels = read("xl/_rels/workbook.xml.rels")?.toString("utf8") ?? "";
  // The id is the file's own text: compared exactly, never made into a pattern.
  const target = (rid: string) => {
    let t = "";
    for (const a of startTags(rels, "Relationship")) if (attr(a, "Id") === rid && (t = attr(a, "Target") ?? "")) break;
    return t.startsWith("/") ? t.slice(1) : `xl/${t.replace(/^\.\//, "")}`;
  };
  const pick = opts.sheet ? sheets.find((s) => s.name === opts.sheet) : sheets[0];
  if (!pick) throw new ZipError(opts.sheet ? `no sheet named ${opts.sheet}` : "the workbook has no sheets");
  const path = target(pick.rid);
  if (!/^xl\/worksheets\/[A-Za-z0-9_.-]+\.xml$/.test(path)) throw new ZipError("unexpected worksheet path");
  const sheetXml = read(path)?.toString("utf8");
  if (!sheetXml) throw new ZipError("the worksheet is missing");
  const sst = read("xl/sharedStrings.xml")?.toString("utf8") ?? "";
  const shared = [...elements(sst, "si")].map((e) => textOf(e.body));
  const days = opts.dates ? dayStyles(read("xl/styles.xml")?.toString("utf8") ?? "") : new Set<number>();
  // Workbooks from older Macs count from 1904.
  const since1904 = [...startTags(wb, "workbookPr")].some((a) => /^(?:1|true)$/.test(attr(a, "date1904") ?? "")) ? 1462 : 0;
  const maxRows = Math.min(opts.maxRows ?? XLSX_MAX_ROWS, XLSX_MAX_ROWS);
  const rows: string[][] = [];
  let cellCount = 0;
  let chars = 0;
  let truncated = false;
  for (const r of elements(sheetXml, "row")) {
    if (rows.length >= maxRows) {
      truncated = true;
      break;
    }
    const rowNo = Number(/^\d+$/.exec(attr(r.attrs, "r") ?? "")?.[0] ?? rows.length + 1);
    // A row number is the file's own claim: past the cap it is not filled in (a tiny file could ask for millions of rows).
    if (rowNo > maxRows) {
      truncated = true;
      break;
    }
    const cells: string[] = [];
    for (const c of elements(r.body, "c")) {
      const ref = attr(c.attrs, "r");
      const idx = ref && /^[A-Z]+\d+$/.test(ref) ? colIndex(ref) : cells.length;
      if (idx >= XLSX_MAX_COLUMNS) throw new ZipError(`a cell is beyond column ${XLSX_MAX_COLUMNS}`);
      const t = attr(c.attrs, "t") ?? "n";
      const start = c.body.indexOf("<v>");
      const end = start < 0 ? -1 : c.body.indexOf("</v>", start);
      const v = end < 0 ? undefined : c.body.slice(start + 3, end);
      let value = "";
      if (t === "s") value = shared[Number(v)] ?? "";
      else if (t === "inlineStr") value = textOf(c.body);
      else if (t === "b") value = v === "1" ? "TRUE" : "FALSE";
      else value = v !== undefined ? xmlText(v).slice(0, XLSX_MAX_CELL_CHARS) : "";
      if (opts.dates && t === "n" && value.length < 40 && value.trim() !== "" && Number.isFinite(Number(value))) {
        const n = Number(value);
        if (days.has(Number(attr(c.attrs, "s") ?? "0"))) value = excelMoment(n + since1904) ?? value;
        else if (/[.e]/i.test(value)) value = plainNumber(n);
      }
      while (cells.length < idx) cells.push("");
      cells[idx] = value;
      chars += value.length;
    }
    cellCount += cells.length;
    // One shared string or one far column, repeated, makes a small file large in memory.
    if (cellCount > XLSX_MAX_CELLS || chars > XLSX_MAX_CHARS) {
      truncated = true;
      break;
    }
    while (rows.length < rowNo - 1) rows.push([]); // keep spreadsheet row numbers
    rows.push(cells);
  }
  const holds = (rid: string) => {
    try {
      const x = read(target(rid));
      return x !== null && (x.includes("<v>") || x.includes("<is>"));
    } catch {
      return true; // too large or damaged: not known to be empty
    }
  };
  return { sheets: sheets.map((s) => s.name), rows, truncated, ...(opts.dates ? { unread: sheets.filter((s) => s !== pick && holds(s.rid)).map((s) => s.name) } : {}) };
}

/**
 * 0.30000000000000004 is 0.3: Excel shows 15 digits and stores 17. Six decimals are kept (six digits below 1):
 * a longer run of digits says nothing about money, and would be masked as an account number.
 */
function plainNumber(n: number): string {
  const s = String(Math.abs(n) >= 1 ? Number(Number(n.toPrecision(15)).toFixed(6)) : Number(n.toPrecision(6)));
  return s.includes("e") ? String(n) : s;
}
function excelMoment(serial: number): string | null {
  const day = excelSerialDate(serial);
  const seconds = Math.min(86_399, Math.round((serial % 1) * 86_400));
  return day && seconds > 0 ? `${day} ${new Date(seconds * 1000).toISOString().slice(11, 19)}` : day;
}

/** Excel's serial day number (1900 date system) as YYYY-MM-DD. */
export function excelSerialDate(serial: number): string | null {
  if (!Number.isFinite(serial) || serial < 1 || serial > 2_958_465) return null;
  const ms = Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}
