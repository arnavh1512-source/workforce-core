import { createHash } from "node:crypto";
import { z } from "zod";
import type { RunState } from "../team/run-state.ts";
import { Line } from "./line.ts";
import { askTable, OPS, type Ask, type Library, type Upload, type Where } from "./tables.ts";

/**
 * What every answer about a company shares (ADR-0064), made once from all its
 * files and kept until they change:
 *  - rules: the one agreed way to count each number. Code holds every answer to it;
 *  - alerts: what cannot wait. Code puts them on every answer, whatever was asked;
 *  - cash: what the one bank account has to pay, so advice is weighed against all of it.
 */
export const DEPARTMENTS = ["finance", "sales", "marketing", "invoices", "inventory", "reports", "customer_support", "hr", "procurement", "operations", "it", "legal", "front_desk"] as const;
export type Department = (typeof DEPARTMENTS)[number];
/** The owner sees every alert. A department sees its own: what is urgent in the bank is not everyone's to read. */
export type Audience = "owner" | readonly Department[];

const Name = z.string().min(1).max(100);
export const WhereSchema = z.array(z.strictObject({ column: Name, op: z.enum(OPS), value: z.string().max(200).nullable() })).max(8);
export const RowValueSchema = z.strictObject({ expression: z.string().min(1).max(200), names: z.array(z.strictObject({ name: z.string().max(31), column: Name })).min(1).max(8) }).nullable();
const RuleSchema = z.strictObject({
  name: z.string().min(3).max(60),
  /** For the owner, in one plain sentence: "Returned orders as a share of all orders that were not cancelled." */
  means: z.string().min(10).max(300),
  file: Name, measure: z.enum(["count", "count_distinct", "sum", "average", "share"]), value: RowValueSchema, dividedBy: RowValueSchema, as: z.enum(["money", "number", "percent"]),
  matching: WhereSchema, distinct: Name.nullable(),
  /** What must be left in or out each time. */
  where: WhereSchema,
});
export type Rule = z.infer<typeof RuleSchema>;
const Alert = z.strictObject({
  title: z.string().min(5).max(140), department: z.enum(DEPARTMENTS),
  /** The last day on which acting still helps; null when the harm is already happening. */
  deadline: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  why: Line, act: Line,
});
export const BriefingDraft = z.strictObject({ rules: z.array(RuleSchema).max(12), alerts: z.array(Alert).max(8), cash: z.array(Line).max(10) });
export type BriefingDraft = z.infer<typeof BriefingDraft>;
export const BriefingInput = z.strictObject({
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), company: z.string().max(200),
  /** Already agreed: these stay as they are. */
  agreed: z.array(RuleSchema).max(30),
  problems: z.array(z.string().max(500)).max(30), previous: z.string().max(40_000).nullable(),
});

/** Kept with the company's files. All words are final here: figures are already in. */
export type Briefing = {
  files: string; made: string; rules: Rule[];
  alerts: Array<{ title: string; department: Department; deadline: string | null; why: string; act: string }>;
  cash: string[];
};
export const MAX_AGE_DAYS = 7;
export const fingerprint = (files: readonly Upload[]) => createHash("sha256").update(files.map((f) => `${f.name}:${createHash("sha256").update(f.data).digest("hex")}`).sort().join("\n")).digest("hex").slice(0, 32);
const days = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
/** New files, or a week gone by: things fall due without any file changing. */
export const isStale = (b: Briefing, files: readonly Upload[], today: string) => b.files !== fingerprint(files) || days(b.made, today) >= MAX_AGE_DAYS || days(b.made, today) < 0;

// ---------------------------------------------------------------- one way to count
const same = (a: string | null, b: string | null) => (a ?? "").trim().toLowerCase() === (b ?? "").trim().toLowerCase();
const column = (c: string) => c.replace(/:(?:day|month|quarter|year|weekday)$/i, "").trim().toLowerCase();
const sameWhere = (a: Where, b: Where) => same(a.column, b.column) && a.op === b.op && same(a.value, b.value);
/** A row's arithmetic with the columns written in, so that a, x and net are the same thing. */
const spelled = (v: Ask["value"]) => (v ? v.names.reduce((e, n) => e.replace(new RegExp(`\\b${n.name}\\b`, "g"), `[${n.column.toLowerCase()}]`), v.expression).replace(/\s+/g, "") : "");
const sameSet = (a: readonly Where[], b: readonly Where[]) => a.length === b.length && a.every((x) => b.some((y) => sameWhere(x, y)));

/** Which agreed conditions a question leaves open. A question about another slice ("Status is Returned") or split by that column asks something else. */
function leftOut(rule: Rule, q: Pick<Ask, "where" | "groupBy">): Where[] {
  return rule.where.filter((w) => !q.where.some((x) => sameWhere(x, w)) && !q.where.some((x) => column(x.column) === column(w.column) && x.op === "eq") && !q.groupBy.some((g) => column(g) === column(w.column)));
}
const isAbout = (rule: Rule, q: Ask) => same(rule.file, q.file) && rule.measure === q.measure && spelled(rule.value) === spelled(q.value) && spelled(rule.dividedBy) === spelled(q.dividedBy) && same(rule.distinct, q.distinct) && sameSet(rule.matching, q.matching);

