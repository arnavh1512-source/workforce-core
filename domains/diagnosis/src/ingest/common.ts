import { createHash } from "node:crypto";
import { ImportError } from "../../../../src/ingest/csv.ts";
import type { RowError } from "../../../../src/ingest/mapping.ts";
import { PdfError } from "../../../../src/ingest/pdf.ts";
import { foldText, mask as last4, maskMore, maskPlain, maskSplit } from "../../../../src/ingest/sensitive.ts";
import { localDayOf, toZonedIso } from "../../../../src/ingest/time.ts";
import { normalisePhone, parseAmount, parseDate, type DateOrder } from "../../../../src/ingest/values.ts";
import { excelSerialDate } from "../../../../src/ingest/xlsx.ts";
import { ZipError } from "../../../../src/ingest/zip.ts";
import { RECORD_SCHEMAS, type NewRecord, type RecordData, type RecordType } from "../records.ts";

/** Shared pieces of the Diagnosis readers (ADR-0036): masking, money, dates, references and the result shape. */
export type Upload = { fileName: string; data: Buffer };
export type ReadOptions = {
  /** The client's time zone. Default Asia/Kolkata. */
  timeZone?: string;
  /** One field name or "ignore" per column, decided by the operator. Without it, recognised headers are used. */
  mapping?: string[];
  dateOrder?: DateOrder;
  rowCap?: number;
  preset?: string;
};
/** Row 0 in an error means the file as a whole. */
export type IngestResult = {
  tool: string;
  file: { name: string; sha256: string; bytes: number };
  records: NewRecord[];
  errors: RowError[];
  rowsRead: number;
  truncated: boolean;
  needsMapping?: { headers: string[]; suggested: string[] };
  /** How many of a table's columns this reader understood. */
  columnsUsed?: number;
  notes: string[];
};

export const SIZE_CAP_BYTES = 5 * 1024 * 1024;
export const DEFAULT_ROW_CAP = 20_000;
export const DEFAULT_TIME_ZONE = "Asia/Kolkata";

/** A problem with the whole file, in words a person can act on. */
export class FileProblem extends Error {}
/** A problem with one cell: the row is reported and skipped. */
export class CellProblem extends Error {
  readonly field: string | null;
  constructor(field: string | null, message: string) {
    super(message);
    this.field = field;
  }
}

// ---- masking -------------------------------------------------------------------
/**
 * The shared maskSensitive, after shapes it leaves alone on purpose or by
 * position: phone numbers with spaces, account numbers joined to a dash,
 * underscore, comma, full stop or "A/C", spaced account numbers, short or
 * upper-case UPI handles, email addresses, and lower-case PAN and GSTIN.
 */
const maskShapes = (t: string) => t
    .replace(/(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]{1,64}@((?:[A-Za-z0-9-]{1,63}\.)+[A-Za-z]{2,})/g, "XXXX@$1")
    .replace(/(?<![A-Za-z0-9._-])[A-Za-z0-9._-]{1,7}@([A-Za-z]{2,15})\b/g, "XXXX@$1")
    .replace(/(?<![A-Za-z0-9._-])([A-Za-z0-9._-]{8,64})@([A-Za-z]{2,15})\b/g, (_m, u: string, b: string) => `${last4(u)}@${b}`)
    .replace(/(?<![A-Za-z0-9])\d{2}[A-Z]{5}\d{4}[A-Z][0-9A-Z]Z[0-9A-Z](?![A-Za-z0-9])/gi, last4)
    .replace(/(?<![A-Za-z0-9])[A-Z]{5}\d{4}[A-Z](?![A-Za-z0-9])/gi, last4)
    .replace(/\+\d(?:[ -]?\d){7,14}(?!\d)/g, last4)
    .replace(/(?<![A-Za-z0-9])\d{4}(?:[ -]\d{4}){2,3}(?:[ -]\d{1,4})?(?!\d)/g, last4)
    .replace(/(?<![A-Za-z0-9])(?:91[ -]?|0)?[6-9]\d{4}[ -]?\d{5}(?!\d)/g, last4)
    .replace(/(?<![A-Za-z0-9])(?:91[ -])?[6-9]\d{2}[ -]\d{3}[ -]\d{4}(?!\d)/g, last4)
    .replace(/(?<!\d)\(?0[1-9]\d{1,3}\)?[ -]\d{3,4}[ -]?\d{3,4}(?!\d)/g, last4)
    .replace(/\b(a\/?c|acct|account)(\s*(?:no)?[.:]?\s*)(\d{9,18})(?!\d)/gi, (_m, a: string, sep: string, n: string) => `${a}${sep}${last4(n)}`)
    .replace(/(?<![A-Za-z0-9₹]|\d[.,])\d{9,18}(?![A-Za-z0-9]|\.\d{1,2}(?!\d))/g, last4)
    // Stuck to a word: MOB9876543210, NEFTINB50100123456789. Not document numbers that start with a year (INV2026000123).
    .replace(/(?<=[A-Za-z])(?!20\d{2})\d{9,18}(?!\d)/g, last4);
