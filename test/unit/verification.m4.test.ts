import { describe, expect, it } from "vitest";
import { SEEDED_CASES } from "../../src/testing/seeded-corpus.ts";
import { evaluateBasic } from "../../src/verification/acceptance.ts";
import type { Criterion } from "../../src/verification/checks.ts";
import { measureRecall } from "../../src/verification/recall.ts";
import { buildVerifierInput, interpretVerifierOutput, PRODUCER_CLAIM_FIELDS } from "../../src/verification/verifier.ts";

const C: Criterion[] = [
  { id: "c1", text: "mentions the total", check: { type: "contains", value: "Total:" } },
  { id: "c2", text: "changelog has the version", check: { type: "contains", value: "v2.1" }, artifact: "changelog" },
];

describe("acceptance checks on artifacts", () => {
  it("checks an artifact criterion against the artifact bound into the deliverable, and reports failed criterion ids", () => {
    const ok = evaluateBasic({ status: "completed", result: "Total: 3" }, C, "acceptance_checks", new Map([["changelog", "v2.1 notes"]]));
    expect(ok).toMatchObject({ decision: "pass", failedCriteria: [] });
    const stale = evaluateBasic({ status: "completed", result: "Total: 3" }, C, "acceptance_checks", new Map([["changelog", "v2.0 notes"]]));
    expect(stale).toMatchObject({ decision: "fail", failedCriteria: ["c2"] });
    const missing = evaluateBasic({ status: "completed", result: "no total" }, C, "acceptance_checks");
    expect(missing.decision).toBe("fail");
    expect(missing.failedCriteria).toEqual(["c1", "c2"]);
    expect(missing.reasons.join(" ")).toContain('artifact "changelog" is not part of the deliverable');
  });

  it("partial fails and still names the failed criteria; infeasible escalates", () => {
    expect(evaluateBasic({ status: "partial", result: "x", unmetCriteria: ["c1"] }, C.slice(0, 1), "acceptance_checks")).toMatchObject({ decision: "fail", failedCriteria: ["c1"] });
    expect(evaluateBasic({ status: "infeasible", result: "contradictory criteria" }, C, "acceptance_checks").decision).toBe("escalate");
  });
});

describe("verifier boundary", () => {
  it("gives the verifier the work, the bound artifact versions and the criteria; never the producer's claims", () => {
    const canary = "CANARY-PRODUCER-CLAIM";
    const input = buildVerifierInput(
      {
        content: { status: "completed", result: "Total: 9", unmetCriteria: [canary], notes: canary, reasoning: canary, confidence: canary },
        artifacts: [{ name: "changelog", version: 3, content: { text: "v2.1" } }],
      },
      C,
    );
    expect(JSON.stringify(input)).not.toContain(canary);
    expect(JSON.stringify(input)).not.toContain('"completed"');
    expect(input).toEqual({
      artifact: "Total: 9",
      acceptanceCriteria: [{ id: "c1", text: "mentions the total" }, { id: "c2", text: 'changelog has the version (judged on artifact "changelog")' }],
      artifacts: [{ name: "changelog", version: 3, content: '{"text":"v2.1"}' }],
    });
    // Without a result field, claim fields are still stripped.
    const other = buildVerifierInput({ content: { table: [1, 2], status: "completed", summary: canary }, artifacts: [] }, C);
    expect(other.artifact).toBe('{"table":[1,2]}');
    expect(PRODUCER_CLAIM_FIELDS).toContain("status");
  });

  it("reads a verifier's answer conservatively", () => {
    const pass = interpretVerifierOutput({ verdict: "pass", findings: [{ criterionId: "c1", met: true, reason: "ok" }, { criterionId: "c2", met: true, reason: "ok" }] }, C);
    expect(pass.decision).toBe("pass");
    // Says pass but one finding is unmet: fail.
    const inconsistent = interpretVerifierOutput({ verdict: "pass", findings: [{ criterionId: "c1", met: true, reason: "ok" }, { criterionId: "c2", met: false, reason: "no version" }] }, C);
    expect(inconsistent).toMatchObject({ decision: "fail", failedCriteria: ["c2"] });
    // A criterion it never assessed counts as unmet.
    const partial = interpretVerifierOutput({ verdict: "pass", findings: [{ criterionId: "c1", met: true, reason: "ok" }] }, C);
    expect(partial).toMatchObject({ decision: "fail", failedCriteria: ["c2"] });
    // Infeasible goes to a person; it never cancels.
    expect(interpretVerifierOutput({ verdict: "infeasible", findings: [{ criterionId: "c1", met: false, reason: "contradicts c2" }] }, C).decision).toBe("escalate");
  });
});

describe("seeded known-bad recall (synthetic corpus, deterministic checks)", () => {
  it("measures recall and false positives; the deterministic checks catch every seeded case for the seeded reason", async () => {
    const r = await measureRecall("acceptance_checks", SEEDED_CASES, (d, criteria) => evaluateBasic(d.content, criteria, "acceptance_checks", new Map(d.artifacts.map((a) => [a.name, a.content]))));
    expect(r.seededBad).toBe(10);
    expect(r.clean).toBe(5);
    expect(r.missed).toEqual([]);
    expect(r.recall).toBe(1);
    expect(r.caughtForSeededReason).toBe(10);
    expect(r.falseAlarms).toEqual([]);
    expect(r.falsePositiveRate).toBe(0);
  });

  it("detects a weak judge: a judge that trusts the producer's status misses every known-bad case", async () => {
    // The anti-pattern the verifier boundary prevents: passing on the producer's own claim.
    const r = await measureRecall("trusts-producer-status", SEEDED_CASES, (d) =>
      (d.content as { status?: string }).status === "completed" ? { decision: "pass", reasons: [], failedCriteria: [] } : { decision: "fail", reasons: [], failedCriteria: [] },
    );
    expect(r.recall).toBe(0);
    expect(r.missed).toHaveLength(10);
  });
});
