import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { Figure } from "../../src/compute/result.ts";
import type { StoredResult } from "../../src/team/results.ts";
import { FindingContent, Report, type Statement } from "../../src/team/types.ts";
import {
  checkFinding, checkReport, claimsCiteSource, GATE_IDS, noInventedBenchmark, numbersRecompute, statesConfidence, unknownIsNotZero,
  type CheckContext, type CheckResult, type FindingForReport,
} from "../../src/verification/checks.ts";

const SOLID = randomUUID(), THIN = randomUUID(), CALC = randomUUID(), THIN_CALC = randomUUID();
const CONFIRMED = randomUUID(), CONDITIONAL = randomUUID(), NEEDS = randomUUID(), REJECTED = randomUUID(), UNSURE = randomUUID();
const fig = (key: string, value: number | null, unit: Figure["unit"], recordIds = [1, 2]): Figure => ({ key, label: `Label ${key}`, value, unit, recordIds, ...(value === null ? { unknown: "no value in the file" } : {}) });
const result = (level: "high" | "low", figures: Figure[], more: Partial<StoredResult> = {}): StoredResult => ({
  tool: "t", params: {}, figures, confidence: { level, reason: "r" }, assumptions: [], skipped: [], notes: [], ...more,
});
const RESULTS: Array<[string, StoredResult]> = [
  [SOLID, result("high", [
    fig("loss", 500_000, "paise"), fig("year", 6_000_000, "paise"), fig("net", -50_000, "paise"), fig("sold", 1200, "count"), fig("rate", 1250, "bp"),
    fig("runway", 3.5, "months"), fig("age", 14, "days"), fig("fees", null, "paise"), fig("tax", null, "paise"), fig("waste", 0, "bp"), fig("bare", 77, "count", []), fig("lost", 88, "count", [999]),
  ], { params: { deadAfterDays: 30, limit: 45, from: "2026-01-01" } })],
  [THIN, result("low", [fig("rate", 2500, "bp"), fig("visits", 8, "count"), fig("again", null, "bp")])],
  [CALC, result("high", [fig("value", 700, "paise")], { tool: "calculate", calc: { label: "x", expression: "a", unit: "paise", inputs: [{ name: "a", resultId: SOLID, key: "loss" }], assumptions: [] } })],
  [THIN_CALC, result("high", [fig("value", 900, "paise")], { tool: "calculate", calc: { label: "x", expression: "a", unit: "paise", inputs: [{ name: "a", resultId: THIN, key: "visits" }], assumptions: [] } })],
];
const ref = (key: string, resultId = SOLID) => ({ resultId, key });

const finding = (over: Partial<FindingContent> = {}): FindingContent => FindingContent.parse({
  domains: ["sales"], claim: "Cold coffee loses ₹5,000.00 a month on 1,200 cups sold.",
  figures: [{ label: "Cups", value: 1200, unit: "count", ...ref("sold") }],
  impact: { value: 500_000, period: "month", ...ref("loss") }, twelveMonthValue: { value: 6_000_000, ...ref("year") },
  whatIfs: [{ case: "weaker", value: 500_000, ...ref("loss") }], breakEven: { label: "Break even", value: 3.5, unit: "months", ...ref("runway") },
  confidence: "high", confidenceReason: "every sale has a known cost", unknowns: [], ...over,
});
const row = (id: string, verdict: FindingForReport["verdict"], content = finding()): [string, FindingForReport] => [id, { id, verdict, content }];
const context = (over: Partial<CheckContext> = {}): CheckContext => ({
  results: new Map(RESULTS), recompute: (r) => structuredClone(r), records: new Map([1, 2].map((id) => [id, { file: "sales.csv", row: id }])),
  findings: new Map([row(CONFIRMED, "confirmed"), row(CONDITIONAL, "conditional"), row(NEEDS, "needs_data"), row(REJECTED, "rejected"), row(UNSURE, "confirmed", finding({ confidence: "low" }))]),
  ...over,
});
type Section = "saw" | "uncertain" | "checkNext" | "tryNext";
const say = (text: string, cites: Statement["cites"] = [ref("loss")], over: Partial<Statement> = {}): Statement => ({ text, cites, findingId: null, ...over });
const report = (over: Partial<Report> = {}): Report => Report.parse({
  kind: "one_off", title: "Cold coffee loses ₹5,000.00 a month", asOf: "2026-10-04",
  saw: [say("Cold coffee loses ₹5,000.00 a month.", [ref("loss")], { findingId: CONFIRMED })],
  uncertain: [
    say("The delivery fees are not known: the file does not give them.", [ref("fees")]),
    say("The no-show rate is 25.00%, from only 8 visits.", [ref("rate", THIN), ref("visits", THIN)]),
    say("We could not judge the discount yet.", [], { findingId: NEEDS }),
  ],
  checkNext: [say("Ask the supplier for the milk bills.", [])], tryNext: [say("Try a smaller cup.", [], { findingId: CONFIRMED })], ...over,
});
const one = (s: Statement, section: Section = "saw") => report({ title: "Weekly look", saw: [], uncertain: [], checkNext: [], tryNext: [], [section]: [s] });

