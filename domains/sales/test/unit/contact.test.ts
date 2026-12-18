import { describe, expect, it } from "vitest";
import { contactKey, dedupeKey, leadContact, maskContacts, normaliseDomain, normaliseEmail, normalisePhone } from "../../src/contact.ts";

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
    const a = contactKey("phone", "+91 98765 43210")!, b = contactKey("phone", "09876543210")!;
    expect(a).toEqual(b);
    expect(a.value).toMatch(/^[0-9a-f]{64}$/);
    expect(contactKey("email", "A@B.in")).toEqual(contactKey("email", "a@b.in"));
    expect(contactKey("domain", "https://www.b.in/x")).toEqual({ kind: "domain", value: "b.in" });
    expect(contactKey("phone", "12")).toBeNull();
  });

  it("a lead's stored contact columns never hold the raw number or email", () => {
    const c = leadContact({ phone: "+91 98765 43210", email: "owner@clinic.in", website: "https://clinic.in" });
    expect(JSON.stringify(c)).not.toMatch(/9876543210|98765|owner@/);
    expect(c).toMatchObject({ phone_last4: "3210", email_domain: "clinic.in", domain: "clinic.in" });
    expect(leadContact({})).toEqual({ phone_hash: null, phone_last4: null, email_hash: null, email_domain: null, domain: null });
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
