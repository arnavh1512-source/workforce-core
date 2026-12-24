import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RunResults, type StoredResult } from "../../src/team/results.ts";
import { Report } from "../../src/team/types.ts";
import { checkReport, type CheckContext } from "../../src/verification/checks.ts";

/**
 * First whole Finance check-up (docs/first-runs.md, step 4): the writer was never told two rules
 * the checks hold it to. It cost a second draft, and the report still failed.
 */
const text = readFileSync(new URL("../../agents/instructions/synthesiser.md", import.meta.url), "utf8");
const LOW = "00000000-0000-4000-8000-000000000001";
const result: StoredResult = {
  tool: "t", params: {}, assumptions: [], skipped: [], notes: [], confidence: { level: "low", reason: "few entries" },
  figures: [{ key: "in", label: "Receipts", value: 500_000, unit: "paise", recordIds: [1] }],
};
const ctx: CheckContext = { results: new Map([[LOW, result]]), recompute: (r) => structuredClone(r), records: new Map([[1, { file: "bank.csv", row: 1 }]]), findings: new Map() };
const problems = (line: string, cites = [{ resultId: LOW, key: "in" }]) =>
  checkReport(Report.parse({ kind: "one_off", title: "A look at the bank file", asOf: "2026-12-01", saw: [], checkNext: [], tryNext: [], uncertain: [{ text: line, cites, findingId: null }] }), ctx).flatMap((r) => r.problems);

describe("the Finance report writer is told what the checks demand", () => {
  const phrases = [...(/plain words like: (.*)/.exec(text)?.[1] ?? "").matchAll(/"([^"]+)"/g)].map((m) => m[1]!);
  it("gives three ways to say how sure it is", () => expect(phrases).toHaveLength(3));
  it("each of them satisfies the check, and saying nothing does not", () => {
    expect(problems("Receipts were ₹5,000.00.").join()).toContain("does not say how sure it is");
    for (const p of phrases) expect(problems(`Receipts were ₹5,000.00. ${p}`), p).toEqual([]);
  });
  it("says that a line about what is not known needs a cited figure too", () => {
    expect(problems("We do not know why.", []).join()).toContain("cites no figure that rests on a record");
    expect(text).toContain("Every line in saw and uncertain cites at least one figure");
  });
  it("says that a small count is a number too", () => {
    expect(problems("Receipts were ₹5,000.00, from only 4 entries.").join()).toContain('"4" is not a cited figure');
    expect(text).toContain("how many entries a total rests on");
  });
});

describe("a calculation is no surer than what went into it", () => {
  const calc = (r: RunResults, id: string, assumptions: Array<{ name: string; value: number; reason: string }> = []) =>
    r.calculate({ label: "x", expression: assumptions.length ? "a * b" : "a", unit: "paise", inputs: [{ name: "a", resultId: id, key: "in" }], assumptions });
  it("low in, low out, with the reason, also through a second calculation", () => {
    const r = new RunResults();
    const first = calc(r, r.add(result));
    expect(first.confidence).toMatchObject({ level: "low", reason: expect.stringContaining("few entries") });
    const second = r.calculate({ label: "y", expression: "a", unit: "paise", inputs: [{ name: "a", resultId: r.add(first), key: "value" }], assumptions: [] });
    expect(second.confidence.level).toBe("low");
  });
  it("medium in is not high out; an assumption never lifts a low one; high stays high", () => {
    const at = (level: "high" | "medium") => ({ ...result, confidence: { level, reason: "r" } });
    const r = new RunResults();
    expect(calc(r, r.add(at("medium"))).confidence.level).toBe("medium");
    expect(calc(r, r.add(at("high"))).confidence.level).toBe("high");
    expect(calc(r, r.add(at("high")), [{ name: "b", value: 2, reason: "why" }]).confidence.level).toBe("medium");
    expect(calc(r, r.add(result), [{ name: "b", value: 2, reason: "why" }]).confidence.level).toBe("low");
  });
});
