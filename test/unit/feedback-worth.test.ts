import { describe, expect, it } from "vitest";
import { check, type Item } from "../../src/feedback/check.ts";
import { feed } from "../../src/feedback/feed.ts";
import type { Dashboard, OwnerWorth, SharingCompany, WorthMonth } from "../../src/feedback/owner.ts";
import { AGENT_TOPICS, isTopic, TOPICS } from "../../src/feedback/topics.ts";
import { propose } from "../../src/feedback/trainer.ts";
import { combinedSentence, inr, monthsOfUse, monthsText, offer, sums, timeText, worthCsv, worthFeed } from "../../src/feedback/worth.ts";

/** What companies say it was worth, turned into words the maker may use to sell (ADR-0071). Without a database. */
const TODAY = "2026-12-24";
const month = (o: Partial<WorthMonth> = {}): WorthMonth => ({ month: "2026-12", answers: 40, said: 12, minutes: 41 * 60, savedPaise: 210_000_00, earnedPaise: 50_000_00, ...o });
const company = (o: Partial<SharingCompany> = {}): SharingCompany => ({
  id: "saanjh", name: "Saanjh Studio", mayName: true, quote: null, sharedAt: "2026-12-01T00:00:00Z", since: "2026-10-24", months: [month()], ...o,
});
const world = (companies: SharingCompany[], notShared = 2): OwnerWorth => ({ companies, notShared });
const three = () => [company(), company({ id: "b", name: "Beta Traders" }), company({ id: "c", name: "Cedar" })];

describe("numbers", () => {
  it.each([
    [0, "₹0"], [100, "₹1"], [99_900, "₹999"], [1_000_00, "₹1,000"], [50_000_00, "₹50,000"], [210_000_00, "₹2,10,000"],
    [1_23_45_678_00, "₹1,23,45,678"], [1_000_000_000_00, "₹1,00,00,00,000"], [150_050, "₹1,500.50"], [5, "₹0.05"],
  ])("rupees in the Indian way: %i paise", (paise, text) => expect(inr(paise)).toBe(text));

  it("hours are rounded down, never up, and below one hour are minutes", () => {
    expect([timeText(719), timeText(720), timeText(60), timeText(119), timeText(59), timeText(45), timeText(1), timeText(0)])
      .toEqual(["11 hours", "12 hours", "1 hour", "1 hour", "59 minutes", "45 minutes", "1 minute", "0 minutes"]);
    expect(timeText(1_234 * 60)).toBe("1,234 hours");
  });

  it("counts whole months of use only", () => {
    const m = (since: string | null, today = TODAY) => monthsOfUse(since, today);
    expect([m("2026-10-24"), m("2026-10-25"), m("2026-11-24"), m("2026-11-25"), m(TODAY), m("2025-12-24"), m(null)]).toEqual([2, 1, 1, 0, 0, 12, 0]);
    // A month that has no 31st is complete on its last day.
    expect([m("2026-01-31", "2026-02-27"), m("2026-01-31", "2026-02-28")]).toEqual([0, 1]);
    expect([monthsText(0), monthsText(1), monthsText(2)]).toEqual(["less than a month", "1 month", "2 months"]);
  });

  it("sums the months", () => {
    expect(sums([month(), month({ month: "2026-11", answers: 1, said: 1, minutes: 30, savedPaise: 5, earnedPaise: 7 })]))
      .toEqual({ answers: 41, said: 13, minutes: 2490, savedPaise: 210_000_05, earnedPaise: 50_000_07 });
    expect(sums([])).toEqual({ answers: 0, said: 0, minutes: 0, savedPaise: 0, earnedPaise: 0 });
  });
});

