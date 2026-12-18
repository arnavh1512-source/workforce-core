import type { Deliverable } from "../queue/queue.ts";
import type { AcceptanceDecision } from "./acceptance.ts";
import { artifactText } from "./acceptance.ts";
import type { Criterion } from "./checks.ts";
import { changedLines } from "../quality/diff.ts";

/**
 * The verifier boundary (ADR-0016, ADR-0022). The verifier's input is built
 * here from the stored deliverable and the stored criteria only:
 *  - the deliverable's `result` text (the work itself);
 *  - the artifact versions bound into that deliverable, with their contents;
 *  - criterion ids and texts.
 * Never included: the producer's status, its list of unmet criteria, notes,
 * reasoning, or any other claim about the work; earlier verdicts; messages.
 */
export type VerifierInput = {
  artifact: string;
  acceptanceCriteria: Array<{ id: string; text: string }>;
  artifacts?: Array<{ name: string; version: number; content: string }>;
  /** Later rounds (batch 1): the lines of the work that changed since the previous output version. Never an earlier verdict. */
  changedSincePreviousVersion?: string;
};

/** Output fields a producer uses to describe its own work. They never reach the verifier. */
export const PRODUCER_CLAIM_FIELDS = ["status", "unmetCriteria", "notes", "reasoning", "confidence", "claims", "summary"] as const;

export function deliverableText(content: unknown): string {
  if (content && typeof content === "object" && !Array.isArray(content)) {
    const c = content as Record<string, unknown>;
    if (typeof c.result === "string") return c.result;
    const rest = Object.fromEntries(Object.entries(c).filter(([k]) => !(PRODUCER_CLAIM_FIELDS as readonly string[]).includes(k)));
    return JSON.stringify(rest);
  }
  return typeof content === "string" ? content : JSON.stringify(content);
}

export function buildVerifierInput(d: Pick<Deliverable, "content" | "artifacts">, criteria: Criterion[], previous?: { content: unknown }): VerifierInput {
  const input: VerifierInput = {
    artifact: deliverableText(d.content).slice(0, 40_000),
    acceptanceCriteria: criteria.map((c) => ({ id: c.id, text: c.artifact ? `${c.text} (judged on artifact "${c.artifact}")` : c.text })),
  };
  if (d.artifacts.length) input.artifacts = d.artifacts.map((a) => ({ name: a.name, version: a.version, content: artifactText(a.content).slice(0, 40_000) }));
  if (previous) input.changedSincePreviousVersion = changedLines(deliverableText(previous.content).slice(0, 40_000), input.artifact);
  return input;
}

export type VerifierOutput = { verdict: "pass" | "fail" | "infeasible"; findings: Array<{ criterionId: string; met: boolean; reason: string }> };

/**
 * Turn a verifier's answer into a decision, conservatively: a pass needs every
 * stored criterion assessed and met. An inconsistent answer (verdict pass with
 * an unmet finding, or criteria not assessed) is a fail, not a pass.
 * "infeasible" escalates to a person; it never cancels work by itself.
 */
export function interpretVerifierOutput(out: VerifierOutput, criteria: Criterion[]): AcceptanceDecision {
  const byId = new Map(out.findings.map((f) => [f.criterionId, f]));
  if (out.verdict === "infeasible") {
    return { decision: "escalate", reasons: ["the verifier judged the task infeasible", ...out.findings.map((f) => `${f.criterionId}: ${f.reason}`)], failedCriteria: [] };
  }
  const reasons: string[] = [];
  const failed: string[] = [];
  for (const c of criteria) {
    const f = byId.get(c.id);
    if (!f) {
      failed.push(c.id);
      reasons.push(`${c.id}: not assessed by the verifier`);
    } else if (f.met !== true) {
      // Fail closed (add-on A): only an explicit true counts as met.
      failed.push(c.id);
      reasons.push(`${c.id}: ${f.reason}`);
    }
  }
  const unknown = out.findings.filter((f) => !criteria.some((c) => c.id === f.criterionId)).map((f) => f.criterionId);
  if (unknown.length) reasons.push(`findings for unknown criteria ignored: ${unknown.join(", ")}`);
  if (failed.length === 0 && out.verdict === "pass") return { decision: "pass", reasons: out.findings.map((f) => `${f.criterionId}: ${f.reason}`), failedCriteria: [] };
  if (failed.length === 0) reasons.push("the verifier answered fail without naming an unmet criterion");
  return { decision: "fail", reasons, failedCriteria: failed };
}