const failed = (rs: CheckResult[]) => rs.filter((r) => !r.ok).map((r) => r.check.replace("diagnosis.", ""));
/** Only this check fails, and for the reason given: a case that fails for another reason proves nothing. */
const bad = (r: CheckResult, why: RegExp) => {
  expect(r.ok).toBe(false);
  expect(r.problems.join("\n")).toMatch(why);
};
const good = (r: CheckResult) => expect(r.problems).toEqual([]);
type Case = [name: string, s: Statement, section?: Section];

describe("all five", () => {
  it("passes a good report and a good finding", () => {
    const rs = checkReport(report(), context());
    expect(rs.flatMap((r) => r.problems)).toEqual([]);
    expect(checkFinding(finding(), context()).flatMap((r) => r.problems)).toEqual([]);
    expect(rs.map((r) => r.check)).toEqual(Object.keys(GATE_IDS));
    for (const [check, gate] of Object.entries(GATE_IDS)) expect(gate).toBe(check.replace(".", "_"));
  });
  it("runs every check on a report and on a finding", () => {
    const s = say("Most cafes lose ₹9.00 a month.", [ref("fees"), ref("rate", THIN), ref("nope")]);
    expect(failed(checkReport(one(s), context()))).toEqual(["numbers_recompute", "claims_cite_source", "no_invented_benchmark", "states_confidence", "unknown_is_not_zero"]);
    const f = finding({ claim: "Most cafes lose ₹9.00.", figures: [{ label: "x", value: 0, unit: "paise", ...ref("fees") }, { label: "y", value: 2500, unit: "bp", ...ref("rate", THIN) }, { label: "z", value: 1, unit: "count", ...ref("nope") }] });
    expect(failed(checkFinding(f, context()))).toEqual(["numbers_recompute", "claims_cite_source", "no_invented_benchmark", "states_confidence", "unknown_is_not_zero"]);
  });
});

