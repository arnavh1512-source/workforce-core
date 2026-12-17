import type { Deliverable } from "../queue/queue.ts";
import type { AcceptanceDecision } from "./acceptance.ts";
import type { Criterion } from "./checks.ts";

/**
 * Seeded known-bad measurement. Each case is a deliverable with a known
 * answer: known-bad cases violate named criteria, clean cases meet all of
 * them. Recall is the share of known-bad cases a gate did not pass; the false
 * positive rate is the share of clean cases it did not pass. Numbers are only
 * as good as the judge: with scripted fake verifiers they measure the wiring,
 * not a model (ADR-0019).
 */
export type SeededCase = {
  id: string;
  content: unknown;
  artifacts?: Deliverable["artifacts"];
  criteria: Criterion[];
  knownBad: boolean;
  /** For known-bad cases: the criteria the case was built to violate. */
  violates?: string[];
};

export type CaseResult = { id: string; knownBad: boolean; decision: AcceptanceDecision["decision"]; failedCriteria: string[]; seededReasonFound: boolean };

export type RecallReport = {
  judge: string;
  seededBad: number;
  caught: number;
  /** caught / seededBad; null when there are no known-bad cases */
  recall: number | null;
  /** Caught AND the failed criteria include every seeded violation. */
  caughtForSeededReason: number;
  clean: number;
  falsePositives: number;
  falsePositiveRate: number | null;
  missed: string[];
  falseAlarms: string[];
  cases: CaseResult[];
};

export type CaseJudge = (d: Deliverable, criteria: Criterion[]) => Promise<AcceptanceDecision> | AcceptanceDecision;

export async function measureRecall(judgeName: string, cases: SeededCase[], judge: CaseJudge): Promise<RecallReport> {
  const results: CaseResult[] = [];
  for (const c of cases) {
    const d: Deliverable = { taskId: `seed:${c.id}`, version: 1, content: c.content, trust: "trusted", artifactVersions: {}, artifacts: c.artifacts ?? [] };
    const r = await judge(d, c.criteria);
    const seededReasonFound = c.knownBad ? (c.violates ?? []).every((v) => r.failedCriteria.includes(v)) : false;
    results.push({ id: c.id, knownBad: c.knownBad, decision: r.decision, failedCriteria: r.failedCriteria, seededReasonFound });
  }
  const bad = results.filter((r) => r.knownBad);
  const clean = results.filter((r) => !r.knownBad);
  const caught = bad.filter((r) => r.decision !== "pass");
  const fps = clean.filter((r) => r.decision !== "pass");
  return {
    judge: judgeName,
    seededBad: bad.length,
    caught: caught.length,
    recall: bad.length ? caught.length / bad.length : null,
    caughtForSeededReason: caught.filter((r) => r.seededReasonFound && r.decision === "fail").length,
    clean: clean.length,
    falsePositives: fps.length,
    falsePositiveRate: clean.length ? fps.length / clean.length : null,
    missed: bad.filter((r) => r.decision === "pass").map((r) => r.id),
    falseAlarms: fps.map((r) => r.id),
    cases: results,
  };
}
