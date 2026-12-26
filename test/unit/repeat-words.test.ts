import { describe, expect, it } from "vitest";
import { factsOf, perMonth, planOf, speech, toNote, type Card } from "../../src/workspace/repeat-words.ts";

/** What is said about repeated work (decision 55): pure, made-up requests. */
const at = (day: string) => `${day}T05:00:00.000Z`;
const card = (o: Partial<Card> = {}, facts: Partial<Card["facts"]> = {}): Card => ({
  id: "c1", department: "finance", departmentName: "Finance", question: "Which customers have not paid?", state: "shown", shownAt: at("2026-12-22"),
  answers: { needed: "yes", quickCheck: "yes", cheapMistake: "yes" },
  facts: { times: 4, dates: ["2026-12-21", "2026-12-14", "2026-12-07", "2026-11-30"].map(at), opened: 4, accepted: 4, changed: 0, notRight: 0, settled: true, files: ["payments.xlsx"], ...facts },
  ...o,
});

describe("the card's words", () => {
  it("offers to take over only where the five steps allow it", () => {
    expect(speech(4, "take_over")).toBe("You asked for this 4 times. Shall I take it over?");
    for (const v of ["drop", "by_hand_first", "keep_by_hand"] as const) expect(speech(4, v)).not.toMatch(/Shall I take it over/);
    expect(speech(3, "drop")).toContain("3 times");
  });
  it("says about how often a month it uses the AI key", () => {
    expect(perMonth({ every: "day", day: 1 })).toBe("about 30 times a month");
    expect(perMonth({ every: "week", day: 1 })).toBe("about 4 times a month");
    expect(perMonth({ every: "month", day: 2 })).toBe("about once a month");
    expect(perMonth(null)).toBe("only when you press Do it now");
  });
  it("takes not sure as not known, and works out the rhythm from the days", () => {
    const f = factsOf(card({ answers: { needed: "unsure", quickCheck: "no", cheapMistake: null } }));
    expect([f.needed, f.quickCheck, f.cheapMistake, f.rhythm]).toEqual([null, false, null, { every: "week", day: 1 }]);
    expect(planOf(card()).decision.verdict).toBe("take_over");
    expect(planOf(card()).plan.starts).toBe("Every Monday, in the morning");
    expect(planOf(card({}, { files: [] })).plan.missing).toContain("Which file it is made from.");
    expect(JSON.stringify(planOf(card()))).not.toMatch(/automat|workflow|AI-powered/i);
  });
});

describe("what is noted", () => {
  const ask = (id: string, question: string, day: string, department = "finance") => ({ id, department, question, at: at(day) });
  const now = new Date(at("2026-12-25"));
  const three = [ask("a", "Which customers have not paid?", "2026-12-07"), ask("b", "which customers have not paid yet", "2026-12-14"), ask("c", "Which customers have not paid?", "2026-12-21")];
  it("is one kind of work of one department, matched to what was found before", () => {
    expect(toNote(three, [], now)).toEqual([{ id: null, department: "finance", asks: ["c", "b", "a"] }]);
    expect(toNote(three, [{ id: "k", department: "finance", question: "Which customers have not paid?" }], now)).toMatchObject([{ id: "k" }]);
    expect(toNote(three, [{ id: "k", department: "sales", question: "Which customers have not paid?" }], now)).toMatchObject([{ id: null }]);
    // The same words in two departments are two kinds of work.
    expect(toNote([...three.slice(0, 2), ask("d", "Which customers have not paid?", "2026-12-21", "sales")], [], now)).toEqual([]);
  });
});
