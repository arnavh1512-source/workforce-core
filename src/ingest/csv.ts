/**
 * CSV files uploaded by a person (ADR-0035). Parsed as data only: never
 * evaluated, never used to build a path. Moved from the Shopify BI importer
 * unchanged; BI re-exports it.
 */
export const IMPORT_LIMIT_BYTES = 2 * 1024 * 1024;
/** A file past these is refused: a row costs time and memory for every column the header names. */
export const CSV_MAX_COLUMNS = 1_000;
export const CSV_MAX_CELLS = 2_000_000;

export class ImportError extends Error {
  readonly problems: string[];
  readonly missingColumns: string[];
  constructor(problems: string[], missingColumns: string[] = []) {
    super(problems.slice(0, 3).join("; "));
    this.name = "ImportError";
    this.problems = problems;
    this.missingColumns = missingColumns;
  }
}

/** RFC 4180 CSV: quoted fields, doubled quotes, CRLF or LF. */
export function parseCsv(text: string, opts: { keepBlankRows?: boolean } = {}): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let cells = 0;
  const push = () => {
    if (row.length >= CSV_MAX_COLUMNS) throw new ImportError([`a row has more than ${CSV_MAX_COLUMNS} columns`]);
    if (++cells > CSV_MAX_CELLS) throw new ImportError([`the file has more than ${CSV_MAX_CELLS} cells`]);
    row.push(cell);
    cell = "";
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell === "") quoted = true;
    else if (ch === ",") push();
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      push();
      rows.push(row);
      row = [];
    } else cell += ch;
  }
  if (quoted) throw new ImportError(["a quoted cell is never closed"]);
  if (cell !== "" || row.length) {
    push();
    rows.push(row);
  }
  // keepBlankRows: row i is the file's row i + 1, as a spreadsheet shows it (for provenance).
  return opts.keepBlankRows ? rows : rows.filter((r) => !(r.length === 1 && r[0] === ""));
}

/** Is this upload a CSV text file at all? (extension, declared type, and content) */
export function checkCsvFile(f: { fileName: string; contentType: string; data: Buffer }, limitBytes = IMPORT_LIMIT_BYTES): string | null {
  if (f.data.length === 0) return "the file is empty";
  if (f.data.length > limitBytes) return `the file is over ${limitBytes} bytes`;
  if (!/\.csv$/i.test(f.fileName)) return "the file name must end in .csv";
  if (!["text/csv", "application/csv", "text/plain", "application/vnd.ms-excel"].includes(f.contentType.split(";")[0]!.trim())) return `files of type ${f.contentType} are not accepted`;
  const head = f.data.subarray(0, 8).toString("latin1");
  if (head.startsWith("PK\u0003\u0004") || head.startsWith("%PDF") || head.startsWith("\u00d0\u00cf\u0011\u00e0")) return "the file is not CSV text (it looks like a spreadsheet, archive or PDF)";
  if (f.data.includes(0)) return "the file contains binary data";
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(f.data);
  } catch {
    return "the file is not UTF-8 text";
  }
  return null;
}
