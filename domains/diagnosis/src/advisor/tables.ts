import { extractMasked } from "../../../../src/workspace/extract.ts";
import { buildTable, findAlike, moneyOf, numberOf, rawRows, type AnyTable, type Finding, type Row } from "../../../../src/ingest/any-table.ts";
import { ids, type ComputeResult, type Figure, type Unit } from "../compute/result.ts";
import { clean as cleanText, safeFileName } from "../ingest/common.ts";
import { evaluate } from "../team/results.ts";

/**
 * Any table a company has, as it is (ADR-0063). The other readers know a few
 * kinds of file; this one keeps every column under its own name, so a question
 * nobody planned for can be answered. Text is masked on the way in and is data
 * for good. All arithmetic is code; the model only says what to add up.
 */
/** `file`: its name. `link`: which connected tool gave the file; a name proves nothing. `notes`: what the agent has to know of it. */
export type Table = AnyTable & { link?: string; file: string; notes: string[] };
export type { Column, ColumnType, Row } from "../../../../src/ingest/any-table.ts";
export type Doc = { file: string; text: string };
export type Upload = { name: string; data: Buffer; link?: string };
export type Library = { tables: Table[]; docs: Doc[]; unread: Array<{ file: string; why: string }>; where: Map<number, { file: string; row: number }>; /** Complete email addresses the files hold. The models never read them. */ mail: Set<string> };
/** Bounded, so that a long run of letters costs no more than its length. */
export const EMAIL = /[A-Za-z0-9._%+-]{1,64}@(?:[A-Za-z0-9-]{1,63}\.){1,8}[A-Za-z]{2,24}/g;

const MAX_DOC_CHARS = 40_000;
function readTable(u: Upload, nextId: () => number): Table {
  return { ...buildTable(rawRows(u.name, u.data), cleanText, nextId), file: safeFileName(u.name), notes: [], ...(u.link ? { link: u.link } : {}) };
}
/** For the agent: what was found, and how to reach a total that is wanted for itself. */
const notesOf = (t: Table) => [...t.findings.map((f) => f.text), ...(t.leftOut.length ? [`To look up a total by its name, filter: ${[...new Set(t.leftOut.map((r) => `"${r.column}" eq "${r.cells[r.column]}"`))].slice(0, 5).join(", ")}`] : [])];

/** Text of several lines, masked as a file is: line by line, so that lists stay lists. */
export const maskLines = (text: string) => text.split("\n").map((l) => /^\s*/.exec(l)![0].replace(/\r/g, "") + cleanText(l)).join("\n");

/** Reading is slow and one job asks several times for the same list of files: each list is read once. */
const read = new WeakMap<readonly Upload[], Library>();
export function readLibrary(files: readonly Upload[]): Library {
  const had = read.get(files);
  if (had) return had;
  const lib: Library = { tables: [], docs: [], unread: [], where: new Map(), mail: new Set() };
  let id = 0;
  for (const f of files) {
    const file = safeFileName(f.name);
    try {
      if (/\.(txt|md|csv)$/i.test(f.name) && f.data.includes("@")) for (const m of f.data.toString("utf8").matchAll(EMAIL)) lib.mail.add(m[0].toLowerCase());
      if (/\.(txt|md)$/i.test(f.name)) {
        const text = f.data.toString("utf8");
        lib.docs.push({ file, text: maskLines(text.slice(0, MAX_DOC_CHARS)) });
        continue;
      }
      const paper = /\.(pdf|docx)$/i.exec(f.name)?.[1]!.toLowerCase() as "pdf" | "docx" | undefined;
      if (paper) {
        const x = extractMasked(paper, f.data);
        if (x.text === null) lib.unread.push({ file, why: x.unreadable === "scan" ? "a scan: a picture of text, which cannot be read yet" : `it could not be read (${x.unreadable})` });
        else lib.docs.push({ file, text: x.text.slice(0, MAX_DOC_CHARS) });
        continue;
      }
      if (/\.(png|jpe?g)$/i.test(f.name)) throw new Error("a picture, which cannot be read yet");
      const t = readTable(f, () => ++id);
      for (const r of [...t.rows, ...t.leftOut]) lib.where.set(r.id, { file, row: r.row });
      lib.tables.push(t);
    } catch (err) {
      lib.unread.push({ file, why: (err as Error).message.slice(0, 200) });
    }
  }
  findAlike(lib.tables);
  for (const t of lib.tables) t.notes = notesOf(t);
  read.set(files, lib);
  return lib;
}