describe("the sentence for one company", () => {
  const text = (o: Partial<SharingCompany> = {}) => offer(company(o), TODAY);

  it("is written from the numbers and says that the company says so", () => {
    expect(text()).toEqual({ usable: true, text: "Saanjh Studio has used it for 2 months. For 12 of 40 answers they told us what it was worth: 41 hours of work saved, ₹2,10,000 saved and ₹50,000 brought in." });
  });
  it("leaves out what is zero", () => {
    const only = (o: Partial<WorthMonth>) => text({ months: [month({ minutes: 0, savedPaise: 0, earnedPaise: 0, ...o })] }).text.split("worth: ")[1];
    expect(only({ minutes: 60 })).toBe("1 hour of work saved.");
    expect(only({ minutes: 45 })).toBe("45 minutes of work saved.");
    expect(only({ savedPaise: 100 })).toBe("₹1 saved.");
    expect(only({ earnedPaise: 150_050 })).toBe("₹1,500.50 brought in.");
    expect(only({ minutes: 719, earnedPaise: 100 })).toBe("11 hours of work saved and ₹1 brought in.");
    expect(only({ savedPaise: 100, earnedPaise: 200 })).toBe("₹1 saved and ₹2 brought in.");
  });
  it("says the months plainly", () => {
    expect(text({ since: "2026-12-01" }).text).toContain("has used it for less than a month.");
    expect(text({ since: "2026-11-01" }).text).toContain("has used it for 1 month.");
  });
  it("uses no name where it may not", () => {
    const t = text({ mayName: false }).text;
    expect(t).toMatch(/^A company we work with has used it for 2 months\./);
    expect(t).not.toContain("Saanjh");
  });
  it("is not offered for fewer than 5 answers", () => {
    const few = (said: number) => text({ months: [month({ said })] });
    expect(few(3)).toEqual({ usable: false, text: "Too little to use yet: 3 answers." });
    expect(few(1)).toEqual({ usable: false, text: "Too little to use yet: 1 answer." });
    expect(few(0)).toEqual({ usable: false, text: "Too little to use yet: 0 answers." });
    expect(few(4).usable).toBe(false);
    expect(few(5).usable).toBe(true);
    expect(text({ since: null, months: [] }).usable).toBe(false);
    // Said over several months counts together.
    expect(text({ months: [month({ said: 3 }), month({ month: "2026-11", said: 2 })] }).usable).toBe(true);
  });
  it("is not offered when no time and no money was named", () => {
    expect(text({ months: [month({ said: 6, minutes: 0, savedPaise: 0, earnedPaise: 0 })] })).toEqual({ usable: false, text: "Nothing to use yet: 6 answers, with no time or money." });
  });
  it("never claims more than was said", () => {
    const all = [text().text, combinedSentence(world(three()))!].join(" ");
    expect(all).not.toMatch(/%|percent|average|typical|best|most|huge|over ₹|more than|about ₹|up to/i);
  });
});

describe("several companies together", () => {
  it("needs three that share and told something, and names none", () => {
    expect(combinedSentence(world(three().slice(0, 2)))).toBeNull();
    const s = combinedSentence(world(three()))!;
    expect(s).toBe("3 companies told us what 36 of 120 answers were worth: 123 hours of work saved, ₹6,30,000 saved and ₹1,50,000 brought in.");
    expect(s).not.toMatch(/Saanjh|Beta|Cedar/);
    const silent = company({ id: "d", name: "Dune", months: [month({ said: 0, minutes: 0, savedPaise: 0, earnedPaise: 0 })] });
    expect(combinedSentence(world([...three().slice(0, 2), silent]))).toBeNull();
    expect(combinedSentence(world([...three(), silent]))).toBe(s);
  });
  it("is not offered for fewer than 5 answers in all, or with nothing to say", () => {
    expect(combinedSentence(world(three().map((c) => ({ ...c, months: [month({ said: 1 })] }))))).toBeNull();
    expect(combinedSentence(world(three().map((c) => ({ ...c, months: [month({ minutes: 0, savedPaise: 0, earnedPaise: 0 })] }))))).toBeNull();
  });
});

