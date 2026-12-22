import type { Figure } from "../compute/result.ts";
import type { StoredResult } from "../team/results.ts";
import { display, SECTIONS, type FindingContent, type Report, type Statement } from "../team/types.ts";

/**
 * The Diagnosis checks (batch 4; ADR-0036). Deterministic code, no model.
 * They run on every finding and every report before a person sees it.
 *
 *  diagnosis.numbers_recompute       every number is a cited figure, written the
 *                                    one way display() writes it, and the cited
 *                                    result gives the same figure when run again.
 *  diagnosis.claims_cite_source      every observation rests on records that exist.
 *  diagnosis.no_invented_benchmark   no "industry average" from memory.
 *  diagnosis.states_confidence       thin data is called thin, in plain words.
 *  diagnosis.unknown_is_not_zero     a missing value is unknown, never zero.
 *
 * Limit: these are patterns, and a wrong check can be satisfied. An agent that
 * learns what a check wants can write the number or the word it wants, and a
 * right number can sit in a wrong sentence ("profit was" for a cost). So the
 * check code stays under the owner's control (an agent may not change it), and
 * a person reads every report.
 */
export type CheckResult = { check: string; ok: boolean; problems: string[] };
/** Money fields may be absent: FindingContent has them optional. */
export type FindingForReport = { id: string; content: FindingContent; verdict: "confirmed" | "conditional" | "needs_data" | "rejected" };
export type CheckContext = {
  results: ReadonlyMap<string, StoredResult>;
  /** The same computation again from the records (and, for a calculation, its inputs too). Null when it cannot be repeated. */
  recompute: (r: StoredResult) => StoredResult | null;
  records: ReadonlyMap<number, { file: string; row: number }>;
  findings: ReadonlyMap<string, FindingForReport>;
};

export const GATE_IDS = {
  "diagnosis.numbers_recompute": "diagnosis_numbers_recompute",
  "diagnosis.claims_cite_source": "diagnosis_claims_cite_source",
  "diagnosis.no_invented_benchmark": "diagnosis_no_invented_benchmark",
  "diagnosis.states_confidence": "diagnosis_states_confidence",
  "diagnosis.unknown_is_not_zero": "diagnosis_unknown_is_not_zero",
} as const;
type CheckName = keyof typeof GATE_IDS;

type Cite = { resultId: string; key: string };
type Comparisons = Statement["comparisons"];
const done = (check: CheckName, problems: string[]): CheckResult => ({ check, ok: problems.length === 0, problems: [...new Set(problems)] });
const isFinding = (x: Report | FindingContent): x is FindingContent => "claim" in x;
const statements = (r: Report) => SECTIONS.flatMap((section) => r[section].map((s, i) => ({ s, section, at: `${section} ${i + 1}` })));
/** One spelling for quotes, spaces and dashes; invisible characters removed. */
const clean = (s: string) => s.replace(/\p{Cf}/gu, "").replace(/\s/gu, " ").replace(/[‘’]/g, "'").replace(/[‐‑‒–−]/g, "-");
const plain = (s: string) => clean(s).normalize("NFD").replace(/[\u0300-\u036f]/g, "");

const compared = (c: Comparisons): Cite[] => (c ?? []).flatMap((x) => ("resultId" in x.basis ? [x.basis] : []));
/** A result named as the basis of a comparison is cited too. */
const statementCites = (s: Statement): Cite[] => [...s.cites, ...compared(s.comparisons)];
const amounts = (c: FindingContent) => [
  ...(c.impact ? [{ ...c.impact, at: "impact" }] : []),
  ...(c.twelveMonthValue ? [{ ...c.twelveMonthValue, at: "twelveMonthValue" }] : []),
  ...(c.whatIfs ?? []).map((w) => ({ ...w, at: `what-if ${w.case}` })),
].map((a) => ({ at: a.at, value: a.value, unit: "paise" as const, resultId: a.resultId, key: a.key }));
const findingValues = (c: FindingContent) => [
  ...c.figures.map((f) => ({ ...f, at: `figure "${f.label}"` })), ...amounts(c), ...(c.breakEven ? [{ ...c.breakEven, at: "breakEven" }] : []),
];
const findingCites = (c: FindingContent): Cite[] => [...findingValues(c), ...compared(c.comparisons)];
const figureOf = (ctx: CheckContext, c: Cite): Figure | undefined => ctx.results.get(c.resultId)?.figures.find((f) => f.key === c.key);
const figuresOf = (ctx: CheckContext, cites: readonly Cite[]): Figure[] => cites.flatMap((c) => figureOf(ctx, c) ?? []);