// ---------------------------------------------------------------- asking a table
export const OPS = ["eq", "not", "contains", "from", "to", "missing", "present"] as const;
export type Where = { column: string; op: (typeof OPS)[number]; value: string | null };
/** Worked out for each row, from its own columns, then added up. */
export type RowValue = { expression: string; names: Array<{ name: string; column: string }> };
export type Ask = {
  file: string;
  measure: "count" | "count_distinct" | "sum" | "average" | "min" | "max" | "share";
  value: RowValue | null;
  /** The sum of value over the sum of this: a margin, a cost per order. */
  dividedBy: RowValue | null;
  as: "money" | "number" | "percent";
  /** For share: which rows count, out of all in the group. */
  matching: Where[];
  distinct: string | null;
  where: Where[];
  /** A column of another file, found by a shared column: the cost price of the product on each order line. */
  lookup: { file: string; column: string; matches: string; take: string[] } | null;
  groupBy: string[];
  order: "largest" | "smallest" | "name";
  limit: number;
};
const PERIOD = /^(.*):(day|month|quarter|year|weekday)$/;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const periodOf = (d: string, p: string) => p === "month" ? d.slice(0, 7) : p === "year" ? d.slice(0, 4) : p === "quarter" ? `${d.slice(0, 4)}-Q${Math.ceil(Number(d.slice(5, 7)) / 3)}` : p === "weekday" ? WEEKDAYS[new Date(d).getUTCDay()]! : d;

