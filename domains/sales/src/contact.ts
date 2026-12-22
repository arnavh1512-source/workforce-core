import { createHash } from "node:crypto";
import { normalisePhone } from "../../../src/ingest/values.ts";

/**
 * Contact details (Sales batch 1). The store never keeps a full phone number
 * or email: only a hash (for do-not-contact matching) and the last 4 digits or
 * the domain (for display). Normalising first means "+91 98765 43210",
 * "098765-43210" and "9876543210" are the same number.
 */
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export { normalisePhone };

export function normaliseEmail(raw: string): string | null {
  const e = raw.trim().toLowerCase();
  return /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(e) && e.length <= 254 ? e : null;
}

/** A host name from a URL, an email or a bare domain; "www." dropped. */
export function normaliseDomain(raw: string): string | null {
  let s = raw.trim().toLowerCase();
  if (s.includes("@")) s = s.slice(s.lastIndexOf("@") + 1);
  s = s.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").split(/[/?#:]/)[0]!.replace(/^www\./, "").replace(/\.$/, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) && s.length <= 253 ? s : null;
}

export type ContactKey = { kind: "phone" | "email" | "domain"; value: string };

/** The do-not-contact key for a raw value: a hash for phones and emails, the domain itself for domains. */
export function contactKey(kind: ContactKey["kind"], raw: string): ContactKey | null {
  if (kind === "phone") {
    const p = normalisePhone(raw);
    return p ? { kind, value: sha(`phone:${p}`) } : null;
  }
  if (kind === "email") {
    const e = normaliseEmail(raw);
    return e ? { kind, value: sha(`email:${e}`) } : null;
  }
  const d = normaliseDomain(raw);
  return d ? { kind, value: d } : null;
}

/** The contact columns of a lead, from raw values. Raw values are dropped here. */
export function leadContact(raw: { phone?: string | null; email?: string | null; website?: string | null }): {
  phone_hash: string | null; phone_last4: string | null; email_hash: string | null; email_domain: string | null; domain: string | null;
} {
  const p = raw.phone ? normalisePhone(raw.phone) : null;
  const e = raw.email ? normaliseEmail(raw.email) : null;
  return {
    phone_hash: p ? sha(`phone:${p}`) : null,
    phone_last4: p ? p.slice(-4) : null,
    email_hash: e ? sha(`email:${e}`) : null,
    email_domain: e ? normaliseDomain(e) : null,
    domain: raw.website ? normaliseDomain(raw.website) : null,
  };
}

// Digits as Indian sites write them: also Devanagari, Gujarati and full-width.
const D = "[\\d०-९૦-૯０-９]";
const GAP = "[\\s.()\\-\\u2010-\\u2015\\p{Cf}]{0,3}";
/** An Indian mobile, whatever is around it or between its digits; and any number written with a plus. */
const MOBILE = new RegExp(`(?<!${D})(?:(?:00)?91${GAP}|0${GAP})?[6-9६-९૬-૯６-９](?:${GAP}${D}){9}(?!${D})|\\+${D}(?:${GAP}${D}){7,14}(?!${D})`, "gu");
/** Any other run of 8 or more digits with spaces, dashes and brackets. */
const NUMBER = new RegExp(`(?<![\\w०-९૦-૯０-９])\\+?${D}[\\d०-९૦-૯０-９ ()-]{7,}${D}(?![\\w०-९૦-૯０-９])`, "gu");
const EMAIL = /(?<![a-z0-9._%+-])[a-z0-9._%+-]+@([a-z0-9-]+(\.[a-z0-9-]+)+)/gi;
const ISO_DATE = /((?<!\d)(?:19|20)\d{2}-[01]\d-[0-3]\d(?!\d))/;
const lastDigits = (m: string) => {
  const digits = m.match(new RegExp(D, "gu")) ?? [];
  return digits.length < 8 ? m : `…${digits.slice(-4).join("")}`;
};

/** Phone numbers and emails masked in any text shown, stored or logged (last 4 digits kept). ISO dates are left alone. */
export function maskContacts(text: string): string {
  return text.split(ISO_DATE).map((t, i) => (i % 2 ? t : t.replace(MOBILE, lastDigits).replace(NUMBER, lastDigits))).join("").replace(EMAIL, "…@$1");
}

/** A link for show or store: a number or address in it is masked, also when percent-encoded. Any other link is unchanged. */
export function maskLink(link: string): string {
  let d = link;
  for (let i = 0; i < 3; i++) d = d.replace(/%([2-7][0-9a-f])/gi, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
  const scheme = /^\s*(tel|sms|smsto|callto|fax|whatsapp|mailto):/i.exec(d)?.[1]?.toLowerCase();
  if (scheme === "mailto") return `mailto:…@${/@([a-z0-9.-]+)/i.exec(d)?.[1] ?? ""}`;
  if (scheme) return `${scheme}:…${(d.match(/\d/g) ?? []).slice(-4).join("")}`;
  let m = maskContacts(d);
  if (/(^|[/.])(wa\.me|whatsapp\.com)\//i.test(d)) m = m.replace(/\d{5,}/g, (n) => `…${n.slice(-4)}`);
  return m === d ? link : m;
}

/** The lead's identity within a client: same name and city means the same business. */
export function dedupeKey(businessName: string, city: string, domain: string | null): string {
  const n = businessName.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();
  return domain ? `d:${domain}` : `n:${n}|${city.toLowerCase().trim()}`;
}
