/**
 * Which season, which festival, day or night (ADR-0082): plain data, no drawing, so the flat
 * pages and the town can use the same answer. Pure functions: the time is given, never read
 * here. Everything is the date in India (Asia/Kolkata). The server decides, never a web address.
 */
export const SEASONS = ["winter", "spring", "summer", "monsoon", "autumn"] as const;
export type Season = (typeof SEASONS)[number];

export const FESTIVALS = ["newyear", "uttarayan", "republic", "holi", "ugadi", "eidfitr", "eidadha", "independence", "rakhi", "onam", "janmashtami", "ganesh", "navratri", "dussehra", "diwali", "gurunanak", "christmas"] as const;
export type Festival = (typeof FESTIVALS)[number];
export type Theme = Season | Festival;
export const THEMES: readonly Theme[] = [...SEASONS, ...FESTIVALS];

/** Days shown before and after the main day; Navratri runs nine days. */
const SPREAD: Record<Festival, [before: number, after: number]> = {
  newyear: [1, 1], uttarayan: [1, 2], republic: [2, 0], holi: [2, 1], ugadi: [1, 1], eidfitr: [1, 2], eidadha: [1, 2], independence: [2, 0],
  rakhi: [2, 0], onam: [4, 1], janmashtami: [1, 1], ganesh: [1, 3], navratri: [0, 8], dussehra: [0, 1], diwali: [3, 2], gurunanak: [1, 0], christmas: [5, 1],
};

/** The same date every year (month-day). Makar Sankranti is 14 or 15 January; the window covers both. */
const FIXED: Partial<Record<Festival, string>> = { newyear: "01-01", uttarayan: "01-14", republic: "01-26", independence: "08-15", christmas: "12-25" };

/**
 * Moving festivals, looked up on 2026-12-25 from two independent calendar pages each.
 *   D  drikpanchang.com/calendars/hindu/hinducalendar.html?year=YYYY (New Delhi)
 *   P  publicholidays.in (2026 to 2028)
 *   T  truecalendar.com/public-holidays/india/2029
 *   G  the Government of India's 2026 list (cag.gov.in holiday pages, incredibleindia.gov.in)
 *   S  a web search's summary of officeholidays.com, timeanddate.com, calendardate.com,
 *      dekhopanchang.com, astrosage.com and others (the pages themselves were not all opened)
 * The Eids are set by the sighting of the moon and can move by a day. Where the sources differ it says
 * so, and the days shown (SPREAD) cover both. A festival without a date for a year is not shown that year.
 */
const MOVING: Partial<Record<Festival, Record<number, string>>> = {
  // D,G (P and some states 3 March). D,P (Government list: 23 March). D,P. D,T.
  holi: { 2026: "03-04", 2027: "03-22", 2028: "03-11", 2029: "03-01" },
  // Ugadi and Gudi Padwa. D (P: 20 March). D (P: 8 April). D,P. D,T.
  ugadi: { 2026: "03-19", 2027: "04-07", 2028: "03-27", 2029: "04-14" },
  // Moon. G,S. S (some: 9 March). S (some: 26 February). T,S (some: 14 February).
  eidfitr: { 2026: "03-21", 2027: "03-10", 2028: "02-27", 2029: "02-15" },
  // Moon. G,P (some states 28 May). P,S (some: 16 May). P,S (some: 6 May). S 24 April, T 25 April.
  eidadha: { 2026: "05-27", 2027: "05-17", 2028: "05-05", 2029: "04-24" },
  // D,P. D,P. D,P. D,T.
  rakhi: { 2026: "08-28", 2027: "08-17", 2028: "08-05", 2029: "08-23" },
  // Thiruvonam. D (P: 27 August). D,P. D,P. D,T.
  onam: { 2026: "08-26", 2027: "09-12", 2028: "09-01", 2029: "08-22" },
  // D,P. D,P (some: 24 August). D,P. D,T.
  janmashtami: { 2026: "09-04", 2027: "08-25", 2028: "08-13", 2029: "09-01" },
  // D,P. D,P. D,P. D,T.
  ganesh: { 2026: "09-14", 2027: "09-04", 2028: "08-23", 2029: "09-11" },
  // The first night. D,S. D,S (some: 1 October). D,S. D,T.
  navratri: { 2026: "10-11", 2027: "09-30", 2028: "09-19", 2029: "10-08" },
  // D,G. D,S. D,S (some: 28 or 29 September). D,T.
  dussehra: { 2026: "10-20", 2027: "10-09", 2028: "09-27", 2029: "10-16" },
  // D,G. D,S. D,S. D,T.
  diwali: { 2026: "11-08", 2027: "10-29", 2028: "10-17", 2029: "11-05" },
  // G,P. P,S. P,S. S (some: 20 November).
  gurunanak: { 2026: "11-24", 2027: "11-14", 2028: "11-02", 2029: "11-21" },
};
/** The last year every moving festival has a date for. */
export const TABLE_LAST_YEAR = 2029;

