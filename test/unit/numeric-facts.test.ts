import { describe, expect, it } from "vitest";
import { isStated, minusBefore, numericFacts } from "../../src/core/numeric-facts.ts";

const read = (s: string, nouns?: string[]) => numericFacts(s, nouns).map((f) => `${f.minus ? "-" : ""}${f.kind} ${f.value}${f.unit ? ` ${f.unit}` : ""}${f.year ? ` ${f.year}` : ""}`);
const stated = (reply: string, source: string) => numericFacts(reply).every((f) => isStated(f, numericFacts(source)));

describe("numbers as whole facts", () => {
  it.each([
    ["₹1,20,000", ["money 120000"]], ["Rs. 120,000/-", ["money 120000"]], ["INR 1.2 lakh", ["money 120000"]], ["1200 rupees", ["money 1200"]], ["₹1200.40.", ["money 1200.4"]],
    ["a 40-minute visit", ["number 40 min"]], ["40 mins, 2 hrs, 15 %", ["number 40 min", "number 2 hr", "number 15 %"]],
    ["10:00 am", ["time 600"]], ["7 p.m.", ["time 1140"]], ["12 am 12 pm", ["time 0", "time 720"]],
    ["2026-12-15", ["date 12-15 2026"]], ["15/12/2026", ["date 12-15 2026"]], ["15th December", ["date 12-15"]], ["Dec 15, 2026", ["date 12-15 2026"]], ["1 May", ["date 05-01"]],
    ["10 may be enough", ["number 10"]], ["we may 10 times", ["number 10"]],
    ["hours 10", ["number 10"]], // "rs 10" inside a word is not rupees
  ])("reads %s", (text, facts) => expect(read(text)).toEqual(facts));

  it.each([
    ["10:00-19:00", ["time 600", "time 1140"]], ["10-11 am", ["time 600", "time 660"]], ["11-1 pm", ["time 660", "time 780"]],
    ["₹500-800", ["money 500", "money 800"]], ["₹500 – ₹800", ["money 500", "money 800"]], ["₹1-2 lakh", ["money 100000", "money 200000"]],
    ["₹1200 - 2 visits", ["money 1200", "number 2"]], ["40 minutes - 2 visits", ["number 40 min", "number 2"]],
    ["30 to 40 minutes", ["number 30 min", "number 40 min"]], ["15-16 December", ["date 12-15", "date 12-16"]],
  ])("a range is two facts with the shared unit, not a subtraction: %s", (text, facts) => expect(read(text)).toEqual(facts));

  it("a dash as punctuation is not a minus sign", () => {
    for (const s of ["Cleaning - ₹1200", "Cleaning – ₹1200", "Cleaning — ₹1200", "Cleaning: ₹1200 — 40 minutes", "- ₹1200 cleaning", "Prices:\n- ₹1200 cleaning", "Covid-19", "pre-2020", "(approx)-₹1200", "10:00 − 19:00", "₹500 − ₹800"]) {
      expect(numericFacts(s).some((f) => f.minus), s).toBe(false);
    }
  });

  it("a real sign is kept, whatever dash or invisible mark is used", () => {
    for (const s of ["-₹1200", "Refund -5%", "₹-1200", "₹ − 1200", "INR - 999", "Fee: - ₹1200", "Fee: － Rs. 1200", "Fee (-₹1200)", "is − 212", "–\u200b₹1200", "﹣40"]) {
      expect(numericFacts(s).map((f) => f.minus), s).toEqual([true]);
    }
    expect(minusBefore("Orders: -12", 9)).toBe(true);
    expect(minusBefore("Orders - 12", 9)).toBe(false);
  });

  it("matches whole values with their units; a number without a unit claims only its value", () => {
    expect(stated("₹120", "₹1200")).toBe(false);
    expect(stated("1200", "₹1200")).toBe(true);
    expect(stated("₹40", "40 minutes")).toBe(false);
    expect(stated("40 hours", "40 minutes")).toBe(false);
    expect(stated("10", "10:00")).toBe(false);
    expect(stated("-40", "40")).toBe(false);
    expect(stated("15 December", "2026-12-15")).toBe(true);
    expect(stated("15 December 2027", "2026-12-15")).toBe(false);
    expect(stated("7 pm", "19:00")).toBe(true);
    expect(stated("7:00 am", "19:00")).toBe(false);
  });
});