describe("numbers_recompute", () => {
  const all = [ref("loss"), ref("net"), ref("sold"), ref("rate"), ref("runway"), ref("age")];
  it.each<Case>([
    ["an invented number", say("Cold coffee loses ₹7,000.00 a month.", all)],
    ["part of a cited number", say("We sold 12 cups.", all)],
    ["the end of a cited number", say("We sold 200 cups.", all)],
    ["no thousands comma", say("We sold 1200 cups.", all)],
    ["a lost minus", say("The month ended at ₹500.00.", all)],
    ["an added minus", say("Loss: -₹5,000.00.", all)],
    ["an added minus with a space", say("Loss: - ₹5,000.00.", all)],
    ["a typographic minus", say("The change was −₹5,000.00.", all)],
    ["minus in words", say("It ended at minus ₹5,000.00.", all)],
    ["negative in words", say("It was a negative ₹5,000.00.", all)],
    ["a plus sign", say("It moved +12.50% in the month.", all)],
    ["rounded money", say("It loses ₹5,000 a month.", all)],
    ["the wrong unit", say("It loses 1,200% a month.", all)],
    ["percent in words", say("It fell 1,200 percent.", all)],
    ["rupees in words", say("It costs 1,200 rupees.", all)],
    ["Rs before a count", say("It costs Rs 1,200 now.", all)],
    ["dollars", say("It costs $1,200 now.", all)],
    ["a letter stuck on", say("It is 1,200k now.", all)],
    ["a letter before", say("It is x1,200 now.", all)],
    ["a count called weeks", say("It took 1,200 weeks.", all)],
    ["a bare number of months", say("Cash lasts 3.5 or so.", all)],
    ["months called days", say("Cash lasts 3.5 days.", all)],
    ["a decimal hidden by its point", say("It is .14 days old.", all)],
    ["a longer dotted number", say("It is 1,200.5.1 now.", all)],
    ["a digit in another script", say("We lost १२ cups.", all)],
    ["a fraction sign", say("We lost ½ of the cups.", all)],
    ["a made-up date", say("It began on 2026-13-45.", all)],
    ["a window nobody asked for", say("Unsold for 90 days.", all)],
    ["a days window written as months", say("Unsold for 30 months.", all)],
    ["a parameter that is not a window", say("There are 30 items.", all)],
    ["a parameter with no unit used as a count", say("There are 45 items.", all)],
    ["a window from a result not cited", say("Unsold for 30 days.", [ref("rate", THIN)])],
    ["two", say("There are two problems.", all)],
    ["twenty in a compound", say("About twenty-five cups.", all)],
    ["half", say("Half of the cups are wasted.", all)],
    ["double", say("Waste could double.", all)],
    ["lakh", say("It loses a lakh.", all)],
    ["crore", say("It loses crores.", all)],
    ["a number in tryNext", say("Raise the price by ₹20.00.", []), "tryNext"],
    ["a number in checkNext", say("Check the last 40 bills.", []), "checkNext"],
    ["a number for an unknown", say("Fees were ₹100.00.", [ref("fees")])],
  ])("fails: %s", (_n, s, section) => bad(numbersRecompute(one(s, section), context()), /is not a cited figure|number in words/));

  it.each<Case>([
    ["every display form", say("₹5,000.00, -₹500.00, 1,200, 12.50%, 3.5 months and 14 days.", all)],
    ["brackets and a full stop", say("The loss (₹5,000.00) came from 1,200.", all)],
    ["a dash that is not a minus", say("Cold coffee - ₹5,000.00 lost; milk—₹5,000.00.", all)],
    ["a subtraction", say("That is 12.50% minus 12.50%.", all)],
    ["a range of cited numbers", say("Between 1,200-1,200 cups.", all)],
    ["a typographic minus on a negative", say("The month ended at −₹500.00.", all)],
    ["dates", say("From 2026-01-01 to 2026-10-04, cups fell.", all)],
    ["a window", say("Unsold for 30 days.", all)],
    ["a window with a hyphen", say("A 30-day window.", all)],
    ["a window whose parameter names no unit", say("Over 45 days.", all)],
    ["one and once", say("One item was sold once.", all)],
    ["words that only contain number words", say("Often the weight and the network matter; behalf.", all)],
  ])("passes: %s", (_n, s, section) => good(numbersRecompute(one(s, section), context())));

  it("checks the title against what the statements cite", () => {
    bad(numbersRecompute(report({ title: "Save ₹9,999.00 a month" }), context()), /title/);
    good(numbersRecompute(report({ title: "Report as of 2026-10-04: 25.00% no-shows" }), context()));
  });

  const cups = one(say("We sold 1,200 cups.", [ref("sold")]));
  const changed = (over: (f: Figure) => Partial<Figure>) => context({ recompute: (r) => ({ ...r, figures: r.figures.map((f) => ({ ...f, ...over(f) })) }) });
  it("fails a cited result that does not compute to the same figure again", () => {
    bad(numbersRecompute(cups, changed((f) => ({ value: f.key === "sold" ? 1100 : f.value }))), /1,200 in the stored result but 1,100/);
    bad(numbersRecompute(cups, changed(() => ({ recordIds: [1] }))), /rests on other records/);
    bad(numbersRecompute(cups, changed(() => ({ unit: "days" }))), /computed again/);
    bad(numbersRecompute(cups, context({ recompute: (r) => ({ ...r, figures: [] }) })), /absent/);
    good(numbersRecompute(cups, changed((f) => ({ value: f.key === "loss" ? 1 : f.value }))));
  });
  it("fails when the result cannot be computed again, or the confidence was changed", () => {
    bad(numbersRecompute(cups, context({ recompute: () => null })), /cannot be computed again/);
    bad(numbersRecompute(cups, context({ recompute: () => { throw new Error("gone"); } })), /cannot be computed again/);
    bad(numbersRecompute(cups, context({ recompute: (r) => ({ ...r, confidence: { level: "low", reason: "" } }) })), /confidence behind/);
    bad(numbersRecompute(finding(), context({ recompute: () => null })), /cannot be computed again/);
  });
  it("trusts only the window the computation itself reports", () => {
    bad(numbersRecompute(one(say("Unsold for 30 days.", all)), context({ recompute: (r) => ({ ...r, params: {} }) })), /30 days/);
  });
  it("lets a comparison with own data use cited figures only", () => {
    const s = (text: string) => one(say("Better than your last month.", [ref("loss")], { comparisons: [{ text, basis: ref("rate") }] }));
    good(numbersRecompute(s("last month was 12.50%"), context()));
    bad(numbersRecompute(s("last month was 19.00%"), context()), /19\.00%/);
  });

  it.each<[string, Partial<FindingContent>, RegExp]>([
    ["a figure", { figures: [{ label: "Cups", value: 1300, unit: "count", ...ref("sold") }] }, /figure "Cups"/],
    ["a figure's unit", { figures: [{ label: "Cups", value: 1200, unit: "days", ...ref("sold") }] }, /figure "Cups"/],
    ["the impact", { impact: { value: 400_000, period: "month", ...ref("loss") } }, /impact: says/],
    ["an impact that is not money", { impact: { value: 1200, period: "month", ...ref("sold") }, twelveMonthValue: undefined }, /impact: says/],
    ["the twelve month value", { twelveMonthValue: { value: 6_000_001, ...ref("year") } }, /twelveMonthValue: says/],
    ["a what-if", { whatIfs: [{ case: "expected", value: 1, ...ref("loss") }] }, /what-if/],
    ["the break-even", { breakEven: { label: "b", value: 4, unit: "months", ...ref("runway") } }, /breakEven/],
    ["the claim", { claim: "It loses ₹5,001.00 a month." }, /claim: "₹5,001\.00"/],
    ["a yearly impact times twelve", { impact: { value: 500_000, period: "year", ...ref("loss") } }, /twelveMonthValue: should be ₹5,000\.00/],
    ["a one-off impact times twelve", { impact: { value: 500_000, period: "one_off", ...ref("loss") } }, /twelveMonthValue: should be/],
    ["a monthly impact not times twelve", { twelveMonthValue: { value: 500_000, ...ref("loss") } }, /twelveMonthValue: should be ₹60,000\.00/],
    ["a yearly value from no impact", { impact: undefined }, /no impact/],
  ])("finding fails on %s", (_n, over, why) => bad(numbersRecompute(finding(over), context()), why));
  it("finding passes with a yearly or one-off impact kept as it is, and with no money at all", () => {
    for (const period of ["year", "one_off"] as const) good(numbersRecompute(finding({ impact: { value: 500_000, period, ...ref("loss") }, twelveMonthValue: { value: 500_000, ...ref("loss") } }), context()));
    good(numbersRecompute(finding({ claim: "We sold 1,200 cups.", impact: undefined, twelveMonthValue: undefined, whatIfs: undefined, breakEven: undefined }), context()));
  });
});

