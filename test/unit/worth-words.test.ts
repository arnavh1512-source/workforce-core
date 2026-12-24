import { describe, expect, it } from "vitest";
import { duration, rupees, typedPaise, workingDays } from "../../src/workspace/worth-pages.ts";

describe("what it was worth, in words (ADR-0071)", () => {
  it("reads a typed amount exactly, as paise", () => {
    expect(["1500", "1500.50", "1,500", "1,50,000.5", "150,000", "₹ 1,500", " 0.29 "].map(typedPaise)).toEqual([150_000, 150_050, 150_000, 15_000_050, 15_000_000, 150_000, 29]);
  });
  it("refuses what is not an amount, and nothing at all", () => {
    for (const bad of ["", "0", "0.00", "-5", "1,5", "15,00", "1,500,00", "1.005", "1e3", "abc", "1500 rupees", "100000000"]) expect(typedPaise(bad), bad).toBeNull();
  });
  it("writes time and money", () => {
    expect([0, 15, 60, 90, 2490].map(duration)).toEqual(["0 minutes", "15 minutes", "1 hour", "1 hour 30 minutes", "41 hours 30 minutes"]);
    expect([240, 480, 2490].map(workingDays)).toEqual([null, "about 1 working day", "about 5 working days"]);
    expect([0, 150_000, 150_050, 15_000_000].map(rupees)).toEqual(["₹0", "₹1,500", "₹1,500.50", "₹1,50,000"]);
  });
});
