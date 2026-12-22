import { extractPdfText } from "../../../../src/ingest/pdf.ts";
import type { NewRecord } from "../records.ts";
import { CellProblem, day, FileProblem, finishRecord, plainMoney, type Ctx, type IngestResult, type Upload } from "./common.ts";

/**
 * One invoice from a PDF's text. A value is taken only from a line that is a
 * known label followed by that value and nothing else (or by the value alone
 * on the next line). Two different values for one label are a question, not
 * a choice.
 */
const AMOUNT = String.raw`((?:₹|rs\.?|inr)?\s*[-(]?\s*(?:₹|rs\.?|inr)?\s*\d[\d,]*(?:\.\d+)?\)?)\s*(?:\/-)?\s*(?:only)?`;
const CURRENCY = String.raw`(?:\s*\((?:₹|rs\.?|inr)\))?`;

/** Longer than any label and its value. The patterns below take quadratic time in the length of a line. */
const MAX_LINE = 500;

/** Every distinct value written after the label. */
function valuesAfter(lines: string[], label: string, value: string): string[] {
  const same = new RegExp(`^(?:${label})${CURRENCY}\\s*(?:[:=#]|-\\s)?\\s*${value}$`, "i");
  const alone = new RegExp(`^(?:${label})${CURRENCY}\\s*[:=#-]?$`, "i");
  const next = new RegExp(`^${value}$`, "i");
  const found: string[] = [];
  lines.forEach((l, i) => {
    const v = same.exec(l)?.[1] ?? (alone.test(l) ? next.exec(lines[i + 1] ?? "")?.[1] : undefined);
    if (v?.trim()) found.push(v.trim());
  });
  return [...new Set(found)];
}
function one(values: string[], field: string, what: string): string | null {
  if (values.length > 1) throw new CellProblem(field, `the PDF gives more than one ${what}: which is right?`);
  return values[0] ?? null;
}

const DATE = String.raw`([\dA-Za-z][\dA-Za-z ,/.:+-]{5,40})`;
const TOTALS = ["grand total|invoice total|total payable|net payable|amount payable|total amount payable|total invoice value", "total amount|amount due|balance due|total due", "total"];

export function readPdfInvoiceInto(result: IngestResult, u: Upload, ctx: Ctx, direction: "sale" | "purchase" | undefined): void {
  if (!/\.pdf$/i.test(u.fileName)) throw new FileProblem("the file name must end in .pdf");
  const { text, truncated } = extractPdfText(u.data);
  if (text.replace(/[^A-Za-z0-9]/g, "").length < 20) throw new FileProblem("little or no readable text: it may be a scanned page. Ask for a text PDF or type the invoice in");
  const lines = text.split("\n").map((l) => l.replace(/\s+/g, " ").trim()).filter(Boolean)
    // Kept as a line that matches nothing, so the lines around it do not become neighbours.
    .map((l) => (l.length > MAX_LINE ? "?" : l));
  result.rowsRead = 1;
  result.truncated = truncated;

  const problems: CellProblem[] = [];
  const get = <T>(field: string, required: boolean, read: () => T | null): T | null => {
    try {
      const v = read();
      if (v === null && required) problems.push(new CellProblem(field, `the invoice ${field} was not found in the PDF`));
      return v;
    } catch (err) {
      if (!(err instanceof CellProblem)) throw err;
      if (required) problems.push(err);
      else ctx.note(`The ${field} was left unknown: ${err.message}.`);
      return null;
    }
  };
  const number = get("number", true, () => one(valuesAfter(lines, String.raw`(?:tax )?invoice (?:no\.?|number|num|#)|inv\.? no\.?|bill (?:no\.?|number)`, String.raw`([A-Za-z0-9][A-Za-z0-9/_-]*\d[A-Za-z0-9/_-]*)`), "number", "invoice number"));
  const date = get("date", true, () => day(one(valuesAfter(lines, "invoice date|bill date|date of issue|dated|date", DATE), "date", "invoice date") ?? undefined, "date", ctx)?.date ?? null);
  const dueDate = get("dueDate", false, () => day(one(valuesAfter(lines, "due date|payment due|due on|pay by", DATE), "dueDate", "due date") ?? undefined, "dueDate", ctx)?.date ?? null);
  const total = get("total", true, () => {
    for (const label of TOTALS) {
      const v = one(valuesAfter(lines, label, AMOUNT), "total", "total");
      if (v === null) continue;
      const paise = plainMoney(v, "total", ctx);
      if (paise !== null && paise < 0) throw new CellProblem("total", "the total is negative: is this a credit note?");
      return paise;
    }
    return null;
  });
  const tax = get("tax", false, () => {
    const whole = one(valuesAfter(lines, "total tax|total gst|gst amount|tax amount|gst|tax", AMOUNT), "tax", "tax total");
    if (whole !== null) return plainMoney(whole, "tax", ctx);
    let sum: number | null = null;
    for (const part of ["cgst", "sgst", "igst", "utgst", "cess"]) {
      if (!lines.some((l) => new RegExp(`^${part}\\b`, "i").test(l))) continue;
      const v = one(valuesAfter(lines, String.raw`${part}(?: ?@? ?\(?\d{1,2}(?:\.\d+)? ?%\)?)?`, AMOUNT), "tax", `${part.toUpperCase()} amount`);
      // A tax line that cannot be read makes the whole tax unknown, not smaller.
      if (v === null) throw new CellProblem("tax", `the ${part.toUpperCase()} amount could not be read`);
      sum = (sum ?? 0) + plainMoney(v, "tax", ctx)!;
    }
    return sum;
  });
  const dir = direction ?? "purchase";
  if (!direction) ctx.note("The invoice was read as a purchase (a supplier's bill). Say so if it is one of the client's own sales.");
  const party = get("party", false, () => one(valuesAfter(lines, dir === "sale" ? "bill(?:ed)? to|buyer|customer(?: name)?" : "from|supplier(?: name)?|seller|sold by|vendor(?: name)?", "(.{2,200})"), "party", "party name"));

  if (problems.length) {
    result.errors.push(...problems.map((p) => ({ file: result.file.name, row: 1, column: p.field, problem: p.message })));
    return;
  }
  const rec = finishRecord("invoice", { number: number!, date: date!, dueDate, party, direction: dir, total: total!, tax, paidOn: null });
  result.records.push({ ...rec, source: { file: result.file.name, row: 1 } } as NewRecord);
}