describe("claims_cite_source", () => {
  it.each<Case>([
    ["an uncited claim", say("Customers love the new menu.", [])],
    ["an uncited claim in uncertain", say("Customers may be leaving.", []), "uncertain"],
    ["a figure with no records", say("There are 77.", [ref("bare")])],
    ["a record that does not exist", say("There are 88.", [ref("lost")])],
    ["a lost record next to a good one", say("There are 88.", [ref("loss"), ref("lost")])],
    ["an unknown result", say("It loses money.", [ref("loss"), ref("loss", randomUUID())])],
    ["an unknown key", say("It loses money.", [ref("loss"), ref("nope")])],
    ["an unknown result in tryNext", say("Try less.", [ref("loss", randomUUID())]), "tryNext"],
    ["an unknown finding", say("It loses money.", [ref("loss")], { findingId: randomUUID() })],
    ["a needs_data finding as an observation", say("It loses money.", [], { findingId: NEEDS })],
    ["a confirmed finding in place of a citation", say("It may lose money.", [], { findingId: CONFIRMED }), "uncertain"],
  ])("fails: %s", (_n, s, section) => bad(claimsCiteSource(one(s, section), context()), /does not exist|does not have|cites no figure/));
  it.each<Case>([
    ["a figure with no records beside one that has them", say("There are 77.", [ref("bare"), ref("loss")])],
    ["a needs_data finding in uncertain", say("We cannot tell yet.", [], { findingId: NEEDS }), "uncertain"],
    ["advice with no citation", say("Ask for the bills.", []), "checkNext"],
  ])("passes: %s", (_n, s, section) => good(claimsCiteSource(one(s, section), context())));
  it("finding needs a figure from a record, or something listed as unknown", () => {
    bad(claimsCiteSource(finding({ figures: [] }), context()), /no figure from a record/);
    bad(claimsCiteSource(finding({ figures: [{ label: "x", value: 77, unit: "count", ...ref("bare") }] }), context()), /no figure from a record/);
    bad(claimsCiteSource(finding({ unknowns: ["fees"], breakEven: { label: "x", value: 88, unit: "count", ...ref("lost") } }), context()), /record 999/);
    good(claimsCiteSource(finding({ figures: [], unknowns: ["the delivery fees"] }), context()));
  });
});

