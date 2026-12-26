import { checkCsvFile, parseCsv } from "./csv.ts";
import { parseAmount, parseDate, type DateOrder } from "./values.ts";
import { readXlsx } from "./xlsx.ts";

/**
 * Any table a company has, as it is (ADR-0063), and whether it can be trusted
 * (ADR-0093). The agents and the company site read a file with this one reader,
 * so a person who adds a file is told exactly what the agents will meet.
 */
export type ColumnType = "money" | "number" | "date" | "text";
export type Column = { name: string; type: ColumnType; blank: number; unreadable: number };
export type Value = number | string | null;
export type Row = { id: number; row: number; cells: Record<string, string | null>; values: Record<string, Value> };
/** A total: in no figure, but still there for whoever asks for it by the word in this column. */
export type TotalRow = Row & { column: string };
export type FindingKind = "total" | "total_wrong" | "headings" | "twice" | "same_rows" | "sheets" | "unreadable" | "not_amounts" | "cut" | "day_first" | "unread" | "unchecked";
/** `problem`: a person should look; otherwise it is only said what was done. `column`: only figures that use it are touched. The text holds no cell's content. */
export type Finding = { kind: FindingKind; problem: boolean; text: string; column?: string };
export type Period = { column: string; from: string; to: string };
export type AnyTable = { columns: Column[]; rows: Row[]; leftOut: TotalRow[]; findings: Finding[]; period: Period | null };
export type Raw = { rows: string[][]; excel: boolean; truncated: boolean; sheet: string | null; unreadSheets: string[] };

export const MAX_ROWS = 200_000;
const MAX_CSV_BYTES = 25 * 1024 * 1024;
const MONEY_NAME = /amount|price|total|cost|paid|balance|debit|credit|fee|tax|gst|salary|rent|revenue|sales value|value|mrp|discount|refund|spend|budget|income|expense|₹|\brs\b|inr/i;
/** Shown as rupees only what is rupees. */
const OTHER_MONEY = /\b(?:eur|euro|usd|gbp|aed)\b|[$€£]/i;
const COUNT_NAME = /qty|quantity|units?|count|orders|clicks|stock|days|no\.?$|number/i;
export const isBlank = (v: string | undefined) => v === undefined || /^(?:|-+|–|—|n\/?a|nil|null)$/i.test(v.trim());

// ---------------------------------------------------------------- one cell
export function numberOf(text: string): number | null {
  const t = text.trim().replace(/%$/, "");
  return /^-?(?:\d+|\d{1,3}(?:,\d{2,3})+)(?:\.\d+)?$/.test(t) ? Number(t.replaceAll(",", "")) : null;
}
/** Paise. "(500)" and "-500" are both minus 500. In Excel an amount worked out by a formula has many decimals: it is rounded, as Excel shows it. */
export function moneyOf(text: string, excel = false): number | null {
  const t = text.trim();
  if (excel && /^-?\d{1,12}\.\d{3,}$/.test(t)) return Math.sign(Number(t)) * Math.round(Math.abs(Number(t)) * 100) + 0;
  const minus = /^-|^\(.*\)$|^₹\s*-/.test(t);
  const v = parseAmount(t.replace(/^\((.*)\)$/, "$1").replace(/^-\s*/, "").replace(/^(₹\s*)-\s*/, "$1"));
  return v === null ? null : minus ? -v : v;
}
/** What a cell is worth when rows are compared with their total, however it is written. */
const worth = (text: string, excel: boolean): number | null => {
  const m = moneyOf(text, excel);
  return m === null ? numberOf(text) : m / 100;
};
/** "1-Apr-26", as Tally writes a day: a year of two digits is in this century. */
const fullYear = (t: string) => t.replace(/^(\d{1,2}([/.-])(?:\d{1,2}|[A-Za-z]{3,9})\2)(\d{2})(?=$|[ ,])/, "$120$3");
type Parsed = ReturnType<typeof parseDate>;
/** Reading a date is the slowest part of a large file, and the same dates repeat: each text is read once per file. */
function dateReader() {
  const seen = new Map<string, Parsed>();
  return (text: string, order?: DateOrder): Parsed => {
    const key = `${order ?? ""} ${text}`;
    let d = seen.get(key);
    if (!d) seen.set(key, (d = parseDate(fullYear(text), "UTC", order)));
    return d;
  };
}
/** One day as a person or Tally writes it, day first; null when it is none. */
export const dayIn = (text: string): string | null => isoDay(parseDate(fullYear(text.trim()), "UTC", "dmy"));
const isoDay = (d: Parsed): string | null => ("iso" in d ? d.iso.slice(0, 10) : null);
/** Day first unless a date in the column can only be month first. */
function orderOf(cells: string[], parse: ReturnType<typeof dateReader>): { order: DateOrder; assumed: boolean } {
  let unclear = false;
  for (const c of cells) {
    const d = parse(c);
    if ("ambiguous" in d) unclear = true;
    if ("order" in d && d.order) return { order: d.order, assumed: false };
  }
  return { order: "dmy", assumed: unclear };
}

