import { z } from "zod";
import type { RunState } from "../team/run-state.ts";
import { display, type Report } from "../team/types.ts";
import { noInventedBenchmark, numbersRecompute, type CheckContext } from "../verification/checks.ts";
import type { Ask, Library } from "./tables.ts";

/**
 * What the advisor hands over (ADR-0063). It never writes a figure: a sentence
 * says {name} and code puts in the figure that name cites, so a figure cannot be
 * mistyped, rounded or attached to the wrong source without being seen.
 */
const Cite = z.strictObject({ name: z.string().regex(/^[a-z][a-z0-9_]{0,30}$/), resultId: z.string().min(1).max(40), key: z.string().min(1).max(120) });
export const Line = z.strictObject({
  text: z.string().min(2).max(900),
  cites: z.array(Cite).max(12),
  /** Advice for the owner to decide on: it may name a time span or a percentage to try. */
  suggestion: z.boolean(),
});
const Cell = z.strictObject({ text: z.string().max(120).nullable(), resultId: z.string().max(40).nullable(), key: z.string().max(120).nullable() });
export const Answer = z.strictObject({
  kind: z.enum(["delivered", "question", "cannot"]),
  title: z.string().min(2).max(150),
  sections: z.array(z.strictObject({
    heading: z.string().min(1).max(120),
    lines: z.array(Line).max(15),
    table: z.strictObject({ columns: z.array(z.string().max(60)).min(1).max(8), rows: z.array(z.array(Cell).min(1).max(8)).max(40) }).nullable(),
  })).max(10),
  question: z.string().max(600).nullable(),
  /** What the files do not hold, that the answer needed. */
  missing: z.array(z.string().max(300)).max(10),
});
export type Answer = z.infer<typeof Answer>;
export const AdvisorInput = z.strictObject({
  request: z.string().min(1).max(4000),
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  company: z.string().max(200),
  /** Know-how the agent may open, by department. */
  expertise: z.array(z.strictObject({ id: z.string().max(80), title: z.string().max(200) })).max(80),
  /** Second round: what was refused, and the answer it was in. */
  problems: z.array(z.string().max(500)).max(30),
  previous: z.string().max(40_000).nullable(),
});

export const ReviewInput = z.strictObject({ request: z.string().max(4000), today: z.string().max(10), answer: z.string().max(60_000) });
export const Review = z.strictObject({ mistakes: z.array(z.strictObject({ quote: z.string().max(200), why: z.string().min(3).max(300) })).max(10) });

const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
/** Dates and years are not figures. */
const WHEN = [
  new RegExp(`\\b\\d{1,2}(?:st|nd|rd|th)?(?:(?: to |, | and | or |-)\\d{1,2}(?:st|nd|rd|th)?)* ${MONTH}(?:,? 20\\d{2})?\\b`, "gi"), new RegExp(`\\b${MONTH} \\d{1,2}(?:,? 20\\d{2})?\\b(?!,?\\d)`, "gi"),
  /\b20\d{2}-\d{2}-\d{2}\b/g, /\b20\d{2}-(?:Q[1-4]|\d{2})\b/g, /\bQ[1-4]\b/g, /(?<![\d.,₹])\b20[2-3]\d\b(?![\d,.]*\d)(?!%)/g,
];
/** Counting a few things in the text itself is language, not a claim; "doubled" or "ten lakh" is a claim. */
const SMALL_WORD = /: "(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)" is a number in words/i;
/** In a suggestion: how long, how often, or how much of something to try. Never an amount of money. */
const TO_TRY = /(?<![\d.,₹])\d{1,3}(?:(?: ?(?:-|to) ?)\d{1,3})?(?:%| ?(?:-| )(?:minutes?|hours?|days?|weeks?|months?|quarters?|times|people|calls?|customers?|steps?|products?|units?)\b)/gi;

/** Something happened twice: a count anyone can check. "Twice as much" is a claim about size. */
const HAPPENED_TWICE = /\btwice\b(?! (?:as|the|what|its|their|our|your|this|that|more|a\b))/gi;
const CODE = /\b[A-Z]{1,6}-\d{1,8}\b/g;

