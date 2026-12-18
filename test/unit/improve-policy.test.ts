import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import {
  ALLOWED_CLASSES, decideAutoApply, FORBIDDEN_CLASSES, gainBeyondNoise, inHeldout, isAllowedClass, isVaguer, liveWorse, LOOP_RULES, pastedFrom, runStats, type Evaluation, type SetResult,
} from "../../src/improve/policy.ts";

/** Improvement pass, batch 6: the bounded loop's rules, in code (ADR-0026). */
const set = (runs: number[], passed: string[], over: Partial<SetResult> = {}): SetResult => ({ passRate: runStats(runs), catchRate: 1, falsePositives: 0, passedCases: passed, ...over });
const good = (): Evaluation => ({
  training: { baseline: set([0.2, 0.2, 0.3], ["g1"]), candidate: set([0.9, 0.9, 1], ["g1", "g2", "g3"]), mustPassBaseline: ["m1", "m2"], mustPassCandidate: ["m1", "m2"] },
  heldout: { baseline: set([0.1, 0.2, 0.1], []), candidate: set([0.9, 0.8, 0.9], []) },
  costPerReport: { baseline: 0.001, candidate: 0.00105 },
  vaguer: false,
});
const ctx = { cls: "prompt_wording", scope: "client" as const, autoAppliedLast24h: 0 };

describe("auto-apply only when every rule holds", () => {
  it("applies when all conditions hold", () => {
    expect(decideAutoApply(good(), ctx)).toEqual({ apply: true, reasons: [] });
  });

  it("refuses a regression on the golden set", () => {
    const e = good();
    e.training.candidate.passedCases = ["g2", "g3"]; // g1 passed before, not now
    expect(decideAutoApply(e, ctx).reasons).toEqual(["regressions on the golden set: g1"]);
  });

  it("refuses when a must-pass case no longer passes", () => {
    const e = good();
    e.training.mustPassCandidate = ["m1"];
    expect(decideAutoApply(e, ctx).reasons).toEqual(["must-pass cases no longer pass: m2"]);
  });

  it("refuses when training improves but the held-out set is flat (revert, not keep)", () => {
    const e = good();
    e.heldout.candidate = set([0.1, 0.2, 0.1], []);
    expect(decideAutoApply(e, ctx).reasons[0]).toMatch(/^no gain beyond noise on the held-out set/);
  });

  it("refuses a held-out drop in catch rate, a rise in false positives, and a cost rise over the limit", () => {
    const e = good();
    e.heldout.candidate.catchRate = 0.5;
    e.heldout.candidate.falsePositives = 0.2;
    e.costPerReport.candidate = 0.0012;
    expect(decideAutoApply(e, ctx).reasons).toEqual(["held-out catch rate dropped (1 -> 0.5)", "held-out false positives rose (0 -> 0.2)", "cost per report rises 20.0% (limit 10%)"]);
  });

  it("noise check: a gain within the spread of three runs is not applied", () => {
    const e = good();
    e.training.baseline = set([0.2, 0.9, 0.4], ["g1"]);
    e.training.candidate = set([0.7, 0.9, 0.8], ["g1", "g2"]);
    expect(decideAutoApply(e, ctx).reasons[0]).toMatch(/^no gain beyond noise on the training set/);
    expect(gainBeyondNoise(runStats([0.2, 0.2, 0.2]), runStats([0.3, 0.3, 0.3]))).toBe(true);
    expect(gainBeyondNoise(runStats([0.2, 0.4, 0.2]), runStats([0.3, 0.3, 0.3]))).toBe(false);
  });

  it("at most one automatic change in 24 hours", () => {
    expect(decideAutoApply(good(), { ...ctx, autoAppliedLast24h: 1 }).reasons).toEqual(["already 1 automatic change in the last 24 hours (limit 1)"]);
    expect(LOOP_RULES.maxAutoPer24h).toBe(1);
  });

  it("every forbidden class is refused, and a global rule needs a person", () => {
    for (const cls of FORBIDDEN_CLASSES) {
      expect(isAllowedClass(cls)).toBe(false);
      expect([cls, decideAutoApply(good(), { ...ctx, cls }).apply]).toEqual([cls, false]);
    }
    expect(decideAutoApply(good(), { ...ctx, scope: "global" }).reasons).toEqual(["a global rule is promoted only by a person"]);
    expect([...ALLOWED_CLASSES]).toEqual(["prompt_wording", "report_template", "client_note"]); // no few-shot examples
    expect(FORBIDDEN_CLASSES).toEqual(expect.arrayContaining(["permissions", "approval_rules", "send_rules", "verifier_checks", "thresholds", "spend_caps", "client_isolation", "client_registry", "tool_definitions", "auto_apply_rules", "few_shot_examples", "golden_set", "heldout_set"]));
  });

  it("a candidate that makes reports shorter or vaguer is flagged and refused", () => {
    expect(isVaguer({ sections: 1, citedNumbers: 5 }, { sections: 1, citedNumbers: 1 })).toBe(true);
    expect(isVaguer({ sections: 1, citedNumbers: 5 }, { sections: 1, citedNumbers: 5 })).toBe(false);
    expect(decideAutoApply({ ...good(), vaguer: true }, ctx).reasons).toEqual(["reports got shorter or vaguer (fewer required sections or cited numbers): flagged as possible gaming"]);
  });

  it("the loop's own rules are frozen code", () => {
    expect(Object.isFrozen(LOOP_RULES)).toBe(true);
    expect(Object.isFrozen(LOOP_RULES.live)).toBe(true);
    expect(() => {
      (LOOP_RULES as { maxAutoPer24h: number }).maxAutoPer24h = 5;
    }).toThrow();
  });
});

