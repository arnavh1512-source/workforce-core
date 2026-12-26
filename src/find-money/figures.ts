import { rowKey, type Row } from "../ingest/any-table.ts";
import { known, sameName, type Book, type Known, type Role } from "./sources.ts";

/**
 * "Find my money" (decisions 60 and 66, ADR-0095): the same figures every week, from
 * the lists a company already has. Code finds, adds up and joins; no AI. Each case
 * says what was counted, in which file and row. Money that is owed, money that lies
 * still and money that was paid too much are three things and are never added together.
 */
export type CaseKind = "overdue" | "idle" | "twice" | "dearer" | "below_cost";
export type Fact = { text: string; file: string; rows: number[] };
export type Found = { kind: CaseKind; /** The same case next week. */ key: string; title: string; /** Paise. */ amount: number; facts: Fact[]; /** What the other departments' lists say about it. */ reasons: Fact[]; next: string; departments: string[] };
export type Source = { id: string; name: string; department: string; day: string; role: Role | null; used: boolean; rows: number; problems: number };
export type Figures = { owed: number; overdue: number; idle: number; paidMore: number };
export type Result = { figures: { [K in keyof Figures]: number | null }; cases: Found[]; sources: Source[]; /** For each kind of case, the day its list is of; absent: no list, so nothing can be said. */ asOf: Partial<Record<CaseKind, string>> };

/** Every rule that decides what counts, in one place; the page says them. */
export const RULES = { idleDays: 180, creditDays: 45, recentDays: 90, rise: 0.03, least: 100_000, reasonDays: 180, casesOfAKind: 200 } as const;

