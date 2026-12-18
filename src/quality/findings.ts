import type { AcceptanceDecision } from "../verification/acceptance.ts";
import type { Criterion } from "../verification/checks.ts";

/**
 * Findings across review rounds (improvement pass, batch 1; ADR-0026).
 *
 * Every failed criterion is a finding with a tag:
 *  - "style": the criterion is marked style. Style findings are dropped: they
 *    never fail a task and are not sent back.
 *  - "pre-existing": the same check also fails on the state before this task
 *    changed anything (the baseline). It is reported, but never blamed on the
 *    current change: it does not fail the task.
 *  - "new": everything else. Only new findings fail a task.
 * Rule enforced in code, not in a prompt.
 */
export type FindingTag = "new" | "pre-existing" | "style";
export type Finding = { criterionId: string; reason: string; tag: FindingTag };

/** The reason text of a criterion id in a decision ("c1: ..."). */
function reasonFor(d: AcceptanceDecision, id: string): string {
  return d.reasons.find((r) => r.startsWith(`${id}:`)) ?? `${id}: not met`;
}

export function tagFindings(judged: AcceptanceDecision, criteria: readonly Criterion[], baselineFailed: ReadonlySet<string>): Finding[] {
  const style = new Set(criteria.filter((c) => c.kind === "style").map((c) => c.id));
  return judged.failedCriteria.map((id) => ({
    criterionId: id,
    reason: reasonFor(judged, id),
    tag: style.has(id) ? "style" : baselineFailed.has(id) ? "pre-existing" : "new",
  }));
}

/**
 * Apply the tags to a decision: only new findings fail. A decision that was
 * "fail" only because of style or pre-existing findings becomes a pass, with
 * the pre-existing ones listed as such. Escalations are unchanged.
 */
export function applyTags(judged: AcceptanceDecision, findings: readonly Finding[]): AcceptanceDecision {
  if (judged.decision !== "fail") return judged;
  const blamed = findings.filter((f) => f.tag === "new");
  const notes = findings.filter((f) => f.tag === "pre-existing").map((f) => `pre-existing (not caused by this change, not blamed): ${f.reason}`);
  const findingReasons = new Set(findings.map((f) => f.reason));
  // A failure that is not a criterion finding (for example "the deliverable is partial") still fails.
  const other = judged.reasons.filter((r) => !findingReasons.has(r));
  if (!blamed.length && !other.length) return { decision: "pass", reasons: notes, failedCriteria: [] };
  return { decision: "fail", reasons: [...other, ...blamed.map((f) => f.reason), ...notes], failedCriteria: blamed.map((f) => f.criterionId) };
}

/** One earlier correction round, as the correction request recorded it. */
export type Round = { round: number; reasons: string[]; failedCriteria: string[] };

/**
 * Feedback for the next attempt. A finding raised in an earlier round is not
 * raised again as new: it is marked "still open (raised in round k)". The
 * instruction asks for each class of problem to be fixed everywhere.
 */
export function composeFeedback(current: { reasons: string[]; failedCriteria: string[] }, earlier: readonly Round[]): { feedback: string[]; instruction: string } {
  const firstRaised = new Map<string, number>();
  for (const r of [...earlier].sort((a, b) => a.round - b.round)) for (const id of r.failedCriteria) if (!firstRaised.has(id)) firstRaised.set(id, r.round);
  const lastRound = Math.max(0, ...earlier.map((r) => r.round));
  const feedback = current.reasons.map((reason) => {
    const id = current.failedCriteria.find((c) => reason.startsWith(`${c}:`));
    const since = id ? firstRaised.get(id) : undefined;
    return since !== undefined && since < lastRound ? `still open (raised in round ${since}): ${reason}` : reason;
  });
  return {
    feedback,
    instruction: "Each item names a class of problem (one acceptance criterion). Fix that class everywhere it occurs in your output, not only the one place named. Items marked still open were raised before and are not fixed yet.",
  };
}
