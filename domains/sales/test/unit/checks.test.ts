import { describe, expect, it } from "vitest";
import type { CheckId } from "../../src/audit.ts";
import { loadOffer } from "../../src/offer.ts";
import { checkDraft, claimsSupported, hasOptOutLine, noFakePersonalisation, noFakeUrgency, type Draft, type DraftContext } from "../../src/verification/checks.ts";

/** Sales batch 4: the four draft checks, on the synthesized dental clinic. */
const AT = "2026-12-10T10:00:00Z", page = { url: "https://smiledental-ahd.in/", fetchedAt: AT };
const CHECKS: CheckId[] = ["https", "mobile_viewport", "page_title", "meta_description", "online_booking", "whatsapp_link", "hours_listed", "prices_listed", "contact_visible", "copyright_current", "structured_data", "own_ordering"];
const offer = loadOffer();
const ctx = async (): Promise<DraftContext> => ({
  businessName: "Smile Dental Care",
  audit: { pages: [page], auditedAt: AT, noSite: false, checks: CHECKS.map((id) => ({ id, result: id === "online_booking" ? "fail" as const : "pass" as const, evidence: [{ ...page, quote: "Call us to book" }], note: "" })) },
  facts: [{ id: 7, kind: "listing_rating", value: "4.6 stars from 212 reviews" }, { id: 8, kind: "owner_name", value: "Dr. Priya Shah" }],
  offer,
});
const GOOD: Draft = {
  channel: "email",
  body: "Hello Smile Dental Care team,\n\nI looked at your website and saw that patients can only book by phone; there is no online booking. I build a simple online booking page that works on phones, for ₹15,000.\n\nIf this is useful, reply and I can show you an example. If it's not relevant, just say so and I won't contact you again.\n\nYour Name, Your Studio",
  claims: [
    { text: "booking is by phone only", basis: { check: "online_booking" } },
    { text: "booking page for ₹15,000", basis: { offer: "booking-page" } },
  ],
};
const with_ = (o: Partial<Draft>): Draft => ({ ...GOOD, ...o });

describe("sales draft checks", () => {
  it("a plain, supported draft passes all four", async () => {
    expect(checkDraft(GOOD, await ctx()).map((c) => [c.check, c.ok, c.problems])).toEqual([
      ["sales.claims_supported", true, []], ["sales.no_fake_personalisation", true, []], ["sales.no_fake_urgency", true, []], ["sales.has_opt_out_line", true, []],
    ]);
  });

  it("claims_supported: prices, counts and ratings must match in full, with their sign", () => {
    const c: DraftContext = { businessName: "Clinic", audit: null, facts: [{ id: 7, kind: "listing_rating", value: "4.6 stars from 212 reviews" }], offer };
    const supported = (body: string) => claimsSupported(with_({ body, claims: [
      { text: "service", basis: { offer: "booking-page" } }, { text: "rating", basis: { fact: 7 } },
    ] }), c).ok;
    for (const body of ["Rs. 15,000, 4.6 stars from 212 reviews.", "One simple page - ₹15,000 in all.", "One simple page for 15000 rupees."]) expect(supported(body), body).toBe(true);
    for (const claim of ["₹15", "INR 150", "Rs. 1500", "₹15 lakh", "12 reviews", "6 stars", "3.6 stars", "-₹15,000", "− 212 reviews", "200-212 reviews", "₹  999", "₹−999", "12  reviews", "INR - 999"]) {
      expect(supported(`The figure is ${claim}.`), claim).toBe(false);
    }
  });

  it("claims_supported: a claim the audit did not find, an unknown fact or offer, an unsupported topic, number or promise", async () => {
    const c = await ctx();
    const p = (d: Draft) => claimsSupported(d, c).problems.join(" | ");
    expect(p(with_({ claims: [{ text: "your site is not secure", basis: { check: "https" } }, ...GOOD.claims] }))).toMatch(/check https, which the audit did not find missing/);
    expect(p(with_({ claims: [{ text: "x", basis: { fact: 999 } }, ...GOOD.claims] }))).toMatch(/fact 999/);
    expect(p(with_({ claims: [{ text: "x", basis: { offer: "free-seo" } }, ...GOOD.claims] }))).toMatch(/offer free-seo/);
    expect(p(with_({ body: `${GOOD.body}\nAlso, you don't show up on Google.` }))).toMatch(/mentions search without a claim/);
    expect(p(with_({ body: GOOD.body.replace("₹15,000", "₹9,999") }))).toMatch(/"₹9,999" is not in a cited/);
    expect(p(with_({ body: `${GOOD.body}\nYou have 212 reviews.` }))).toMatch(/"212 reviews" is not in a cited/);
    expect(claimsSupported(with_({ body: `${GOOD.body}\nYou have 212 reviews.`, claims: [...GOOD.claims, { text: "212 reviews", basis: { fact: 7 } }] }), c).ok).toBe(true);
    expect(p(with_({ body: `${GOOD.body}\nThis will double your bookings, guaranteed.` }))).toMatch(/promises a result/);
    expect(p(with_({ body: `${GOOD.body}\nWe are the best in Ahmedabad.` }))).toMatch(/promises a result/);
    expect(claimsSupported(with_({ claims: [] }), c).problems.join()).toMatch(/booking without a claim/);
    expect(claimsSupported(GOOD, { ...c, audit: null }).problems.join()).toMatch(/no audit/);
    expect(p(with_({ body: GOOD.body.replace("₹15,000", "Rs. 15,000") }))).toBe("");
  });

  it("no_fake_personalisation: never pretend a visit, a referral or a friendship; names only from the facts", async () => {
    const c = await ctx();
    for (const s of ["I visited your clinic last week.", "As a patient, I loved it.", "My friend recommended you.", "I was referred by Ravi.", "Following up on our call,", "I really liked your waiting room."]) {
      expect(noFakePersonalisation(with_({ body: `${s} ${GOOD.body}` }), c).ok, s).toBe(false);
    }
    expect(noFakePersonalisation(with_({ body: `Dear Dr. Mehta, ${GOOD.body}` }), c).problems.join()).toMatch(/Dr\. Mehta/);
    expect(noFakePersonalisation(with_({ body: `Dear Dr. Shah, ${GOOD.body}` }), c).ok).toBe(true);
  });

  it("no_fake_urgency", () => {
    for (const s of ["Only 3 slots left this month.", "Offer ends Friday.", "Act now!", "Reply within 24 hours.", "This is urgent.", "Your competitors are already doing this.", "Limited-time price."]) {
      expect(noFakeUrgency(with_({ body: `${GOOD.body} ${s}` })).ok, s).toBe(false);
    }
    expect(noFakeUrgency(GOOD).ok).toBe(true);
  });

  it("has_opt_out_line: near the end for messages; offered in a call script", () => {
    expect(hasOptOutLine(with_({ body: "Hello team, I build booking pages for clinics and could show you one example." })).ok).toBe(false);
    expect(hasOptOutLine(with_({ channel: "whatsapp", body: "Hi, I build booking pages for clinics. Reply STOP and I won't message you again." })).ok).toBe(true);
    expect(hasOptOutLine(with_({ body: `Reply STOP to opt out.\n${"Lots of text here. ".repeat(40)}` })).ok).toBe(false);
    expect(hasOptOutLine(with_({ channel: "call_script", body: "Introduce yourself. Ask if they take bookings online. If you're not interested, I won't call again." })).ok).toBe(true);
    expect(hasOptOutLine(with_({ channel: "call_script", body: "Introduce yourself. Ask if they take bookings online. Reply STOP." })).ok).toBe(false);
  });
});
