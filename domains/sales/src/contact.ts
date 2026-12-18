import { createHash } from "node:crypto";

/**
 * Contact details (Sales batch 1). The store never keeps a full phone number
 * or email: only a hash (for do-not-contact matching) and the last 4 digits or
 * the domain (for display). Normalising first means "+91 98765 43210",
 * "098765-43210" and "9876543210" are the same number.
 */
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

/** Indian numbers to +91XXXXXXXXXX; other numbers kept as +<digits>. Null if it is not a phone number. */
export function normalisePhone(raw: string): string | null {
  const plus = raw.trim().startsWith("+");
  let d = raw.replace(/\D/g, "");
  if (plus) {
    if (d.length < 8 || d.length > 15) return null;
    return `+${d}`;
  }
  if (d.startsWith("0091")) d = d.slice(4);
  else if (d.length === 12 && d.startsWith("91")) d = d.slice(2);
  else if (d.length === 11 && d.startsWith("0")) d = d.slice(1);
  if (/^[6-9]\d{9}$/.test(d)) return `+91${d}`;
  if (/^[1-9]\d{9}$/.test(d)) return `+91${d}`; // landline with STD code
  return null;
}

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

/** Phone numbers and emails masked in any text shown or logged (last 4 digits kept). */
export function maskContacts(text: string): string {
  return text
    .replace(/(?<![\w/])\+?\d[\d ()-]{7,}\d(?!\w)/g, (m) => {
      const digits = m.replace(/\D/g, "");
      return digits.length < 8 ? m : `…${digits.slice(-4)}`;
    })
    .replace(/[a-z0-9._%+-]+@([a-z0-9-]+(\.[a-z0-9-]+)+)/gi, "…@$1");
}

/** The lead's identity within a client: same name and city means the same business. */
export function dedupeKey(businessName: string, city: string, domain: string | null): string {
  const n = businessName.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();
  return domain ? `d:${domain}` : `n:${n}|${city.toLowerCase().trim()}`;
}
