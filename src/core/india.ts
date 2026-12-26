/** ADR-0091: the software tells time as India does (Asia/Kolkata), whatever the machine's own zone. */
export const INDIA = "Asia/Kolkata";
const DAY = new Intl.DateTimeFormat("en-CA", { timeZone: INDIA, year: "numeric", month: "2-digit", day: "2-digit" });
const DATE = new Intl.DateTimeFormat("en-GB", { timeZone: INDIA, day: "numeric", month: "short", year: "numeric" });
const CLOCK = new Intl.DateTimeFormat("en-GB", { timeZone: INDIA, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
type At = string | number | Date;

/** The day in India, as 2026-12-26. */
export const indiaDay = (at: At = new Date()): string => DAY.format(new Date(at));
/** The time of day in India, as 13:16. */
export const indiaClock = (at: At = new Date()): string => CLOCK.format(new Date(at));
/** A time as a person reads it: 26 Dec 2026, 13:16. */
export const indiaTime = (at: At): string => `${DATE.format(new Date(at))}, ${indiaClock(at)}`;
