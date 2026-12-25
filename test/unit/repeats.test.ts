import { describe, expect, it } from "vitest";
import { alike, blueprint, findRepeats, rhythm, verdict, type Asked, type Facts } from "../../src/workspace/repeats.ts";

/** Repeated work, noticed by code and held to the owner's five steps (decision 55). Made-up requests. */
const at = (day: string) => new Date(`${day}T05:00:00Z`);
const ask = (question: string, day: string, o: Partial<Asked> = {}): Asked => ({ id: `${question}-${day}`, by: "meera", question, at: at(day), accepted: true, opened: true, ...o });
const NOW = at("2026-12-25");

describe("the same kind of request", () => {
  it("is seen through other words, months and numbers", () => {
    for (const [a, b] of [
      ["Which customers have not paid?", "which customers have not paid yet"],
      ["Make the sales report for November", "make sales report of december please"],
      ["Compare June with July sales", "Compare May with June sales"],
      ["Pending payments list bana do", "pending payment ka list banao"],
      ["Which items are about to run out this week?", "Which items are about to run out?"],
    ] as const) expect([a, alike(a, b)]).toEqual([a, true]);
  });

  it("is not seen where the work is another one: a miss is better than a false alarm", () => {
    for (const [a, b] of [
      ["Which products sell most?", "Which products sell least?"],
      ["Which customers have paid?", "Which customers have not paid?"],
      ["Payments pending from customers", "Payments pending to suppliers"],
      ["Draft a reply to a customer whose parcel is late", "Draft a reminder to a customer whose bill is late"],
      ["Help", "Help me"], ["", ""], ["12/11/2026", "13/11/2026"],
    ] as const) expect([a, alike(a, b)]).toEqual([a, false]);
  });
});

describe("noticing", () => {
  const mondays = ["2026-12-07", "2026-12-14", "2026-12-21"];
  it("needs three different days in thirty, and is one person's own", () => {
    const three = mondays.map((d) => ask("Which customers have not paid?", d));
    expect(findRepeats(three, NOW)).toMatchObject([{ by: "meera", times: 3, question: "Which customers have not paid?" }]);
    expect(findRepeats(three.slice(1), NOW)).toEqual([]);
    expect(findRepeats([1, 2, 3].map((i) => ({ ...three[0]!, id: String(i) })), NOW)).toEqual([]);
    expect(findRepeats(three.map((a, i) => ({ ...a, by: `person-${i}` })), NOW)).toEqual([]);
    expect(findRepeats(["2026-08-03", "2026-08-10", "2026-08-17"].map((d) => ask("Which customers have not paid?", d)), NOW)).toEqual([]);
  });
  it("sees a monthly job over three months", () => {
    const monthly = ["2026-10-02", "2026-11-02", "2026-12-02"].map((d) => ask("Make the sales report for last month", d));
    expect(findRepeats(monthly, NOW)).toMatchObject([{ times: 3, rhythm: { every: "month", day: 2 } }]);
  });
  it("tells the rhythm by the days in India, or says there is none", () => {
    expect(rhythm(mondays.map(at))).toEqual({ every: "week", day: 1 });
    expect(rhythm(["2026-12-21", "2026-12-22", "2026-12-23"].map(at))).toEqual({ every: "day", day: 1 });
    expect(rhythm(["2026-12-01", "2026-12-03", "2026-12-20"].map(at))).toBeNull();
    // 20:00 UTC on Sunday is Monday morning in India.
    expect(rhythm(["2026-12-06", "2026-12-13", "2026-12-20"].map((d) => new Date(`${d}T20:00:00Z`)))).toEqual({ every: "week", day: 1 });
    expect(rhythm(["2026-08-31", "2026-09-30", "2026-10-31"].map(at))).toEqual({ every: "month", day: 28 });
  });
});

describe("the verdict of the five steps", () => {
  const good: Facts = { times: 4, opened: 4, accepted: 4, changed: 0, notRight: 0, settled: true, rhythm: { every: "week", day: 1 }, files: ["payments.xlsx"], quickCheck: true, cheapMistake: true, needed: true };
  it("lets the agent take over only when every box holds", () => {
    expect(verdict(good).verdict).toBe("take_over");
    for (const box of ["settled", "quickCheck", "cheapMistake"] as const) expect([box, verdict({ ...good, [box]: false }).verdict]).not.toEqual([box, "take_over"]);
    expect(verdict({ ...good, accepted: 2 }).verdict).toBe("by_hand_first");
    expect(verdict({ ...good, files: [] }).verdict).toBe("by_hand_first");
  });
  it("never assumes what it was not told: it asks", () => {
    const v = verdict({ ...good, quickCheck: null, cheapMistake: null, needed: null });
    expect(v.verdict).toBe("tell_us");
    expect(v.questions.map((q) => q.box)).toEqual(["needed", "quickCheck", "cheapMistake"]);
  });
  it("says stop first, before it improves anything", () => {
    expect(verdict({ ...good, needed: false }).verdict).toBe("drop");
    expect(verdict({ ...good, opened: 0, accepted: 0, needed: null })).toMatchObject({ verdict: "drop", why: expect.stringContaining("Nobody opened") });
  });
  it("keeps by hand what is dear to get wrong", () => {
    expect(verdict({ ...good, cheapMistake: false }).verdict).toBe("keep_by_hand");
    expect(verdict({ ...good, notRight: 2, accepted: 3, times: 5 }).verdict).toBe("by_hand_first");
  });
});

describe("the blueprint", () => {
  const facts: Facts = { times: 4, opened: 4, accepted: 4, changed: 1, notRight: 0, settled: true, rhythm: { every: "week", day: 1 }, files: ["payments.xlsx"], quickCheck: true, cheapMistake: true, needed: true };
  it("is whole: start, in, steps, out, who says yes, check, stop, and what is missing", () => {
    const b = blueprint({ question: "Which customers have not paid?", department: "Finance", agent: "the Finance agent", facts });
    expect(b.starts).toBe("Every Monday, in the morning");
    expect(b.takesIn).toEqual(["payments.xlsx, the newest version in Finance"]);
    expect(b.steps.length).toBeGreaterThanOrEqual(3);
    expect(b.saysYes).toContain("You");
    for (const part of [b.givesBack, b.checked, b.ifWrong, b.stops]) expect(part.length).toBeGreaterThan(10);
    expect(b.missing).toEqual([]);
    expect(JSON.stringify(b)).not.toMatch(/custom agent|automat/i);
  });
  it("invents nothing: what is not known is listed as missing", () => {
    const b = blueprint({ question: "x y z", department: "Sales", agent: "the Sales agent", facts: { ...facts, rhythm: null, files: [], quickCheck: null } });
    expect(b.starts).toBe("When you press Do it now");
    expect(b.missing).toHaveLength(3);
  });
});