// ---------------------------------------------------------------- the file
/** The rows of a CSV or Excel file as text, with their own row numbers. Throws words a person can act on. */
export function rawRows(name: string, data: Buffer): Raw {
  if (/\.xlsx$/i.test(name)) {
    const x = readXlsx(data, { dates: true });
    return { rows: x.rows, excel: true, truncated: x.truncated, sheet: x.sheets[0] ?? null, unreadSheets: x.unread ?? [] };
  }
  if (!/\.csv$/i.test(name)) throw new Error("the file name must end in .csv or .xlsx");
  const bad = checkCsvFile({ fileName: name, contentType: "text/csv", data }, MAX_CSV_BYTES);
  if (bad) throw new Error(bad);
  return { rows: parseCsv(new TextDecoder("utf-8").decode(data), { keepBlankRows: true }), excel: false, truncated: false, sheet: null, unreadSheets: [] };
}

// ---------------------------------------------------------------- totals
/** The whole cell says "total". */
const TOTAL = /^(?:(?:grand|sub|net|overall|final|gross)[ -]?)?totals?(?: ?\([^()]{1,20}\))? ?[:=-]?$|^sum ?:?$|^(?:कुल|योग|કુલ)(?: ?(?:योग|राशि))? ?:?$/i;
const AVERAGE = /^(?:average|avg\.?|mean) ?:?$/i;
/** "Ravi Total" (Excel's own subtotals) or "Total for November": a total only if the numbers agree. */
const NAMED_TOTAL = /^(?:sub-?|grand )?total\b|\btotal ?:?$/i;

type Body = Array<{ r: string[]; row: number }>;
type Out = { why: "total" | "headings"; column: number; wrong: boolean };
/**
 * Which rows are not data: totals, and headings pasted in again. A row counts as
 * a total by its word together with its empty cells or its numbers, or, without a
 * word, as the last row, when everything but its numbers is empty and they are the
 * sums. So a customer called Total stays a customer.
 */
