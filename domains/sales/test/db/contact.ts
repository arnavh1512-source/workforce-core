import { createHash } from "node:crypto";
import { ContactSecret, keyedSecret } from "../../../../src/core/keyed-hash.ts";
import { normalisePhone } from "../../../../src/ingest/values.ts";

/** Contact keys as the Sales tables expect them, for the tests of the database's own rules (the Sales engine is gone, ADR-0066). */
export { ContactSecret };

/** 32 or more random bytes in hex (`openssl rand -hex 32`). Refuses anything else; the message never holds the value. */
export const contactSecret = (raw: string | null | undefined, name = "the contact secret"): ContactSecret => keyedSecret(raw, name, "Sales does not run without it");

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

/** The lead's identity within a client: same name and city means the same business. */
export function dedupeKey(businessName: string, city: string, domain: string | null): string {
  const n = businessName.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();
  return domain ? `d:${domain}` : `n:${n}|${city.toLowerCase().trim()}`;
}

/** For tests only: anyone can read it here, so it protects nothing. */
export const SECRET = contactSecret(createHash("sha256").update("fake contact secret, tests only").digest("hex"));
