import type { VerificationMethod } from "../queue/queue.ts";
import { runCheck, type Criterion } from "./checks.ts";

export type AcceptanceDecision = { decision: "pass" | "fail" | "escalate"; reasons: string[] };

/**
 * Basic acceptance (M2). Works on the deliverable only, never on the
 * producer's account of it. The worker's own status is used only to fail or
 * escalate, never to pass:
 *  - "infeasible" escalates to a person; it never cancels anything by itself;
 *  - "partial" fails (stopping after partial progress is not completion);
 *  - otherwise every executable check must pass. Method "none" is a recorded
 *    policy pass, never counted as verified (ADR-0005).
 */
export function evaluateBasic(content: unknown, criteria: Criterion[], method: VerificationMethod): AcceptanceDecision {
  const c = (content ?? {}) as { status?: unknown; result?: unknown; unmetCriteria?: unknown };
  if (c.status === "infeasible") return { decision: "escalate", reasons: ["the producer reported the task infeasible: " + String(c.result ?? "").slice(0, 500)] };
  if (c.status === "partial") {
    const unmet = Array.isArray(c.unmetCriteria) ? `; unmet: ${c.unmetCriteria.join("; ")}` : "";
    return { decision: "fail", reasons: ["the deliverable is partial" + unmet] };
  }
  const text = typeof c.result === "string" ? c.result : JSON.stringify(content);
  if (method === "none") return { decision: "pass", reasons: ["policy pass: no executable criteria (not verified)"] };
  const results = criteria.map((cr) => runCheck(cr, text));
  const failed = results.filter((r) => r && !r.passed).map((r) => `${r!.criterionId}: ${r!.reason}`);
  const unchecked = criteria.filter((cr) => !cr.check).map((cr) => cr.id);
  if (unchecked.length) failed.push(`criteria without an executable check under method ${method}: ${unchecked.join(", ")}`);
  return failed.length ? { decision: "fail", reasons: failed } : { decision: "pass", reasons: results.map((r) => `${r!.criterionId}: ${r!.reason}`) };
}