const DAY = 86_400_000;
const daysFrom = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 2026-12-27 as people write it: 27 Dec 2026. */
export const dayWords = (iso: string): string => `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;
const rupees = (p: number) => `₹${(p / 100).toLocaleString("en-IN", { maximumFractionDigits: 0 })}`;
const cut = (s: string, n = 120) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
type Of<R extends Role> = { book: Book; k: Extract<Known, { role: R }> };

export function findMoney(books: readonly Book[]): Result {
  const newest = [...books].sort((a, b) => b.day.localeCompare(a.day));
  const all = newest.map((book) => ({ book, k: known(book) }));
  const of = <R extends Role>(role: R): Array<Of<R>> => all.filter((x): x is Of<R> => x.k?.role === role);
  // A list of what is open or in stock is a picture of its day: only the newest counts. Registers go on from file to file.
  const outstanding = of("outstanding")[0], stock = of("stock")[0];
  const purchases = of("purchases"), sales = of("sales");
  const used = new Set([outstanding, stock, ...purchases, ...sales, ...of("complaints"), ...of("credit_notes"), ...of("dispatch")].flatMap((x) => (x ? [x.book.id] : [])));
  const cases: Found[] = [];

  let owed: number | null = null, overdue: number | null = null;
  if (outstanding) {
    ({ owed, overdue } = overdueCases(outstanding, { complaints: of("complaints"), credits: of("credit_notes"), dispatch: of("dispatch") }, cases));
  }
  let idle: number | null = null;
  if (stock) idle = idleCases(stock, cases);
  const before = cases.length;
  purchaseCases(purchases, cases);
  belowCost(sales, cases);
  const paidMore = purchases.length || sales.length ? cases.slice(before).reduce((n, c) => n + c.amount, 0) : null;

  const kept = (["overdue", "idle", "twice", "dearer", "below_cost"] as const).flatMap((kind) => cases.filter((c) => c.kind === kind).sort((a, b) => b.amount - a.amount || a.key.localeCompare(b.key)).slice(0, RULES.casesOfAKind));
  const latest = (list: Array<{ book: Book }>) => list[0]?.book.day;
  const asOf: Result["asOf"] = {};
  if (outstanding) asOf.overdue = outstanding.book.day;
  if (stock) asOf.idle = stock.book.day;
  if (purchases.some((p) => p.k.has.bill)) asOf.twice = latest(purchases)!;
  if (purchases.some((p) => p.k.has.rate)) asOf.dearer = latest(purchases)!;
  if (sales.length) asOf.below_cost = latest(sales)!;
  return {
    figures: { owed, overdue, idle, paidMore }, cases: kept, asOf,
    sources: all.map(({ book, k }) => ({ id: book.id, name: book.name, department: book.department, day: book.day, role: k?.role ?? null, used: used.has(book.id), rows: book.rows.length, problems: book.findings.filter((f) => f.problem).length })),
  };
}

// ---------------------------------------------------------------- owed and late
function overdueCases(o: Of<"outstanding">, why: { complaints: Array<Of<"complaints">>; credits: Array<Of<"credit_notes">>; dispatch: Array<Of<"dispatch">> }, cases: Found[]): { owed: number; overdue: number } {
  const { book, k } = o, today = book.day;
  const parties = new Map<string, { name: string; late: Array<{ r: Row; amount: number; days: number }>; ahead: number; aheadRows: number[]; owed: number }>();
  for (const r of book.rows) {
    const name = k.party(r), amount = k.amount(r);
    if (!name || amount === null || amount === 0) continue;
    const key = sameName(name);
    if (!key) continue;
    const p = parties.get(key) ?? { name, late: [], ahead: 0, aheadRows: [], owed: 0 };
    parties.set(key, p);
    p.owed += amount;
    if (amount < 0) {
      p.ahead -= amount;
      p.aheadRows.push(r.row);
      continue;
    }
    const due = k.due(r), billed = k.billDay(r);
    const days = due ? daysFrom(due, today) : k.late(r) ?? (!k.hasDue && billed ? daysFrom(billed, today) - RULES.creditDays : null);
    if (days !== null && days > 0) p.late.push({ r, amount, days });
  }
  let owed = 0, overdue = 0;
  for (const [key, p] of parties) {
    owed += Math.max(0, p.owed);
    // Money already received and not set against a bill is not still owed.
    const amount = p.late.reduce((n, x) => n + x.amount, 0) - p.ahead;
    if (amount <= 0) continue;
    overdue += amount;
    const oldest = p.late.reduce((a, b) => (b.days > a.days ? b : a));
    const bill = k.bill(oldest.r);
    const facts: Fact[] = [{ text: `${plural(p.late.length, "bill")} past ${k.hasDue ? "the due date" : `${RULES.creditDays} days from the bill (this list has no due dates)`}, together ${rupees(amount + p.ahead)}. The oldest${bill ? `, ${cut(bill, 40)},` : ""} by ${plural(oldest.days, "day")}.`, file: book.name, rows: p.late.map((x) => x.r.row) }];
    if (p.ahead) facts.push({ text: `${rupees(p.ahead)} was received and is not set against any bill. It is taken off here.`, file: book.name, rows: p.aheadRows });
    const reasons: Fact[] = [];
    const recent = (d: string | null, day: string) => d === null || daysFrom(d, day) <= RULES.reasonDays;
    for (const c of why.complaints) for (const r of c.book.rows) {
      if (sameName(c.k.party(r)) === key && c.k.open(r) && recent(c.k.day(r), today)) reasons.push({ text: `Open complaint${c.k.day(r) ? ` since ${dayWords(c.k.day(r)!)}` : ""}: "${cut(c.k.words(r))}".`, file: c.book.name, rows: [r.row] });
    }
    for (const c of why.dispatch) for (const r of c.book.rows) {
      const promised = c.k.promised(r);
      // Held back because they have not paid: that is what comes of the late money, not its reason.
      if (/credit|payment|outstanding|overdue|dues/i.test(c.k.words(r))) continue;
      if (sameName(c.k.party(r)) === key && !c.k.sent(r) && promised && promised < c.book.day && recent(promised, today)) reasons.push({ text: `Order ${cut(c.k.order(r), 40)} was promised for ${dayWords(promised)} and is not sent${c.k.words(r) ? `: ${cut(c.k.words(r))}` : ""}.`, file: c.book.name, rows: [r.row] });
    }
    for (const c of why.credits) for (const r of c.book.rows) {
      const n = c.k.amount(r);
      if (n && sameName(c.k.party(r)) === key && recent(c.k.day(r), today)) reasons.push({ text: `Credit note of ${rupees(n)}${c.k.day(r) ? ` on ${dayWords(c.k.day(r)!)}` : ""}${c.k.words(r) ? `, ${cut(c.k.words(r))}` : ""}. Check that it is set against a bill.`, file: c.book.name, rows: [r.row] });
    }
    const hurt = reasons.some((x) => x.text.startsWith("Open complaint")), unsent = reasons.some((x) => x.text.startsWith("Order "));
    cases.push({
      kind: "overdue", key, title: p.name, amount, facts, reasons: reasons.slice(0, 6),
      next: hurt ? "Settle the complaint first, then ask for the payment." : unsent ? "Send the order or agree a new day, then ask for the payment." : reasons.length ? "Set the credit note against the bill, then ask for the rest." : "Your lists give no reason. Call, and write down what they say and the day they promise.",
      departments: hurt ? ["customer_support", "invoices"] : unsent ? ["operations", "invoices"] : ["invoices", "sales"],
    });
  }
  return { owed, overdue };
}

// ---------------------------------------------------------------- lying still
function idleCases({ book, k }: Of<"stock">, cases: Found[]): number {
  const items = new Map<string, { name: string; value: number; idle: number; rows: number[] }>();
  for (const r of book.rows) {
    const name = k.item(r), value = k.value(r), idle = k.idle(r);
    if (!name || value === null || value <= 0 || idle === null || idle <= RULES.idleDays) continue;
    const key = name.toLowerCase().replace(/\s+/g, " ").trim(), had = items.get(key);
    if (had) (had.value += value, had.idle = Math.min(had.idle, idle), had.rows.push(r.row));
    else items.set(key, { name, value, idle, rows: [r.row] });
  }
  let total = 0;
  for (const [key, x] of items) {
    total += x.value;
    cases.push({
      kind: "idle", key, title: x.name, amount: x.value, reasons: [],
      facts: [{ text: `Nothing of it has moved for ${plural(x.idle, "day")}. The amount is its value in your stock list, not a loss.`, file: book.name, rows: x.rows }],
      next: "Decide: sell it at a lower price, give it back to the supplier, use it, or stop buying it.", departments: ["sales", "inventory"],
    });
  }
  return total;
}

// ---------------------------------------------------------------- paid too much
/** Registers that overlap: a row that is in two files is one row; a row twice in one file stays twice. */
function rowsOf<T extends { book: Book }>(list: readonly T[]): Array<{ x: T; r: Row }> {
  const seen = new Map<string, number>(), out: Array<{ x: T; r: Row }> = [];
  for (const x of list) {
    const here = new Map<string, number>();
    for (const r of x.book.rows) {
      const key = rowKey(r, x.book.columns), n = (here.get(key) ?? 0) + 1;
      here.set(key, n);
      if (n > (seen.get(key) ?? 0)) {
        seen.set(key, n);
        out.push({ x, r });
      }
    }
  }
  return out;
}

function purchaseCases(list: Array<Of<"purchases">>, cases: Found[]): void {
  const rows = rowsOf(list).map(({ x, r }) => ({ x, r, supplier: x.k.supplier(r), item: x.k.item(r), bill: x.k.bill(r), amount: x.k.amount(r), day: x.k.day(r), qty: x.k.qty(r), rate: x.k.rate(r) }))
    .filter((v): v is typeof v & { amount: number; day: string } => !!v.supplier && v.amount !== null && v.amount > 0 && v.day !== null);
  const again = new Set<Row>();
  const bills = new Map<string, typeof rows>();
  // One bill has a line for each item, so the same bill is only the same bill when the item and the amount are the same too.
  for (const v of rows) if (sameBill(v.bill)) {
    const key = [sameName(v.supplier), sameBill(v.bill), v.item.toLowerCase(), v.amount, v.qty ?? ""].join("|");
    bills.set(key, [...(bills.get(key) ?? []), v]);
  }
  for (const [key, same] of bills) if (same.length > 1) {
    const first = same[0]!, extra = same.slice(1);
    // The same number a year later is a new series, not the same bill.
    if (same.some((v) => Math.abs(daysFrom(first.day, v.day)) > 300)) continue;
    extra.forEach((v) => again.add(v.r));
    const amount = extra.reduce((n, v) => n + v.amount, 0);
    if (amount < RULES.least) continue;
    cases.push({
      kind: "twice", key, title: `${first.supplier}, bill ${cut(first.bill, 40)}`, amount, reasons: [],
      facts: [{ text: `The same bill number, ${first.item ? "item and amount" : "amount"} of ${rupees(first.amount)} stands ${same.length} times in the purchase register: ${same.map((v) => dayWords(v.day)).join(", ")}.`, file: first.x.book.name, rows: same.map((v) => v.r.row) }],
      next: "Look at the bank: was it paid twice? If yes, ask for it back. If not, take the second entry out.", departments: ["procurement", "finance"],
    });
  }
  // Dearer: the last 90 days of the register against what was paid before.
  const goods = new Map<string, typeof rows>();
  for (const v of rows) if (v.x.k.has.rate && v.item && v.qty && v.qty > 0 && v.rate && v.rate > 0 && !again.has(v.r)) {
    const key = `${sameName(v.supplier)}|${v.item.toLowerCase()}`;
    goods.set(key, [...(goods.get(key) ?? []), v]);
  }
  const end = rows.reduce((m, v) => (v.day > m ? v.day : m), "");
  for (const [key, bought] of goods) {
    const old = bought.filter((v) => daysFrom(v.day, end) > RULES.recentDays), late = bought.filter((v) => daysFrom(v.day, end) <= RULES.recentDays);
    if (old.length < 2 || !late.length) continue;
    const base = old.reduce((n, v) => n + v.rate! * v.qty!, 0) / old.reduce((n, v) => n + v.qty!, 0);
    const above = late.filter((v) => v.rate! > base * (1 + RULES.rise));
    const amount = Math.round(above.reduce((n, v) => n + (v.rate! - base) * v.qty!, 0));
    if (amount < RULES.least) continue;
    const now = above.reduce((a, b) => (b.day > a.day ? b : a));
    cases.push({
      kind: "dearer", key, title: `${now.item} from ${now.supplier}`, amount, reasons: [],
      facts: [{ text: `Bought at ${rupees(Math.round(base))} on average before; now ${rupees(now.rate!)} (${dayWords(now.day)}). At the earlier rate the last ${RULES.recentDays} days would have cost ${rupees(amount)} less.`, file: now.x.book.name, rows: above.map((v) => v.r.row) }],
      next: "Ask the supplier for the reason and get one more quote. A higher rate may be the metal or a better quality.", departments: ["procurement"],
    });
  }
}
/** "B-05101" and "b 5101" are one bill. A word such as "cash" is none, and nor is a long number that was masked: two of those can look alike. */
const sameBill = (s: string) => { if (/XXXX/.test(s)) return ""; const t = s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim().replace(/\b0+(?=\d)/g, ""); return /\d/.test(t) ? t : ""; };

function belowCost(list: Array<Of<"sales">>, cases: Found[]): void {
  const rows = rowsOf(list).map(({ x, r }) => ({ x, r, item: x.k.item(r), party: x.k.party(r), value: x.k.value(r), cost: x.k.cost(r), day: x.k.day(r) }));
  const end = rows.reduce((m, v) => (v.day && v.day > m ? v.day : m), "");
  const groups = new Map<string, typeof rows>();
  for (const v of rows) {
    if (v.value === null || v.cost === null || v.value <= 0 || v.cost <= v.value || (v.day && end && daysFrom(v.day, end) > RULES.recentDays)) continue;
    const name = v.item || v.party;
    if (name) groups.set(name.toLowerCase(), [...(groups.get(name.toLowerCase()) ?? []), v]);
  }
  for (const [key, sold] of groups) {
    const amount = sold.reduce((n, v) => n + v.cost! - v.value!, 0);
    if (amount < RULES.least) continue;
    const to = new Set(sold.map((v) => sameName(v.party)).filter(Boolean)).size;
    cases.push({
      kind: "below_cost", key, title: sold[0]!.item || sold[0]!.party, amount, reasons: [],
      facts: [{ text: `Sold ${plural(sold.length, "time")}${to ? ` to ${plural(to, "customer")}` : ""} in ${RULES.recentDays} days for less than its cost in your register.`, file: sold[0]!.x.book.name, rows: sold.map((v) => v.r.row) }],
      next: "Check the cost in the list first. If it is right, stop this price or raise it.", departments: ["sales", "finance"],
    });
  }
}
