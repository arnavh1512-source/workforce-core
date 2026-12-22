import { createHmac } from "node:crypto";
import { inspect } from "node:util";
import { normalisePhone } from "../../../src/ingest/values.ts";

/**
 * Contact details (Sales batch 1). The store never keeps a full phone number
 * or email: only a keyed hash (for do-not-contact matching) and the last 4
 * digits or the domain (for display). There are few enough phone numbers to
 * try them all, so a plain hash next to the last 4 digits gives the number
 * back in under a second; the key stops that as long as it is kept away from
 * the database. Normalising first means "+91 98765 43210",
 * "098765-43210" and "9876543210" are the same number.
 */
export const CONTACT_KEY_ENV = "WF_SALES_CONTACT_KEY";

/** The key for contact hashes. It never prints, serialises or lists its value. */
export class ContactSecret {
  readonly #key: Buffer;
  constructor(hexKey: string) {
    this.#key = Buffer.from(hexKey, "hex");
  }
  hash(text: string): string {
    return createHmac("sha256", this.#key).update(text).digest("hex");
  }
  toString(): string {
    return "[contact secret]";
  }
  toJSON(): string {
    return this.toString();
  }
  [inspect.custom](): string {
    return this.toString();
  }
}

/** 32 or more random bytes in hex (`openssl rand -hex 32`). Refuses anything else; the message never holds the value. */
export function contactSecret(raw: string | null | undefined, name = "the contact secret"): ContactSecret {
  const v = (raw ?? "").trim();
  if (!/^(?:[0-9a-f]{2}){32,}$/i.test(v) || new Set(v.toLowerCase()).size < 8) throw new Error(`${name} must be set to at least 32 random bytes in hex; Sales does not run without it`);
  return new ContactSecret(v);
}

/**
 * From configuration. There is no default. Keep it out of the database and its
 * backups, and never lose or change it once real leads exist: hashes made with
 * another key match nothing, so "do not contact" entries for a phone or an
 * email would stop working.
 */
export const contactSecretFromEnv = (env: Record<string, string | undefined> = process.env): ContactSecret => contactSecret(env[CONTACT_KEY_ENV], CONTACT_KEY_ENV);

const hashWith = (secret: ContactSecret) => {
  if (!(secret instanceof ContactSecret)) throw new Error("contacts are not hashed without the contact secret");
  return (s: string) => secret.hash(s);
};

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

/** The do-not-contact key for a raw value: a keyed hash for phones and emails, the domain itself for domains. */
export function contactKey(kind: ContactKey["kind"], raw: string, secret: ContactSecret): ContactKey | null {
  const hash = hashWith(secret);
  if (kind === "phone") {
    const p = normalisePhone(raw);
    return p ? { kind, value: hash(`phone:${p}`) } : null;
  }
  if (kind === "email") {
    const e = normaliseEmail(raw);
    return e ? { kind, value: hash(`email:${e}`) } : null;
  }
  const d = normaliseDomain(raw);
  return d ? { kind, value: d } : null;
}

/** The contact columns of a lead, from raw values. Raw values are dropped here. */
export function leadContact(raw: { phone?: string | null; email?: string | null; website?: string | null }, secret: ContactSecret): {
  phone_hash: string | null; phone_last4: string | null; email_hash: string | null; email_domain: string | null; domain: string | null;
} {
  const hash = hashWith(secret);
  const p = raw.phone ? normalisePhone(raw.phone) : null;
  const e = raw.email ? normaliseEmail(raw.email) : null;
  return {
    phone_hash: p ? hash(`phone:${p}`) : null,
    phone_last4: p ? p.slice(-4) : null,
    email_hash: e ? hash(`email:${e}`) : null,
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
