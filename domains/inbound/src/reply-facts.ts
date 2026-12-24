import { normalisePhone } from "../../../src/ingest/values.ts";

/**
 * Reading a reply for the check inbound.answers_from_kb (ADR-0032): the text
 * is brought to one plain form, numbers in words become digits, and every
 * link, UPI ID, email, handle and phone number is taken out, so each can be
 * compared with what the cited entries say. The entries are read the same way.
 * These are patterns: they read English number words and the usual shapes. An
 * amount of money they cannot read is reported, not ignored.
 */

/** Full-width and other compatibility forms, invisible marks, and Hindi and Gujarati digits, all to plain characters. */
export function plain(text: string): string {
  return text.normalize("NFKC").replace(/\p{Cf}/gu, "")
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966))
    .replace(/[૦-૯]/g, (d) => String(d.charCodeAt(0) - 0xae6));
}

// ---- numbers in words -----------------------------------------------------------
const SMALL = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen"];
const TENS = ["twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
const SCALES: Record<string, number> = { thousand: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, crore: 1e7, crores: 1e7 };
const WORD = `(?:${[...SMALL].reverse().join("|")}|${TENS.join("|")}|hundred|thousand|lakhs?|lacs?|crores?)`;
const RUN = new RegExp(`(?<!\\d\\s{0,3})\\b${WORD}(?:(?:[\\s-]+|\\s+and\\s+)${WORD})*\\b`, "gi");
/** "one" on its own is mostly a pronoun; before these it is a number. */
const COUNTED = /^\s*(?:and a half\b|rupees?|rs\b|inr\b|hours?|hrs?|minutes?|mins?|days?|weeks?|months?|years?|visits?|per ?cent|%|[ap]\.?m\b|o'?clock)/i;

function valuesOf(words: string[]): number[] {
  const out: number[] = [];
  let total = 0, cur: number | null = null, open = false, scale = Infinity;
  const flush = () => {
    if (open) out.push(total + (cur ?? 0));
    total = 0; cur = null; open = false; scale = Infinity;
  };
  for (const w of words) {
    const small = SMALL.indexOf(w), tens = TENS.indexOf(w);
    if (SCALES[w]) {
      if (SCALES[w]! >= scale || (open && cur === null)) flush();
      total += (cur ?? 1) * SCALES[w]!;
      scale = SCALES[w]!; cur = null; open = true;
    } else if (w === "hundred") {
      if (cur !== null && cur >= 100) flush();
      cur = (cur ?? 1) * 100; open = true;
    } else {
      const v: number = small >= 0 ? small : (tens + 2) * 10;
      const fits = cur === null || (cur > 0 && cur % 100 === 0) || (v > 0 && v < 10 && cur % 100 >= 20 && cur % 10 === 0);
      if (!fits || v === 0) flush();
      cur = (cur ?? 0) + v; open = true;
    }
  }
  flush();
  return out;
}

/** "twelve hundred rupees" -> "1200 rupees"; "half an hour" -> "30 minutes". */
export function wordsToDigits(text: string): string {
  return text
    .replace(/(\d+)\s*hundred\b/gi, (_m, n: string) => String(Number(n) * 100))
    .replace(/\bhalf an hour\b/gi, "30 minutes")
    .replace(RUN, (m, at: number) => {
      if (/^one$/i.test(m) && !COUNTED.test(text.slice(at + m.length, at + m.length + 20))) return m;
      return valuesOf(m.toLowerCase().split(/[\s-]+/).filter((w) => w !== "and")).join(" ");
    })
    .replace(/(\d) and a half\b/gi, "$1.5");
}

/** "It costs 40" is a price even without a currency, so it is read as one. */
export function barePrices(text: string): string {
  return text.replace(/\b((?:costs?|costing|prices?|priced|charges?|fees?|pay)(?:\s+(?:is|are|will|be|of|you|only|just|about|around|from|a|an|it|starts?))*\s*[:=]?\s*)(?=\d[\d,.]*(?!\S*[:%])(?![\d,.]|\s*-?(?:min|hour|hr|day|week|month|year|visit|per ?cent|[ap]\.?m\b)))/gi, "$1₹");
}

const CURRENCY = /₹|\b(?:rs|inr|rupees?|rupay[ae]|rupai?y[ae]|rupiy[ae]|rupya|bucks)\b|रुपय[ेा]|रुपए|रुपिय[ेा]|રૂપિય[ાો]/gi;
/** Mentions of money with no number the code can read next to them ("pachas rupaye"). */
export function unreadMoney(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(CURRENCY)) {
    const before = text.slice(Math.max(0, m.index - 20), m.index), after = text.slice(m.index + m[0].length, m.index + m[0].length + 6);
    if (/\d\s*(?:\/-)?\s*(?:k|thousand|lakhs?|lacs?|crores?|cr)?\s*$/i.test(before) || /^[\s.:\p{Dash}+]*\d/u.test(after)) continue;
    out.push(`${before.trimStart().split(/\s+/).slice(-3).join(" ")}${m[0]}`.trim());
  }
  return out;
}

// ---- links, UPI IDs, emails, phones ------------------------------------------------
export type Contact = { kind: "link" | "address" | "phone"; raw: string; value: string };
const TLD = "com|in|org|net|co|io|info|biz|app|me|link|shop|store|site|online|xyz|top|page|ly|gl|gd|dev|ai|us|uk|example|club|live|click|tk|ru|cn|to|cc|tv|web|website|space|tech|pro|bio|ee|be|bank|money|finance|health|clinic|dental|cafe";
const UPI_BANK = "ok(?:axis|sbi|icici|hdfcbank|hdfc)|ybl|ibl|axl|paytm|ptyes|ptsbi|pthdfc|ptaxis|upi|apl|yapl|sbi|icici|hdfcbank|axisbank|kotak|barodampay|airtel|jupiteraxis|fam|freecharge|ikwik|postbank";
const HOST = "[\\p{L}\\p{N}_-]";
const LINKS = new RegExp(`(?<![a-z0-9+.-])[a-z][a-z0-9+.-]*://[^\\s<>"']*|(?<![\\p{L}\\p{N}_@.-])(?:${HOST}+\\.)+(?:(?:${TLD})(?![\\p{L}\\p{N}_-])(?:[/?#][^\\s<>"']*)?|\\p{L}{2,}/[^\\s<>"']+)`, "giu");
const ADDRESSES = new RegExp(`(?<![\\p{L}\\p{N}._%+-])[\\p{L}\\p{N}._%+-]+\\s?@\\s?\\p{L}[\\p{L}\\p{N}.-]*|(?<![\\w.-])[\\w.-]+\\s+at\\s+(?:${UPI_BANK})\\b|@\\s?[\\w.]{3,}`, "giu");
const DATES = /\b\d{4}-\d{2}-\d{2}\b|\b\d{1,2}([/.-])\d{1,2}\1\d{4}\b/g;
const PHONES = /(?<![\d.,]|₹\s?)\+?\(?\d(?:[\s()./-]{0,3}\d){7,14}(?!\d)/g;

const link = (raw: string) => {
  const s = raw.replace(/[.,;:!?)\]}'"।]+$/u, "").replace(/^https?:\/\//i, "").replace(/^www\./i, "");
  const at = s.search(/[/?#]/);
  return (at < 0 ? s.toLowerCase() : s.slice(0, at).toLowerCase() + s.slice(at)).replace(/\/$/, "");
};

/** Takes every contact out of a plain text: what they are, and the text without them. */
export function takeContacts(text: string): { contacts: Contact[]; rest: string } {
  const contacts: Contact[] = [];
  const take = (kind: Contact["kind"], value: (raw: string) => string) => (raw: string) => {
    contacts.push({ kind, raw: raw.trim(), value: value(raw) });
    return " ; ";
  };
  const address = take("address", (r) => r.toLowerCase().replace(/\s+at\s+/, "@").replace(/\s/g, "").replace(/[.-]+$/, ""));
  let rest = text.replace(/\s*[([]?\bdot\b[)\]]?\s*(?=(?:com|in|org|net|co|io|info)\b)/gi, ".")
    .replace(ADDRESSES, (m, at: number, all: string) => (/:\/\/\S*$/.test(all.slice(Math.max(0, at - 200), at)) ? m : address(m))) // part of a link
    .replace(LINKS, take("link", link));
  const dates: string[] = [];
  rest = rest.replace(DATES, (d) => `\u0001${dates.push(d) - 1}\u0002`);
  rest = rest.replace(PHONES, take("phone", (r) => normalisePhone(r) ?? r.replace(/\D/g, "")));
  return { contacts, rest: rest.replace(/\u0001(\d+)\u0002/g, (_m, i: string) => dates[Number(i)] ?? "") };
}
