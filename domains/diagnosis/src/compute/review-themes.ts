import { RECORD_SCHEMAS, ofType, type RecordType, type StoredRecord } from "../records.ts";
import { ids, type ComputeFn, type ComputeResult, type Figure } from "./result.ts";

export type ReviewThemesParams = { from: string; to: string };

type Skipped = ComputeResult["skipped"];

const isDay = (d: string): boolean => {
  const t = Date.parse(`${d}T00:00:00Z`);
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === d;
};

/** Usable records of one type in id order, so input order never matters. Reasons name fields only, never their content. */
function usable<K extends Exclude<RecordType, "customer">>(records: readonly StoredRecord[], type: K, skipped: Skipped): Array<StoredRecord<K>> {
  const sorted = ofType(records, type)
    .map((r) => ({ r, tie: JSON.stringify(r) }))
    .sort((a, b) => a.r.id - b.r.id || (a.tie < b.tie ? -1 : a.tie > b.tie ? 1 : 0));
  const out: Array<StoredRecord<K>> = [];
  const seen = new Set<number>();
  for (const { r } of sorted) {
    const parsed = RECORD_SCHEMAS[type].safeParse(r.data);
    if (!parsed.success) {
      const fields = [...new Set(parsed.error.issues.map((i) => String(i.path[0] ?? "fields")))].sort();
      skipped.push({ recordId: r.id, why: `Impossible or missing value in: ${fields.join(", ")}` });
    } else if (!isDay((r.data as { date: string }).date)) skipped.push({ recordId: r.id, why: "The date is not a real calendar day" });
    else if (seen.has(r.id)) skipped.push({ recordId: r.id, why: "Another record has the same id" });
    else {
      seen.add(r.id);
      out.push(r);
    }
  }
  return out;
}
const bySkip = (a: Skipped[number], b: Skipped[number]): number => a.recordId - b.recordId || (a.why < b.why ? -1 : a.why > b.why ? 1 : 0);

/**
 * How a word reads: good, bad, or neither. "wanted" and "unwanted" are neutral
 * until negated: "no parking" is bad, "no waiting" is good.
 */
type Tone = "good" | "bad" | "neutral" | "wanted" | "unwanted";
type Theme = { key: string; name: string; words: Partial<Record<Tone, string>> };

// English, then common Hindi and Gujarati words as people type them in Latin letters.
const THEMES: Theme[] = [
  { key: "waiting", name: "waiting time", words: {
    unwanted: "wait waited waiting waits queue queues intezaar intezar intzaar intazaar",
    bad: "slow late delay delayed delays der deri modu modi",
    good: "quick quickly fast prompt promptly jaldi zaldi" } },
  { key: "staff", name: "staff", words: {
    neutral: "staff waiter waiters waitress receptionist reception manager employee employees behaviour behavior attitude vyavhar vyavahar vartan bartav",
    bad: "rude impolite unhelpful unfriendly arrogant badtameez badtamiz",
    good: "polite friendly helpful courteous" } },
  { key: "price", name: "price", words: {
    neutral: "price prices pricing cost costs charge charges bill rate rates paisa paise paisaa bhav kimat keemat kimmat daam",
    bad: "expensive costly overpriced pricey mehnga mehngi mehenga mehengi mahanga mahangi mahenga monghu monghi mongha",
    good: "cheap affordable reasonable sasta sasti saste sastu" } },
  { key: "cleanliness", name: "cleanliness", words: {
    neutral: "cleanliness hygiene washroom toilet safai swachhta",
    bad: "dirty filthy unclean unhygienic smelly ganda gandi gande gandagi gandki",
    good: "clean hygienic neat tidy spotless saaf saf swachh chokkhu chokhu chokkhi" } },
  { key: "quality", name: "food or treatment quality", words: {
    neutral: "food taste quality treatment khana khaana swad swaad jaman ilaj ilaaj",
    bad: "stale bland tasteless undercooked overcooked basi baasi",
    good: "tasty delicious yummy fresh swadisht swadishta" } },
  { key: "booking", name: "booking", words: {
    neutral: "book booked booking bookings appointment appointments reservation reservations slot slots reschedule rescheduled" } },
  { key: "location", name: "location or parking", words: {
    wanted: "parking",
    neutral: "location located traffic jagah jagya rasta rasto",
    good: "nearby nazdeek nazdik najik" } },
];
const LEXICON = new Map<string, { theme: string; tone: Tone }>();
for (const t of THEMES) for (const [tone, list] of Object.entries(t.words)) for (const w of list.split(" ")) LEXICON.set(w, { theme: t.key, tone: tone as Tone });

/** English negates before the word ("not clean"), Hindi and Gujarati after it ("saaf nahi"). */
const NOT_BEFORE = new Set("not no never without isnt wasnt arent werent dont doesnt didnt hardly cant cannot couldnt wont".split(" "));
const NOT_AFTER = new Set("nahi nahin nai nahee nathi nahoti nahotu".split(" "));
const CLAUSE_BREAK = /[.,;:!?\n\r()|/\u0964]+|\s-+\s|\b(?:but|and|aur|lekin|magar)\b/u;

