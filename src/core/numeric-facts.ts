/**
 * Reads the numbers in a text as whole facts: amount, unit and sign. Draft
 * checks use it to ask whether a number a model wrote is one its sources
 * state. "₹120" is not "₹1200", "40 hours" is not "40 minutes", and "-₹500" is
 * not "₹500"; but "₹1,20,000" is "₹120,000", "7 pm" is "19:00", and the dash in
 * "10:00-19:00" or "Cleaning - ₹1,200" is punctuation, not a minus sign.
 */
export type NumericFact = {
  /** As written, for messages. */
  raw: string;
  kind: "money" | "number" | "time" | "date";
  /** Rupees, a plain number, minutes since midnight, or MM-DD. */
  value: string;
  minus: boolean;
  /** Canonical unit of a plain number ("%", "min", "reviews"); null when it has none. */
  unit: string | null;
  /** Year of a date, when given. */
  year: string | null;
};

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const MONTH = "(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sept?(?:ember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)\\b";
/** Digits with Western (120,000) or Indian (1,20,000) grouping, or none. */
const NUM = "(?:\\d{1,3}(?:,\\d{2,3})*,\\d{3}(?!,?\\d)|\\d+)(?:\\.\\d+)?";
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, crore: 1e7, crores: 1e7, cr: 1e7 };
const SCALES = "k|thousand|lakhs?|lacs?|crores?|cr";
const UNITS: Array<[RegExp, string]> = [
  [/^(?:%|per ?cent)$/, "%"], [/^min(?:ute)?s?$/, "min"], [/^h(?:ou)?rs?$/, "hr"], [/^days?$/, "day"],
  [/^weeks?$/, "week"], [/^months?$/, "month"], [/^y(?:ea)?rs?$/, "years"],
];
const BASE_UNITS = "minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|yrs?|per ?cent";
const GAP = "[^\\S\\r\\n]"; // white space inside one line

function pattern(nouns: readonly string[]): RegExp {
  const units = [BASE_UNITS, ...nouns].join("|");
  return new RegExp([
    `(?<iso>\\d{4}-\\d{2}-\\d{2})(?!\\d)`,
    `(?<dmy>\\d{1,2}(?<sep>[/.-])\\d{1,2}\\k<sep>\\d{4})(?!\\d)`,
    `(?<day1>\\d{1,2})(?:st|nd|rd|th)?${GAP}+(?:of${GAP}+)?(?<mon1>${MONTH})(?:\\.?,?${GAP}+(?<year1>\\d{4})(?!\\d))?`,
    `\\b(?<mon2>${MONTH})\\.?${GAP}+(?<day2>\\d{1,2})(?:st|nd|rd|th)?(?![\\d:])(?:,?${GAP}+(?<year2>\\d{4})(?!\\d))?`,
    `(?<h1>\\d{1,2})(?:[:.](?<m1>[0-5]\\d))?${GAP}*(?<ap>[ap])\\.?m\\b`,
    `(?<h2>\\d{1,2}):(?<m2>[0-5]\\d)(?!\\d)`,
    `(?:₹|\\b(?:rs\\.?|inr))${GAP}*(?<inner>[\\p{Dash}+＋﹢]${GAP}*)?(?<money1>${NUM})(?:${GAP}?(?<scale1>${SCALES})\\b)?`,
    `(?<money2>${NUM})(?:${GAP}?(?<scale2>${SCALES})\\b)?${GAP}*(?:rupees|rs|inr)\\b(?!\\.?${GAP}*\\d)`,
    `(?<num>${NUM})(?:${GAP}?(?<scale3>${SCALES})\\b)?(?:(?:${GAP}*|-)(?<unit>%|(?:${units})\\b))?`,
  ].join("|"), "giu");
}

/**
 * True when the dash before `offset` makes the number there negative. A dash
 * that joins a range or a compound word, separates a label from its value, or
 * starts a list item does not.
 */
export function minusBefore(text: string, offset: number): boolean {
  const m = /(\p{Dash})([^\S\r\n]*)$/u.exec(text.slice(0, offset));
  if (!m || /[—―⸺⸻〜〰]/u.test(m[1]!)) return false; // an em dash is never a minus sign
  const line = text.slice(0, m.index).replace(/^[\s\S]*[\r\n]/, "");
  if (!m[2]) return !/[\p{L}\p{N}%)\]]$/u.test(line); // "-5" is negative; "3-5", "B-12" and "7 pm-9 pm" are not
  const label = line.trimEnd();
  if (m[1] === "\u2212") return !/[\p{N}%)\]]$/u.test(label); // the real minus sign, unless it joins a range
  return /[:=(]$/.test(label); // "Balance: - ₹500", but not "Cleaning - ₹500" or a "- ₹500" list item
}

const amount = (digits: string, scale: string | undefined) => String(Number((Number(digits.replaceAll(",", "")) * (scale ? SCALE[scale.toLowerCase()]! : 1)).toFixed(6)));
const monthDay = (month: number, day: string) => `${String(month).padStart(2, "0")}-${day.padStart(2, "0")}`;
const clock = (h: string, m: string | undefined, ap: string | undefined) => String((ap && Number(h) <= 12 ? (Number(h) % 12) + (ap.toLowerCase() === "p" ? 12 : 0) : Number(h)) * 60 + Number(m ?? 0));