describe("the list to take along", () => {
  const read = (w: OwnerWorth) => worthCsv(w, TODAY).toString("utf8");
  it("has a row per company and month with the sentence", () => {
    const lines = read(world([company({ months: [month(), month({ month: "2026-11", answers: 2, said: 0, minutes: 0, savedPaise: 150_050, earnedPaise: 0 })] })])).trimEnd().split("\n");
    expect(lines[0]).toBe("Company,May be named,Using it since,Months of use,Month,Answers,Answers with something said,Minutes of work saved,Saved (INR),Brought in (INR),Sentence");
    expect(lines).toHaveLength(3);
    expect(lines[1]).toContain("Saanjh Studio,yes,2026-10-24,2,2026-12,40,12,2460,210000.00,50000.00,");
    expect(lines[2]).toContain("2026-11,2,0,0,1500.50,0.00,");
  });
  it("gives companies that may not be named a number, the same in every row, and not in the order of their names", () => {
    const out = read(world([
      company({ id: "aaa-secret", name: "Aaa Secret", mayName: false, sharedAt: "2026-12-05T00:00:00Z", months: [month(), month({ month: "2026-11" })] }),
      company(),
      company({ id: "zed-hidden", name: "Zed Hidden", mayName: false, sharedAt: "2026-12-01T00:00:00Z" }),
    ]));
    expect(out).not.toMatch(/secret|hidden/i);
    const names = out.trimEnd().split("\n").slice(1).map((l) => l.split(",")[0]);
    expect(names).toEqual(["Saanjh Studio", "Company 1", "Company 2", "Company 2"]);
    expect(out).toContain("A company we work with has used it");
  });
  it("makes a name that starts like a formula harmless", () => {
    const out = read(world([company({ name: '=HYPERLINK("http://evil.test")' })]));
    expect(out).toContain(`"'=HYPERLINK(""http://evil.test"")",yes`);
    expect(out).toContain(`"'=HYPERLINK(""http://evil.test"") has used it`);
    expect(out).not.toMatch(/(^|,)"?=/m);
  });
  it("has no quote in it, and a company with no work yet still has its row", () => {
    const out = read(world([company({ quote: "=cmd|' /C calc'!A0", since: null, months: [] })]));
    expect(out).not.toContain("cmd");
    expect(out.trimEnd().split("\n")).toHaveLength(2);
  });
});

describe("the dashboard data", () => {
  const empty: Dashboard = { companies: [], feedback: [], review: null, reviewDue: false, decisions: [], lessons: [], plans: [], planChanges: [], received: [], unmatched: [] };
  it("adds worth to version 1 with sums and flags, and no name or quote", () => {
    const w = world([company({ mayName: false, quote: "Secret words", months: [month({ minutes: 719 })] })]);
    const d = feed(empty, "c", null, null, worthFeed(w, TODAY));
    expect(d.version).toBe(1);
    expect(d.worth).toEqual({
      totals: { companies: 1, notShared: 2, answers: 40, said: 12, hours: 11, savedPaise: 210_000_00, earnedPaise: 50_000_00 },
      companies: [{ company: "saanjh", named: false, monthsOfUse: 2, answers: 40, said: 12, hours: 11, savedPaise: 210_000_00, earnedPaise: 50_000_00 }],
    });
    expect(JSON.stringify(d)).not.toMatch(/Saanjh Studio|Secret words/);
    expect(feed(empty, "c").worth).toBeNull();
  });
});

describe("the two new topics", () => {
  const item = (text: string, topic: string): Item => ({ id: 1, company: "acme", rating: 2, topic, text, answer: null, asked: false, result: null, kind: null, checkedTopic: null });
  it("have names, and are not agents to train", () => {
    expect([TOPICS.answers, TOPICS.tools]).toEqual(["Answers from the agents", "Connected tools"]);
    expect([isTopic("answers"), isTopic("tools"), AGENT_TOPICS.has("answers"), AGENT_TOPICS.has("tools")]).toEqual([true, true, false, false]);
  });
  it("are found by their words when filed under something else", () => {
    expect(check(item("the answer about sales is wrong", "other"), []).topic).toBe("answers");
    expect(check(item("connecting our tool does not work", "other"), []).topic).toBe("tools");
    expect(check(item("the integration keeps failing", "other"), []).topic).toBe("tools");
    expect(check(item("my upload fails", "other"), []).topic).toBe("files");
    expect(check(item("the colours are strange today", "other"), []).topic).toBe("other");
    expect(check(item("the answer is wrong", "guide"), []).topic).toBe("guide");
  });
  it("get words from the Trainer that fit", () => {
    const answers = propose("answers", "wrong_result");
    expect(answers).toMatchObject({ needsAppChange: true, agent: null, teach: null });
    expect(answers.summary).toBe("Feedback does not say which agent answered: read the examples, then change that agent or the app.");
    expect(answers.measure).toContain("Answers from the agents");
    expect(propose("answers", "too_slow").summary).toBe("Not something training can fix: needs a change to the app.");
    expect(propose("tools", "not_working").summary).toBe("Not something training can fix: needs a change to the app.");
    expect(propose("tools", "not_working").measure).toContain("Connected tools");
  });
});
