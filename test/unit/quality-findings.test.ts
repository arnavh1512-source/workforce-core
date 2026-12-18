import { describe, expect, it } from "vitest";
import { applyTags, composeFeedback, tagFindings } from "../../src/quality/findings.ts";
import type { Criterion } from "../../src/verification/checks.ts";

/** Improvement pass, batch 1: finding tags and feedback across rounds (ADR-0026). */
const C: Criterion[] = [
  { id: "c1", text: "has a total", check: { type: "contains", value: "Total:" } },
  { id: "c2", text: "no TODO", check: { type: "not_contains", value: "TODO" } },
  { id: "c3", text: "tidy wording", check: { type: "max_length", value: 10 }, kind: "style" },
];
const failAll = { decision: "fail" as const, reasons: ['c1: does not contain "Total:"', 'c2: contains forbidden text "TODO"', "c3: length 40, maximum 10"], failedCriteria: ["c1", "c2", "c3"] };

describe("finding tags", () => {
  it("tags style, pre-existing and new findings", () => {
    expect(tagFindings(failAll, C, new Set(["c2"])).map((f) => [f.criterionId, f.tag])).toEqual([["c1", "new"], ["c2", "pre-existing"], ["c3", "style"]]);
  });

  it("only new findings fail; style is dropped; pre-existing is reported but not blamed", () => {
    const out = applyTags(failAll, tagFindings(failAll, C, new Set(["c2"])));
    expect(out.decision).toBe("fail");
    expect(out.failedCriteria).toEqual(["c1"]);
    expect(out.reasons).toEqual(['c1: does not contain "Total:"', 'pre-existing (not caused by this change, not blamed): c2: contains forbidden text "TODO"']);
    expect(out.reasons.join()).not.toContain("c3");
  });

  it("a failure made only of style and pre-existing findings is a pass", () => {
    const d = { decision: "fail" as const, reasons: [failAll.reasons[1]!, failAll.reasons[2]!], failedCriteria: ["c2", "c3"] };
    const out = applyTags(d, tagFindings(d, C, new Set(["c2"])));
    expect(out).toEqual({ decision: "pass", reasons: ['pre-existing (not caused by this change, not blamed): c2: contains forbidden text "TODO"'], failedCriteria: [] });
  });

  it("a failure that is not a criterion finding (a partial deliverable) still fails", () => {
    const d = { decision: "fail" as const, reasons: ["the deliverable is partial", failAll.reasons[2]!], failedCriteria: ["c3"] };
    expect(applyTags(d, tagFindings(d, C, new Set())).decision).toBe("fail");
  });

  it("escalations and passes are unchanged", () => {
    const e = { decision: "escalate" as const, reasons: ["infeasible"], failedCriteria: [] };
    expect(applyTags(e, [])).toBe(e);
  });
});

describe("feedback across rounds", () => {
  it("round 1 feedback is the reasons; later, a finding raised before is marked still open, not raised as new", () => {
    expect(composeFeedback({ reasons: ['c1: does not contain "Total:"'], failedCriteria: ["c1"] }, [{ round: 1, reasons: [], failedCriteria: ["c1"] }]).feedback).toEqual(['c1: does not contain "Total:"']);
    const f = composeFeedback(
      { reasons: ['c1: does not contain "Total:"', 'c2: contains forbidden text "TODO"'], failedCriteria: ["c1", "c2"] },
      [{ round: 1, reasons: [], failedCriteria: ["c1"] }, { round: 2, reasons: [], failedCriteria: ["c1", "c2"] }],
    );
    expect(f.feedback).toEqual(['still open (raised in round 1): c1: does not contain "Total:"', 'c2: contains forbidden text "TODO"']);
    expect(f.instruction).toMatch(/Fix that class everywhere it occurs/);
  });
});

describe("later review rounds look at the change", () => {
  it("the verifier gets the changed lines of the work, and never an earlier verdict", async () => {
    const { buildVerifierInput } = await import("../../src/verification/verifier.ts");
    const crit: Criterion[] = [{ id: "c1", text: "has a total", check: { type: "contains", value: "Total:" } }];
    const first = buildVerifierInput({ content: { status: "completed", result: "line a\nline b" }, artifacts: [] }, crit);
    expect(first.changedSincePreviousVersion).toBeUndefined();
    const later = buildVerifierInput({ content: { status: "completed", result: "line a\nTotal: 3" }, artifacts: [] }, crit, { content: { status: "completed", result: "line a\nline b", unmetCriteria: ["c1"] } });
    expect(later.changedSincePreviousVersion).toBe("+ Total: 3\n- line b");
    expect(JSON.stringify(later)).not.toMatch(/unmetCriteria|verdict|fail/);
  });
});