const DAY = 86_400_000;
const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" });
export function india(now: Date): { date: string; hour: number } {
  const p = Object.fromEntries(parts.formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
}

/** December to February winter, March spring, April and May summer, June to September monsoon. */
export function seasonOf(date: string): Season {
  const m = Number(date.slice(5, 7));
  return m === 12 || m <= 2 ? "winter" : m === 3 ? "spring" : m <= 5 ? "summer" : m <= 9 ? "monsoon" : "autumn";
}

const dayNumber = (date: string) => Date.parse(`${date}T00:00:00Z`) / DAY;

export function mainDay(f: Festival, year: number): string | null {
  const md = FIXED[f] ?? MOVING[f]?.[year];
  return md ? `${year}-${md}` : null;
}

/** The festival whose days hold this date; if two do, the one whose main day is nearer. */
export function festivalOn(date: string): Festival | null {
  const at = dayNumber(date);
  const year = Number(date.slice(0, 4));
  let best: { f: Festival; far: number } | null = null;
  for (const f of FESTIVALS) {
    for (const y of [year - 1, year, year + 1]) {
      const main = mainDay(f, y);
      if (!main) continue;
      const off = at - dayNumber(main);
      const [before, after] = SPREAD[f];
      // Navratri's days run forward from the first, so nearness to it means nothing: any other festival wins.
      const far = f === "navratri" ? 99 : Math.abs(off);
      if (off >= -before && off <= after && (!best || far < best.far)) best = { f, far };
    }
  }
  return best?.f ?? null;
}

/**
 * `theme` is what to show (the festival, else the season); `activity` names that day's
 * ten-second activity (ids in apps/workspace-look/DESIGN.md).
 */
export type Moment = { date: string; hour: number; season: Season; festival: Festival | null; theme: Theme; activity: Theme; night: boolean };
export function momentAt(now: Date): Moment {
  const { date, hour } = india(now);
  const season = seasonOf(date);
  const festival = festivalOn(date);
  const theme = festival ?? season;
  return { date, hour, season, festival, theme, activity: theme, night: hour >= 19 || hour < 6 };
}

const HELLO: Record<Festival, string> = {
  newyear: "Happy New Year", uttarayan: "Happy Uttarayan and Pongal", republic: "Happy Republic Day", holi: "Happy Holi", ugadi: "Happy Ugadi and Gudi Padwa",
  eidfitr: "Eid Mubarak", eidadha: "Eid Mubarak", independence: "Happy Independence Day", rakhi: "Happy Raksha Bandhan", onam: "Happy Onam",
  janmashtami: "Happy Janmashtami", ganesh: "Happy Ganesh Chaturthi", navratri: "Happy Navratri", dussehra: "Happy Dussehra", diwali: "Happy Diwali", gurunanak: "Happy Gurpurab", christmas: "Merry Christmas",
};
const WEATHER: Record<Season, string> = { winter: "A cold", spring: "A bright", summer: "A hot", monsoon: "A rainy", autumn: "A mild" };

/** One plain line for Home. */
export function greeting(m: Moment, name: string): string {
  if (m.festival) return `${HELLO[m.festival]}, ${name}.`;
  const part = m.hour >= 5 && m.hour < 12 ? "morning" : m.hour >= 12 && m.hour < 17 ? "afternoon" : m.hour >= 17 && m.hour < 21 ? "evening" : "night";
  return `${WEATHER[m.season]} ${part}. Here is what waits for you.`;
}

/** Words to say when the table of dates has under six months left. */
export function tableWarning(now: Date): string | null {
  const left = dayNumber(`${TABLE_LAST_YEAR}-12-31`) - dayNumber(india(now).date);
  return left > 183 ? null
    : `The festival dates in src/workspace/look/seasons.ts end with ${TABLE_LAST_YEAR}. Add the next years from two sources each; a year without a date shows no moving festival.`;
}
