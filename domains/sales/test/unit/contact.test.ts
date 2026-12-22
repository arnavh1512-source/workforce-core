import { createHash } from "node:crypto";
import { inspect } from "node:util";
import { describe, expect, it } from "vitest";
import { contactKey, contactSecret, contactSecretFromEnv, dedupeKey, leadContact, maskContacts, normaliseDomain, normaliseEmail, normalisePhone } from "../../src/contact.ts";
import { FAKE_CONTACT_SECRET as SECRET } from "../../src/fakes.ts";

describe("contact normalising (Sales batch 1)", () => {
  it("one Indian number, however it is written", () => {
    for (const raw of ["+91 98765 43210", "098765-43210", "9876543210", "91 9876543210", "0091 98765 43210", "(+91) 98765-43210"]) expect(normalisePhone(raw)).toBe("+919876543210");
    expect(normalisePhone("079 2656 1234")).toBe("+917926561234");
    expect(normalisePhone("+1 415 555 0100")).toBe("+14155550100");
    for (const raw of ["12345", "abc", "0123456789", "98765432", ""]) expect(normalisePhone(raw)).toBeNull();
  });

  it("emails and domains", () => {
    expect(normaliseEmail(" Info@SmileDental.IN ")).toBe("info@smiledental.in");
    expect(normaliseEmail("not an email")).toBeNull();
    for (const raw of ["https://www.SmileDental.in/contact?x=1", "smiledental.in", "www.smiledental.in.", "info@smiledental.in", "http://smiledental.in:8080/"]) expect(normaliseDomain(raw)).toBe("smiledental.in");
    expect(normaliseDomain("localhost")).toBeNull();
  });

  it("do-not-contact keys: phones and emails are hashed; the same contact gives the same key", () => {
    const a = contactKey("phone", "+91 98765 43210", SECRET)!, b = contactKey("phone", "09876543210", SECRET)!;
    expect(a).toEqual(b);
    expect(a.value).toMatch(/^[0-9a-f]{64}$/);
    expect(contactKey("email", "A@B.in", SECRET)).toEqual(contactKey("email", "a@b.in", SECRET));
    expect(contactKey("domain", "https://www.b.in/x", SECRET)).toEqual({ kind: "domain", value: "b.in" });
    expect(contactKey("phone", "12", SECRET)).toBeNull();
  });

  it("a hash cannot be reversed by trying every number: it needs the secret (security review M7)", () => {
    const h = contactKey("phone", "9876543210", SECRET)!.value;
    // Someone with the database knows the last 4 digits and tries the rest without the secret.
    expect(h).not.toBe(createHash("sha256").update("phone:+919876543210").digest("hex"));
    const other = contactSecret("0123456789abcdef".repeat(4));
    expect(contactKey("phone", "9876543210", other)!.value).not.toBe(h);
    expect(leadContact({ phone: "9876543210", email: "a@b.in" }, other)).not.toMatchObject({ phone_hash: h });
    expect(leadContact({ email: "a@b.in" }, SECRET).email_hash).not.toBe(createHash("sha256").update("email:a@b.in").digest("hex"));
    expect(leadContact({ phone: "9876543210" }, SECRET).phone_hash).toBe(h);
  });

  it("no secret, or a weak one, means no run; there is no default, and no message shows it", () => {
    for (const bad of [undefined, "", "changeme", "a".repeat(64), "ab".repeat(32), "0123456789abcdef", `${"0123456789abcdef".repeat(4)}!`]) {
      expect(() => contactSecretFromEnv({ WF_SALES_CONTACT_KEY: bad })).toThrow(/WF_SALES_CONTACT_KEY/);
      try { contactSecretFromEnv({ WF_SALES_CONTACT_KEY: bad }); } catch (e) { if (bad) expect(String(e)).not.toContain(bad); }
    }
    expect(() => contactSecretFromEnv({})).toThrow(/WF_SALES_CONTACT_KEY/);
    for (const none of [undefined, null, "0123456789abcdef".repeat(4), {}]) {
      expect(() => leadContact({ phone: "9876543210" }, none as never)).toThrow(/secret/);
      expect(() => leadContact({}, none as never)).toThrow(/secret/);
      expect(() => contactKey("phone", "9876543210", none as never)).toThrow(/secret/);
    }
    const raw = "0123456789abcdef".repeat(4), s = contactSecretFromEnv({ WF_SALES_CONTACT_KEY: raw });
    for (const shown of [String(s), JSON.stringify({ s }), inspect(s, { showHidden: true, depth: 9 }), JSON.stringify(Object.values(s))]) expect(shown).not.toContain("0123456789");
  });

  it("a lead's stored contact columns never hold the raw number or email", () => {
    const c = leadContact({ phone: "+91 98765 43210", email: "owner@clinic.in", website: "https://clinic.in" }, SECRET);
    expect(JSON.stringify(c)).not.toMatch(/9876543210|98765|owner@/);
    expect(c).toMatchObject({ phone_last4: "3210", email_domain: "clinic.in", domain: "clinic.in" });
    expect(leadContact({}, SECRET)).toEqual({ phone_hash: null, phone_last4: null, email_hash: null, email_domain: null, domain: null });
  });

  it("masking in text keeps the last 4 digits only", () => {
    const m = maskContacts("Call +91 98765 43210 or 079-2656-1234, mail dr.shah@clinic.in. Open 10:00-19:00, since 2015.");
    expect(m).not.toMatch(/98765|2656|dr\.shah/);
    expect(m).toContain("…3210");
    expect(m).toContain("…@clinic.in");
    expect(m).toContain("10:00-19:00");
    expect(m).toContain("2015");
  });

  it("dedupe: by domain when known, else by name and city", () => {
    expect(dedupeKey("Smile Dental", "Ahmedabad", "smile.in")).toBe("d:smile.in");
    expect(dedupeKey("Smile  Dental!", "Ahmedabad ", null)).toBe(dedupeKey("smile dental", "ahmedabad", null));
  });
});