describe("no_invented_benchmark", () => {
  it.each([
    "The industry average is lower.", "This is below the BENCHMARK.", "Typical food cost is lower.", "Most clinics do better.", "Most small cafés waste less.", "Other hotels charge more.",
    "Your competitors charge more.", "This is under the market rate.", "The standard margin is higher.", "Rent should be around this.", "Best practice is weekly counts.", "Studies show guests return.",
    "Shops like yours sell more.", "That is high for this industry.", "Others in the area charge more.", "A healthy margin is higher.", "It beats the national average.", "The average cafe wastes less.", "The rule of thumb is lower.", "That is above the norm.",
  ])("fails with no comparison: %s", (text) => bad(noInventedBenchmark(one(say(text)), context()), /needs a comparison/));
  it.each([
    "Most customers came once.", "Most of the loss is milk.", "Your other shops sell more.", "Sales rose above your own average.", "The bank report shows a fee.", "Margins are thin.", "This should be about staffing, not price.", "Cash is short in the market area.",
  ])("passes with none: %s", (text) => good(noInventedBenchmark(one(say(text)), context())));

  const source = { text: "Food cost averages 31.00% (survey)", basis: { title: "NRAI report", url: "https://example.org/report" } };
  const withSource = (text: string, c: NonNullable<Statement["comparisons"]>[number] = source) => one(say(text, [ref("loss")], { comparisons: [c] }));
  it("accepts a cited result or a titled https source, and nothing less", () => {
    good(noInventedBenchmark(withSource("The industry average is lower."), context()));
    good(noInventedBenchmark(withSource("A typical month is lower.", { text: "your own months", basis: ref("rate") }), context()));
    bad(noInventedBenchmark(withSource("The industry average is lower.", { text: "x", basis: ref("nope") }), context()), /no cited result/);
    for (const basis of [{ title: "   ", url: "https://example.org/r" }, { title: "Report", url: "http://example.org/r" }, { title: "Report", url: "https://report" }]) {
      const r = one(say("The industry average is lower."));
      r.saw[0]!.comparisons = [{ text: "x", basis }]; // past the schema on purpose
      bad(noInventedBenchmark(r, context()), /titled https source/);
    }
  });
  it("lets an outside number through only where the benchmark is, and only when the source says it", () => {
    good(numbersRecompute(withSource("The industry average is 31.00%."), context()));
    bad(numbersRecompute(withSource("The industry average is 28.00%."), context()), /28\.00%/);
    bad(numbersRecompute(withSource("The industry average is lower. Your cost is 31.00%."), context()), /31\.00%/);
    bad(numbersRecompute(one(say("The industry average is 31.00%.")), context()), /31\.00%/);
  });
  it("checks the title and a finding's claim, action and reason", () => {
    bad(noInventedBenchmark(report({ title: "Below the industry average" }), context()), /title/);
    good(noInventedBenchmark({ ...withSource("The industry average is lower."), title: "Below the industry average" }, context()));
    bad(noInventedBenchmark(finding({ claim: "Most cafes lose less." }), context()), /claim/);
    bad(noInventedBenchmark(finding({ recommendedAction: "Match the market rate." }), context()), /recommendedAction/);
    bad(noInventedBenchmark(finding({ confidenceReason: "typical for the trade" }), context()), /confidenceReason/);
    good(noInventedBenchmark(finding({ claim: "Most cafes lose less.", comparisons: [source] }), context()));
  });
});