function notData(names: string[], body: Body, excel: boolean): Map<number, Out> {
  const out = new Map<number, Out>();
  const n = names.length;
  const word = (r: string[]) => r.findIndex((c) => c !== undefined && c.length <= 60 && (TOTAL.test(c) || AVERAGE.test(c) || NAMED_TOTAL.test(c)));
  const words = body.map(({ r }) => word(r));
  // What a usual row looks like, without the ones in question.
  const filled = new Array<number>(n).fill(0), numeric = new Array<number>(n).fill(0);
  let usual = 0;
  const nums = body.map(({ r }) => names.map((_x, i) => (isBlank(r[i]) ? null : worth(r[i]!, excel))));
  body.forEach(({ r }, k) => {
    // The last row may be a total without a word, so it does not say what is usual.
    if (words[k]! >= 0 || (k > 2 && k === body.length - 1)) return;
    usual++;
    for (let i = 0; i < n; i++) if (!isBlank(r[i])) (filled[i]!++, nums[k]![i] !== null && numeric[i]!++);
  });
  const wordy: number[] = [], adds: number[] = [];
  for (let i = 0; i < n; i++) if (filled[i]! >= usual * 0.8 && filled[i]) (numeric[i]! < filled[i]! * 0.5 ? wordy : numeric[i]! >= filled[i]! * 0.8 ? adds : []).push(i);
  const all = new Array<number>(n).fill(0), part = new Array<number>(n).fill(0);
  let since = 0, before = 0;
  body.forEach(({ r }, k) => {
    const v = nums[k]!;
    const heads = r.filter((c, i) => c && c === names[i]).length;
    if (heads >= 2 && heads === r.filter((c) => c).length) return void out.set(k, { why: "headings", column: 0, wrong: false });
    const is = (sum: number, x: number) => Math.abs(sum - x) <= Math.min(1, Math.abs(x) * 0.001) + 1e-6;
    const given = adds.filter((i) => v[i] !== null && v[i] !== 0);
    const agrees = (i: number) => (since > 0 && is(part[i]!, v[i]!)) || (before > 0 && is(all[i]!, v[i]!));
    const w = words[k]!;
    const others = wordy.filter((i) => i !== w), empty = others.filter((i) => isBlank(r[i])).length;
    const bare = empty * 2 >= others.length;
    let total = false;
    if (w >= 0 && before > 0) {
      const cell = r[w]!;
      total = TOTAL.test(cell) || AVERAGE.test(cell) ? (others.length ? bare : true) || given.some(agrees) && empty > 0 : bare && given.some(agrees);
    } else if (w < 0 && k === body.length - 1 && before >= 3 && wordy.length) total = empty === others.length && given.length > 0 && given.every(agrees);
    if (total) {
      const wrong = w >= 0 && TOTAL.test(r[w]!) && given.length > 0 && !given.some(agrees);
      out.set(k, { why: "total", column: w >= 0 ? w : given[0]!, wrong });
      part.fill(0);
      since = 0;
      return;
    }
    for (const i of adds) if (v[i] !== null) (all[i]! += v[i]!, part[i]! += v[i]!);
    since++;
    before++;
  });
  return out;
}

