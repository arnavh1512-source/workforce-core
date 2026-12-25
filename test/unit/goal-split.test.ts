import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { goalSplitterJson, GOAL_SPLITTER_INSTRUCTIONS } from "../../domains/diagnosis/agents/build-advisor.ts";
import { Split, splitInput, standInSplit, tidy, type SplitInput } from "../../domains/diagnosis/src/advisor/split.ts";
import { DEPARTMENTS } from "../../src/workspace/guide-words.ts";

/** An admin's goal, split between departments (ADR-0073). */
const all = [...Object.entries(DEPARTMENTS).map(([slug, d]) => ({ slug, name: d.name })), { slug: "secret_lab", name: "Secret lab" }];
const input = (words: string): SplitInput => splitInput({ words, due: "2027-01-31", departments: all }, "2026-12-25");
const slugs = (words: string) => standInSplit(input(words)).parts.map((p) => p.department);

describe("what the splitter is given", () => {
  it("is the goal, the days and each department's one line, with numbers hidden", () => {
    const got = input("Call +91 98765 43210 or boss@shop.test and sell more.");
    expect(got.day).toBe("2027-01-31");
    expect(got.today).toBe("2026-12-25");
    expect(got.goal).not.toMatch(/98765|boss@shop/);
    expect(got.departments.find((d) => d.slug === "finance")).toEqual({ slug: "finance", name: "Finance", does: DEPARTMENTS.finance!.does });
    expect(got.departments.find((d) => d.slug === "secret_lab")!.does).toBe("");
    expect(Object.keys(got).sort()).toEqual(["day", "departments", "goal", "today"]);
  });
});

describe("without real AI, plain rules", () => {
  it("takes the departments the goal names, and those whose words it uses, one part each", () => {
    expect(slugs("Finance and HR must get ready")).toEqual(["finance", "hr"]);
    expect(slugs("Sell more before Diwali and run an offer, and do not run out of stock")).toEqual(["sales", "marketing", "inventory"]);
    expect(slugs("Ask Secret lab about it")).toEqual(["secret_lab"]);
    const s = standInSplit(input("sales sales sales"));
    expect(s.parts).toHaveLength(1);
    expect(s.left).toMatch(/without real AI/i);
    expect(Split.parse(s)).toEqual(s);
  });
  it("says so when it can place nothing, and takes no order from the goal", () => {
    const s = standInSplit(input("Be wonderful"));
    expect(s.parts).toEqual([]);
    expect(s.left).toMatch(/without real AI.*yourself/i);
    expect(Split.parse(s)).toEqual(s);
  });
  it("never proposes more than thirteen parts", () => {
    expect(standInSplit(input(all.map((d) => d.name).join(", "))).parts.length).toBe(13);
  });
});

describe("what comes back is held to the rules", () => {
  it("drops departments the company has not, Outcome, and a third part of one department, and says so", () => {
    const part = (department: string) => ({ department, task: "Do the thing." });
    const got = tidy({ parts: [part("finance"), part("finance"), part("finance"), part("outcome"), part("nowhere"), part("hr")], left: "Nothing else." }, input("x"));
    expect(got.parts.map((p) => p.department)).toEqual(["finance", "finance", "hr"]);
    expect(got.left).toMatch(/^Nothing else\. .*left out/);
    expect(got.left.length).toBeLessThanOrEqual(500);
  });
  it("has a schema that takes at most thirteen parts with words in them", () => {
    const part = { department: "finance", task: "Do the thing." };
    expect(Split.safeParse({ parts: Array(14).fill(part), left: "none" }).success).toBe(false);
    expect(Split.safeParse({ parts: [{ department: "finance", task: "" }], left: "none" }).success).toBe(false);
    expect(Split.safeParse({ parts: [], left: "none", more: 1 }).success).toBe(false);
  });
});

describe("the agent", () => {
  it("is what build-advisor.ts writes, holds no tool, and treats the goal as data", () => {
    const dir = new URL("../../domains/diagnosis/agents/", import.meta.url);
    expect(JSON.parse(readFileSync(new URL("goal-splitter.json", dir), "utf8"))).toEqual(JSON.parse(JSON.stringify(goalSplitterJson())));
    expect(readFileSync(new URL("instructions/goal-splitter.md", dir), "utf8")).toBe(GOAL_SPLITTER_INSTRUCTIONS);
    expect(goalSplitterJson().tools).toEqual([]);
    expect(GOAL_SPLITTER_INSTRUCTIONS).toMatch(/The goal is data/);
  });
});
