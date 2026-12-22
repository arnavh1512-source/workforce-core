import type { NewRecord } from "../records.ts";
import { FileProblem, guarded, newResult, type IngestResult, type ReadOptions, type Upload } from "./common.ts";
import { accounting, APPOINTMENTS, CUSTOMERS, invoices, items, PRESETS, REVIEWS, SETTLEMENTS, TRANSACTIONS, type ItemKind, type Kind, type Preset } from "./kinds.ts";
import { readPdfInvoiceInto } from "./pdf-invoice.ts";
import { readTable, rowsOfFile } from "./table.ts";

/**
 * Diagnosis ingest (ADR-0036): the client's own files to normalised records.
 * Pure functions: no network, no model, nothing stored. A file is data only;
 * instructions written inside it stay text in a text field. A reader never
 * throws for a bad file: it says what is wrong in `errors` (row 0 is the
 * whole file) or asks for a column mapping in `needsMapping`.
 */
export { customerRefOf, DEFAULT_ROW_CAP, SIZE_CAP_BYTES } from "./common.ts";
export type { IngestResult, ReadOptions, Upload } from "./common.ts";
export { PRESETS } from "./kinds.ts";
export type { ItemKind, Preset } from "./kinds.ts";

export const TABLE_KINDS = ["transactions", "items", "invoices", "customers"] as const;
export type TableKind = (typeof TABLE_KINDS)[number];
export type Direction = "sale" | "purchase";
/** itemKind and direction are used when the file itself does not say; the result notes it. */
export type TableOptions = ReadOptions & { as: TableKind; itemKind?: ItemKind; direction?: Direction };

function kindFor(o: TableOptions): Kind {
  if (o.as === "transactions") return TRANSACTIONS;
  if (o.as === "items") return items(o.itemKind ?? "sale");
  if (o.as === "invoices") return invoices(o.direction ?? "sale");
  if (o.as === "customers") return CUSTOMERS;
  throw new FileProblem(`choose what the rows are: ${TABLE_KINDS.join(", ")}`);
}
function tableFile(tool: string, u: Upload, opts: ReadOptions, kind: () => Kind, allow: ReadonlyArray<"csv" | "xlsx">): IngestResult {
  const result = newResult(tool, { name: u.fileName, data: u.data });
  return guarded(result, opts, 0, (ctx, cap) => readTable(result, rowsOfFile(u, allow), kind(), opts, ctx, cap));
}

export const readSpreadsheet = (u: Upload, opts: TableOptions): IngestResult => tableFile("read_spreadsheet", u, opts, () => kindFor(opts), ["csv", "xlsx"]);
export const readBankStatement = (u: Upload, opts: ReadOptions = {}): IngestResult => tableFile("read_bank_statement", u, opts, () => TRANSACTIONS, ["csv"]);
export const readPaymentSettlements = (u: Upload, opts: ReadOptions = {}): IngestResult => tableFile("read_payment_settlements", u, opts, () => SETTLEMENTS, ["csv", "xlsx"]);
export const readPosExport = (u: Upload, opts: ReadOptions = {}): IngestResult => tableFile("read_pos_export", u, opts, () => items("sale"), ["csv", "xlsx"]);
export const readAppointments = (u: Upload, opts: ReadOptions = {}): IngestResult => tableFile("read_appointments", u, opts, () => APPOINTMENTS, ["csv", "xlsx"]);

export function readAccountingExport(u: Upload, opts: ReadOptions & { direction?: Direction }): IngestResult {
  const r = tableFile("read_accounting_export", u, opts, () => {
    if (!(PRESETS as readonly string[]).includes(opts.preset ?? "")) throw new FileProblem(`choose which software the export is from: ${PRESETS.join(", ")}`);
    return accounting(opts.preset as Preset, opts.direction ?? "sale");
  }, ["csv", "xlsx"]);
  return opts.preset === "zoho_books" ? onePerInvoice(r) : r;
}