export type RuleUse = { used: Rule[]; problems: string[] };
/** Looks at one cited result, and at what it was calculated from. */
export function heldToRules(rules: readonly Rule[], s: RunState, resultId: string, seen = new Set<string>()): RuleUse {
  const out: RuleUse = { used: [], problems: [] };
  const r = s.results.get(resultId);
  if (!r || seen.has(resultId)) return out;
  seen.add(resultId);
  // What a prepared change says is not a count of anything.
  if (!r.calc && r.tool !== "ask_table") return out;
  const say = (rule: Rule) => `the agreed way to count "${rule.name}" is: ${rule.means} A figure here was counted another way. Use agreed_figure with that name`;
  if (r.calc) {
    const asks = r.calc.inputs.flatMap((i) => { const x = s.results.get(i.resultId); return x && x.tool === "ask_table" ? [JSON.parse(String(x.params.query)) as Ask] : []; });
    // A rate worked out by hand: the rows that match, over all the rows.
    for (const rule of rules) if (rule.measure === "share" && r.calc.expression.includes("/")) {
      const counts = asks.filter((a) => a.measure === "count" && same(a.file, rule.file));
      const part = counts.some((a) => rule.matching.every((m) => a.where.some((w) => sameWhere(w, m))));
      const whole = counts.filter((a) => !rule.matching.every((m) => a.where.some((w) => sameWhere(w, m))));
      if (part && whole.some((a) => leftOut(rule, a).length)) out.problems.push(say(rule));
      else if (part && whole.length) out.used.push(rule);
    }
    for (const i of r.calc.inputs) {
      const under = heldToRules(rules, s, i.resultId, seen);
      out.used.push(...under.used);
      out.problems.push(...under.problems);
    }
    return out;
  }
  const q = JSON.parse(String(r.params.query)) as Ask;
  for (const rule of rules) if (isAbout(rule, q)) {
    if (leftOut(rule, q).length) out.problems.push(say(rule));
    else if (rule.where.every((w) => q.where.some((x) => sameWhere(x, w)))) out.used.push(rule);
  }
  return out;
}

/** The agreed count, for a slice: which month, which product. */
export function askOf(rule: Rule, slice: Pick<Ask, "where" | "groupBy" | "order" | "limit">): Ask {
  const { name: _n, means: _m, where, ...rest } = rule;
  return { ...rest, lookup: null, where: [...where, ...slice.where], groupBy: slice.groupBy, order: slice.order, limit: slice.limit };
}

/** A rule must work on the files, say something, and not fight another. */
export function ruleProblems(rules: readonly Rule[], lib: Library): string[] {
  const out: string[] = [];
  rules.forEach((r, i) => {
    try {
      const f = askTable(lib, askOf(r, { where: [], groupBy: [], order: "largest", limit: 1 })).figures[0];
      if (!f || f.value === null) out.push(`rule "${r.name}" finds nothing in ${r.file}`);
    } catch (e) {
      out.push(`rule "${r.name}": ${(e as Error).message}`);
    }
    for (const o of rules.slice(0, i)) {
      if (same(o.name, r.name)) out.push(`two rules are called "${r.name}"`);
      else if (isAbout(o, askOf(r, { where: [], groupBy: [], order: "largest", limit: 1 })) && !sameSet(o.where, r.where)) out.push(`"${o.name}" and "${r.name}" count the same thing in two ways: keep one`);
    }
  });
  return out;
}
/** What was agreed stays, word for word; only new names are added, and none that counts the same thing differently. */
export function keepAgreed(agreed: readonly Rule[], fresh: readonly Rule[]): Rule[] {
  const clash = (r: Rule) => agreed.some((a) => same(a.name, r.name) || isAbout(a, askOf(r, { where: [], groupBy: [], order: "largest", limit: 1 })));
  return [...agreed, ...fresh.filter((r) => !clash(r))];
}

// ---------------------------------------------------------------- on every answer
export function alertsFor(b: Briefing, who: Audience, today: string): string[] {
  const mine = b.alerts.filter((a) => who === "owner" || who.includes(a.department));
  const at = (a: Briefing["alerts"][number]) => (a.deadline === null ? -1 : Math.max(0, days(today, a.deadline)));
  return mine.toSorted((x, y) => at(x) - at(y) || (x.title < y.title ? -1 : 1)).map((a) => {
    const left = a.deadline === null ? null : days(today, a.deadline);
    const when = left === null ? "Happening now" : left < 0 ? `The date has passed: ${a.deadline}` : left === 0 ? "Last day is today" : `${left} day${left === 1 ? "" : "s"} left, until ${a.deadline}`;
    return `**${a.title}** (${when}). ${a.why} ${a.act}`;
  });
}