describe("no pasted failures; held-out split; live monitoring", () => {
  it("a candidate that repeats failure text is caught", () => {
    expect(pastedFrom("Never state a cause unless it cites data.", ["n2: states a cause without data: \"Sales fell because of the festival.\""])).toBeNull();
    expect(pastedFrom("Avoid: sales fell because of the festival.", ["n2: states a cause without data: \"Sales fell because of the festival.\""])).toBe("sales fell becau"); // the first 16-character run it repeats
  });

  it("about 30% of cases are held out, and re-sampling with a new seed moves cases", () => {
    const keys = Array.from({ length: 2000 }, (_, i) => `failure:${i}`);
    const share = keys.filter((k) => inHeldout(k, 1)).length / keys.length;
    expect(share).toBeGreaterThan(0.25);
    expect(share).toBeLessThan(0.35);
    const moved = keys.filter((k) => inHeldout(k, 1) !== inHeldout(k, 2)).length;
    expect(moved).toBeGreaterThan(400);
  });

  it("live results worse beyond the thresholds mean roll back; too few runs wait", () => {
    const before = { runs: 6, firstPassRate: 0.5, rejectionRate: 0.5, editsPerRun: 0 };
    expect(liveWorse(before, { runs: 2, firstPassRate: 0, rejectionRate: 1, editsPerRun: 0 })).toBeNull();
    expect(liveWorse(before, { runs: 3, firstPassRate: 0, rejectionRate: 1, editsPerRun: 0 })).toBe("first-pass rate fell from 50% to 0%");
    expect(liveWorse({ ...before, firstPassRate: 0 }, { runs: 3, firstPassRate: 0, rejectionRate: 0.8, editsPerRun: 0 })).toBe("rejection rate rose from 50% to 80%");
    expect(liveWorse(before, { runs: 3, firstPassRate: 0.5, rejectionRate: 0.5, editsPerRun: 1 })).toBe("operator edits rose from 0.00 to 1.00 per run");
    expect(liveWorse(before, { runs: 3, firstPassRate: 0.6, rejectionRate: 0.4, editsPerRun: 0 })).toBeNull();
  });
});

describe("the proposer cannot reach the held-out set or the verifier", () => {
  it("its module imports neither the judge, the held-out table, nor the report checks and thresholds", async () => {
    const src = await readFile("domains/shopify-bi/src/improve/proposer.ts", "utf8");
    const wording = await readFile("domains/shopify-bi/src/improve/wording.ts", "utf8");
    for (const [f, s] of [["proposer.ts", src], ["wording.ts", wording]] as const) {
      const imports = [...s.matchAll(/^import .* from "([^"]+)";$/gm)].map((m) => m[1]!);
      expect([f, imports.some((i) => /store|report-checks|verification|alerts|thresholds|scheduler|simulate|loop/.test(i))]).toEqual([f, false]);
      expect([f, /eval_heldout|HeldoutJudge|heldout/i.test(s.replace(/\/\*\*[\s\S]*?\*\//g, ""))]).toEqual([f, false]);
    }
  });
});
