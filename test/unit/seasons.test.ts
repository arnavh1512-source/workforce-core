import { describe, expect, it } from "vitest";
import { FESTIVALS, festivalOn, greeting, india, mainDay, momentAt, seasonOf, TABLE_LAST_YEAR, tableWarning, type Festival } from "../../src/workspace/look/seasons.ts";

/** Seasons and festivals by the date in India (ADR-0082). */
const day = (date: string) => Date.parse(`${date}T00:00:00Z`);
const add = (date: string, n: number) => new Date(day(date) + n * 86_400_000).toISOString().slice(0, 10);

describe("the date in India", () => {
  it("turns at India's midnight, not at UTC's", () => {
    expect(india(new Date("2026-11-04T18:29:59Z"))).toEqual({ date: "2026-11-04", hour: 23 });
    expect(india(new Date("2026-11-04T18:30:00Z"))).toEqual({ date: "2026-11-05", hour: 0 });
    // Diwali 2026 is 8 November, shown from the 5th.
    expect(momentAt(new Date("2026-11-04T18:29:59Z")).festival).toBeNull();
    expect(momentAt(new Date("2026-11-04T18:30:00Z")).festival).toBe("diwali");
  });

  it("is night from 19:00 to 06:00", () => {
    const at = (time: string) => momentAt(new Date(`2026-06-10T${time}+05:30`)).night;
    expect([at("18:59:59"), at("19:00:00"), at("05:59:59"), at("06:00:00")]).toEqual([false, true, true, false]);
  });

  it("knows the five seasons, leap day included", () => {
    const seasons = ["2027-12-01", "2028-01-15", "2028-02-29", "2028-03-01", "2028-04-01", "2028-05-31", "2028-06-01", "2028-09-30", "2028-10-01", "2028-11-30"].map(seasonOf);
    expect(seasons).toEqual(["winter", "winter", "winter", "spring", "summer", "summer", "monsoon", "monsoon", "autumn", "autumn"]);
    expect(momentAt(new Date("2028-02-29T12:00:00+05:30")).date).toBe("2028-02-29");
  });

  it("answers in plain data that the town can use as it is", () => {
    expect(momentAt(new Date("2026-11-08T20:00:00+05:30"))).toEqual({ date: "2026-11-08", hour: 20, season: "autumn", festival: "diwali", theme: "diwali", activity: "diwali", night: true });
  });
});

describe("festivals", () => {
  it.each(FESTIVALS)("shows %s on its main day in each year of the table", (f: Festival) => {
    for (let year = 2026; year <= TABLE_LAST_YEAR; year++) {
      const main = mainDay(f, year)!;
      expect(main, `${f} ${year}`).toMatch(new RegExp(`^${year}-\\d\\d-\\d\\d$`));
      expect(new Date(day(main)).toISOString().slice(0, 10)).toBe(main); // a real date
      expect(festivalOn(main), `${f} ${main}`).toBe(f);
    }
  });

  // [festival, first day shown, last day shown] in 2027.
  it.each([
    ["uttarayan", "2027-01-13", "2027-01-16"], ["republic", "2027-01-24", "2027-01-26"], ["holi", "2027-03-20", "2027-03-23"], ["ugadi", "2027-04-06", "2027-04-08"],
    ["eidfitr", "2027-03-09", "2027-03-12"], ["eidadha", "2027-05-16", "2027-05-19"], ["independence", "2027-08-13", "2027-08-15"], ["rakhi", "2027-08-16", "2027-08-17"],
    ["onam", "2027-09-08", "2027-09-13"], ["janmashtami", "2027-08-24", "2027-08-26"], ["ganesh", "2027-09-03", "2027-09-07"], ["diwali", "2027-10-26", "2027-10-31"],
    ["gurunanak", "2027-11-13", "2027-11-14"], ["christmas", "2027-12-20", "2027-12-26"], ["navratri", "2027-09-30", "2027-10-08"], ["dussehra", "2027-10-09", "2027-10-10"],
  ] as Array<[Festival, string, string]>)("opens and closes %s where it says", (f, from, to) => {
    expect(festivalOn(from)).toBe(f);
    expect(festivalOn(to)).toBe(f);
    expect(festivalOn(add(from, -1))).not.toBe(f);
    expect(festivalOn(add(to, 1))).not.toBe(f);
  });

  it("crosses the year for New Year", () => {
    expect(festivalOn("2027-12-31")).toBe("newyear");
    expect(festivalOn("2028-01-02")).toBe("newyear");
    expect(festivalOn("2028-01-03")).toBeNull();
  });

  it("shows no moving festival in a year without a date, and keeps the fixed ones", () => {
    expect(mainDay("diwali", 2031)).toBeNull();
    for (let d = "2031-03-01"; d < "2031-08-01"; d = add(d, 1)) expect(festivalOn(d), d).toBeNull();
    expect(festivalOn("2031-12-25")).toBe("christmas");
  });

  it("greets in plain words", () => {
    expect(greeting(momentAt(new Date("2026-11-08T10:00:00+05:30")), "Meera")).toBe("Happy Diwali, Meera.");
    expect(greeting(momentAt(new Date("2026-12-10T08:00:00+05:30")), "Meera")).toBe("A cold morning. Here is what waits for you.");
    expect(greeting(momentAt(new Date("2026-07-10T15:00:00+05:30")), "Meera")).toBe("A rainy afternoon. Here is what waits for you.");
  });

  it("warns in words before the table of dates runs out, and fails only from July 2029", () => {
    expect(tableWarning(new Date("2029-06-01T00:00:00Z"))).toBeNull();
    expect(tableWarning(new Date("2029-07-02T00:00:00Z"))).toContain("end with 2029");
    const now = new Date();
    const warning = tableWarning(now);
    if (warning) console.warn(warning);
    if (now >= new Date("2029-07-01T00:00:00Z")) expect(warning).toBeNull();
  });
});
