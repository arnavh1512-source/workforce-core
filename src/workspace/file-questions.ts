import { DEPARTMENTS } from "./guide-words.ts";
import { kindQuestions } from "./business-kinds.ts";
import type { ColumnType, Period } from "../ingest/any-table.ts";

/**
 * Questions a company's own files can answer (ADR-0094), so that nobody has to
 * know what to ask. Code picks them from the names and types of a table's
 * columns: no AI, no cost. The words are ours alone. A file's or column's name
 * never gets into one, because someone else may have written it (ADR-0061).
 */
export type TableShape = { department: string; columns: ReadonlyArray<{ name: string; type: ColumnType }>; period: Period | null };
export type Asked = { department: string; question: string };

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthOf = (day: string) => Number(day.slice(0, 4)) * 12 + Number(day.slice(5, 7)) - 1;
const monthName = (m: number) => `${MONTHS[m % 12]} ${Math.floor(m / 12)}`;
/** The two newest whole months the file covers. A month counts as whole when the file goes on to its last three days. */
export function twoMonths(p: Period | null): [string, string] | null {
  if (!p) return null;
  const last = monthOf(p.to), days = new Date(Date.UTC(Math.floor(last / 12), (last % 12) + 1, 0)).getUTCDate();
  const newest = Number(p.to.slice(8, 10)) >= days - 2 ? last : last - 1;
  const oldest = Number(p.from.slice(8, 10)) <= 3 ? monthOf(p.from) : monthOf(p.from) + 1;
  return newest - 1 >= oldest ? [monthName(newest), monthName(newest - 1)] : null;
}

export function questionsFor(t: TableShape, most = 3): string[] {
  const has = (name: RegExp, type?: ColumnType) => t.columns.some((c) => name.test(c.name) && (!type || c.type === type));
  const money = t.columns.some((c) => c.type === "money");
  const product = has(/product|item|\bsku\b|dish|article|goods/i) && !has(/^item ?(?:no|count)/i);
  const customer = has(/customer|party|client|buyer|patient|student|parent/i, "text");
  const supplier = has(/supplier|vendor/i, "text");
  const place = has(/\bcity\b|\barea\b|region|^state$|branch|store|outlet/i, "text");
  const channel = has(/channel|campaign|platform|\badvert|\bad ?set\b|portal|^source$/i, "text");
  const spend = has(/spend|spent|cost|budget/i);
  const back = has(/revenue|sales|orders|leads|conversions|admissions/i);
  const owed = has(/balance|outstanding|pending|unpaid|udhaar|amount due|due amount/i) && !has(/^(?:debit|credit|withdrawal|deposit)/i);
  const due = has(/due|overdue/i, "date");
  const stock = has(/stock|on hand|in hand|closing|available/i, "number");
  const category = has(/category|^head$|expense|purpose|paid to|narration|description|particulars/i, "text");
  const outgoing = has(/expense|spent|paid to|purpose/i) || supplier || ["procurement"].includes(t.department);
  const bank = has(/debit|withdrawal/i) && has(/credit|deposit/i);
  const complaint = has(/complaint|issue|feedback|review|return reason|^reason$/i, "text");
  const selling = !outgoing && !bank && !owed;
  const months = twoMonths(t.period);

  const out: string[] = [];
  const add = (when: boolean, question: string) => void (when && out.push(question));
  add(customer && (owed || due), "Who owes us money and how much? Put the largest first.");
  add(customer && due, "Which payments are late, and by how many days?");
  add(customer && (owed || due), "Write a polite reminder to the customer who owes us the most.");
  add(stock && product, "Which items have the least stock left, and what should we order first?");
  add(stock && product && money, "How much money is lying in our stock, and in which items?");
  add(channel && spend && back, "Which adverts bring in more than they cost, and which should we stop?");
  add(channel && spend && !back, "Where does our advert money go?");
  add(bank, "Where does most of our money go?");
  add(bank && !!months, `Did more money come in than go out in ${months?.[0]}, and how was it in ${months?.[1]}?`);
  add(product && money && selling && !stock, "Which products bring in the most money, and which the least?");
  add(money && selling && !stock && !channel && !!months && (product || customer), `How did sales in ${months?.[0]} compare with ${months?.[1]}, and what changed?`);
  add(customer && money && selling, "Who are our ten best customers, and how much do they bring in?");
  add(place && money && selling, "Where do we sell the most, and where the least?");
  add(supplier && money, "Which suppliers do we pay the most?");
  add(outgoing && category && money && !bank, "What do we spend the most on?");
  add(outgoing && money && !bank && !!months, `Which costs went up in ${months?.[0]} compared with ${months?.[1]}?`);
  add(complaint, "What do people complain about most, and what should we fix first?");
  add(!!t.period && money && selling && (product || customer), "On which days of the week do we sell the most?");
  return [...new Set(out)].slice(0, most);
}

/** From several files, newest first: one from each before a second from any, so that a big file does not fill the list. */
export function pick(tables: readonly TableShape[], most: number): Asked[] {
  const lists = tables.map((t) => questionsFor(t).map((question) => ({ department: t.department, question })));
  const out: Asked[] = [];
  for (let i = 0; i < 3 && out.length < most; i++) for (const l of lists) {
    const q = l[i];
    if (q && out.length < most && !out.some((x) => x.question === q.question)) out.push(q);
  }
  return out;
}

/** Our own examples for a department: of the kind of business where there are some, otherwise the general ones. */
export const examplesFor = (kind: string | null | undefined, department: string): readonly string[] => kindQuestions(kind, department) ?? DEPARTMENTS[department]?.examples ?? [];

/** What a person could ask next about a result: one for its department, then two that fit its shape. */
const NEXT: Readonly<Record<string, string>> = {
  finance: "Where can we save the most, and how soon?",
  sales: "Which customers should we call this week, and what should we say?",
  invoices: "Write a polite reminder for the one that waits longest.",
  inventory: "What should we order this week, and how much?",
  procurement: "Which one should we buy from, and what should we ask them for?",
  marketing: "What should we stop, and what should we do more of?",
  customer_support: "Draft the reply to the most urgent one.",
  reports: "What changed most, and why?",
  hr: "Write the message to the person, for me to check.",
  operations: "Write the steps so that this does not happen again.",
};
const SHAPE: Readonly<Record<"report" | "list" | "text", readonly [string, string]>> = {
  report: ["What should we do first, and what will it bring?", "Show me the full list behind this."],
  list: ["Which three need attention first, and why?", "What should we do about them?"],
  text: ["Make it shorter.", "Make it warmer, and keep it polite."],
};
export const nextQuestions = (r: { department: string; kind: "report" | "list" | "text" }): string[] => [...(r.kind !== "text" && NEXT[r.department] ? [NEXT[r.department]!] : []), ...SHAPE[r.kind]].slice(0, 3);

/** A regular report worth having without asking, offered once a result was found good. */
export const WEEKLY: Readonly<Record<string, string>> = {
  finance: "Make a short report of last week's money in and out, compare it with the week before, and say what needs attention.",
  sales: "Make a short report of last week's sales, compare it with the week before, and say what changed and what to do.",
  invoices: "List who owes us money, the oldest first, and say whom to call this week.",
  inventory: "List what is running low and what to order this week.",
  marketing: "Make a short report of what each advert brought in last week and what to change.",
  customer_support: "Make a short report of last week's complaints: what came up most and what to fix first.",
  reports: "Make a one-page report of last week, compared with the week before.",
};