/** Saying that an outside average is not known, or whom to ask for one, claims nothing. A comparison with it does. */
const NOT_CLAIMED = /\b(?:can't|cannot|can not|won't|will not|don't|do not|no|not|without|never|ask|get|request|look for)\b/i;
const COMPARED = /\b(?:(?:above|below|over|under|beat|beats|behind|ahead of|better than|worse than|higher than|lower than|near|close to|in line with|match(?:es)?) (?:the |your |an? )?(?:\w+ )?(?:average|norm|benchmark|industry|market|sector|others?|similar|peers))\b/i;

/** What a figure is, in plain terms, from the question that made it: for the reviewer, never for the owner. */
function whatIs(s: RunState, resultId: string, key: string): string {
  const r = s.results.get(resultId);
  if (!r) return "unknown";
  if (r.calc) return `${r.calc.label}: ${r.calc.expression} with ${r.calc.inputs.map((i) => `${i.name} = ${display(s.results.figure(i.resultId, i.key) ?? { value: null, unit: "count" })}`).join(", ")}${r.calc.assumptions.map((x) => `, ${x.name} = ${x.value} (assumed: ${x.reason})`).join("")}`.slice(0, 400);
  const q = JSON.parse(String(r.params.query)) as Ask;
  const v = (x: Ask["value"]) => (x ? x.names.reduce((e, n) => e.replace(new RegExp(`\\b${n.name}\\b`, "g"), `[${n.column}]`), x.expression) : "");
  return `${q.measure} ${v(q.value)}${q.distinct ?? ""}${q.dividedBy ? ` / ${v(q.dividedBy)}` : ""} in ${q.file}${q.matching.length ? ` matching ${q.matching.map((w) => `${w.column} ${w.op} ${w.value ?? ""}`).join(" and ")}` : ""}${q.where.length ? ` where ${q.where.map((w) => `${w.column} ${w.op} ${w.value ?? ""}`).join(" and ")}` : ""}${key === "all" ? "" : `, for ${key}`}`.slice(0, 400);
}

export type Rendered = { text: string; problems: string[]; /** The same, each figure followed by what it is. */ audited: string };
export function renderAnswer(a: Answer, s: RunState, lib: Library, request: string): Rendered {
  return { ...render(a, s, lib, request, false), audited: render(a, s, lib, request, true).text };
}
function render(a: Answer, s: RunState, lib: Library, request: string, auditing: boolean): Omit<Rendered, "audited"> {
  const problems: string[] = [];
  const saw: Report["saw"] = [], plain: Report["checkNext"] = [];
  // A message or a note in a table is words too: what it says may be quoted. Short cells (a name, an amount) are not.
  const notes = lib.tables.flatMap((t) => t.columns.filter((c) => c.type === "text").flatMap((c) => t.rows.flatMap((r) => ((r.cells[c.name]?.length ?? 0) > 25 && /\d/.test(r.cells[c.name]!) ? [r.cells[c.name]!] : []))));
  const said = [request, ...lib.docs.map((d) => d.text), ...notes].join("\n");
  /** A table can be in millions; saying so beside its figure is its unit, not a figure in words. */
  const scale = ["million", "billion", "lakh", "crore", "thousand"].filter((w) => lib.tables.some((t) => t.columns.some((c) => c.name.toLowerCase().includes(w))));
  /** Accounts in another currency are written as that country writes them. */
  const foreign = !lib.tables.some((t) => t.columns.some((c) => c.type === "money"));
  // A number the person wrote, or a document holds, may be repeated.
  const given = new Set([...said.matchAll(/₹? ?\d[\d,]*(?:\.\d+)?%?/g)].map((m) => m[0].trim()));
  // An order, invoice or person number that stands in the files is a name, not a figure.
  const codes = new Set([request, ...lib.docs.map((d) => d.text), ...lib.tables.flatMap((t) => t.columns.filter((c) => c.type === "text").flatMap((c) => t.rows.map((r) => r.cells[c.name] ?? "")))].flatMap((x) => x.match(CODE) ?? []));
  const names = lib.tables.flatMap((t) => [t.file, ...t.columns.map((c) => c.name)]).concat(lib.docs.map((d) => d.file)).filter((n) => /\d/.test(n)).sort((x, y) => y.length - x.length);
  const bare = (text: string, suggestion: boolean) => {
    let t = text;
    for (const n of names) t = t.replaceAll(n, "the file");
    t = t.replace(/^\d{1,2}[.)] /, "").replace(CODE, (m) => (codes.has(m) ? "that one" : m)).replace(HAPPENED_TWICE, "again").replace(/\b(every|each|per) (?:hundred|thousand)\b/gi, "$1");
    for (const w of WHEN) t = t.replace(w, "then");
    for (const w of scale) t = t.replace(new RegExp(`\\b(it|USD|EUR|in) ${w}s?\\b`, "gi"), "$1");
    if (suggestion) t = t.replace(TO_TRY, "some");
    return t.replace(/₹? ?\d[\d,]*(?:\.\d+)?%?/g, (m) => (given.has(m.trim()) ? " that" : m));
  };
  const figure = (at: string, resultId: string, key: string): string => {
    const r = s.results.get(resultId);
    const f = r?.figures.find((x) => x.key === key) ?? r?.figures.find((x) => x.key.toLowerCase() === key.toLowerCase());
    if (!f) {
      problems.push(`${at}: there is no figure "${key}" in result ${resultId}${r ? ` (it has: ${r.figures.slice(0, 12).map((x) => x.key).join(", ")})` : ""}`);
      return "[no figure]";
    }
    const shown = foreign && f.unit === "count" && f.value !== null ? f.value.toLocaleString("en-US", { maximumFractionDigits: 2 }) : display(f);
    return auditing ? `${shown} ⟦${whatIs(s, resultId, f.key)}⟧` : shown;
  };
  const out: string[] = [a.title];
  plain.push({ text: bare(a.title, false), cites: [], findingId: null });
  a.sections.forEach((sec, i) => {
    out.push("", `## ${sec.heading}`);
    plain.push({ text: bare(`${sec.heading} .`, false), cites: [], findingId: null });
    sec.lines.forEach((l, j) => {
      const at = `section ${i + 1} line ${j + 1}`;
      const by = new Map(l.cites.map((c) => [c.name, c]));
      const used = new Set<string>();
      const fill = (text: string, put: (c: z.infer<typeof Cite>) => string) => text.replace(/\{([a-z][a-z0-9_]*)\}/g, (_m, n: string) => {
        const c = by.get(n);
        if (!c) {
          problems.push(`${at}: {${n}} names no figure in cites`);
          return "[no figure]";
        }
        used.add(n);
        return put(c);
      });
      const text = fill(l.text, (c) => figure(at, c.resultId, c.key));
      out.push(`- ${text}`);
      // The typed words alone are searched for numbers; what code put in is right by construction.
      const typed = l.text.replace(/\{[a-z][a-z0-9_]*\}/g, "it");
      plain.push({ text: bare(typed, l.suggestion), cites: [], findingId: null });
      const cites = l.cites.filter((c) => used.has(c.name)).flatMap((c) => (s.results.get(c.resultId)?.figures.some((f) => f.key === c.key) ? [{ resultId: c.resultId, key: c.key }] : []));
      if (cites.length) saw.push({ text: "Seen.", cites, findingId: null });
    });
    if (sec.table) {
      const { columns, rows } = sec.table;
      out.push("", `| ${columns.join(" | ")} |`, `|${columns.map(() => "---").join("|")}|`);
      rows.forEach((r, k) => {
        const at = `section ${i + 1} table row ${k + 1}`;
        if (r.length !== columns.length) problems.push(`${at}: ${r.length} cells for ${columns.length} columns`);
        out.push(`| ${r.map((c) => {
          if (c.resultId !== null && c.key !== null) {
            const shown = figure(at, c.resultId, c.key);
            if (shown !== "[no figure]" && s.results.get(c.resultId)!.figures.some((f) => f.key === c.key)) saw.push({ text: "Seen.", cites: [{ resultId: c.resultId, key: c.key }], findingId: null });
            return shown;
          }
          // A cell's words may be a name from the files, digits and all.
          const known = c.text !== null && lib.tables.some((t) => t.columns.some((col) => col.type === "text" && t.rows.some((row) => row.cells[col.name] === c.text)));
          if (c.text !== null && !known) plain.push({ text: bare(`${c.text} .`, false), cites: [], findingId: null });
          return c.text ?? "-";
        }).join(" | ")} |`);
      });
    }
  });
  if (a.question) out.push("", `Question: ${a.question}`);
  if (a.missing.length) out.push("", "What the files do not show:", ...a.missing.map((m) => `- ${m}`));
  if (a.kind === "question" && !a.question) problems.push("kind is question, but there is no question");
  if (a.kind === "delivered" && !a.sections.some((x) => x.lines.length || x.table?.rows.length)) problems.push("nothing is delivered");
  // The Finance checks do the judging: every cited figure is worked out again, and typed numbers and outside averages are refused.
  const ctx: CheckContext = { results: new Map(s.results.entries()), recompute: s.recompute, records: lib.where, findings: new Map() };
  const report: Report = { kind: "one_off", title: "Answer", asOf: "2026-01-01", saw, uncertain: [], checkNext: plain, tryNext: [] };
  const open = (p: string) => {
    const n = /^checkNext (\d+)/.exec(p), said = n ? plain[Number(n[1]) - 1]!.text.replace(/[’‘]/g, "'") : "";
    return NOT_CLAIMED.test(said) && !COMPARED.test(said) && !/\d/.test(said) && !/\bit\b.*\b(?:average|norm|benchmark)\b/i.test(said.replace(/\bwhether it\b/gi, ""));
  };
  for (const c of [numbersRecompute(report, ctx), noInventedBenchmark(report, ctx)]) {
    problems.push(...c.problems.filter((p) => c.check !== "diagnosis.no_invented_benchmark" || !open(p)).filter((p) => !SMALL_WORD.test(p)).map((p) => {
      const n = /^checkNext (\d+)/.exec(p);
      return n ? `in "${plain[Number(n[1]) - 1]!.text.slice(0, 160)}"${p.slice(n[0].length)}` : p;
    }));
  }
  return { text: out.join("\n"), problems: [...new Set(problems)] };
}
