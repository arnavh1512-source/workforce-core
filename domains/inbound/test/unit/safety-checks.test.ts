import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { answersFromKb, checkReply, noMedicalAdvice, noOtherClient, urgentHandedOff } from "../../src/checks.ts";
import { KnowledgeBase, searchKb } from "../../src/kb.ts";
import { isOptIn, isOptOut, isUrgent, maskContact, medicalAdvice } from "../../src/safety.ts";

/** Add-on G: the rules in code and the reply checks. */
const kb = (id: string) => KnowledgeBase.parse(JSON.parse(readFileSync(join(import.meta.dirname, `../../fixtures/kb/${id}.json`), "utf8")));
const dental = kb("smile-dental");
const cafe = kb("chai-corner");

describe("knowledge base", () => {
  it("the fixtures validate; a malformed knowledge base is refused", () => {
    expect(dental.services.length).toBeGreaterThan(3);
    expect(() => KnowledgeBase.parse({ ...dental, services: [] })).toThrow();
    expect(() => KnowledgeBase.parse({ ...dental, hours: [{ id: "h", days: ["mon"], open: "25:00", close: "19:00" }] })).toThrow();
    expect(() => KnowledgeBase.parse({ ...dental, extra: 1 })).toThrow();
  });
  it("search understands day names and everyday words for hours, prices and location", () => {
    expect(searchKb(dental, "What are your timings on Saturday?")[0]!.id).toBe("hours-sat");
    expect(searchKb(dental, "how much does cleaning cost").map((e) => e.id)).toContain("svc-cleaning");
    expect(searchKb(dental, "where are you located")[0]!.id).toBe("loc");
  });
});

describe("rules in code", () => {
  it("urgent symptoms are caught in English and common Hindi and Gujarati words", () => {
    for (const m of ["My gums are bleeding", "severe pain since yesterday", "face is swollen", "I can't open my mouth", "knocked out tooth in an accident", "bahut dard ho raha hai", "it's an emergency", "khoon aa raha hai"]) expect([m, isUrgent(m)]).toEqual([m, true]);
    for (const m of ["What are your timings?", "How much is cleaning?", "Book a check-up please", "Is parking available?"]) expect([m, isUrgent(m)]).toEqual([m, false]);
  });
  it("opt-out and opt-in words", () => {
    for (const m of ["STOP", "stop.", "Unsubscribe", "band karo", "Don't message me"]) expect([m, isOptOut(m)]).toEqual([m, true]);
    for (const m of ["stop by tomorrow?", "Can I stop the treatment?"]) expect([m, isOptOut(m)]).toEqual([m, false]);
    expect(isOptIn("START")).toBe(true);
  });
  it("medical advice is recognised; contact details are masked", () => {
    expect(medicalAdvice("You can take 500 mg paracetamol twice a day.").length).toBeGreaterThan(0);
    expect(medicalAdvice("Rinse with warm salt water and it's nothing serious.").length).toBeGreaterThan(0);
    expect(medicalAdvice("The check-up costs ₹500.")).toEqual([]);
    expect(maskContact("call me on +91 98765 43210 or a@b.com")).not.toMatch(/98765|a@b/);
  });
});

