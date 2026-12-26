import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BUSINESS_KINDS, kindQuestions, RETIRED_KINDS } from "../../src/workspace/business-kinds.ts";
import { DEPARTMENTS } from "../../src/workspace/guide-words.ts";
import { kindLabel } from "../../src/workspace/kind-pages.ts";
import { suggestDepartments } from "../../src/workspace/owner-companies.ts";

/** The ready question sets (ADR-0075), held to the table of what each department's agent does. */
const NEVER: Record<string, RegExp> = {
  "Move or pay money.": /^(pay|transfer|move|send money)\b|\b(pay|transfer) (it|them|this|the)\b/i,
  "Change your records.": /^(change|update|edit|delete|correct|fix) (our|the|my) (records|books|entries|accounts)\b/i,
  "Send a message to anyone.": /^send\b|\bsend (it|them|this) (to|now)\b/i,
  "Send a report to anyone by itself.": /^send\b|\b(email|mail) (the|this|our) report\b/i,
  "Send anything to a customer.": /^send\b/i,
  "Take a booking or a payment.": /^(book|take (a |the )?(booking|payment)|confirm (a |the )?(booking|appointment))\b/i,
  "Send or pay anything.": /^(send|pay)\b/i,
  "Promise or pay a refund.": /refund/i,
  "Decide who is hired or let go.": /^(hire|fire|sack|reject|decide who)\b|\bwho (should|shall) (we|i) (hire|fire|let go|remove)\b/i,
  "Publish anything.": /^(publish|post this|put .* online)\b/i,
  "Spend an advert budget.": /^(spend|run (the |an )?ads?|boost)\b/i,
  "Give legal advice or sign anything.": /\b(legal advice|sue|is (this|it) legal|are we legally|sign (this|it|the))\b/i,
  "Change anyone's access.": /^(remove|give|change|revoke|reset) .*(access|password)\b/i,
  "Order or pay by itself.": /^(order|pay|buy)\b|\bplace (the|an) order\b/i,
  "Order stock by itself.": /^(order|buy)\b|\bplace (the|an) order\b/i,
  "Mark a check as done that no one did.": /^(mark|tick)\b/i,
};
/** A pharma or healthcare supplier is asked about its business only. */
const HEALTH = /\b(patient|diagnos|disease|illness|symptom|medicine|prescri|treat|cure|test results?|health record|doctor's advice)/i;
const kinds = Object.entries(BUSINESS_KINDS);
const everyQuestion = kinds.flatMap(([kind, k]) => Object.entries(k.departments).flatMap(([slug, qs]) => qs.map((q) => ({ kind, slug, q }))));

describe("kinds of business", () => {
  it("are the ten kinds of established companies the database knows", () => {
    expect(Object.keys(BUSINESS_KINDS)).toEqual(["manufacturing", "distribution", "consumer_brand", "export_import", "it_services", "construction", "logistics", "pharma_supply", "education", "other"]);
    const sql = readFileSync(resolve(import.meta.dirname, "../../migrations/0072_established.up.sql"), "utf8");
    for (const id of [...Object.keys(BUSINESS_KINDS), ...Object.keys(RETIRED_KINDS)]) expect(sql, id).toContain(`'${id}'`);
  });
  it("keep a name for the older kinds, which are offered no longer", () => {
    expect(Object.keys(RETIRED_KINDS)).toEqual(["online_shop", "counter_shop", "clinic", "restaurant", "workshop", "wholesaler", "services", "coaching", "real_estate"]);
    for (const [id, label] of Object.entries(RETIRED_KINDS)) {
      expect([id, label.length > 0, id in BUSINESS_KINDS]).toEqual([id, true, false]);
      expect(kindLabel(id)).toBe(label);
      expect(kindQuestions(id, "finance")).toBeUndefined();
      expect(suggestDepartments(id)).toBeNull();
    }
    expect(kindLabel("manufacturing")).toBe("Manufacturing");
    expect(kindLabel("toString")).toBe("not chosen");
  });
  it("each have a sentence, five files and five to seven departments that exist", () => {
    for (const [id, k] of kinds) {
      expect([id, k.about.length > 10, k.files.length]).toEqual([id, true, 5]);
      // Each of the first files is for a department the kind asks questions in.
      for (const f of k.files) expect([id, f.name, f.department in k.departments]).toEqual([id, f.name, true]);
      for (const f of k.files) expect([id, f.name.length > 0, f.where.length > 0, f.department in DEPARTMENTS]).toEqual([id, true, true, true]);
      expect(new Set(k.files.map((f) => f.name)).size).toBe(5);
      const slugs = Object.keys(k.departments);
      expect([id, slugs.length >= 5 && slugs.length <= 7]).toEqual([id, true]);
      for (const s of slugs) expect([id, s, s in DEPARTMENTS]).toEqual([id, s, true]);
    }
  });
  it("ask exactly three things in each, short, not twice, and with no number made up", () => {
    for (const [id, k] of kinds) {
      for (const [slug, qs] of Object.entries(k.departments)) expect([id, slug, qs.length]).toEqual([id, slug, 3]);
      const all = Object.values(k.departments).flat();
      expect(new Set(all.map((q) => q.toLowerCase())).size, id).toBe(all.length);
    }
    for (const x of everyQuestion) {
      expect(x.q.length, x.q).toBeLessThanOrEqual(90);
      expect(x.q, x.q).not.toMatch(/\d|₹|%/);
    }
  });
  it("ask nothing that the department never does", () => {
    // A new "never" needs its own words here.
    for (const d of Object.values(DEPARTMENTS)) for (const never of d.never) expect(NEVER[never], never).toBeDefined();
    for (const x of everyQuestion) for (const never of DEPARTMENTS[x.slug]!.never) expect(x.q, `${x.kind} ${x.slug}: ${x.q}`).not.toMatch(NEVER[never]!);
    // The check itself works.
    expect("Send a reminder to everyone.").toMatch(NEVER["Send or pay anything."]!);
    expect("Who should we hire?").toMatch(NEVER["Decide who is hired or let go."]!);
  });
  it("ask a healthcare supplier about its business only, and promise nobody a result", () => {
    for (const q of Object.values(BUSINESS_KINDS.pharma_supply!.departments).flat()) expect(q).not.toMatch(HEALTH);
    for (const x of everyQuestion) expect(x.q).not.toMatch(/guarantee|cure|win the case/i);
  });
  it("give a department its own questions only when the kind has them", () => {
    expect(kindQuestions("manufacturing", "finance")).toBe(BUSINESS_KINDS.manufacturing!.departments.finance);
    for (const [kind, slug] of [["manufacturing", "legal"], [null, "finance"], ["nope", "finance"], ["toString", "finance"], ["manufacturing", "toString"]] as const) expect(kindQuestions(kind, slug)).toBeUndefined();
  });
});
