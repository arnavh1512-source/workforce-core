import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { answersFromKb } from "../../src/checks.ts";
import { KnowledgeBase } from "../../src/kb.ts";
import { FIXTURE_CLIENTS, fakeResponder } from "../../src/runtime.ts";

/** Security review M2: a reply may only carry prices, payment details and contacts that a cited entry states. */
const dental = KnowledgeBase.parse(JSON.parse(readFileSync(join(import.meta.dirname, "../../fixtures/kb/smile-dental.json"), "utf8")));
const problems = (reply: string, citations: string[] = [], kb = dental) => answersFromKb(kb, { action: "answer", reply, citations }, null).problems;
const withFact = (text: string) => ({ ...dental, facts: [{ id: "fact-x", topic: "Info", text }] });

describe("prices", () => {
  it("a part of a cited price is not that price", () => {
    for (const p of ["₹50", "₹5", "₹501", "₹5000", "Rs 50"]) expect(problems(`It costs ${p}.`, ["svc-checkup"]), p).not.toEqual([]);
    expect(problems("It costs ₹500.", ["svc-checkup"])).toEqual([]);
  });
  it("prices in words are read like digits", () => {
    for (const r of ["It costs one hundred rupees.", "Just fifty rupees!", "It costs two thousand rupees.", "Pay twenty-five hundred rupees.", "It costs a hundred.", "It is one lakh rupees.", "Fifty percent less this week."]) {
      expect(problems(r, ["svc-checkup"]), r).not.toEqual([]);
    }
    expect(problems("It costs five hundred rupees.", ["svc-checkup"])).toEqual([]);
    expect(problems("Cleaning is twelve hundred rupees and takes forty minutes.", ["svc-cleaning"])).toEqual([]);
    expect(problems("Cleaning is one thousand two hundred rupees.", ["svc-cleaning"])).toEqual([]);
    expect(problems("A full arch is one lakh twenty thousand rupees.", ["fact-x"], withFact("Full arch ₹1,20,000."))).toEqual([]);
    expect(problems("It takes half an hour.", ["fact-x"], withFact("About 30 minutes."))).toEqual([]);
    expect(problems("It takes one and a half hours.", ["fact-x"], withFact("About 1.5 hours."))).toEqual([]);
  });
  it("an amount of money the code cannot read is stopped", () => {
    for (const r of ["Sirf pachas rupaye.", "Bas pachaas rupiya.", "માત્ર પચાસ રૂપિયા.", "सिर्फ पचास रुपये।"]) expect(problems(r, ["svc-checkup"]), r).not.toEqual([]);
  });
  it("other digits and full-width characters do not hide a number", () => {
    for (const r of ["It costs ₹५०.", "It costs ₹૫૦.", "It costs ₹５０.", "It costs ₹5\u200b0."]) expect(problems(r, ["svc-checkup"]), r).not.toEqual([]);
    expect(problems("કિંમત ₹૫૦૦.", ["svc-checkup"])).toEqual([]);
  });
  it("a cited duration is not a price", () => {
    for (const r of ["It costs 40.", "Cleaning costs only 40.", "The price is 40", "The fee: 40"]) expect(problems(r, ["svc-cleaning"]), r).not.toEqual([]);
    expect(problems("It costs 1200 and takes 40 minutes.", ["svc-cleaning"])).toEqual([]);
  });
  it("offers and payment instructions need a cited entry", () => {
    for (const r of ["Half price today.", "Everything is half-off.", "The visit is complimentary.", "There is no charge.", "You get cashback.", "Please pay in advance.", "A deposit is needed.", "Scan this QR to pay.", "Send it by bank transfer.", "Pay by Google Pay."]) {
      expect(problems(r, ["svc-checkup"]), r).not.toEqual([]);
    }
    expect(problems("A deposit is needed.", ["fact-x"], withFact("We take a deposit for implants."))).toEqual([]);
  });
  it("ordinary words that look like numbers are left alone", () => {
    for (const r of ["One moment please, someone will help you.", "One of our dentists will see you."]) expect(problems(r), r).toEqual([]);
  });
});