const plural = (n: number, one: string, more = `${one}s`) => `${n.toLocaleString("en-IN")} ${n === 1 ? one : more}`;
/** "row 5", "rows 5, 9 and 12", "rows 5, 9, 12, 14, 20 and 31 more". */
export function rowsText(rows: readonly number[]): string {
  const shown = rows.slice(0, 5), more = rows.length - shown.length;
  if (rows.length === 1) return `row ${rows[0]}`;
  return `rows ${more ? `${shown.join(", ")} and ${more.toLocaleString("en-IN")} more` : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`}`;
}
const Rows = (rows: readonly number[]) => rowsText(rows).replace(/^r/, "R");
/** Dates that say when something is due or began, not how new the file is. */
const NOT_NEWNESS = /due|expir|deadline|valid|birth|dob|join|renew|until|\bend/i;

/** The same row, however its file writes amounts and dates. */
export const rowKey = (r: Row, columns: readonly Column[]): string => JSON.stringify(columns.map((c) => c.name.toLowerCase()).sort().map((name) => {
  const c = columns.find((x) => x.name.toLowerCase() === name)!, v = r.values[c.name];
  return typeof v === "string" ? v.toLowerCase() : v ?? (r.cells[c.name] ? `? ${r.cells[c.name]}` : null);
}));
export const headKey = (columns: readonly Column[]): string => JSON.stringify(columns.map((c) => c.name.toLowerCase()).sort());

/** `clean` is what every cell goes through before anything else sees it: for the agents, the masking of personal numbers. */
export function buildTable(src: Raw, clean: (raw: string) => string, nextId: () => number): AnyTable {
  // Cleaning is slow and most cells repeat (a city, a status), so each different text is cleaned once.
  const seen = new Map<string, string>();
  const tidy = (raw: string) => {
    const had = seen.get(raw);
    if (had !== undefined) return had;
    const c = clean(raw);
    seen.set(raw, c);
    return c;
  };
  const { rows } = src;
  const filled = rows.slice(0, 15).map((r) => r.filter((c) => c?.trim()).length);
  const h = filled.indexOf(Math.max(...filled));
  if (h < 0 || !filled[h]) throw new Error("the file has no rows");
  const names: string[] = [];
  for (const [i, raw] of rows[h]!.entries()) {
    const base = tidy(raw ?? "").slice(0, 60) || `Column ${i + 1}`;
    let name = base;
    for (let n = 2; names.some((x) => x.toLowerCase() === name.toLowerCase()); n++) name = `${base} (${n})`;
    names.push(name);
  }
  const body = rows.slice(h + 1).map((r, i) => ({ r, row: h + 2 + i })).filter(({ r }) => r.some((c) => c?.trim()));
  const kept = body.slice(0, MAX_ROWS).map(({ r, row }) => ({ r: r.map((c) => tidy(c ?? "")), row }));
  const aside = notData(names, kept, src.excel);
  const toRow = ({ r, row }: Body[number]): Row => ({ id: nextId(), row, cells: Object.fromEntries(names.map((n, i) => [n, isBlank(r[i]) ? null : r[i]!.slice(0, 2000)])), values: {} });
  const data = kept.filter((_x, k) => !aside.has(k)).map(toRow);
  const leftOut = [...aside].filter(([, o]) => o.why === "total").map(([k, o]): TotalRow => ({ ...toRow(kept[k]!), column: names[o.column]! }));

  const findings: Finding[] = [];
  const cut = body.length > kept.length || src.truncated;
  if (cut) findings.push({ kind: "cut", problem: true, text: `Only the first ${plural(kept.length, "row")} were read; the file has more. Split it into smaller files.` });
  if (src.unreadSheets.length) findings.push({ kind: "sheets", problem: true, text: `Only the first sheet, "${clean(src.sheet ?? "").slice(0, 60)}", was read. Not read: ${src.unreadSheets.slice(0, 5).map((s) => `"${clean(s).slice(0, 60)}"`).join(", ")}${src.unreadSheets.length > 5 ? ` and ${src.unreadSheets.length - 5} more` : ""}. Save each one that matters as a file of its own.` });
  const at = (test: (o: Out) => boolean) => [...aside].filter(([, o]) => test(o)).map(([k]) => kept[k]!.row);
  const totals = at((o) => o.why === "total"), wrong = at((o) => o.wrong), heads = at((o) => o.why === "headings");
  if (totals.length) findings.push({ kind: "total", problem: false, text: `${Rows(totals)} ${totals.length === 1 ? "is a total" : "are totals"} and ${totals.length === 1 ? "is" : "are"} left out of every figure, so nothing is counted twice.` });
  if (wrong.length) findings.push({ kind: "total_wrong", problem: true, text: `The total in ${rowsText(wrong)} is not the sum of the rows above it. Rows may be missing or changed.` });
  if (heads.length) findings.push({ kind: "headings", problem: false, text: `${Rows(heads)} ${heads.length === 1 ? "repeats" : "repeat"} the headings and ${heads.length === 1 ? "is" : "are"} left out.` });

  const parse = dateReader();
  const dateOf = (c: string, order: DateOrder) => isoDay(parse(c, order));
  const amount = (c: string) => moneyOf(c, src.excel);
  const columns = names.map((name): Column => {
    const cells = data.flatMap((r) => (r.cells[name] === null ? [] : [r.cells[name]!]));
    const share = (f: (s: string) => unknown) => (cells.length ? cells.filter((c) => f(c) !== null).length / cells.length : 0);
    const { order, assumed } = orderOf(cells, parse);
    const rupees = MONEY_NAME.test(name) && !OTHER_MONEY.test(name.replaceAll("_", " ")) && !COUNT_NAME.test(name);
    const type: ColumnType = share((c) => dateOf(c, order)) >= 0.8 ? "date"
      : cells.some((c) => /₹|^rs\b|^inr/i.test(c)) && share(amount) >= 0.8 ? "money"
      : rupees && share(amount) >= 0.8 ? "money"
      : share(numberOf) >= 0.8 ? "number" : "text";
    if (type === "date" && assumed) findings.push({ kind: "day_first", problem: false, column: name, text: `"${name}": no date shows whether the day or the month comes first; day first was assumed.` });
    if (type === "text" && rupees && share(amount) >= 0.4) findings.push({ kind: "not_amounts", problem: true, column: name, text: `"${name}" looks like amounts, but too many of them cannot be read as numbers, so it cannot be added up.` });
    const read = (c: string) => (type === "date" ? dateOf(c, order) : type === "money" ? amount(c) : type === "number" ? numberOf(c) : c);
    const unreadable: number[] = [];
    for (const r of data) {
      const c = r.cells[name];
      r.values[name] = c == null ? null : read(c);
      if (c != null && r.values[name] === null) unreadable.push(r.row);
    }
    for (const r of leftOut) r.values[name] = r.cells[name] == null ? null : read(r.cells[name]!) ?? (type === "date" ? r.cells[name]! : null);
    if (unreadable.length) findings.push({ kind: "unreadable", problem: true, column: name, text: `"${name}": ${type === "date" ? "the date" : "the number"} in ${rowsText(unreadable)} cannot be read and is left out, not counted as zero.` });
    return { name, type, blank: data.length - cells.length, unreadable: unreadable.length };
  });

  const twice = repeated(data, columns);
  if (twice.length) findings.push({ kind: "twice", problem: true, text: `${Rows(twice)} ${twice.length === 1 ? "is" : "are"} exactly the same as an earlier row, and ${twice.length === 1 ? "is" : "are"} counted. If entered twice by mistake, take ${twice.length === 1 ? "it" : "them"} out.` });
  return { columns, rows: data, leftOut, findings, period: periodOfTable(data, columns) };
}

/**
 * Rows that are exactly like an earlier one, in a table where rows can be told
 * apart (an invoice number, a name with a date). A till's list, where two people
 * buy one tea each, has nothing of the kind, and is left alone.
 */
function repeated(rows: readonly Row[], columns: readonly Column[]): number[] {
  const first = new Set<string>(), again: number[] = [], kept: Row[] = [];
  for (const r of rows) {
    const k = JSON.stringify(columns.map((c) => r.cells[c.name]));
    if (first.has(k)) again.push(r.row);
    else (first.add(k), kept.push(r));
  }
  if (!again.length || kept.length < 3) return [];
  const own = columns.some((c) => c.type !== "money" && c.blank < rows.length * 0.2 && new Set(kept.map((r) => r.cells[c.name])).size >= kept.length * 0.9);
  return own ? again : [];
}

function periodOfTable(rows: readonly Row[], columns: readonly Column[]): Period | null {
  const c = columns.find((x) => x.type === "date" && !NOT_NEWNESS.test(x.name));
  if (!c) return null;
  const days = [...new Set(rows.flatMap((r) => (typeof r.values[c.name] === "string" ? [r.values[c.name] as string] : [])))].sort();
  return days.length >= 3 ? { column: c.name, from: days[0]!, to: days.at(-1)! } : null;
}

// ---------------------------------------------------------------- two files, one set of rows
/** At least this many rows in common, and this part of the smaller file. */
export const ALIKE = { rows: 3, share: 0.5 };
export const alikeText = (other: string) => `Most of these rows are also in "${other}". If both are added up, they are counted twice. Keep the right one.`;
/** Tells each table which others hold the same rows. */
export function findAlike(tables: ReadonlyArray<AnyTable & { file: string }>): void {
  const heads = new Map<string, Array<AnyTable & { file: string }>>();
  for (const t of tables) {
    const k = headKey(t.columns);
    heads.set(k, [...(heads.get(k) ?? []), t]);
  }
  for (const same of heads.values()) if (same.length > 1) {
    const keys = same.map((t) => new Set(t.rows.map((r) => rowKey(r, t.columns))));
    same.forEach((a, i) => same.forEach((b, j) => {
      if (j <= i) return;
      const [small, large] = keys[i]!.size <= keys[j]!.size ? [keys[i]!, keys[j]!] : [keys[j]!, keys[i]!];
      let both = 0;
      for (const k of small) if (large.has(k)) both++;
      if (both < ALIKE.rows || both < small.size * ALIKE.share) return;
      a.findings.push({ kind: "same_rows", problem: true, text: alikeText(b.file) });
      b.findings.push({ kind: "same_rows", problem: true, text: alikeText(a.file) });
    }));
  }
}

// ---------------------------------------------------------------- age
export const OLD_DAYS = 45;
/** Said once the newest date is older than this: the numbers may be right and still be last season's. */
export function ageText(p: Period | null, today: string): string | null {
  const age = p ? Math.round((Date.parse(today) - Date.parse(p.to)) / 86_400_000) : 0;
  return p && age > OLD_DAYS ? `The newest date in "${p.column}" is ${p.to}, ${age.toLocaleString("en-IN")} days ago. Newer figures are not in it.` : null;
}