/** Masked by the rules as written, then once more on the folded text (foldText) for what other scripts, dashes and separators hid. */
export function clean(raw: string): string {
  let t = raw.replace(/[\p{Cf}\0]/gu, "").replace(/\s+/g, " ").trim();
  // Longer than any field keeps. A word cut in two is dropped, so no half number is left bare.
  if (t.length > 4000) t = t.slice(0, 4000).replace(/ [^ ]*$/, "");
  const plain = maskPlain(maskShapes(t)), folded = foldText(plain);
  const masked = maskMore(folded === plain ? plain : maskPlain(maskShapes(folded)));
  return masked === folded ? plain : masked;
}
/** A value quoted in an error: masked first, then shortened, so a cut never leaves half a number bare. */
export const quoted = (v: string) => `"${clean(v).slice(0, 60)}"`;

/** The last part of a path, masked. */
export function safeFileName(fileName: string): string {
  return clean(fileName.split(/[\\/]/).pop() ?? "").slice(0, 200) || "upload";
}

/** Fields that code sets itself: never outside text. */
const SET_BY_CODE = new Set(["date", "dueDate", "paidOn", "firstSeen", "kind", "direction", "status", "customerRef", "ref"]);
const TEXT_CAPS: Record<string, number> = { description: 500, text: 2000 };

/** The one door every record leaves by: text masked, then shortened, then checked against the record schema. */
export function finishRecord<K extends RecordType>(type: K, data: RecordData[K]): { type: K; data: RecordData[K] } {
  const out: Record<string, unknown> = { ...data };
  const texts = Object.keys(out).filter((k) => typeof out[k] === "string" && !SET_BY_CODE.has(k));
  // One number written over two cells. The columns may stand in either order.
  for (const a of texts) for (const b of texts) {
    const split = a === b ? null : maskSplit(out[a] as string, out[b] as string);
    if (split) [out[a], out[b]] = split;
  }
  for (const k of texts) out[k] = clean(out[k] as string).slice(0, TEXT_CAPS[k] ?? 200);
  const p = RECORD_SCHEMAS[type].safeParse(out);
  if (!p.success) {
    const i = p.error.issues[0]!;
    throw new CellProblem(typeof i.path[0] === "string" ? i.path[0] : null, `is not usable: ${i.message}`);
  }
  return { type, data: p.data as RecordData[K] };
}