type Said = { good: boolean; bad: boolean };
/** Themes one review touches. Whole words only. */
function themesIn(text: string): Map<string, Said> {
  const found = new Map<string, Said>();
  const clauses = text.normalize("NFKC").toLowerCase().replace(/[\u2019\u2018'`]/g, "").split(CLAUSE_BREAK);
  for (const clause of clauses) {
    const words = clause.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
    words.forEach((w, i) => {
      const hit = LEXICON.get(w);
      if (!hit) return;
      // "can't wait to come back" is not about waiting.
      if (w === "wait" && /^(cant|cannot)$/.test(words[i - 1] ?? "")) return;
      const before = words.slice(Math.max(0, i - 3), i);
      const negated = before.some((b, j) => NOT_BEFORE.has(b) && (before[j + 1] ?? w) !== "only") || words.slice(i + 1, i + 3).some((a) => NOT_AFTER.has(a));
      const said = found.get(hit.theme) ?? { good: false, bad: false };
      if (hit.tone === "good" || hit.tone === "bad") said[(hit.tone === "good") !== negated ? "good" : "bad"] = true;
      else if (negated && hit.tone === "wanted") said.bad = true;
      else if (negated && hit.tone === "unwanted") said.good = true;
      found.set(hit.theme, said);
    });
  }
  return found;
}

/** What reviews talk about, split by rating. No review text ever reaches the result. */
export const computeReviewThemes: ComputeFn<ReviewThemesParams> = (records, params) => {
  const { from, to } = params;
  const skipped: Skipped = [];
  const notes: string[] = [];
  const figures: Figure[] = [];
  const badParams = !isDay(from) || !isDay(to) ? "The period asked for is not made of real calendar days" : from > to ? "The period ends before it starts" : null;
  const all = usable(records, "review", skipped);
  const reviews = badParams ? [] : all.filter((r) => r.data.date >= from && r.data.date <= to);
  const none = badParams ?? (reviews.length === 0 ? `No reviews on file from ${from} to ${to}` : null);

  type Review = StoredRecord<"review">;
  // A count of zero rests on every review that was read.
  const count = (key: string, label: string, hits: readonly Review[], read: readonly Review[], unknown: string | null): void => {
    const base = { key, label, unit: "count" as const, recordIds: ids((hits.length ? hits : read).map((r) => r.id)) };
    figures.push(unknown ? { ...base, value: null, unknown } : { ...base, value: hits.length });
  };
  const SPLIT = [
    { key: "negative", name: "1 or 2 stars", has: (r: Review) => r.data.rating <= 2 },
    { key: "neutral", name: "3 stars", has: (r: Review) => r.data.rating === 3 },
    { key: "positive", name: "4 or 5 stars", has: (r: Review) => r.data.rating >= 4 },
  ];

  count("review_count", `Reviews from ${from} to ${to}`, reviews, reviews, none);
  const average = { key: "average_rating_x100", label: "Average rating in hundredths of a star (450 means 4.50 out of 5)", unit: "count" as const, recordIds: ids(reviews.map((r) => r.id)) };
  figures.push(none ? { ...average, value: null, unknown: none } : { ...average, value: Math.round((reviews.reduce((s, r) => s + r.data.rating, 0) * 100) / reviews.length) });
  for (const s of SPLIT) count(`rating:${s.key}`, `Reviews with ${s.name}`, reviews.filter(s.has), reviews, none);

  const read = reviews.filter((r) => /[\p{L}\p{N}]/u.test(r.data.text)).map((r) => ({ r, themes: themesIn(r.data.text) }));
  const readable = read.map((x) => x.r);
  const noText = none ?? (read.length === 0 ? "None of the reviews has any text" : null);
  for (const t of THEMES) {
    const hits = read.filter((x) => x.themes.has(t.key));
    const rows = hits.map((x) => x.r);
    count(`theme:${t.key}:mentions`, `Reviews that mention ${t.name}`, rows, readable, noText);
    for (const s of SPLIT) count(`theme:${t.key}:${s.key}`, `Reviews with ${s.name} that mention ${t.name}`, rows.filter(s.has), readable, noText);
    count(`theme:${t.key}:worded_bad`, `Reviews whose words on ${t.name} are bad`, hits.filter((x) => x.themes.get(t.key)!.bad).map((x) => x.r), readable, noText);
    count(`theme:${t.key}:worded_good`, `Reviews whose words on ${t.name} are good`, hits.filter((x) => x.themes.get(t.key)!.good).map((x) => x.r), readable, noText);
    if (rows.length) {
      // Lowest ratings first: those are the ones worth reading.
      const examples = [...rows].sort((a, b) => a.data.rating - b.data.rating || a.id - b.id).slice(0, 3);
      notes.push(`Example reviews on ${t.name}: records ${examples.map((r) => r.id).join(", ")}.`);
    }
  }
  if (reviews.length > read.length) notes.push(`${reviews.length - read.length} reviews have a rating but no text, so they count in ratings only.`);

  const n = read.length;
  return {
    tool: "computeReviewThemes",
    params: { from, to },
    figures,
    confidence: noText ? { level: "low", reason: noText } : { level: n < 10 ? "low" : n < 30 ? "medium" : "high", reason: `Based on ${n} review${n === 1 ? "" : "s"} with text` },
    assumptions: [
      "Themes are found by whole-word matching on a fixed list of English, Hindi and Gujarati words in Latin letters; other wording and other scripts are missed.",
      "One review can mention several themes, and can say both good and bad things about one theme.",
      "Negation is simple: a word such as not up to three words before, or nahi or nathi up to two words after.",
    ],
    skipped: skipped.sort(bySkip),
    notes,
  };
};