describe("states_confidence", () => {
  const thin = [ref("rate", THIN)];
  it.each<Case>([
    ["thin data stated as certain", say("Patients miss 25.00% of visits.", thin)],
    ["in tryNext too", say("Cut the 25.00% of missed visits.", thin), "tryNext"],
    ["a thin margin is not a caveat", say("The margin is thin at 25.00%.", thin)],
    ["only with a percentage is not a caveat", say("Only 25.00% came back.", thin)],
    ["a caveat undone", say("From only 8 visits, 25.00% definitely miss.", thin)],
    ["a calculation on thin data", say("It costs ₹9.00.", [ref("value", THIN_CALC)])],
    ["a comparison with thin data", say("Better than before.", [ref("loss")], { comparisons: [{ text: "before", basis: ref("rate", THIN) }] })],
    ["a low-confidence finding", say("It loses ₹5,000.00.", [ref("loss")], { findingId: UNSURE })],
    ["a conditional finding", say("It loses ₹5,000.00.", [ref("loss")], { findingId: CONDITIONAL })],
    ["unknown said beside a thin number", say("25.00% miss; the reason is unknown.", thin)],
  ])("fails: %s", (_n, s, section) => bad(statesConfidence(one(s, section), context()), /how sure|says "definitely"/));
  it.each<Case>([
    ...["There are few visits: 25.00% missed.", "25.00% missed, but there are too few to judge.", "25.00% missed, a small sample.", "25.00% missed, on limited data.", "25.00% missed, from only 8 visits.", "25.00% missed, with low confidence.",
      "25.00% missed; this is not certain.", "An early sign: 25.00% missed.", "25.00% missed, but the data is thin.", "25.00% missed. We cannot say this for certain; it rests on a small sample."].map((t): Case => [t, say(t, thin)]),
    ["a condition", say("It loses ₹5,000.00. This holds only if the bills are complete.", [ref("loss")], { findingId: CONDITIONAL })],
    ["solid data", say("It definitely loses ₹5,000.00.", [ref("loss")])],
    ["a calculation on solid data", say("It costs ₹7.00.", [ref("value", CALC)])],
    ["an unknown from thin data", say("The return rate cannot be worked out.", [ref("again", THIN)]), "uncertain"],
  ])("passes: %s", (_n, s, section) => good(statesConfidence(one(s, section), context())));
  it("finding on thin data may not claim high confidence", () => {
    const figures: FindingContent["figures"] = [{ label: "x", value: 2500, unit: "bp", ...ref("rate", THIN) }];
    bad(statesConfidence(finding({ figures }), context()), /claims high confidence/);
    good(statesConfidence(finding({ figures, confidence: "medium" }), context()));
  });
});

