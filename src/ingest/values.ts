import { fromLocal } from "./time.ts";

/**
 * Indian formats in imported files (ADR-0035): amounts with Indian or western
 * digit grouping and a rupee prefix, and dates in day/month/year, named-month
 * and ISO forms. A value that could be read two ways is returned as a
 * question, never decided here. Moved from the Shopify BI importer unchanged.
 */
// ---- amounts -------------------------------------------------------------------
/** "₹1,50,000.50", "Rs. 1,500", "1500.5" -> paise. Anything else (European decimals, bad grouping, negatives) -> null. */
export function parseAmount(text: string): number | null {
  let t = text.trim().replace(/^(?:₹|rs\.?|inr)\s*/i, "").trim();
  if (t.includes(",")) {
    const western = /^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(t);
    const indian = /^\d{1,2}(?:,\d{2})*,\d{3}(?:\.\d{1,2})?$/.test(t);
    if (!western && !indian) return null;
    t = t.replace(/,/g, "");
  }
  const m = /^(\d{1,12})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
}

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
export type DateOrder = "dmy" | "mdy";
export type ParsedDate = { iso: string; order?: DateOrder } | { ambiguous: true } | { error: string };

function time(rest: string | undefined): { h: number; mi: number; s: number } | null {
  if (!rest) return { h: 0, mi: 0, s: 0 };
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?$/i.exec(rest.trim());
  if (!m) return null;
  let h = Number(m[1]);
  if (m[4]) {
    if (h < 1 || h > 12) return null;
    h = (h % 12) + (m[4].toLowerCase() === "pm" ? 12 : 0);
  }
  const mi = Number(m[2]);
  const s = Number(m[3] ?? "0");
  return h <= 23 && mi <= 59 && s <= 59 ? { h, mi, s } : null;
}
const validDay = (y: number, mo: number, d: number) => mo >= 1 && mo <= 12 && d >= 1 && d <= new Date(Date.UTC(y, mo, 0)).getUTCDate();

/**
 * Shopify ("2026-11-16 10:15:00 +0530"), ISO with a zone, YYYY-MM-DD, and Indian
 * formats: 16/11/2026, 16-11-2026, 16.11.2026, 16 Nov 2026, 16-Nov-2026, with an
 * optional time (10:15, 10:15:00, 3:30 PM). A time without a zone is the client's
 * local time. A numeric day/month that fits both orders is ambiguous unless the
 * operator chose the order.
 */
export function parseDate(text: string, timeZone: string, order?: DateOrder): ParsedDate {
  const t = text.trim();
  // No date is this long, and the patterns below take quadratic time on a long run of spaces.
  if (t.length > 100) return { error: "is not a date and time" };
  // Date silently rolls impossible days into the next month. Check the source
  // calendar date before applying an offset that can legitimately change it.
  const calendar = /^(\d{4})-(\d{2})-(\d{2})[ T]/.exec(t);
  if (calendar && !validDay(Number(calendar[1]), Number(calendar[2]), Number(calendar[3]))) {
    return { error: "is not a date and time" };
  }
  const shop = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2}) ?([+-]\d{2}):?(\d{2})$/.exec(t);
  if (shop) {
    const d = new Date(`${shop[1]}T${shop[2]}${shop[3]}:${shop[4]}`);
    return Number.isNaN(d.getTime()) ? { error: "is not a date and time" } : { iso: d.toISOString() };
  }
  if (/^\d{4}-\d{2}-\d{2}T[\d:.]+(Z|[+-]\d{2}:\d{2})$/.test(t)) {
    const d = new Date(t);
    return Number.isNaN(d.getTime()) ? { error: "is not a date and time" } : { iso: d.toISOString() };
  }
  const local = (y: number, mo: number, d: number, rest?: string): ParsedDate => {
    const tm = time(rest);
    if (!tm || !validDay(y, mo, d)) return { error: "is not a date and time" };
    return { iso: fromLocal(y, mo, d, tm.h, tm.mi, tm.s, timeZone) };
  };
  const ymd = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](.+))?$/.exec(t);
  if (ymd) return local(Number(ymd[1]), Number(ymd[2]), Number(ymd[3]), ymd[4]);
  const named = /^(\d{1,2})[ -]([A-Za-z]{3,9})[ ,-]+(\d{4})(?:[ ,]+(.+))?$/.exec(t);
  if (named) {
    const mo = MONTHS[named[2]!.toLowerCase().slice(0, named[2]!.toLowerCase().startsWith("sept") ? 4 : 3)];
    return mo ? local(Number(named[3]), mo, Number(named[1]), named[4]) : { error: "is not a date and time" };
  }
  const num = /^(\d{1,2})([/.-])(\d{1,2})\2(\d{4})(?:[ ,]+(.+))?$/.exec(t);
  if (num) {
    const a = Number(num[1]);
    const b = Number(num[3]);
    const y = Number(num[4]);
    const fitsDmy = validDay(y, b, a);
    const fitsMdy = validDay(y, a, b);
    if (!fitsDmy && !fitsMdy) return { error: "is not a date and time" };
    if (order === "dmy") return fitsDmy ? local(y, b, a, num[5]) : { error: "is not a day/month/year date" };
    if (order === "mdy") return fitsMdy ? local(y, a, b, num[5]) : { error: "is not a month/day/year date" };
    if (fitsDmy && fitsMdy && a !== b) return { ambiguous: true };
    if (fitsDmy && fitsMdy) return local(y, b, a, num[5]); // day equals month: the same date either way
    const r = fitsDmy ? local(y, b, a, num[5]) : local(y, a, b, num[5]);
    return "iso" in r ? { ...r, order: fitsDmy ? "dmy" : "mdy" } : r;
  }
  return { error: "is not a date and time" };
}

// ---- text ----------------------------------------------------------------------
/**
 * Replaces an unbroken run of more than 512 letters, digits, dots and dashes.
 * No real word, number or address is that long, and masking takes quadratic
 * time on one. Cut whole, never shortened: half a number would escape masking.
 */
export const dropLongRuns = (text: string): string => (text.length <= 512 ? text : text.replace(/[\w.-]+/g, (run) => (run.length > 512 ? "[long text left out]" : run)));

// ---- phones --------------------------------------------------------------------
/** Indian numbers to +91XXXXXXXXXX (mobile or landline with STD code); other "+" numbers kept as +<digits>. Null if not a phone number. */
export function normalisePhone(raw: string): string | null {
  const plus = raw.trim().startsWith("+");
  let d = raw.replace(/\D/g, "");
  if (plus) return d.length < 8 || d.length > 15 ? null : `+${d}`;
  if (d.startsWith("0091")) d = d.slice(4);
  else if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  return /^[1-9]\d{9}$/.test(d) ? `+91${d}` : null;
}