export function askTable(lib: Library, q: Ask): ComputeResult {
  const tableOf = (file: string) => {
    const t = lib.tables.find((x) => x.file.toLowerCase() === file.toLowerCase());
    if (!t) throw new Error(`no table "${file}" (tables: ${lib.tables.map((x) => x.file).join(", ")})`);
    return t;
  };
  const t = tableOf(q.file);
  const types = new Map(t.columns.map((c) => [c.name.toLowerCase(), c]));
  const notes: string[] = [];
  let extra: (r: Row) => Record<string, number | string | null> = () => ({});
  if (q.lookup) {
    const other = tableOf(q.lookup.file);
    const find = (tb: Table, n: string) => tb.columns.find((c) => c.name.toLowerCase() === n.toLowerCase());
    const left = find(t, q.lookup.column), right = find(other, q.lookup.matches);
    if (!left || !right) throw new Error(`lookup: "${left ? q.lookup.matches : q.lookup.column}" is not a column of ${left ? other.file : t.file}`);
    const take = q.lookup.take.map((n) => find(other, n) ?? (() => { throw new Error(`lookup: ${other.file} has no column "${n}"`); })());
    const norm = (v: unknown) => String(v ?? "").trim().toLowerCase();
    const index = new Map<string, Row>();
    let twice = 0;
    for (const r of other.rows) {
      const k = norm(r.values[right.name]);
      if (!k) continue;
      if (index.has(k)) twice++;
      else index.set(k, r);
    }
    // Two different answers for one row would be a guess.
    if (twice) throw new Error(`lookup: "${right.name}" of ${other.file} is not unique (${twice} repeated), so a row has no single match`);
    for (const c of take) {
      if (types.has(c.name.toLowerCase())) throw new Error(`lookup: ${t.file} already has a column "${c.name}"`);
      types.set(c.name.toLowerCase(), c);
    }
    extra = (r) => {
      const m = index.get(norm(r.values[left.name]));
      return Object.fromEntries(take.map((c) => [c.name, m ? m.values[c.name] ?? null : null]));
    };
    const lost = t.rows.filter((r) => r.values[left.name] !== null && !index.has(norm(r.values[left.name]))).length;
    if (lost) notes.push(`${lost} row(s) of ${t.file} have no match in ${other.file}`);
  }
  const column = (n: string) => {
    const c = types.get(n.toLowerCase());
    if (!c) throw new Error(`${t.file} has no column "${n}" (columns: ${[...types.values()].map((x) => x.name).join(", ")})`);
    return c;
  };
  const wide = (rs: readonly Row[]) => rs.map((r) => ({ r, v: { ...r.values, ...extra(r) } as Record<string, number | string | null> }));
  const rows = wide(t.rows);
  type Full = (typeof rows)[number];

  const tester = (ws: readonly Where[]) => {
    const tests = ws.map((w) => {
      const p = PERIOD.exec(w.column);
      const c = column(p && types.has(p[1]!.toLowerCase()) ? p[1]! : w.column);
      const get = (x: Full) => { const v = x.v[c.name]; return p && c.type === "date" && typeof v === "string" ? periodOf(v, p[2]!) : v ?? null; };
      if (w.op === "missing") return (x: Full) => x.v[c.name] === null;
      if (w.op === "present") return (x: Full) => x.v[c.name] !== null;
      if (w.value === null) throw new Error(`"${w.op}" on "${c.name}" needs a value`);
      const numeric = c.type === "money" ? moneyOf(w.value) : c.type === "number" ? numberOf(w.value) : null;
      if ((c.type === "money" || c.type === "number") && numeric === null && w.op !== "contains") throw new Error(`"${w.value}" is not a number to compare "${c.name}" with`);
      const want = w.value.trim().toLowerCase();
      // "2026-11" as an end means the whole of November.
      const cut = (v: string) => (c.type === "date" && !p ? v.slice(0, want.length) : v);
      return (x: Full) => {
        const v = get(x);
        if (v === null) return w.op === "not";
        if (numeric !== null) return w.op === "eq" ? v === numeric : w.op === "not" ? v !== numeric : w.op === "from" ? Number(v) >= numeric : w.op === "to" ? Number(v) <= numeric : String(v).includes(want);
        const s = String(v).toLowerCase();
        return w.op === "eq" ? cut(s) === want : w.op === "not" ? cut(s) !== want : w.op === "contains" ? s.includes(want) : w.op === "from" ? cut(s) >= want : cut(s) <= want;
      };
    });
    return (x: Full) => tests.every((f) => f(x));
  };
  let kept = rows.filter(tester(q.where));
  // A total is in no figure, unless it alone is what was asked for by name ("Total assets").
  if (!kept.length && t.leftOut.length) {
    const named = t.leftOut.filter((r) => q.where.some((w) => (w.op === "eq" || w.op === "contains") && w.column.toLowerCase() === r.column.toLowerCase()));
    kept = wide(named).filter(tester(q.where));
    if (kept.length) notes.push("this is a total as the file itself writes it");
  }

  const rowValue = (e: RowValue) => {
    const cols = e.names.map((n) => ({ name: n.name, c: column(n.column) }));
    for (const { c } of cols) if (c.type !== "money" && c.type !== "number") throw new Error(`"${c.name}" holds ${c.type}, which cannot be added up`);
    const probe = evaluate(e.expression, new Map(cols.map((x) => [x.name, 1])));
    if (probe.constants.some((k) => k !== 1 && k !== 100)) throw new Error("no constants in a row's expression, except 1 and 100");
    const simple = cols.length === 1 && e.expression.trim() === cols[0]!.name;
    return (x: Full): number | null => {
      const vars = new Map<string, number>();
      for (const { name, c } of cols) {
        const v = x.v[c.name];
        if (typeof v !== "number") return null;
        vars.set(name, v);
      }
      if (simple) return vars.get(cols[0]!.name)!;
      try { return evaluate(e.expression, vars).value; } catch { return null; }
    };
  };
  const needsValue = ["sum", "average", "min", "max"].includes(q.measure);
  if (needsValue && !q.value) throw new Error(`${q.measure} needs a value`);
  if (q.measure === "count_distinct" && !q.distinct) throw new Error("count_distinct needs distinct: the column to count");
  if (q.dividedBy && q.measure !== "sum") throw new Error("dividedBy goes with sum only");
  if (q.as === "percent" && !q.dividedBy && q.measure !== "share") throw new Error("a percent needs dividedBy, or the measure share");
  const value = q.value ? rowValue(q.value) : null, under = q.dividedBy ? rowValue(q.dividedBy) : null;
  const matches = tester(q.matching);
  const distinct = q.distinct ? column(q.distinct).name : null;

  const groupers = q.groupBy.map((g) => {
    const p = PERIOD.exec(g);
    if (p && types.has(p[1]!.toLowerCase())) {
      const c = column(p[1]!);
      if (c.type !== "date") throw new Error(`"${c.name}" is not a date column`);
      return (x: Full) => (typeof x.v[c.name] === "string" ? periodOf(x.v[c.name] as string, p[2]!) : "(not recorded)");
    }
    const c = column(g);
    return (x: Full) => String((c.type === "money" ? x.r.cells[c.name] : x.v[c.name]) ?? "(not recorded)");
  });
  const groups = new Map<string, Full[]>();
  for (const x of kept) {
    const k = (groupers.length ? groupers.map((g) => g(x)).join(" | ") : "all").slice(0, 120);
    const g = groups.get(k);
    if (g) g.push(x);
    else groups.set(k, [x]);
  }
  if (!groups.size) groups.set("all", []);

  let left = 0;
  const unit: Unit = q.measure === "share" || q.as === "percent" ? "bp" : needsValue && q.as === "money" ? "paise" : "count";
  const round = (n: number) => (unit === "count" ? Math.sign(n) * Math.round(Math.abs(n) * 100) / 100 : Math.sign(n) * Math.round(Math.abs(n)));
  const figures: Figure[] = [...groups].map(([key, xs]) => {
    const label = `${q.measure} in ${t.file}${key === "all" ? "" : `: ${key}`}`.slice(0, 200);
    const unknown = (why: string, on: Full[] = []): Figure => ({ key, label, value: null, unit, recordIds: ids(on.map((x) => x.r.id)), unknown: why });
    const known = (v: number, on: Full[]): Figure => ({ key, label, value: round(v), unit, recordIds: ids(on.map((x) => x.r.id)) });
    if (q.measure === "count") return known(xs.length, xs);
    if (q.measure === "share") return xs.length ? known((xs.filter(matches).length / xs.length) * 10_000, xs) : unknown("no matching rows");
    if (q.measure === "count_distinct") {
      const on = xs.filter((x) => x.v[distinct!] !== null);
      return known(new Set(on.map((x) => String(x.v[distinct!]).toLowerCase())).size, on);
    }
    // A row that lacks either part is left out of both sums, or the ratio would mix different rows.
    const on = xs.flatMap((x) => { const v = value!(x), u = under ? under(x) : 1; return v === null || u === null ? [] : [{ x, v, u }]; });
    left += xs.length - on.length;
    if (!on.length) return unknown(xs.length ? "the value is not recorded" : "no matching rows");
    const vs = on.map((o) => o.v), total = vs.reduce((a, b) => a + b, 0), at = on.map((o) => o.x);
    if (under) {
      const d = on.reduce((a, o) => a + o.u, 0);
      return d === 0 ? unknown("divided by zero", at) : known((total / d) * (unit === "bp" ? 10_000 : 1), at);
    }
    return known(q.measure === "sum" ? total : q.measure === "average" ? total / vs.length : q.measure === "min" ? vs.reduce((a, b) => Math.min(a, b)) : vs.reduce((a, b) => Math.max(a, b)), at);
  });
  const num = (f: Figure) => f.value ?? (q.order === "smallest" ? Infinity : -Infinity);
  figures.sort((a, b) => (q.order === "name" ? 0 : q.order === "largest" ? num(b) - num(a) : num(a) - num(b)) || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  if (left) notes.push(`${left} row(s) have no usable value and are left out, not counted as zero`);
  if (figures.length > q.limit) notes.push(`${figures.length - q.limit} more group(s) not shown`);
  const doubts = findingsFor(lib, q).filter((f) => f.problem);
  const level = doubts.some((f) => f.kind === "cut" || f.kind === "total_wrong") ? "low" : doubts.length ? "medium" : "high";
  return {
    tool: "ask_table", params: { query: JSON.stringify(q) }, figures: figures.slice(0, q.limit),
    confidence: { level, reason: doubts.length ? doubts.map((f) => f.text).join(" ").slice(0, 300) : `${kept.length} matching row(s)` }, assumptions: [], skipped: [], notes,
  };
}

/** What was found in the files a question reads, as far as it touches the columns it uses. */
export function findingsFor(lib: Library, q: Ask): Array<Finding & { file: string }> {
  const plain = (c: string) => c.toLowerCase().replace(PERIOD, "$1");
  const used = new Set([...(q.value?.names ?? []), ...(q.dividedBy?.names ?? []), ...q.where, ...q.matching].map((x) => plain(x.column)).concat(q.groupBy.map(plain), q.distinct ? [plain(q.distinct)] : [], q.lookup ? [plain(q.lookup.column), plain(q.lookup.matches), ...q.lookup.take.map(plain)] : []));
  const files = new Set([q.file, ...(q.lookup ? [q.lookup.file] : [])].map((f) => f.toLowerCase()));
  return lib.tables.filter((t) => files.has(t.file.toLowerCase())).flatMap((t) => t.findings.filter((f) => f.column === undefined || used.has(f.column.toLowerCase())).map((f) => ({ ...f, file: t.file })));
}
