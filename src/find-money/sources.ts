import { dayIn, moneyOf, numberOf, type AnyTable, type Row } from "../ingest/any-table.ts";

/**
 * Which list is which (ADR-0095). A company's lists come out of Tally, Excel or
 * a book somebody keeps, so they are known by what their columns are, not by an
 * agreed form. One that is not known is said to be not used, never guessed.
 */
export type Role = "outstanding" | "stock" | "purchases" | "sales" | "complaints" | "credit_notes" | "dispatch";
export type Book = AnyTable & { id: string; name: string; department: string; /** The day it was added, in India: its figures are of that day. */ day: string };
type Get<T> = (r: Row) => T;
export type Known =
  | { role: "outstanding"; party: Get<string>; amount: Get<number | null>; due: Get<string | null>; late: Get<number | null>; bill: Get<string>; billDay: Get<string | null>; hasDue: boolean }
  | { role: "stock"; item: Get<string>; value: Get<number | null>; idle: Get<number | null> }
  | { role: "purchases"; supplier: Get<string>; amount: Get<number | null>; day: Get<string | null>; bill: Get<string>; item: Get<string>; qty: Get<number | null>; rate: Get<number | null>; has: { bill: boolean; rate: boolean } }
  | { role: "sales"; party: Get<string>; item: Get<string>; value: Get<number | null>; cost: Get<number | null>; day: Get<string | null> }
  | { role: "complaints"; party: Get<string>; words: Get<string>; day: Get<string | null>; open: Get<boolean> }
  | { role: "credit_notes"; party: Get<string>; amount: Get<number | null>; words: Get<string>; day: Get<string | null> }
  | { role: "dispatch"; party: Get<string>; order: Get<string>; promised: Get<string | null>; sent: Get<string | null>; words: Get<string>; value: Get<number | null> };

/** Paise. Tally writes "1,000.00 Dr" and "1,000.00 Cr": what a customer has paid ahead (Cr) counts against what they owe. */
export function paise(cell: string | null | undefined): number | null {
  const m = /^(.*?)\s*\(?(dr|cr)\.?\)?$/i.exec(cell ?? ""), v = moneyOf(m ? m[1]! : (cell ?? ""), true);
  return v === null ? null : m && /cr/i.test(m[2]!) ? -v : v;
}
const count = (cell: string | null | undefined): number | null => {
  const m = /^\s*(-?[\d,]+(?:\.\d+)?)/.exec(cell ?? ""); // "540 Nos"
  return m ? numberOf(m[1]!) : null;
};
/** The same firm written two ways: "M/s. Konark Engineering Pvt. Ltd." and "KONARK ENGINEERING". */
export const sameName = (s: string): string => s.toLowerCase().replace(/\([^)]*\)/g, " ").replace(/&/g, " and ").replace(/[^\p{L}\p{M}\p{N}]+/gu, " ").trim()
  .replace(/^(?:m s|messrs) /, "").replace(/(?: (?:pvt|private|ltd|limited|llp|co|company))+$/, "").trim();

const PARTY = /party|customer|dealer|buyer|client|debtor|distributor/i, SUPPLIER = /supplier|vendor|creditor|seller/i;
const ITEM = /item|product(?! ?(?:line|group|category))|material(?! ?cost)|description|goods|\bsku\b/i;
const THEIRS = /payab|creditor|supplier outstanding|vendor outstanding/i;