// ------------------------------------------------------------ numbers in text
type Num = { shown: string; value: number; start: number; bad: boolean; count: string; unit: string | null };
const DATE = /(?<![\d-])\d{4}-\d{2}-\d{2}(?!\d|-\d)/g;
const realDate = (d: string) => !Number.isNaN(Date.parse(d)) && new Date(d).toISOString().slice(0, 10) === d;
const WORDS = /\b(?:two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundreds?|thousands?|millions?|billions?|lakhs?|lacs?|crores?|dozens?|half|halves|halved|doubl(?:e|es|ed|ing)|tripl(?:e|es|ed|ing)|twice|thrice|(?:two|three|four|five|ten|hundred)fold|(?:a|one|two)[ -](?:thirds?|quarters?) of)\b/gi;

/** Every number written in digits, whole, with its sign and unit. Real dates are left out. */
function numbersIn(raw: string): Num[] {
  const text = clean(raw).replace(DATE, (d) => (realDate(d) ? "§".repeat(d.length) : d));
  const out: Num[] = [];
  for (const m of text.matchAll(/₹? ?\d+(?:,\d+)*(?:\.\d+)?%?|(?![0-9])\p{N}+/gu)) {
    const lead = /^ /.exec(m[0]) ? 1 : 0;
    const body = m[0].slice(lead), start = m.index + lead;
    const before = text.slice(0, start), after = text.slice(start + body.length);
    // A hyphen between two numbers is a range; anywhere else, touching the number, it is a minus.
    const minus = (/-$/.test(before) && !/[\d%]-$/.test(before)) || /(?:^|[:(=]) ?- $/.test(before);
    const word = /\bnegative $/i.test(before) || (/\bminus $/i.test(before) && !/(?:[\d%]|months|days) minus $/i.test(before));
    const money = body.startsWith("₹"), percent = body.endsWith("%");
    const time = money || percent ? null : /^[ -]?(days?|weeks?|months?|years?|hours?|minutes?|quarters?)\b/i.exec(after);
    const bad = !/^₹?[\d,.]+%?$/.test(body) || word || /[\p{L}\p{N}_.,+]$/u.test(before) || /(?:\brs\.?|\binr|\busd|[$€£₹]) ?-?$/i.test(before)
      || /^(?:[\p{L}\p{N}_]|[.,]\d)/u.test(after) || /^[ -]?(?:per ?cent|percentage|rupees?|rs|inr|paise|paisa)\b/i.test(after) || /^ %/.test(after);
    const count = body.replaceAll(",", "");
    out.push({ shown: `${minus ? "-" : ""}${body}${time ? time[0] : ""}`, value: Number(count.replace(/[₹% ]/g, "")), start, bad, count, unit: time ? time[1]!.toLowerCase().replace(/s$/, "") : null });
  }
  return out;
}

const sentences = (text: string) => {
  let at = 0;
  return clean(text).split(/(?<=[.!?]) /).map((s) => ({ text: s, from: at, to: (at += s.length + 1) }));
};

/** "30 days" is allowed when 30 is a parameter of a cited result; a parameter named in days allows days only. */
function isWindow(n: Num, params: ReadonlyArray<StoredResult["params"]>): boolean {
  if (!n.unit || n.bad || n.shown.startsWith("-")) return false;
  return params.some((p) => Object.entries(p).some(([k, v]) => {
    const named = /(day|week|month|year|hour|minute|quarter)s?/i.exec(k)?.[1]?.toLowerCase();
    return typeof v === "number" && String(v) === n.count && (!named || named === n.unit);
  }));
}

function textProblems(at: string, text: string, figures: readonly Figure[], params: ReadonlyArray<StoredResult["params"]>, comparisons: Comparisons): string[] {
  const allowed = new Set(figures.map(display));
  const outside = (comparisons ?? []).filter((c) => "url" in c.basis).map((c) => c.text);
  const outsideNumbers = new Set(outside.flatMap((t) => numbersIn(t).filter((n) => !n.bad).map((n) => n.shown)));
  const outsideWords = new Set(outside.flatMap((t) => [...clean(t).matchAll(WORDS)].map((m) => m[0].toLowerCase())));
  const parts = sentences(text);
  const inBenchmark = (i: number) => parts.some((p) => i >= p.from && i < p.to && benchmarkIn(p.text) !== null);
  const problems: string[] = [];
  for (const n of numbersIn(text)) {
    if (!n.bad && (allowed.has(n.shown) || isWindow(n, params) || (outsideNumbers.has(n.shown) && inBenchmark(n.start)))) continue;
    problems.push(`${at}: "${n.shown.trim()}" is not a cited figure as display() writes it`);
  }
  for (const m of clean(text).matchAll(WORDS)) {
    if (outsideWords.has(m[0].toLowerCase()) && inBenchmark(m.index)) continue;
    problems.push(`${at}: "${m[0]}" is a number in words; write the cited figure`);
  }
  return problems;
}

/** Run each cited result again. Returns the parameters the computation itself reports, for windows such as "30 days". */
function rerun(at: string, cites: readonly Cite[], ctx: CheckContext, problems: string[]): Array<StoredResult["params"]> {
  const params: Array<StoredResult["params"]> = [];
  for (const c of cites) {
    const stored = ctx.results.get(c.resultId), was = figureOf(ctx, c);
    if (!stored || !was) {
      problems.push(`${at}: cites ${c.key} of ${c.resultId}, which does not exist`);
      continue;
    }
    let again: StoredResult | null = null;
    try {
      again = ctx.recompute(stored);
    } catch {
      // Same as null: it cannot be repeated.
    }
    if (!again) {
      problems.push(`${at}: the result behind ${c.key} cannot be computed again`);
      continue;
    }
    const now = again.figures.find((f) => f.key === c.key);
    const same = now && now.value === was.value && now.unit === was.unit && now.label === was.label && (now.unknown ?? "") === (was.unknown ?? "") && now.recordIds.join() === was.recordIds.join();
    if (!same) problems.push(`${at}: ${c.key} is ${display(was)} in the stored result but ${now ? display(now) : "absent"} when computed again, or rests on other records`);
    if (again.confidence.level !== stored.confidence.level) problems.push(`${at}: the confidence behind ${c.key} is ${stored.confidence.level} in the stored result but ${again.confidence.level} when computed again`);
    params.push(again.params);
  }
  return params;
}

/** In a suggestion, how long to try something is advice, not a claim about the business: "for two weeks", "for 30 days". */
const TRIAL = /\bfor (?:the next )?(?:two|three|four|six|eight|ten|twelve|[1-9]\d?) (?:days|weeks|months)\b/gi;

/** A comparison with the client's own data may only use cited figures; one with a url may use the source's numbers. */
const comparisonNumbers = (at: string, comparisons: Comparisons, figures: readonly Figure[], params: ReadonlyArray<StoredResult["params"]>) =>
  (comparisons ?? []).filter((c) => "resultId" in c.basis).flatMap((c) => textProblems(`${at}, comparison`, c.text, figures, params, undefined));

export function numbersRecompute(x: Report | FindingContent, ctx: CheckContext): CheckResult {
  const problems: string[] = [];
  if (isFinding(x)) {
    const cites = findingCites(x), figures = figuresOf(ctx, cites);
    const params = rerun("finding", cites, ctx, problems);
    for (const v of findingValues(x)) {
      const f = figureOf(ctx, v);
      if (f && (f.value !== v.value || f.unit !== v.unit)) problems.push(`${v.at}: says ${display(v)}, but ${v.key} is ${display(f)}`);
    }
    if (x.twelveMonthValue) {
      const want = x.impact && x.impact.value * (x.impact.period === "month" ? 12 : 1);
      if (want === undefined) problems.push("twelveMonthValue: there is no impact to work it out from");
      else if (x.twelveMonthValue.value !== want) problems.push(`twelveMonthValue: should be ${display({ value: want, unit: "paise" })} for an impact per ${x.impact!.period}`);
    }
    problems.push(...textProblems("claim", x.claim, figures, params, x.comparisons), ...comparisonNumbers("claim", x.comparisons, figures, params));
    return done("diagnosis.numbers_recompute", problems);
  }
  const everyFigure: Figure[] = [], everyParam: Array<StoredResult["params"]> = [];
  for (const { s, section, at } of statements(x)) {
    const cites = statementCites(s), figures = figuresOf(ctx, cites);
    const params = rerun(at, cites, ctx, problems);
    const text = section === "tryNext" || section === "checkNext" ? s.text.replace(TRIAL, "for a while") : s.text;
    everyFigure.push(...figures);
    everyParam.push(...params);
    problems.push(...textProblems(at, text, figures, params, s.comparisons), ...comparisonNumbers(at, s.comparisons, figures, params));
  }
  // The title cites nothing itself: it may repeat what the statements cite.
  problems.push(...textProblems("title", x.title, everyFigure, everyParam, undefined));
  return done("diagnosis.numbers_recompute", problems);
}

// ------------------------------------------------------------------- sources
/** True when at least one cited figure lists records, and every record listed exists. */
function restsOnRecords(at: string, cites: readonly Cite[], ctx: CheckContext, problems: string[]): boolean {
  let found = false;
  for (const c of cites) {
    const f = figureOf(ctx, c);
    if (!ctx.results.has(c.resultId)) problems.push(`${at}: cites result ${c.resultId}, which does not exist`);
    else if (!f) problems.push(`${at}: cites ${c.key}, which result ${c.resultId} does not have`);
    else {
      const lost = f.recordIds.filter((id) => !ctx.records.has(id));
      if (lost.length) problems.push(`${at}: ${c.key} rests on record ${lost[0]}, which does not exist`);
      else if (f.recordIds.length) found = true;
    }
  }
  return found;
}

export function claimsCiteSource(x: Report | FindingContent, ctx: CheckContext): CheckResult {
  const problems: string[] = [];
  if (isFinding(x)) {
    restsOnRecords("finding", findingCites(x), ctx, problems);
    const found = restsOnRecords("finding", x.figures, ctx, problems);
    if (!found && !x.unknowns.some((u) => u.trim())) problems.push("finding: no figure from a record, and nothing listed as unknown");
    return done("diagnosis.claims_cite_source", problems);
  }
  for (const { s, section, at } of statements(x)) {
    restsOnRecords(at, compared(s.comparisons), ctx, problems);
    const found = restsOnRecords(at, s.cites, ctx, problems);
    const finding = s.findingId === null ? undefined : ctx.findings.get(s.findingId);
    if (s.findingId !== null && !finding) problems.push(`${at}: names finding ${s.findingId}, which does not exist`);
    const openQuestion = section === "uncertain" && finding?.verdict === "needs_data";
    if ((section === "saw" || section === "uncertain") && !found && !openQuestion) problems.push(`${at}: cites no figure that rests on a record`);
  }
  return done("diagnosis.claims_cite_source", problems);
}

// ---------------------------------------------------------------- benchmarks
const PLACES = "(?:businesses|companies|firms|clinics|dentists|doctors|hospitals|practices|cafes|coffee shops|restaurants|eateries|bakeries|hotels|guest ?houses|homestays|shops|stores|retailers|salons|spas|gyms|pharmacies|outlets|owners|traders|agencies|schools)";
const BENCHMARK = [
  /\bindustry(?:'s|-| )? ?(?:wide |-wide )?(?:averages?|standards?|norms?|figures?|rates?|medians?|levels?|data|numbers?|typical)\b/i,
  /\b(?:in|across|for|of) (?:the|your|this) (?:\w+ )?(?:industry|sector|trade)\b/i,
  /\b(?:national|city|market|sector|regional|global|local|state|country) (?:averages?|norms?|medians?)\b/i,
  /\bbench-?marks?\b/i,
  /\btypical(?:ly)?\b/i,
  new RegExp(`\\b(?:most|many|other|similar|comparable|average|successful|well-run|top) (?:\\w+ )?${PLACES}\\b`, "i"),
  new RegExp(`\\b(?:an?|the) average (?:business|company|clinic|cafe|restaurant|hotel|shop|store|salon|gym|pharmacy)\\b`, "i"),
  /\b(?:competitors?|competition|rivals?|peers?|peer group)\b/i,
  /\bmarket (?:rates?|prices?|standards?|levels?)\b/i,
  /\b(?:standard|normal|healthy|ideal|acceptable|good) (?:\w+ )?(?:margins?|mark-?ups?|rates?|ratios?|range|levels?)\b/i,
  /\b(?:should|ought to) be (?:around|roughly|approximately|close to|near|in the range|about (?=[₹\d]))/i,
  /\bbest[ -]practices?\b/i,
  /\brules? of thumb\b/i,
  /\b(?:experts?|studies|research|surveys) (?:says?|shows?|suggests?|recommends?|finds?|found)\b/i,
  /\bthe (?:\w+ )?norm\b/i,
  /\bothers (?:in|like|of)\b/i,
  new RegExp(`\\bmost of the ${PLACES}\\b|\\b${PLACES} (?:like (?:yours|this|you)|of (?:your|this) size|(?:in|around) (?:your|the|this) (?:area|city|town|neighbourhood))\\b`, "i"),
];
function benchmarkIn(text: string): string | null {
  // The owner's own other branches are not a benchmark.
  const t = plain(text).replace(/\byour other \w+/gi, "");
  for (const re of BENCHMARK) {
    const m = re.exec(t);
    if (m) return m[0];
  }
  return null;
}
/** Wording that can be about the client's own past ("a typical month"). Everything else speaks of other businesses and needs an outside source. */
const OWN_WORDING = /^(?:typical|should be|ought to be|(?:standard|normal|healthy|ideal|acceptable|good) )/i;
const isSource = (b: { title: string; url: string }) => b.title.trim().length >= 3 && /^https:\/\/[^\s/]+\.[^\s/]+/.test(b.url) && URL.canParse(b.url);

export function noInventedBenchmark(x: Report | FindingContent, ctx: CheckContext): CheckResult {
  const problems: string[] = [];
  type Backing = "none" | "own" | "outside";
  const valid = (at: string, comparisons: Comparisons): Backing => {
    let ok: Backing = "none";
    for (const c of comparisons ?? []) {
      if ("resultId" in c.basis ? figureOf(ctx, c.basis) : isSource(c.basis)) ok = ok === "outside" || "url" in c.basis ? "outside" : "own";
      else problems.push(`${at}: the comparison "${c.text}" has no cited result or titled https source`);
    }
    return ok;
  };
  const look = (at: string, text: string, ok: Backing) => {
    const found = benchmarkIn(text);
    if (!found || ok === "outside") return;
    // The client's own data cannot stand in for an industry figure.
    if (ok === "none") problems.push(`${at}: "${found}" needs a comparison with a cited result or a titled https source`);
    else if (!OWN_WORDING.test(found)) problems.push(`${at}: "${found}" speaks of other businesses; it needs a titled https source, not the client's own data`);
  };
  if (isFinding(x)) {
    const ok = valid("finding", x.comparisons);
    look("claim", x.claim, ok);
    look("recommendedAction", x.recommendedAction ?? "", ok);
    look("confidenceReason", x.confidenceReason, ok);
    return done("diagnosis.no_invented_benchmark", problems);
  }
  let backed: Backing = "none";
  for (const { s, at } of statements(x)) {
    const ok = valid(at, s.comparisons);
    look(at, s.text, ok);
    if (benchmarkIn(s.text) !== null && (backed === "none" || ok === "outside")) backed = ok;
  }
  look("title", x.title, backed);
  return done("diagnosis.no_invented_benchmark", problems);
}

// ---------------------------------------------------------------- confidence
const EVIDENCE = "(?:data|samples?|evidence|records?|numbers?|history)";
/** "thin" and "few" count only when they speak about the data: a thin margin is not a caveat. */
const HEDGE = [
  /\b(?:only|just|too|very|based on|rests? on|from) (?:a )?few\b/i,
  /\bfew (?:\w+ )?(?:records?|rows?|visits?|appointments?|bookings?|invoices?|sales?|sale lines|entries|days|weeks|months|bills|orders|customers|reviews|data points)\b/i,
  /\b(?:small|tiny|short|limited|thin|weak|sparse|little|incomplete|patchy|not enough|too little|insufficient) (?:\w+ )?(?:data|samples?|evidence|records?|history|information)\b/i,
  new RegExp(`\\b${EVIDENCE} (?:is|are|was|were|looks?) (?:\\w+ )?(?:thin|small|limited|weak|sparse|short|incomplete|patchy)\\b`, "i"),
  /\bonly \d[\d,]*(?![\d,]*(?:\d|\.\d|%))(?! (?:days?|months?)\b(?! of (?:data|records|history)))/i,
  /\b(?:low|limited|less) confidence\b|\bconfidence (?:is|here is) low\b/i,
  /\b(?:not (?:yet |fully |at all )?(?:certain|sure|reliable|proven|conclusive|firm)|uncertain|unsure|(?:cannot|can't) be (?:sure|certain))\b/i,
  /\b(?:holds?|true|applies|works|stands) only (?:if|when|while)\b|\bonly (?:holds?|true|applies|works) (?:if|when)\b|\bdepends on whether\b/i,
  /\b(?:early (?:sign|days|indication)|too early|rough (?:guide|estimate|indication)|treat (?:this|it) with care|may change)\b/i,
];
const OVERCLAIM = /\b(?:definitely|certainly|undoubtedly|without (?:a |any )?doubt|no doubt|for certain|for sure|guaranteed|high confidence|(?:this|it|which|data) proves?)\b/i;
const DENIED = /\b(?:not|cannot|can't|isn't|never)\b[^.;,]{0,25}\b(?:definitely|certainly|for certain|for sure|guaranteed|proves?)\b/gi;
const NOT_KNOWN = /\b(?:unknown|(?:not|never|isn't|aren't|wasn't|hasn't been) (?:yet |been )?(?:known|recorded|given|available|listed|stated|shown)|missing|(?:cannot|can't|could not|couldn't) (?:yet )?(?:be )?(?:worked out|work out|calculated?|known|know|judged?|computed?|measured?|told|tell|say|said|determined?|estimated?)|(?:do|does|did)(?:n't| not) (?:say|show|record|give|list|include|know)|(?:no|nothing) (?:\w+ )?(?:is |are |was |were )?(?:recorded|record of|data|information))\b/i;
const saysUnknown = (text: string) => NOT_KNOWN.test(plain(text).replace(/\b(?:not|no longer|never) (?:unknown|missing)\b/gi, ""));

/** A calculation is no surer than what went into it. */
function isLow(resultId: string, ctx: CheckContext, seen: ReadonlySet<string> = new Set()): boolean {
  const r = ctx.results.get(resultId);
  if (!r || seen.has(resultId)) return false;
  return r.confidence.level === "low" || (r.calc?.inputs ?? []).some((i) => isLow(i.resultId, ctx, new Set([...seen, resultId])));
}

export function statesConfidence(x: Report | FindingContent, ctx: CheckContext): CheckResult {
  const problems: string[] = [];
  if (isFinding(x)) {
    const low = findingCites(x).find((c) => isLow(c.resultId, ctx));
    if (low && x.confidence === "high") problems.push(`finding: claims high confidence, but ${low.key} comes from a low-confidence result`);
    return done("diagnosis.states_confidence", problems);
  }
  for (const { s, at } of statements(x)) {
    const cites = statementCites(s);
    const low = cites.find((c) => isLow(c.resultId, ctx));
    const f = s.findingId === null ? undefined : ctx.findings.get(s.findingId);
    const why = low ? `${low.key} comes from a low-confidence result` : f?.content.confidence === "low" ? "its finding has low confidence" : f?.verdict === "conditional" ? "its finding holds only under a condition" : null;
    if (!why) continue;
    const text = plain(s.text);
    // Saying that the value is unknown is the plainest caveat there is, when no value is given.
    const onlyUnknown = figuresOf(ctx, cites).every((g) => g.value === null) && saysUnknown(text);
    const sure = OVERCLAIM.exec(text.replace(DENIED, " "));
    if (sure) problems.push(`${at}: says "${sure[0]}", but ${why}`);
    else if (!onlyUnknown && !HEDGE.some((re) => re.test(text))) problems.push(`${at}: does not say how sure it is, but ${why}`);
  }
  return done("diagnosis.states_confidence", problems);
}

// ------------------------------------------------------------------- unknown
const THING = "(?:costs?|fees?|charges?|expenses?|commissions?|sales|revenue|profit|margin|wastage|waste|loss(?:es)?|spend(?:ing)?|balance|cash|tax|no-shows?)";
const ZERO = new RegExp(`\\b(?:zero|nil|none|nothing|no ${THING}|free of (?:cost|charge))\\b`, "i");
/** Honest ways to use those words: "not zero", "no cost is recorded", "none of the bills give a price". */
const HONEST = [
  /\b(?:not|never|rather than|instead of|isn't|doesn't mean|nor) (?:(?:a|as|mean|the same as|treated as|counted as|shown as) )*(?:zero|nil|none|nothing|₹?0(?:\.0+)?%?)(?![\d.,]*\d)/gi,
  /\bnothing (?:(?:is|was|has been) )?(?:recorded|known|given|(?:in|on) (?:the|your) (?:files?|records?|data))\b/gi,
  /\bnone of (?:the|your) (?:\w+ ){1,3}(?:gives?|says?|shows?|records?|lists?|has|have|includes?)\b/gi,
  new RegExp(`\\bno ${THING}(?: (?:price|figure|amount))?(?: (?:is|are|was|were|has been|have been))? (?:recorded|given|known|listed|available|shown|data|records?|figures?)\\b`, "gi"),
];
function saysZero(text: string, figures: readonly Figure[]): string | null {
  const t = HONEST.reduce((s, re) => s.replace(re, " "), clean(text));
  const word = ZERO.exec(t);
  if (word) return word[0];
  const real = new Set(figures.filter((f) => f.value === 0).map(display));
  return numbersIn(t).find((n) => n.value === 0 && !real.has(n.shown))?.shown ?? null;
}
const MONEY = /₹ ?-?\d|\b(?:rs\.?|inr) ?-?\d|\d ?(?:rupees|paise|lakhs?|lacs?|crores?|k)\b/i;

export function unknownIsNotZero(x: Report | FindingContent, ctx: CheckContext): CheckResult {
  const problems: string[] = [];
  if (isFinding(x)) {
    const cites = findingCites(x), figures = figuresOf(ctx, cites);
    const unknown = new Map(cites.flatMap((c) => (figureOf(ctx, c)?.value === null ? [[`${c.resultId} ${c.key}`, c.key] as const] : [])));
    const listed = new Set(x.unknowns.map((u) => u.trim().toLowerCase()).filter(Boolean)).size;
    if (listed < unknown.size) problems.push(`finding: cites ${unknown.size} unknown figure(s) (${[...unknown.values()].join(", ")}) but lists ${listed} unknown(s)`);
    for (const v of findingValues(x)) if (v.value === 0 && figureOf(ctx, v)?.value === null) problems.push(`${v.at}: carries 0 for ${v.key}, which is unknown`);
    const zero = unknown.size ? saysZero(x.claim, figures) : null;
    if (zero) problems.push(`claim: says "${zero}" about a figure that is unknown`);
    return done("diagnosis.unknown_is_not_zero", problems);
  }
  for (const { s, section, at } of statements(x)) {
    const figures = figuresOf(ctx, statementCites(s));
    const unknown = figures.find((f) => f.value === null);
    if (unknown) {
      if (!saysUnknown(s.text)) problems.push(`${at}: does not say that "${unknown.label}" is unknown`);
      const zero = saysZero(s.text, figures);
      if (zero) problems.push(`${at}: says "${zero}", but "${unknown.label}" is unknown`);
    }
    const verdict = s.findingId === null ? undefined : ctx.findings.get(s.findingId)?.verdict;
    if (verdict === "rejected") problems.push(`${at}: uses a rejected finding`);
    if (verdict === "needs_data" && (section === "saw" || section === "tryNext") && MONEY.test(clean(s.text))) problems.push(`${at}: gives a money amount from a finding that still needs data`);
  }
  return done("diagnosis.unknown_is_not_zero", problems);
}

// ----------------------------------------------------------------------- all
const ALL = [numbersRecompute, claimsCiteSource, noInventedBenchmark, statesConfidence, unknownIsNotZero];
export const checkReport = (report: Report, ctx: CheckContext): CheckResult[] => ALL.map((f) => f(report, ctx));
export const checkFinding = (content: FindingContent, ctx: CheckContext): CheckResult[] => ALL.map((f) => f(content, ctx));
