import { z } from "zod";
import type { RunState } from "../team/run-state.ts";
import { display, type Report } from "../team/types.ts";
import { noInventedBenchmark, numbersRecompute, type CheckContext } from "../verification/checks.ts";
import { heldToRules, type Rule } from "./briefing.ts";
import { Cite, Line } from "./line.ts";
import { EMAIL, type Ask, type Library } from "./tables.ts";

/**
 * What the advisor hands over (ADR-0063). It never writes a figure: a sentence
 * says {name} and code puts in the figure that name cites, so a figure cannot be
 * mistyped, rounded or attached to the wrong source without being seen.
 */
const Cell = z.strictObject({ text: z.string().max(120).nullable(), resultId: z.string().max(40).nullable(), key: z.string().max(120).nullable() });
export const Answer = z.strictObject({
  kind: z.enum(["delivered", "question", "cannot"]),
  title: z.string().min(2).max(150),
  /** What a busy owner reads: the answer, and at most three things to do. The rest is below for whoever wants it. */
  short: z.strictObject({ answer: Line, actions: z.array(Line).max(3) }),
  sections: z.array(z.strictObject({
    heading: z.string().min(1).max(120),
    lines: z.array(Line).max(8),
    table: z.strictObject({ columns: z.array(z.string().max(60)).min(1).max(8), rows: z.array(z.array(Cell).min(1).max(8)).max(40) }).nullable(),
  })).max(6),
  question: z.string().max(600).nullable(),
  /** What the files do not hold, that the answer needed. */
  missing: z.array(z.string().max(300)).max(10),
});
export type Answer = z.infer<typeof Answer>;
export const AdvisorInput = z.strictObject({
  request: z.string().min(1).max(4000),
  today: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  company: z.string().max(200),
  /** Who the agent is. */
  role: z.string().max(400),
  /** Know-how the agent may open, by department. */
  expertise: z.array(z.strictObject({ id: z.string().max(80), title: z.string().max(200) })).max(80),
  /** The one agreed way to count each number: ask for it by name. */
  agreed: z.array(z.strictObject({ name: z.string().max(60), means: z.string().max(300) })).max(30),
  /** Urgent matters that code puts on this answer by itself. */
  urgent: z.array(z.string().max(140)).max(10),
  /** What the one bank account already has to pay. */
  cash: z.array(z.string().max(1200)).max(10),
  /** The answer this request goes deeper into, as the person saw it; null for a new matter. */
  earlier: z.strictObject({ asked: z.string().max(2000), title: z.string().max(200), answer: z.string().max(20_000) }).nullable(),
  /** The company's own note on how this department works, approved by an admin (ADR-0077). Data. */
  ourWay: z.string().max(6000).optional(),
  /** Answers people of this company gave before. Data. */
  toldBefore: z.array(z.strictObject({ question: z.string().max(600), reply: z.string().max(2000), on: z.string().max(10), by: z.string().max(120) })).max(10).optional(),
  /** Departments whose own note company_notes can read. */
  companyNotes: z.array(z.strictObject({ department: z.string().max(60), name: z.string().max(100) })).max(30).optional(),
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

/** Endings that make a word with a dot a web address. Not file endings, so that stock.csv and node.js stay names. */
const ENDING = new Set("com org net io in co app dev ai info biz xyz online shop store site tech cloud gov edu uk de fr au ca nl eu sg ae nz ch se jp br za pk bd lk np".split(" "));
const STOP = "\\s<>\"'`|“”‘’—";
const WITH_SCHEME = new RegExp(`\\bhttps?://[^${STOP}]+`, "gi");
/** example.com/x with nothing in front. Not part of an email address or of a path. */
const BARE = new RegExp(`(?<![\\w@.\\\\-])(?<![\\w.]/)(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\\.)+([A-Za-z]{2,})(?![\\w@-]|\\.[a-z0-9])(?::\\d{2,5})?(/[^${STOP}]*)?`, "g");
/**
 * A program's name is a name, also when it holds a digit or is a number word ("n8n", "Twenty"): exactly as
 * the checked list writes it. "Twenty orders" stays a number: a number word is a name only where no thing is counted.
 */
const programName = (name: string): RegExp => {
  const exact = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w.-])${exact}(?![\\w-])${/\d|:/.test(name) ? "" : "(?! (?!(?:is|has|can|runs|keeps|lets|needs|and|or|at|from|for|which|that|with|on)\\b)[a-z])"}`, "g");
};
/**
 * A file's or column's name, only where it stands alone: inside a number or a word it would cut a typed figure in two.
 * A name of digits and punctuation alone is never taken out: a column "5" would hide any amount.
 */
const wholeName = (name: string): RegExp => new RegExp(`(?<![\\p{L}\\p{N}_]|\\p{N}[.,])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}_]|[.,]\\p{N})`, "gu");
/** Everybody's names, not addresses anyone has to look up: said without a path they claim nothing. */
const WELL_KNOWN = new Set("amazon.in amazon.com flipkart.com myntra.com meesho.com nykaa.com booking.com google.com gst.gov.in incometax.gov.in epfindia.gov.in esic.gov.in mca.gov.in udyamregistration.gov.in".split(" "));
/** File endings: "stock.csv/report.pdf" is two files, not a place on the web. */
const FILE_ENDING = new Set("csv pdf xlsx xls txt md docx doc png jpg jpeg json js ts".split(" "));
/** As a browser would read it: wide letters and other dots made plain, characters that do not show taken out. */
const fold = (text: string) => text.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/[\u3002\uff61]/g, ".");
/** Complete email addresses. "XXXX@..." is our own mask, not an address. */
const emails = (text: string) => [...fold(text).matchAll(EMAIL)].map((m) => m[0].toLowerCase()).filter((e) => !e.startsWith("xxxx@"));
/** The clear web addresses in a text, as written. */
function addresses(raw: string): string[] {
  const text = fold(raw);
  const trim = (a: string) => a.replace(/[.,;:!?)\]}*_…]+$/, "");
  const full = [...text.matchAll(WITH_SCHEME)].map((m) => trim(m[0]));
  // Any ending with a path after it is an address; without a path only the usual ones, so that "Mr.Rao" stays a person.
  const bare = [...text.replace(WITH_SCHEME, " ").matchAll(BARE)].filter((m) => {
    const ending = m[1]!.toLowerCase();
    // "stop.In short" is two sentences: a capital inside an ending counts only with a path.
    return (ENDING.has(ending) && (m[2] !== undefined || /^(?:[a-z]+|[A-Z]+)$/.test(m[1]!))) || ((m[2]?.length ?? 0) > 1 && !FILE_ENDING.has(ending));
  }).map((m) => trim(m[0]));
  return [...full, ...bare];
}
/** The same address however it is written: with or without https://, www. or a last slash. */
function plainAddress(a: string): { host: string; whole: string } {
  const rest = a.replace(/^https?:\/\//i, "");
  const cut = /[/?#]|$/.exec(rest)!.index;
  const host = rest.slice(0, cut).toLowerCase().replace(/^www\./, "").replace(/:(?:80|443)$/, "");
  return { host, whole: `${host}${rest.slice(cut).replace(/\/+$/, "")}` };
}
/** Every address in the answer's own words must stand in the files, the request or the checked list (ADR-0072). */
function inventedAddresses(a: Answer, lib: Library, request: string, listed: readonly string[]): string[] {
  const written = [a.title, a.short.answer.text, ...a.short.actions.map((l) => l.text), a.question ?? "", ...a.missing,
    ...a.sections.flatMap((s) => [s.heading, ...s.lines.map((l) => l.text), ...(s.table ? [...s.table.columns, ...s.table.rows.flatMap((r) => r.map((c) => c.text ?? ""))] : [])])];
  // The model reads email addresses masked, so a complete one that neither the person nor a file wrote is made up.
  const asked = new Set(emails(request));
  const mail = written.flatMap(emails).filter((e) => !asked.has(e) && !lib.mail.has(e)).map((e) => `the email address ${e} is not from the request or the files`);
  const found = written.flatMap(addresses);
  if (!found.length) return mail;
  const held = [request, ...listed, ...lib.docs.flatMap((d) => [d.file, d.text]), ...lib.tables.flatMap((t) => [t.file, ...t.columns.map((c) => c.name), ...t.rows.flatMap((r) => Object.values(r.cells))])];
  const known = new Set(held.flatMap((x) => addresses(x ?? "")).flatMap((x) => { const p = plainAddress(x); return [p.host, p.whole]; }));
  return [...mail, ...found.filter((x) => !known.has(plainAddress(x).whole) && !WELL_KNOWN.has(plainAddress(x).whole)).map((x) => `the address ${x} is not from the files or the checked list`)];
}

/** What a figure is, in plain terms, from the question that made it: for the reviewer, never for the owner. */
function whatIs(s: RunState, resultId: string, key: string): string {
  const r = s.results.get(resultId);
  if (!r) return "unknown";
  if (r.calc) return `${r.calc.label}: ${r.calc.expression} with ${r.calc.inputs.map((i) => `${i.name} = ${display(s.results.figure(i.resultId, i.key) ?? { value: null, unit: "count" })}`).join(", ")}${r.calc.assumptions.map((x) => `, ${x.name} = ${x.value} (assumed: ${x.reason})`).join("")}`.slice(0, 400);
  if (r.tool === "prepared_change" || r.tool === "sort_rows") return r.figures.find((f) => f.key === key)?.label ?? "unknown";
  const q = JSON.parse(String(r.params.query)) as Ask;
  const v = (x: Ask["value"]) => (x ? x.names.reduce((e, n) => e.replace(new RegExp(`\\b${n.name}\\b`, "g"), `[${n.column}]`), x.expression) : "");
  return `${q.measure} ${v(q.value)}${q.distinct ?? ""}${q.dividedBy ? ` / ${v(q.dividedBy)}` : ""} in ${q.file}${q.matching.length ? ` matching ${q.matching.map((w) => `${w.column} ${w.op} ${w.value ?? ""}`).join(" and ")}` : ""}${q.where.length ? ` where ${q.where.map((w) => `${w.column} ${w.op} ${w.value ?? ""}`).join(" and ")}` : ""}${key === "all" ? "" : `, for ${key}`}`.slice(0, 400);
}

export type Rendered = { text: string; problems: string[]; /** The same, each figure followed by what it is. */ audited: string; /** Agreed ways to count that this answer used. */ counted: Rule[]; /** The results its figures come from. */ cited: string[] };
export type Shared = { rules: readonly Rule[]; /** What the briefing says: its figures were put in by code, so they may be repeated. */ known: readonly string[]; /** The company's own notes and kept answers: an amount or an address in them counts as one in a document does. */ company?: readonly string[]; /** What free_tools returned in this run (ADR-0072): its words, and the names and addresses of the programs. */ listed?: readonly string[]; programs?: readonly string[] };
const NONE: Shared = { rules: [], known: [] };
/** Where code puts the urgent matters: under the short answer, above the detail. */
export const URGENT_HERE = "\u0000urgent\u0000";
export function renderAnswer(a: Answer, s: RunState, lib: Library, request: string, shared: Shared = NONE): Rendered {
  return { ...render(a, s, lib, request, false, shared), audited: render(a, s, lib, request, true, shared).text.replace(URGENT_HERE, "") };
}
/** One sentence on its own, for the briefing. */
export function renderLines(ls: readonly z.infer<typeof Line>[], s: RunState, lib: Library): { texts: string[]; problems: string[] } {
  const texts: string[] = [], problems: string[] = [];
  for (const l of ls) {
    const r = render({ kind: "delivered", title: "Briefing", short: { answer: l, actions: [] }, sections: [], question: null, missing: [] }, s, lib, "", false, NONE);
    texts.push(r.text.split("\n")[2]!);
    problems.push(...r.problems);
  }
  return { texts, problems };
}
/** Each piece of an answer is one line. A line break inside one could start a heading of its own, such as a false urgent notice. */
const oneLine = <T>(v: T): T => (typeof v === "string" ? v.replace(/\s*[\r\n\u2028\u2029\v\f\u0085]+\s*/g, " ") : Array.isArray(v) ? v.map(oneLine) : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, oneLine(x)])) : v) as T;
/** In a heading or a list of what is missing, a year or a week says when, not how much. */
const YEAR = /(?<![₹\d.,-] ?)\b(?:19|20)\d\d(?:-\d\d)?(?:-W\d\d(?: to (?:\d{4}-)?W\d\d)?)?\b(?![,.]?\d|%)/g;
function render(raw: Answer, s: RunState, lib: Library, request: string, auditing: boolean, shared: Shared): Omit<Rendered, "audited"> {
  const a = oneLine(raw);
  const problems: string[] = [];
  const saw: Report["saw"] = [], plain: Report["checkNext"] = [];
  // A message or a note in a table is words too: what it says may be quoted. Short cells (a name, an amount) are not.
  const notes = lib.tables.flatMap((t) => t.columns.filter((c) => c.type === "text").flatMap((c) => t.rows.flatMap((r) => ((r.cells[c.name]?.length ?? 0) > 25 && /\d/.test(r.cells[c.name]!) ? [r.cells[c.name]!] : []))));
  const said = [request, ...shared.known, ...(shared.company ?? []), ...lib.docs.map((d) => d.text), ...notes].join("\n");
  /** A table can be in millions; saying so beside its figure is its unit, not a figure in words. */
  const scale = ["million", "billion", "lakh", "crore", "thousand"].filter((w) => lib.tables.some((t) => t.columns.some((c) => c.name.toLowerCase().includes(w))));
  /** Accounts in another currency are written as that country writes them. */
  const foreign = !lib.tables.some((t) => t.columns.some((c) => c.type === "money"));
  // A number the person wrote, or a document holds, may be repeated.
  const given = new Set([...said.matchAll(/₹? ?\d[\d,]*(?:\.\d+)?%?/g)].map((m) => m[0].trim()));
  // An order, invoice or person number that stands in the files is a name, not a figure.
  const codes = new Set([request, ...shared.known, ...(shared.company ?? []), ...lib.docs.map((d) => d.text), ...lib.tables.flatMap((t) => t.columns.filter((c) => c.type === "text").flatMap((c) => t.rows.map((r) => r.cells[c.name] ?? "")))].flatMap((x) => x.match(CODE) ?? []));
  const programs = [...(shared.programs ?? [])].sort((x, y) => y.length - x.length).map(programName);
  const names = lib.tables.flatMap((t) => [t.file, ...t.columns.map((c) => c.name)]).concat(lib.docs.map((d) => d.file)).filter((n) => /\d/.test(n) && /\p{L}/u.test(n)).sort((x, y) => y.length - x.length).map(wholeName);
  const bare = (text: string, suggestion: boolean) => {
    let t = text;
    for (const n of names) t = t.replace(n, "the file");
    t = programs.reduce((x, p) => x.replace(p, "that program"), t).replace(/^\d{1,2}[.)] /, "").replace(CODE, (m) => (codes.has(m) ? "that one" : m)).replace(HAPPENED_TWICE, "again").replace(/\b(every|each|per) (?:hundred|thousand)\b/gi, "$1");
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
  /** Puts the figures into one sentence, and notes what it typed and what it cites. */
  const line = (l: z.infer<typeof Line>, at: string): string => {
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
    // The typed words alone are searched for numbers; what code put in is right by construction.
    const typed = l.text.replace(/\{[a-z][a-z0-9_]*\}/g, "it");
    plain.push({ text: bare(typed, l.suggestion), cites: [], findingId: null });
    const cites = l.cites.filter((c) => used.has(c.name)).flatMap((c) => (s.results.get(c.resultId)?.figures.some((f) => f.key === c.key) ? [{ resultId: c.resultId, key: c.key }] : []));
    if (cites.length) saw.push({ text: "Seen.", cites, findingId: null });
    return text;
  };
  const out: string[] = [a.title, "", line(a.short.answer, "the short answer")];
  plain.push({ text: bare(a.title, false), cites: [], findingId: null });
  if (a.short.actions.length) out.push("", "Do first:", ...a.short.actions.map((l, i) => `${i + 1}. ${line({ ...l, text: l.text.replace(/^\d{1,2}[.)] /, "") }, `action ${i + 1}`)}`));
  out.push(URGENT_HERE);
  a.sections.forEach((sec, i) => {
    out.push("", `## ${sec.heading}`);
    plain.push({ text: bare(`${sec.heading} .`, false), cites: [], findingId: null });
    sec.lines.forEach((l, j) => out.push(`- ${line(l, `section ${i + 1} line ${j + 1}`)}`));
    if (sec.table) {
      const { columns, rows } = sec.table;
      for (const c of columns) plain.push({ text: bare(`${c.replace(YEAR, "then")} .`, false), cites: [], findingId: null });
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
  // No figure can be cited here, so none may be typed either.
  for (const x of [...(a.question ? [a.question] : []), ...a.missing]) plain.push({ text: bare(x.replace(YEAR, "then"), false), cites: [], findingId: null });
  if (a.question) out.push("", `Question: ${a.question}`);
  if (a.missing.length) out.push("", "What the files do not show:", ...a.missing.map((m) => `- ${m}`));
  if (a.kind === "question" && !a.question) problems.push("kind is question, but there is no question");
  // One number, one way to count it, in every answer about this company.
  const cited = [...new Set(saw.flatMap((x) => x.cites.map((c) => c.resultId)))];
  const uses = cited.map((id) => heldToRules(shared.rules, s, id));
  problems.push(...uses.flatMap((u) => u.problems));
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
  problems.push(...inventedAddresses(a, lib, request, [...(shared.listed ?? []), ...(shared.company ?? [])]));
  return { text: out.join("\n"), problems: [...new Set(problems)], cited, counted: shared.rules.filter((r) => uses.some((u) => u.used.includes(r))) };
}