/** Every number in the text. `nouns` are extra counted things ("reviews", "patients") to read as units. */
export function numericFacts(input: string, nouns: readonly string[] = []): NumericFact[] {
  const text = input.replace(/\p{Cf}/gu, ""); // invisible marks must not hide a sign or split a number
  const re = pattern(nouns);
  const found: Array<NumericFact & { start: number; end: number; scale?: string; meridiem?: string }> = [];
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const g = m.groups!;
    let raw = m[0];
    const fact = { kind: "number" as NumericFact["kind"], value: "", minus: false, unit: null as string | null, year: null as string | null, scale: undefined as string | undefined, meridiem: undefined as string | undefined };
    if ((g.mon1 ?? g.mon2) === "may") {
      // "10 may be enough": the verb. Read the number alone.
      if (g.mon2) {
        re.lastIndex = m.index + 3;
        continue;
      }
      raw = g.day1!;
      re.lastIndex = m.index + raw.length;
      fact.value = amount(raw, undefined);
    } else if (g.iso) Object.assign(fact, { kind: "date", value: g.iso.slice(5), year: g.iso.slice(0, 4) });
    else if (g.dmy) {
      const [d, mo, y] = g.dmy.split(g.sep!) as [string, string, string]; // day first, as in India
      Object.assign(fact, { kind: "date", value: monthDay(Number(mo), d), year: y });
    } else if (g.mon1 || g.mon2) {
      Object.assign(fact, { kind: "date", value: monthDay(MONTHS.indexOf((g.mon1 ?? g.mon2)!.slice(0, 3).toLowerCase()) + 1, (g.day1 ?? g.day2)!), year: g.year1 ?? g.year2 ?? null });
    } else if (g.h1) Object.assign(fact, { kind: "time", value: clock(g.h1, g.m1, g.ap), meridiem: g.ap });
    else if (g.h2) Object.assign(fact, { kind: "time", value: clock(g.h2, g.m2, undefined) });
    else if (g.money1 ?? g.money2) {
      const scale = g.scale1 ?? g.scale2;
      Object.assign(fact, { kind: "money", value: amount((g.money1 ?? g.money2)!, scale), scale, minus: minusBefore(text, m.index) || /\p{Dash}/u.test(g.inner ?? "") });
    } else {
      const unit = g.unit?.toLowerCase();
      Object.assign(fact, { value: amount(g.num!, g.scale3), scale: g.scale3, unit: unit ? UNITS.find(([u]) => u.test(unit))?.[1] ?? unit : null, minus: minusBefore(text, m.index) });
    }
    found.push({ raw: raw.trim(), start: m.index, end: m.index + raw.length, ...fact });
  }
  for (let i = 1; i < found.length; i++) joinRange(found[i - 1]!, found[i]!, text.slice(found[i - 1]!.end, found[i]!.start));
  return found.map(({ start: _s, end: _e, scale: _c, meridiem: _m, ...fact }) => fact);
}

type Part = NumericFact & { scale?: string; meridiem?: string };
/** "₹500-800", "30 to 40 minutes", "10-11 am": what is written once belongs to both ends. */
function joinRange(a: Part, b: Part, between: string): void {
  if (!/^[^\S\r\n]*(?:\p{Dash}|to|or)[^\S\r\n]*$/iu.test(between)) return;
  const bare = (p: Part) => p.kind === "number" && p.unit === null;
  if (bare(a) && b.scale && !a.scale) a.value = amount(a.value, b.scale);
  if (a.kind === "money" && b.scale && !a.scale && bare(b)) a.value = amount(a.value, b.scale);
  // "₹500-800" is a price range; "₹1200 - 2 visits" is not.
  if (a.kind === "money" && bare(b)) b.kind = Number(b.value) > Number(a.value) ? "money" : "number";
  else if (bare(a) && b.kind === "money") a.kind = "money";
  else if (bare(a) && b.kind === "number") a.unit = b.unit;
  else if (bare(a) && b.kind === "date" && Number(a.value) <= 31) Object.assign(a, { kind: "date", value: `${b.value.slice(0, 3)}${a.value.padStart(2, "0")}`, year: b.year });
  else if (bare(a) && b.meridiem && Number(a.value) >= 1 && Number(a.value) <= 12) {
    const same = clock(a.value, undefined, b.meridiem);
    // "11-1 pm" starts in the morning.
    Object.assign(a, { kind: "time", value: Number(same) <= Number(b.value) ? same : clock(a.value, undefined, b.meridiem.toLowerCase() === "p" ? "a" : "p") });
  }
}

/** Whether a source states this number. One written without a unit claims only its value; any other must match in full. */
export function isStated(f: NumericFact, sources: readonly NumericFact[]): boolean {
  return sources.some((s) => {
    if (s.value !== f.value || s.minus !== f.minus) return false;
    if (f.kind === "number" && f.unit === null) return s.kind === "number" || s.kind === "money";
    return s.kind === f.kind && s.unit === f.unit && (s.year === f.year || s.year === null || f.year === null);
  });
}
