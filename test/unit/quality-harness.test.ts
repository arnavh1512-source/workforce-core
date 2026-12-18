import { describe, expect, it } from "vitest";
import { fakeSteps, renderQualityLog, runAb, type AbStep } from "../../src/quality/harness.ts";
import { SEEDED_CASES } from "../../src/testing/seeded-corpus.ts";

/** Improvement pass, batch 3: the lean harness measures; it never removes anything (ADR-0026). */
describe("fixture A/B", () => {
  it("runs each step off and on over the same fixtures and compares score and cost", async () => {
    const r = await runAb(SEEDED_CASES, fakeSteps());
    expect(r.map((x) => [x.step, x.cases, x.scoreOff, Number(x.scoreOn.toFixed(4)), x.changedOutcome, x.candidateToRemove])).toEqual([
      ["quorum (3 fake voters, 2 must agree)", 15, 1, 0.9333, 1, false],
      ["real_check gate (enforce)", 15, 1, 1, 0, true],
      ["shadow verifier (scripted fake, observe only)", 15, 1, 1, 0, true],
    ]);
    expect(r[0]!.costOnUsd).toBeGreaterThan(r[2]!.costOnUsd); // 3 model calls per case against 1
    // Add-on F: every eval runs at least 3 times and reports its spread, time and calls.
    expect(r.map((x) => [x.runs, x.scoreOnSpread, x.modelCallsOn])).toEqual([[3, 0, 45], [3, 0, 0], [3, 0, 15]]);
    expect(r.every((x) => x.timeMsOn >= 0)).toBe(true);
    expect(r[1]!.costOnUsd).toBe(0);
  });

  it("counts false alarms a step adds on clean cases", async () => {
    const failEverything: AbStep = { id: "fail everything", modelCalls: 0, apply: async () => ({ decision: "fail", reasons: ["x"], failedCriteria: ["c1"] }) };
    const [r] = await runAb(SEEDED_CASES, [failEverything]);
    expect(r!.falseAlarmsAdded).toBe(SEEDED_CASES.filter((c) => !c.knownBad).length);
    expect(r!.candidateToRemove).toBe(false);
  });

  it("the quality log says it is fake mode, never removes anything, and leaves a column for M1", async () => {
    const log = renderQualityLog(null, await runAb(SEEDED_CASES, fakeSteps()), "2026-12-18T00:00:00Z");
    expect(log).toContain("Fake mode: these numbers measure the wiring and the fixtures, not a model");
    expect(log).toContain("Nothing is removed automatically.");
    expect(log).toMatch(/\| real_check gate \(enforce\) \| 15 \| 3 \| 100\.0% \| 100\.0% \(±0\.0%\) \| \$0\.000000 \| 0 \| \d+\.\d{2} \| 0 \| 0 \| yes \| to fill \|/);
  });
});

describe("the harness only reports", () => {
  it("no code path in the harness can change, switch off or remove a gate, role or step", async () => {
    const { readFile } = await import("node:fs/promises");
    for (const f of ["src/quality/harness.ts", "src/cli/harness-audit.ts"]) {
      const src = await readFile(f, "utf8");
      expect([f, /set_gate_mode|setGateMode|UPDATE\s+wf\.|DELETE\s+FROM|INSERT\s+INTO\s+wf\.(?!audit)|decide_gate_promotion|request_gate_promotion/i.test(src)]).toEqual([f, false]);
    }
  });
});
