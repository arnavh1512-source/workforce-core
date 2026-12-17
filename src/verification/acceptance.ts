import type { VerificationMethod } from "../queue/queue.ts";
import { runCheck, type Criterion } from "./checks.ts";

export type AcceptanceDecision = {
  decision: "pass" | "fail" | "escalate";
  reasons: string[];
  /** Ids of the criteria that were not met (used to detect repeated failure). */
  failedCriteria: string[];
};

/** Text of an artifact's content, as checks see it. */
export function artifactText(content: unknown): string {
  return typeof content === "string" ? content : JSON.stringify(content);
}

/**
 * Basic acceptance (M2, extended in M4). Works on the deliverable only, never
 * on the producer's account of it. The worker's own status is used only to
 * fail or escalate, never to pass:
 *  - "infeasible" escalates to a person; it never cancels anything by itself;
 *  - "partial" fails (stopping after partial progress is not completion);
 *  - otherwise every executable check must pass. A criterion naming an
 *    artifact is checked against that artifact as bound into the deliverable
 *    (missing artifact = not met). Method "none" is a recorded policy pass,
 *    never counted as verified (ADR-0005).
 */
export function evaluateBasic(
  content: unknown,
  criteria: Criterion[],
  method: VerificationMethod,
  artifacts: ReadonlyMap<string, unknown> = new Map(),
): AcceptanceDecision {
  const c = (content ?? {}) as { status?: unknown; result?: unknown; unmetCriteria?: unknown };
  if (c.status === "infeasible") return { decision: "escalate", reasons: ["the producer reported the task infeasible: " + String(c.result ?? "").slice(0, 500)], failedCriteria: [] };
  if (method === "none") return { decision: "pass", reasons: ["policy pass: no executable criteria (not verified)"], failedCriteria: [] };
  const text = typeof c.result === "string" ? c.result : JSON.stringify(content);
  const failed: string[] = [];
  const failedIds: string[] = [];
  const passed: string[] = [];
  for (const cr of criteria) {
    if (!cr.check) {
      failed.push(`${cr.id}: no executable check under method ${method}`);
      failedIds.push(cr.id);
      continue;
    }
    if (cr.artifact !== undefined && !artifacts.has(cr.artifact)) {
      failed.push(`${cr.id}: artifact "${cr.artifact}" is not part of the deliverable`);
      failedIds.push(cr.id);
      continue;
    }
    const r = runCheck(cr, cr.artifact !== undefined ? artifactText(artifacts.get(cr.artifact)) : text)!;
    const where = cr.artifact !== undefined ? ` (artifact ${cr.artifact})` : "";
    if (r.passed) passed.push(`${r.criterionId}: ${r.reason}${where}`);
    else {
      failed.push(`${r.criterionId}: ${r.reason}${where}`);
      failedIds.push(r.criterionId);
    }
  }
  if (c.status === "partial") {
    const unmet = Array.isArray(c.unmetCriteria) ? `; unmet: ${c.unmetCriteria.join("; ")}` : "";
    return { decision: "fail", reasons: ["the deliverable is partial" + unmet, ...failed], failedCriteria: failedIds };
  }
  return failed.length ? { decision: "fail", reasons: failed, failedCriteria: failedIds } : { decision: "pass", reasons: passed, failedCriteria: [] };
}