/** One-way reference for a customer: the same phone, email or id always gives the same reference. */
export function customerRefOf(c: { phone?: string; email?: string; id?: string }): string | null {
  const hash = (kind: string, v: string) => `c${createHash("sha256").update(`${kind}:${v}`).digest("hex").slice(0, 16)}`;
  const phone = c.phone ? normalisePhone(c.phone) : null;
  if (phone) return hash("phone", phone);
  const email = c.email?.slice(0, 300).trim().toLowerCase();
  if (email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return hash("email", email);
  const id = c.id?.slice(0, 300).replace(/\s+/g, " ").trim().toLowerCase();
  if (!id || isBlank(id)) return null;
  // One "customer" column may hold any of the three.
  const asPhone = normalisePhone(id);
  if (asPhone) return hash("phone", asPhone);
  return hash(/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(id) ? "email" : "id", id);
}

// ---- values --------------------------------------------------------------------
export type Ctx = { timeZone: string; dateOrder?: DateOrder; /** Cells are Excel values (serial dates, unrounded numbers). */ excel: boolean; note(text: string): void };

export const isBlank = (v: string | undefined) => v === undefined || /^(?:|-+|–|—|n\/?a|nil|null)$/i.test(v.trim());

/** Paise, with the sign and any Dr/Cr mark as written. Null only for an empty cell. */
export function money(v: string | undefined, field: string, ctx: Ctx): { paise: number; mark: "dr" | "cr" | null } | null {
  if (isBlank(v)) return null;
  const bad = () => new CellProblem(field, `${quoted(v!)} is not an amount`);
  if (v!.length > 60) throw bad();
  let t = v!.trim().replace(/\u2212/g, "-");
  let mark: "dr" | "cr" | null = null;
  const m = /\s*\(?(dr|cr)\.?\)?$/i.exec(t);
  if (m) {
    mark = m[1]!.toLowerCase() as "dr" | "cr";
    t = t.slice(0, m.index).trim();
  }
  t = t.replace(/\/-$/, "").trim();
  let negative = false;
  const par = /^\((.+)\)$/.exec(t);
  if (par) {
    negative = true;
    t = par[1]!.trim();
  }
  const signed = /^((?:₹|rs\.?|inr)?\s*)-\s*(.+)$/i.exec(t) ?? /^()(.+?)\s*-$/.exec(t);
  if (signed) {
    if (negative) throw bad();
    negative = true;
    t = `${signed[1]}${signed[2]}`;
  }
  if (ctx.excel && /^\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i.test(t) && !/^\d+(?:\.\d{1,2})?$/.test(t)) {
    // Excel keeps 0.30000000000000004 for a cell that shows 0.30.
    const n = Number(t);
    if (!(n < 1e12)) throw bad();
    if (Math.abs(n - Number(n.toFixed(2))) > 1e-6) ctx.note("Some amounts in the workbook had more than two decimals; they were rounded to the paisa.");
    t = n.toFixed(2);
  }
  const paise = parseAmount(t);
  if (paise === null) throw bad();
  return { paise: negative && paise !== 0 ? -paise : paise, mark };
}
/** Money where Dr or Cr says nothing about the sign (invoice totals, prices). */
export const plainMoney = (v: string | undefined, field: string, ctx: Ctx): number | null => money(v, field, ctx)?.paise ?? null;

const EXCEL_NUMBER = /^\d{1,7}(?:\.\d+)?$/;
/** The client's local day, and the hour when a time is written. Null only for an empty cell. */
export function day(v: string | undefined, field: string, ctx: Ctx): { date: string; hour: number | null } | null {
  if (isBlank(v)) return null;
  let t = v!.trim();
  if (t.length > 60) throw new CellProblem(field, `${quoted(t)} is not a date`);
  if (ctx.excel && EXCEL_NUMBER.test(t)) {
    // 20000 is 1954 and 80000 is 2119: outside that, a number is not a date.
    const n = Number(t);
    const d = n >= 20_000 && n < 80_000 ? excelSerialDate(n) : null;
    if (!d) throw new CellProblem(field, `${quoted(t)} is not a date`);
    return { date: d, hour: t.includes(".") && n % 1 > 0 ? hourOfFraction(n % 1) : null };
  }
  const short = /^(\d{1,2}([/.-])(?:\d{1,2}|[A-Za-z]{3,9})\2)(\d{2})(?=$|[ ,])/.exec(t);
  if (short) {
    t = `${short[1]}20${short[3]}${t.slice(short[0].length)}`;
    ctx.note("Two-digit years were read as 20YY.");
  }
  const p = parseDate(t, ctx.timeZone, ctx.dateOrder);
  if ("ambiguous" in p) throw new CellProblem(field, `${quoted(v!)} could be day/month or month/day: which order does this file use? Set the date order (dmy or mdy) and read it again`);
  if ("error" in p) throw new CellProblem(field, `${quoted(v!)} ${p.error}`);
  return { date: localDayOf(p.iso, ctx.timeZone), hour: /\d:\d\d/.test(t) ? Number(toZonedIso(p.iso, ctx.timeZone).slice(11, 13)) : null };
}
const hourOfFraction = (f: number) => Math.min(23, Math.floor(f * 24 + 1e-6));

export function hourOf(v: string | undefined, field: string, ctx: Ctx): number | null {
  if (isBlank(v)) return null;
  const t = v!.trim();
  if (t.length > 60) throw new CellProblem(field, `${quoted(t)} is not a time`);
  if (ctx.excel && /^(?:0(?:\.\d+)?|\d(?:\.\d+)?e-\d+)$/i.test(t)) return hourOfFraction(Number(t));
  const p = parseDate(`2026-01-01 ${t.replace(/^(\d{1,2})\s*(am|pm)$/i, "$1:00 $2")}`, "UTC");
  if (!("iso" in p)) throw new CellProblem(field, `${quoted(t)} is not a time`);
  return Number(p.iso.slice(11, 13));
}

export function needed<T>(v: T | null, field: string): T {
  if (v === null) throw new CellProblem(field, "is empty");
  return v;
}
export const textOrNull = (v: string | undefined): string | null => (isBlank(v) ? null : v!.trim());

// ---- the result ----------------------------------------------------------------
export function newResult(tool: string, file: { name: string; data: Buffer }): IngestResult {
  return { tool, file: { name: safeFileName(file.name), sha256: createHash("sha256").update(file.data).digest("hex"), bytes: file.data.length }, records: [], errors: [], rowsRead: 0, truncated: false, notes: [] };
}

/** Runs a reader; a problem with the whole file becomes one error, and every message leaves masked. */
export function guarded(result: IngestResult, opts: ReadOptions, fallbackRow: number, read: (ctx: Ctx, rowCap: number) => void): IngestResult {
  const notes = new Set<string>();
  const timeZone = opts.timeZone ?? DEFAULT_TIME_ZONE;
  try {
    if (result.file.bytes > SIZE_CAP_BYTES) throw new FileProblem(`the file is over ${SIZE_CAP_BYTES / 1024 / 1024} MB`);
    if (result.file.bytes === 0) throw new FileProblem("the file is empty");
    try {
      new Intl.DateTimeFormat("en-US", { timeZone });
    } catch {
      throw new FileProblem("the time zone is not known");
    }
    const rowCap = opts.rowCap ?? DEFAULT_ROW_CAP;
    if (!Number.isInteger(rowCap) || rowCap < 1) throw new FileProblem("the row cap must be a whole number of at least 1");
    read({ timeZone, ...(opts.dateOrder ? { dateOrder: opts.dateOrder } : {}), excel: false, note: (t) => notes.add(t) }, rowCap);
  } catch (err) {
    const known = err instanceof FileProblem || err instanceof CellProblem || err instanceof ImportError || err instanceof ZipError || err instanceof PdfError;
    result.records = [];
    result.errors.push({ file: result.file.name, row: fallbackRow, column: err instanceof CellProblem ? err.field : null, problem: known ? (err as Error).message : "the file could not be read" });
  }
  result.errors = result.errors.map((e) => ({ file: result.file.name, row: e.row, column: e.column === null ? null : clean(e.column).slice(0, 100), problem: clean(e.problem).slice(0, 300) }));
  result.notes = [...result.notes, ...notes].map((n) => clean(n).slice(0, 300));
  if (result.needsMapping) result.needsMapping.headers = result.needsMapping.headers.map((h) => clean(h).slice(0, 100));
  return result;
}