export function known(t: Book): Known | null {
  const names = t.columns.map((c) => c.name);
  const find = (...res: RegExp[]) => { for (const re of res) { const n = names.find((x) => re.test(x)); if (n) return n; } return undefined; };
  /** Most of the filled cells of a column can be read so. */
  const reads = (n: string | undefined, f: (c: string) => unknown) => {
    if (!n) return false;
    const cells = t.rows.flatMap((r) => (r.cells[n] == null ? [] : [r.cells[n]!]));
    return cells.length > 0 && cells.filter((c) => f(c) !== null).length >= cells.length * 0.8;
  };
  const text = (n?: string): Get<string> => (r) => (n && r.cells[n]) || "";
  const money = (n?: string): Get<number | null> => (r) => (n ? paise(r.cells[n]) : null);
  const date = (n?: string): Get<string | null> => (r) => (n && r.cells[n] ? dayIn(r.cells[n]!) : null);
  const num = (n?: string): Get<number | null> => (r) => (n ? count(r.cells[n]) : null);
  const paid = (...res: RegExp[]) => { for (const re of res) { const n = names.find((x) => re.test(x) && reads(x, paise)); if (n) return n; } return undefined; };
  const days = (...res: RegExp[]) => { for (const re of res) { const n = names.find((x) => re.test(x) && reads(x, dayIn)); if (n) return n; } return undefined; };
  const file = t.name.toLowerCase();
  // Tally calls a customer, a supplier and an item all "Particulars": the rest of the list says which it is.
  const loose = find(/^particulars$/i, /ledger|account name|^name$/i);
  const supplier = find(SUPPLIER) ?? (/purchase/.test(file) ? find(PARTY) ?? loose : undefined);
  const party = supplier ? undefined : find(PARTY) ?? undefined;
  const item = find(ITEM);

  const words = find(/complaint|issue(?!d)|problem|grievance/i);
  const status = find(/status|state$|closed/i);
  if (party && words && !paid(/pending|outstanding|balance/i)) {
    return { role: "complaints", party: text(party), words: text(words), day: date(days(/date|day|on$/i)), open: (r) => !/clos|solv|done|settl|complete/i.test(text(status)(r)) };
  }
  const promised = days(/promis|commit|due|expected|deliver by/i), sentName = find(/dispatch|deliver|sent|shipped/i), sent = sentName !== promised ? sentName : undefined;
  if (party && promised && sent && t.rows.every((r) => r.cells[sent] == null || dayIn(r.cells[sent]!) !== null)) {
    return { role: "dispatch", party: text(party), order: text(find(/order|\bso\b|challan|number|no\.?$/i)), promised: date(promised), sent: date(sent), words: text(find(/reason|remark|why/i)), value: money(paid(/value|amount/i)) };
  }
  const amount = paid(/pending/i, /outstanding/i, /balance/i, /^(?:bill |invoice |net |gross )?(?:amount|value|total)/i, /gross total|amount|value/i);
  if ((/credit ?-?notes?/.test(file) || find(/credit note/i)) && (party ?? loose) && amount) {
    return { role: "credit_notes", party: text(party ?? loose), amount: (r) => { const v = money(amount)(r); return v === null ? null : Math.abs(v); }, words: text(find(/reason|remark|narration|why/i)), day: date(days(/date/i)) };
  }
  const cost = paid(/cost|cogs/i);
  const sold = paid(/^(?:sales? |net |taxable )?(?:value|amount)/i, /sales|revenue|value|amount/i);
  if (!supplier && cost && sold && cost !== sold && (party || item) && !/stock/.test(file)) {
    return { role: "sales", party: text(party), item: text(item), value: money(sold), cost: money(cost), day: date(days(/date/i)) };
  }
  if (supplier && !THEIRS.test(file) && amount && !/pending|outstanding|balance/i.test(amount)) {
    const day = days(/^(?:bill |invoice |voucher )?date/i, /^(?!.*due).*date/i);
    const bill = find(/bill ?(?:no|num|ref)|invoice ?(?:no|num|ref)|^bill$|^invoice$|voucher ?(?:no|num)|ref(?:erence)?\.? ?(?:no|num)/i), qty = find(/qty|quantity/i), rate = paid(/rate|unit price|price/i);
    if (day && (bill || rate)) return { role: "purchases", supplier: text(supplier), amount: money(amount), day: date(day), bill: text(bill), item: text(item), qty: num(qty), rate: money(rate), has: { bill: !!bill, rate: !!(rate && qty && item) } };
  }
  const owes = party ?? (/outstanding|receivable|debtor|ageing|aging/.test(file) ? loose : undefined);
  const due = days(/due/i), overdue = names.find((n) => /overdue|days late|late by|delay/i.test(n) && reads(n, count));
  const billDay = days(/^(?:bill |invoice )?date/i), bill = find(/bill|invoice|ref/i);
  if (owes && amount && !supplier && !THEIRS.test(file) && !find(/qty|quantity/i) && (due || overdue || (billDay && /pending|outstanding|balance/i.test(`${amount} ${file}`)))) {
    return { role: "outstanding", party: text(owes), amount: money(amount), due: date(due), late: num(overdue), bill: text(bill !== billDay ? bill : undefined), billDay: date(billDay), hasDue: !!(due || overdue) };
  }
  const last = days(/last|moved|issued|sold/i), age = names.find((n) => /\bage\b|idle|days/i.test(n) && reads(n, count));
  const stocked = item ?? (/stock|inventory|ageing|aging/.test(file) ? loose : undefined);
  const worth = paid(/value|amount/i);
  if (stocked && worth && (last || age) && !party && !supplier) {
    return { role: "stock", item: text(stocked), value: money(worth), idle: (r) => (age ? num(age)(r) : (() => { const d = date(last)(r); return d ? Math.round((Date.parse(t.day) - Date.parse(d)) / 86_400_000) : null; })()) };
  }
  return null;
}