describe("unknown_is_not_zero", () => {
  const fees = [ref("fees")];
  it.each<Case>([
    ["unknown as zero", say("Delivery fees are zero.", fees)],
    ["unknown and zero", say("Fees are not recorded, so they are zero.", fees)],
    ["unknown and nil", say("Fees are unknown: nil.", fees)],
    ["unknown and none", say("Fees are not recorded; there were none.", fees)],
    ["unknown and no cost", say("Fees are not recorded, so there is no cost.", fees)],
    ["unknown and nothing", say("Fees are not recorded, so you pay nothing.", fees)],
    ["unknown and ₹0", say("Fees are not recorded: ₹0.", fees)],
    ["unknown and 0%", say("Fees are unknown, about 0%.", fees)],
    ["unknown and ₹0.00", say("Fees are unknown, ₹0.00.", fees)],
    ["unknown left out", say("Delivery works well.", fees)],
    ["not unknown", say("Fees are not unknown.", fees)],
    ["unknown left out in tryNext", say("Drop the delivery app.", fees), "tryNext"],
  ])("fails: %s", (_n, s, section) => bad(unknownIsNotZero(one(s, section), context()), /unknown/));
  it.each<Case>([
    ...["Fees are unknown.", "Fees are not known.", "Fees are not recorded.", "The fees are missing from the file.", "Fees cannot be worked out.", "Fees can’t be worked out.",
      "Fees are unknown, not zero.", "The fees are not recorded; that does not mean zero.", "No cost is recorded, so the fees are not known.", "None of the bills give a fee, so it is unknown.", "Nothing is recorded about fees."].map((t): Case => [t, say(t, fees)]),
    ["a real zero beside an unknown", say("Waste was 0.00%; fees are unknown.", [ref("waste"), ...fees])],
    ["a real zero", say("Waste was zero.", [ref("waste")])],
  ])("passes: %s", (_n, s, section) => good(unknownIsNotZero(one(s, section), context())));

  it("keeps a needs_data finding's money out of saw and tryNext", () => {
    const s = say("It may lose ₹5,000.00.", [ref("loss")], { findingId: NEEDS });
    for (const section of ["saw", "tryNext"] as const) bad(unknownIsNotZero(one(s, section), context()), /still needs data/);
    bad(unknownIsNotZero(one({ ...s, text: "It may lose Rs. 5000." }), context()), /still needs data/);
    good(unknownIsNotZero(one(s, "uncertain"), context()));
    good(unknownIsNotZero(one({ ...s, text: "The bills are incomplete." }), context()));
  });
  it("never uses a rejected finding", () => {
    for (const section of ["saw", "uncertain", "checkNext", "tryNext"] as const) bad(unknownIsNotZero(one(say("It loses money.", [ref("loss")], { findingId: REJECTED }), section), context()), /rejected/);
  });
  it("finding lists every unknown it cites and never carries 0 for one", () => {
    const zero: FindingContent["figures"] = [{ label: "Fees", value: 0, unit: "paise", ...ref("fees") }];
    bad(unknownIsNotZero(finding({ figures: zero, unknowns: ["the fees"] }), context()), /carries 0/);
    bad(unknownIsNotZero(finding({ impact: { value: 0, period: "month", ...ref("fees") }, unknowns: ["the fees"] }), context()), /impact: carries 0/);
    const both = [{ text: "fees", basis: ref("fees") }, { text: "tax", basis: ref("tax") }];
    bad(unknownIsNotZero(finding({ comparisons: both, unknowns: ["the fees"] }), context()), /lists 1 unknown/);
    bad(unknownIsNotZero(finding({ comparisons: both, unknowns: ["the fees", "The fees"] }), context()), /lists 1 unknown/);
    bad(unknownIsNotZero(finding({ comparisons: both, unknowns: ["the fees", "the tax"], claim: "There is no cost for delivery." }), context()), /claim: says/);
    good(unknownIsNotZero(finding({ comparisons: both, unknowns: ["the fees", "the tax"] }), context()));
    good(unknownIsNotZero(finding({ figures: [{ label: "Waste", value: 0, unit: "bp", ...ref("waste") }] }), context()));
  });
});

describe("trial lengths and own data", () => {
  it("how long to try something is advice in a suggestion, but a number anywhere else", () => {
    for (const t of ["Try a higher price for two weeks.", "Send reminders for 21 days and compare.", "Keep a waste log for the next six months."]) {
      for (const section of ["tryNext", "checkNext"] as const) good(numbersRecompute(one(say(t, []), section), context()));
      bad(numbersRecompute(one(say(t, [ref("loss")]), "saw"), context()), /is not a cited figure|number in words/);
    }
    bad(numbersRecompute(one(say("Try it for two weeks to save ₹9,000.00.", []), "tryNext"), context()), /9,000/);
    bad(numbersRecompute(one(say("You will double sales for two weeks.", []), "tryNext"), context()), /double/);
  });
  it("the client's own data cannot stand in for an industry figure, but can for its own typical month", () => {
    const own = { text: "your own months", basis: ref("rate") };
    for (const t of ["The industry average is lower.", "Most clinics do better.", "Your competitors charge more."]) bad(noInventedBenchmark(one(say(t, [ref("rate")], { comparisons: [own] })), context()), /other businesses/);
    good(noInventedBenchmark(one(say("A typical month is lower.", [ref("rate")], { comparisons: [own] })), context()));
    good(noInventedBenchmark(one(say("The industry average is lower.", [ref("rate")], { comparisons: [own, { text: "survey", basis: { title: "Dental survey 2026", url: "https://example.org/survey" } }] })), context()));
  });
});