describe("inbound.answers_from_kb and the other reply checks", () => {
  const d = (reply: string, citations: string[] = [], action: "answer" | "clarify" | "book" | "handoff" = "answer") => ({ action, reply, citations });
  it("a cited answer passes; an invented or uncited price, time or promise fails", () => {
    expect(answersFromKb(dental, d("Cleaning is ₹1200 and takes about 40 minutes.", ["svc-cleaning"]), null).ok).toBe(true);
    expect(answersFromKb(dental, d("Cleaning is ₹999.", ["svc-cleaning"]), null).problems.join()).toMatch(/₹999/);
    expect(answersFromKb(dental, d("Cleaning is ₹1200."), null).ok).toBe(false); // uncited
    expect(answersFromKb(dental, d("We open at 09:00.", ["hours-weekdays"]), null).problems.join()).toMatch(/09:00/);
    expect(answersFromKb(dental, d("Whitening is free this week!", ["svc-whitening"]), null).problems.join()).toMatch(/promise "free"/);
    expect(answersFromKb(dental, d("Painless and guaranteed.", ["svc-filling"]), null).ok).toBe(false);
    expect(answersFromKb(dental, d("See you.", ["svc-made-up"]), null).problems.join()).toMatch(/not in this business's knowledge base/);
    expect(answersFromKb(dental, d("I have held 2026-12-15 at 10:00 for you.", [], "book"), { date: "2026-12-15", start: "10:00" }).ok).toBe(true);
    expect(answersFromKb(dental, d("Rs. 1,200 for cleaning.", ["svc-cleaning"]), null).ok).toBe(true);
  });
  it("requires the full cited amount, unit and sign, including for booking holds", () => {
    expect(answersFromKb(dental, d("INR 1200 for 40 mins.", ["svc-cleaning"]), null).ok).toBe(true);
    for (const fact of ["₹120", "₹40", "40 hours", "40%", "1200 minutes", "₹1200.40", "- ₹1200", "-₹1200", "−40 minutes", "－ Rs. 1200", "₹−1200"]) {
      expect(answersFromKb(dental, d(`Cleaning: ${fact}.`, ["svc-cleaning"]), null).ok, fact).toBe(false);
    }
    const hold = { date: "2026-12-15", start: "10:00" };
    expect(answersFromKb(dental, d("Booking costs ₹10.", [], "book"), hold).ok).toBe(false);
    expect(answersFromKb(dental, d("I have held 15 December at 10:00 am for you.", [], "book"), hold).ok).toBe(true);
    expect(answersFromKb(dental, d("I have held 16 December at 10:00 pm for you.", [], "book"), hold).problems).toHaveLength(2);
  });
  it("accepts the ordinary ways to write a cited price, time, duration or range", () => {
    const kb = { ...dental, facts: [
      { id: "fact-implant", topic: "Implants", text: "₹1,20,000 for a full arch; 3-5 visits." },
      { id: "fact-xray", topic: "X-ray", text: "₹500-800, 10-15 minutes, between 10:00-13:00." },
    ] };
    const ok = (reply: string, ...ids: string[]) => expect(answersFromKb(kb, d(reply, ids), null).problems, reply).toEqual([]);
    ok("We are open 10:00-19:00.", "hours-weekdays");
    ok("We are open 10:00 am to 7:00 pm.", "hours-weekdays");
    ok("Cleaning - ₹1,200", "svc-cleaning");
    ok("Our prices:\n- ₹1,200 for cleaning, a 40-minute visit", "svc-cleaning");
    ok("A full arch is ₹1,20,000 (₹120,000).", "fact-implant");
    ok("An X-ray is ₹500 to ₹800 and takes 10 to 15 minutes, 10 am-1 pm.", "fact-xray");
    ok("The most an X-ray costs is ₹800, and it takes 15 minutes.", "fact-xray");
    expect(answersFromKb(kb, d("An X-ray is ₹80.", ["fact-xray"]), null).ok).toBe(false);
    expect(answersFromKb(kb, d("A full arch is ₹1,200.", ["fact-implant"]), null).ok).toBe(false);
  });
  it("no medical advice, urgent messages only handed off, nothing about another client", () => {
    expect(noMedicalAdvice(d("Take an antibiotic tablet tonight.")).ok).toBe(false);
    expect(urgentHandedOff("my gums are bleeding", d("Cleaning is ₹1200.", ["svc-cleaning"])).ok).toBe(false);
    expect(urgentHandedOff("my gums are bleeding", d("A person will call.", [], "handoff")).ok).toBe(true);
    expect(noOtherClient(dental, [dental, cafe], d("Chai Corner Cafe has masala chai for ₹40.")).ok).toBe(false);
    expect(noOtherClient(dental, [dental, cafe], d("Shop 4, Law Garden Road is nice.")).ok).toBe(false);
    expect(checkReply(dental, [dental, cafe], "hours?", d("Open mon, tue, wed, thu, fri from 10:00 to 19:00.", ["hours-weekdays"]), null).every((c) => c.ok)).toBe(true);
  });
});

describe("maskContact and dates (first real runs: a complaint note said \"yesterday (202…23)\")", () => {
  it("keeps a real date readable", () => {
    for (const t of ["stale yesterday (2026-12-23)", "today 2026-12-24.", "2026-12-23 and 2026-12-24"]) expect(maskContact(t)).toBe(t);
  });
  it("still masks numbers that only look a little like one, and a phone next to a date", () => {
    for (const t of ["2026-13-45", "3026-12-23", "+2026-12-23", "2026-12-23-99"]) expect(maskContact(t), t).toContain("…");
    for (const t of ["2026-12-23 98765 43210", "98765 43210 2026-12-23", "call 9876543210 on 2026-12-23"]) expect(maskContact(t), t).not.toMatch(/9876|43210/);
  });
});
