/**
 * Column mapping and row reports for imported files (ADR-0035). A header is
 * only ever suggested a field; the operator's mapping decides. Every record
 * carries its file name and row number (provenance), and a bad row is
 * reported on its own: it never stops or changes the good rows.
 */
export const normHeader = (h: string) => h.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/** A suggested field for a header: exact names first, then common variants. Never applied by itself. */
export function suggestColumn<F extends string>(header: string, tables: { exact?: Readonly<Record<string, F>>; variants: Readonly<Record<string, F>> }): { field: F; why: "exact" | "variant" } | null {
  const n = normHeader(header);
  if (tables.exact?.[n]) return { field: tables.exact[n], why: "exact" };
  if (tables.variants[n]) return { field: tables.variants[n], why: "variant" };
  return null;
}

/** Suggestions for a whole header row; a field is suggested once (first column wins). */
export function suggestMapping<F extends string>(headers: readonly string[], tables: { exact?: Readonly<Record<string, F>>; variants: Readonly<Record<string, F>> }): Array<F | "ignore"> {
  const used = new Set<F>();
  return headers.map((h) => {
    const s = suggestColumn(h, tables);
    if (!s || used.has(s.field)) return "ignore";
    used.add(s.field);
    return s.field;
  });
}

/**
 * The header row: exports from accounting tools often start with a company
 * name, a period and blank lines. The first of the first maxScan rows with at
 * least minKnown recognised headers; -1 if none.
 */
export function detectHeaderRow(rows: readonly string[][], known: (header: string) => boolean, opts: { maxScan?: number; minKnown?: number } = {}): number {
  const max = Math.min(rows.length, opts.maxScan ?? 15);
  for (let i = 0; i < max; i++) if (rows[i]!.filter((c) => c.trim() && known(c)).length >= (opts.minKnown ?? 2)) return i;
  return -1;
}

export type Provenance = { file: string; row: number };
export type RowError = { file: string; row: number; column: string | null; problem: string };
export type MappedRows<T> = { records: Array<T & { source: Provenance }>; errors: RowError[]; rowsRead: number; truncated: boolean };

/**
 * Maps data rows (after the header) to records. Row numbers are 1-based file
 * lines, as a person sees them in a spreadsheet. A row that throws or returns
 * an error is reported and skipped; the rest go on.
 */
export function mapRows<F extends string, T>(
  rows: readonly string[][],
  headerIndex: number,
  mapping: ReadonlyArray<F | "ignore">,
  build: (cells: Partial<Record<F, string>>) => { ok: T } | { error: string; column?: F },
  opts: { file: string; rowCap: number; label?: (f: F) => string },
): MappedRows<T> {
  const out: MappedRows<T> = { records: [], errors: [], rowsRead: 0, truncated: false };
  for (let i = headerIndex + 1; i < rows.length; i++) {
    if (out.rowsRead >= opts.rowCap) {
      out.truncated = true;
      break;
    }
    const r = rows[i]!;
    if (r.every((c) => c.trim() === "")) continue;
    out.rowsRead++;
    const cells: Partial<Record<F, string>> = {};
    mapping.forEach((f, j) => {
      if (f !== "ignore") cells[f] = (r[j] ?? "").trim();
    });
    try {
      const got = build(cells);
      if ("ok" in got) out.records.push({ ...got.ok, source: { file: opts.file, row: i + 1 } });
      else out.errors.push({ file: opts.file, row: i + 1, column: got.column ? (opts.label?.(got.column) ?? got.column) : null, problem: got.error });
    } catch (err) {
      out.errors.push({ file: opts.file, row: i + 1, column: null, problem: (err as Error).message.slice(0, 200) });
    }
  }
  return out;
}
