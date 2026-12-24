import { checkCsvFile, parseCsv } from "../../../../src/ingest/csv.ts";
import { detectHeaderRow, mapRows, normHeader, suggestMapping } from "../../../../src/ingest/mapping.ts";
import { dropLongRuns } from "../../../../src/ingest/values.ts";
import { readXlsx } from "../../../../src/ingest/xlsx.ts";
import type { NewRecord } from "../records.ts";
import { CellProblem, FileProblem, finishRecord, quoted, SIZE_CAP_BYTES, type Ctx, type IngestResult, type ReadOptions, type Upload } from "./common.ts";
import type { Built, Kind } from "./kinds.ts";

/** Rows of text with their own row numbers, whatever file they came from. */
export type Rows = { rows: string[][]; excel: boolean; truncated: boolean; notes: string[] };

export function rowsOfFile(u: Upload, allow: ReadonlyArray<"csv" | "xlsx">): Rows {
  if (/\.xlsx$/i.test(u.fileName) && allow.includes("xlsx")) {
    const x = readXlsx(u.data);
    return { rows: x.rows, excel: true, truncated: x.truncated, notes: x.sheets.length > 1 ? [`The workbook has ${x.sheets.length} sheets; only the first, ${quoted(x.sheets[0]!)}, was read.`] : [] };
  }
  if (!/\.csv$/i.test(u.fileName)) throw new FileProblem(`the file name must end in ${allow.map((a) => `.${a}`).join(" or ")}`);
  const bad = checkCsvFile({ fileName: u.fileName, contentType: "text/csv", data: u.data }, SIZE_CAP_BYTES);
  if (bad) throw new FileProblem(bad);
  return { rows: parseCsv(new TextDecoder("utf-8").decode(u.data), { keepBlankRows: true }), excel: false, truncated: false, notes: [] };
}

/** The header row: recognised names, or for an operator's own mapping the fullest of the first rows. */
function headerRow(rows: string[][], k: Kind): number {
  const found = detectHeaderRow(rows, (h) => normHeader(h) in k.variants, { minKnown: k.minKnown ?? 2 });
  if (found >= 0) return found;
  const filled = rows.slice(0, 15).map((r) => r.filter((c) => c.trim()).length);
  return filled.indexOf(Math.max(...filled));
}

export function readTable(result: IngestResult, src: Rows, k: Kind, opts: ReadOptions, ctx: Ctx, rowCap: number, rowOffset = 0): void {
  const rows = src.rows.map((r) => r.map(dropLongRuns));
  while (rows.length && rows.at(-1)!.every((c) => !c?.trim())) rows.pop();
  if (!rows.length) throw new FileProblem("the file has no rows");
  src.notes.forEach((n) => ctx.note(n));
  const h = headerRow(rows, k);
  const headers = Array.from(rows[h]!, (c) => c ?? "");
  if (opts.mapping) {
    const used = opts.mapping.filter((f) => f !== "ignore");
    const unknown = used.find((f) => !k.fields.includes(f));
    if (unknown !== undefined) throw new FileProblem(`the mapping names a field this reader does not have: ${quoted(unknown)}. Fields: ${k.fields.join(", ")}`);
    if (new Set(used).size !== used.length) throw new FileProblem("the mapping uses a field for more than one column");
    if (opts.mapping.length > headers.length) throw new FileProblem(`the mapping has ${opts.mapping.length} columns but the file has ${headers.length}`);
  }
  const mapping = opts.mapping ?? suggestMapping(headers, { variants: k.variants });
  const has = (f: string) => mapping.includes(f);
  result.columnsUsed = mapping.filter((f) => f !== "ignore").length;
  const missing = k.missing(has);
  if (missing.length) {
    result.needsMapping = { headers, suggested: [...mapping] };
    ctx.note(`Nothing was read: no column is known to hold ${missing.join(", ")}. Say which column is which.`);
    return;
  }
  const label = (f: string) => headers[mapping.indexOf(f)]?.trim() || f;
  const cellCtx: Ctx = { ...ctx, excel: src.excel };
  const skipped = new Map<string, number>();
  const out = mapRows<string, { built: Built }>(rows, h, mapping, (c) => {
    try {
      const b = k.build(c, cellCtx, has);
      return { ok: { built: "skip" in b ? b : (finishRecord(b.type, b.data) as Built) } };
    } catch (err) {
      if (err instanceof CellProblem) return err.field ? { error: err.message, column: err.field } : { error: err.message };
      return { error: "the row could not be read" };
    }
  }, { file: result.file.name, rowCap, label });
  for (const { built, source } of out.records) {
    if ("skip" in built) skipped.set(built.skip, (skipped.get(built.skip) ?? 0) + 1);
    else result.records.push({ ...built, source: { file: source.file, row: source.row + rowOffset } } as NewRecord);
  }
  result.errors.push(...out.errors.map((e) => ({ ...e, row: e.row + rowOffset })));
  result.rowsRead = out.rowsRead;
  result.truncated = out.truncated || src.truncated;
  if (result.truncated) ctx.note(`Only the first ${out.rowsRead} rows were read; the file has more.`);
  for (const [why, n] of skipped) ctx.note(`Skipped ${n}: ${why}.`);
}