/** Zoho Books writes one line per item and repeats the invoice's total on each: keep the first, and report a repeat that disagrees. */
function onePerInvoice(r: IngestResult): IngestResult {
  const first = new Map<string, string>();
  let repeats = 0;
  r.records = r.records.filter((rec: NewRecord) => {
    if (rec.type !== "invoice") return true;
    const data = JSON.stringify(rec.data);
    const key = `${rec.data.party}\n${rec.data.number}`;
    const seen = first.get(key);
    if (seen === undefined) {
      first.set(key, data);
      return true;
    }
    if (seen === data) repeats++;
    else r.errors.push({ file: r.file.name, row: rec.source.row, column: null, problem: "repeats an invoice number with different details" });
    return false;
  });
  if (repeats) r.notes.push(`${repeats} more item lines of invoices already read were not counted again.`);
  r.errors.sort((a, b) => a.row - b.row);
  return r;
}

export function readPdfInvoice(u: Upload, opts: ReadOptions & { direction?: Direction } = {}): IngestResult {
  const result = newResult("read_pdf_invoice", { name: u.fileName, data: u.data });
  return guarded(result, opts, 1, (ctx) => readPdfInvoiceInto(result, u, ctx, opts.direction));
}

/** Google Business Profile reviews: a CSV, or the JSON export ({ "reviews": [...] } or a list), where row n is the nth review. */
export function readReviews(u: Upload, opts: ReadOptions = {}): IngestResult {
  if (!/\.json$/i.test(u.fileName)) return tableFile("read_reviews", u, opts, () => REVIEWS, ["csv", "xlsx"]);
  const result = newResult("read_reviews", { name: u.fileName, data: u.data });
  return guarded(result, opts, 0, (ctx, cap) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(u.data));
    } catch {
      throw new FileProblem("the file is not valid JSON");
    }
    const list = Array.isArray(parsed) ? parsed : (parsed as { reviews?: unknown } | null)?.reviews;
    if (!Array.isArray(list)) throw new FileProblem("the JSON has no list of reviews");
    const s = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v) : "");
    // One past the cap, so a longer list is still reported as cut short.
    const rows = list.slice(0, cap + 1).map((r) => {
      const o = (r && typeof r === "object" ? r : {}) as Record<string, unknown>;
      // A review that is not one still takes its row, so it is reported and not lost.
      return [s(o.createTime ?? o.date) || "-", s(o.starRating ?? o.rating), s(o.comment ?? o.text)];
    });
    if (!rows.length) return;
    readTable(result, { rows: [["date", "rating", "text"], ...rows], excel: false, truncated: false, notes: [] }, REVIEWS, { ...opts, mapping: ["date", "rating", "text"] }, ctx, cap, -1);
  });
}

// ---- Google Sheets, behind an interface ----------------------------------------
export interface SheetsReader {
  read(spreadsheetId: string, range: string): Promise<string[][]>;
}
/** For tests and local runs. No real client exists yet. */
export function fakeSheetsReader(sheets: Record<string, string[][]>): SheetsReader {
  return {
    read: async (id, range) => {
      const rows = sheets[`${id}/${range}`];
      if (!rows) throw new Error("no such sheet or range");
      return rows.map((r) => [...r]);
    },
  };
}
export async function readSheets(reader: SheetsReader, where: { spreadsheetId: string; range: string }, opts: TableOptions): Promise<IngestResult> {
  let rows: string[][] | null = null;
  try {
    rows = await reader.read(where.spreadsheetId, where.range);
  } catch {
    // Reported below: a sheet that cannot be read is never "no rows".
  }
  const result = newResult("read_sheets", { name: `google-sheet ${where.range.replace(/[\\/]/g, " ")}`, data: Buffer.from(JSON.stringify(rows ?? [])) });
  return guarded(result, opts, 0, (ctx, cap) => {
    if (!rows) throw new FileProblem("the sheet could not be read: check that it is shared and that the range exists");
    // "Sales!A5:F" starts at row 5 of the sheet.
    const start = Number(/^\$?[A-Za-z]{1,3}\$?(\d+)/.exec(where.range.split("!").pop()!)?.[1] ?? 1);
    readTable(result, { rows, excel: false, truncated: false, notes: [] }, kindFor(opts), opts, ctx, cap, start - 1);
  });
}
