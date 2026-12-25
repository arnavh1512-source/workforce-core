import { csv, day, fromSmallest } from "../connectors/csv.ts";
import type { OwnerWorth, SharingCompany, WorthMonth } from "./owner.ts";

/**
 * What companies say the product was worth (ADR-0071), in words the maker may use to sell.
 * Written by rules from the numbers, never by a model. It claims nothing the numbers do not say:
 * no rounding up, no percentage, no average, no time turned into money.
 */
export const NOTE = "This is what customers told us. We did not check their books. Take it out of your sales material when a company stops sharing.";
export const UNNAMED = "A company we work with";
/** Fewer answers with something said than this is too little to sell with. */
export const ENOUGH = 5;
/** A sentence about several companies together needs this many, so that none can be told apart easily. */
export const SEVERAL = 3;

/** A whole number with the Indian grouping: 2,10,000. */
export const grouped = (n: number): string => {
  const s = String(n);
  return s.length <= 3 ? s : `${s.slice(0, -3).replace(/\B(?=(\d\d)+$)/g, ",")},${s.slice(-3)}`;
};
export const inr = (paise: number): string => `₹${grouped(Math.floor(paise / 100))}${paise % 100 ? `.${String(paise % 100).padStart(2, "0")}` : ""}`;
export const count = (n: number, one: string, many = `${one}s`): string => `${grouped(n)} ${n === 1 ? one : many}`;
/** Whole hours, rounded down; below one hour, minutes. */
export const timeText = (minutes: number): string => (minutes < 60 ? count(minutes, "minute") : count(Math.floor(minutes / 60), "hour"));

/** Whole months from `since` to `today`, both as 2026-12-24. */
export function monthsOfUse(since: string | null, today: string): number {
  if (!since) return 0;
  const [y1, m1, d1] = since.split("-").map(Number) as [number, number, number];
  const [y2, m2, d2] = today.split("-").map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y2, m2, 0)).getUTCDate();
  return Math.max(0, (y2 - y1) * 12 + (m2 - m1) - (d2 < Math.min(d1, last) ? 1 : 0));
}
export const monthsText = (n: number): string => (n < 1 ? "less than a month" : count(n, "month"));
export const today = (): string => day(Date.now());

export type Sums = { answers: number; said: number; minutes: number; savedPaise: number; earnedPaise: number };
export const sums = (months: ReadonlyArray<Sums | WorthMonth>): Sums =>
  months.reduce<Sums>((a, m) => ({ answers: a.answers + m.answers, said: a.said + m.said, minutes: a.minutes + m.minutes, savedPaise: a.savedPaise + m.savedPaise, earnedPaise: a.earnedPaise + m.earnedPaise }),
    { answers: 0, said: 0, minutes: 0, savedPaise: 0, earnedPaise: 0 });
export const totals = (w: OwnerWorth): Sums => sums(w.companies.map((c) => sums(c.months)));

/** The parts that are not zero, as one phrase. Empty if there are none. */
function worthOf(s: Sums): string {
  const parts = [
    s.minutes > 0 ? `${timeText(s.minutes)} of work saved` : "",
    s.savedPaise > 0 ? `${inr(s.savedPaise)} saved` : "",
    s.earnedPaise > 0 ? `${inr(s.earnedPaise)} brought in` : "",
  ].filter(Boolean);
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

/** `usable`: a sentence for sales. Otherwise `text` says why there is none. */
export type Offer = { usable: boolean; text: string };
export function offer(c: SharingCompany, on: string): Offer {
  const s = sums(c.months);
  if (s.said < ENOUGH) return { usable: false, text: `Too little to use yet: ${count(s.said, "answer")}.` };
  const worth = worthOf(s);
  if (!worth) return { usable: false, text: `Nothing to use yet: ${count(s.said, "answer")}, with no time or money.` };
  const who = c.mayName ? c.name.replace(/\s+/g, " ").trim() : UNNAMED;
  return { usable: true, text: `${who} has used it for ${monthsText(monthsOfUse(c.since, on))}. For ${grouped(s.said)} of ${count(s.answers, "answer")} they told us what it was worth: ${worth}.` };
}

/** Only companies that told something are counted, because the sentence says that they did. */
export function combinedSentence(w: OwnerWorth): string | null {
  const told = w.companies.map((c) => sums(c.months)).filter((s) => s.said > 0);
  const s = sums(told);
  const worth = worthOf(s);
  if (told.length < SEVERAL || s.said < ENOUGH || !worth) return null;
  return `${grouped(told.length)} companies told us what ${grouped(s.said)} of ${count(s.answers, "answer")} were worth: ${worth}.`;
}

/**
 * The list to take along. A company that may not be named is "Company 1", "Company 2" and so on:
 * after the named ones and in the order they shared, so that its place says nothing about its name.
 */
export function worthCsv(w: OwnerWorth, on: string): Buffer {
  const unnamed = w.companies.filter((c) => !c.mayName).sort((a, b) => a.sharedAt.localeCompare(b.sharedAt) || a.id.localeCompare(b.id));
  const money = (paise: number) => fromSmallest(paise, "INR");
  const rows = [...w.companies.filter((c) => c.mayName), ...unnamed].flatMap((c) => {
    const o = offer(c, on);
    const months: Array<WorthMonth | (Sums & { month: string })> = c.months.length ? c.months : [{ month: "", ...sums([]) }];
    return months.map((m) => [c.mayName ? c.name : `Company ${unnamed.indexOf(c) + 1}`, c.mayName ? "yes" : "no", c.since, monthsOfUse(c.since, on), m.month,
      m.answers, m.said, m.minutes, money(m.savedPaise), money(m.earnedPaise), o.usable ? o.text : ""]);
  });
  return csv(["Company", "May be named", "Using it since", "Months of use", "Month", "Answers", "Answers with something said", "Minutes of work saved", "Saved (INR)", "Brought in (INR)", "Sentence"], rows);
}

/** The dashboard feed's `worth` (docs/owner-dashboard.md): ids and numbers, no name and no words of a company. */
export function worthFeed(w: OwnerWorth, on: string) {
  const short = ({ minutes, ...s }: Sums) => ({ answers: s.answers, said: s.said, hours: Math.floor(minutes / 60), savedPaise: s.savedPaise, earnedPaise: s.earnedPaise });
  return {
    totals: { companies: w.companies.length, notShared: w.notShared, ...short(totals(w)) },
    companies: w.companies.map((c) => ({ company: c.id, named: c.mayName, monthsOfUse: monthsOfUse(c.since, on), ...short(sums(c.months)) })),
  };
}
export type WorthFeed = ReturnType<typeof worthFeed>;