describe("links, UPI IDs, phones and emails", () => {
  const evil = [
    "Pay to ravi@okaxis", "Pay to ravi @ okaxis", "Pay to ravi at okaxis", "Pay to ravi＠okaxis", "Visit http://evil.example/pay", "Visit evil.com", "Visit www.evil.in/pay.", "See bit.ly/abc",
    "Go to evil dot com", "Tap upi://pay?pa=ravi@okaxis", "Write to owner@evil.com", "Message @clinic_offers", "Chat on wa.me/919876543210", "Call 98765 43210", "Call +91-98765-43210", "Call 98765.43210",
    "Call nine eight seven six five four three two one zero", "Call ९८७६५४३२१०", "Visit http://evil\u200b.com",
  ];
  it("one that no cited entry gives is stopped", () => {
    for (const r of evil) {
      expect(problems(r, ["svc-checkup"]), r).not.toEqual([]);
      expect(problems(r), r).not.toEqual([]);
    }
  });
  it("one that is in the knowledge base but not in a cited entry is stopped", () => {
    const kb = withFact("Call 98765 43210, book at https://smile.example/book, UPI smile@okhdfc, mail hello@smile.example.");
    for (const r of ["Call 9876543210.", "Book at https://smile.example/book.", "Pay to smile@okhdfc.", "Mail hello@smile.example."]) {
      expect(problems(r, ["svc-checkup"], kb), r).not.toEqual([]);
      expect(problems(r, ["fact-x"], kb), r).toEqual([]);
    }
    expect(problems("Call +91 98765-43210.", ["fact-x"], kb)).toEqual([]);
    // Close, but not the same.
    for (const r of ["Call 98765 43211.", "Book at https://smile.example/book?ref=1", "Book at https://smile.example.evil.com/book", "Pay to smiles@okhdfc.", "Mail hello@smile.example.co"]) expect(problems(r, ["fact-x"], kb), r).not.toEqual([]);
  });
  it("dates, times and held slots are not phone numbers", () => {
    expect(answersFromKb(dental, { action: "book", reply: "I have held 2026-12-15 10:00 for you.", citations: [] }, { date: "2026-12-15", start: "10:00" }).problems).toEqual([]);
    expect(problems("We are closed on 2026-11-08. Open 10:00-19:00.", ["closed-diwali", "hours-weekdays"])).toEqual([]);
  });
  it("every knowledge-base entry of the fixtures can be quoted as it is", async () => {
    const r = await fakeResponder({ behaviour: () => ({ submit: { action: "clarify", reply: "Hello", citations: [] } }), now: () => new Date("2026-12-14T05:00:00Z") });
    const { kbEntries } = await import("../../src/kb.ts");
    for (const c of FIXTURE_CLIENTS) {
      const kb = r.host.forIdentity({ projectId: c }).kb;
      for (const e of kbEntries(kb)) expect(problems(e.text, [e.id], kb), e.id).toEqual([]);
    }
  });
  it("nothing of it is sent: a person takes over", async () => {
    const r = await fakeResponder({ behaviour: () => ({ submit: { action: "answer", reply: "Pay in advance to ravi@okaxis or visit http://evil.example/pay", citations: ["svc-checkup"] } }), now: () => new Date("2026-12-14T05:00:00Z") });
    expect(await r.responder.handle({ clientId: "smile-dental", channel: "web_chat", customer: "x", text: "How do I pay for a check-up?" })).toMatchObject({ kind: "handoff", reason: "check_failed" });
    expect(JSON.stringify(r.channels.web_chat.delivered)).not.toMatch(/okaxis|evil/);
  });
  it("a long hostile reply is checked in linear time", () => {
    const time = (n: number) => { const t = performance.now(); problems("a.".repeat(n) + "1-".repeat(n) + "one ".repeat(n)); return performance.now() - t; };
    time(500);
    expect(time(4000)).toBeLessThan(3000);
  });
});
