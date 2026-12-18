import type { VerificationMethod } from "../queue/queue.ts";
import { runCheck, type CheckRegistry, type Criterion, type RegisteredCheck } from "./checks.ts";

/** How long a registered check may run before it counts as failed. */
export const CHECK_TIMEOUT_MS = 30_000;
function withTimeout<T>(p: Promise<T>, ms: number, name: string): Promise<T> {
  let timer: NodeJS.Timeout;
  return Promise.race([p, new Promise<T>((_, reject) => (timer = setTimeout(() => reject(new Error(`check ${name} timed out after ${ms} ms`)), ms)))]).finally(() => clearTimeout(timer));
}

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
  opts: { othersChecked?: boolean } = {},
): AcceptanceDecision {
  const c = (content ?? {}) as { status?: unknown; result?: unknown; unmetCriteria?: unknown };
  if (c.status === "infeasible") return { decision: "escalate", reasons: ["the producer reported the task infeasible: " + String(c.result ?? "").slice(0, 500)], failedCriteria: [] };
  if (method === "none") return { decision: "pass", reasons: ["policy pass: no executable criteria (not verified)"], failedCriteria: [] };
  // Fail closed (add-on A): with nothing checked there is nothing to pass on.
  if (criteria.length === 0 && !opts.othersChecked) return { decision: "fail", reasons: [`no criteria were checked under method ${method} (counted as failed)`], failedCriteria: [] };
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

/**
 * evaluateBasic plus registered (domain) checks. Registered checks run on the
 * criterion's artifact as bound into the deliverable (or the result text); an
 * unknown name, or a check that throws, fails the criterion.
 */
export async function evaluateWithRegistry(
  content: unknown,
  criteria: Criterion[],
  method: VerificationMethod,
  artifacts: ReadonlyMap<string, unknown>,
  registry: CheckRegistry,
  task: { projectId: string; objectiveId: string; taskId: string },
  opts: { checkTimeoutMs?: number } = {},
): Promise<AcceptanceDecision> {
  const plain = criteria.filter((c) => c.check?.type !== "registered");
  const registered = criteria.length - plain.length;
  // The registered checks below count as checked criteria, so an empty plain set is not "nothing checked".
  const base = evaluateBasic(content, plain, method, artifacts, { othersChecked: registered > 0 });
  if (base.decision === "escalate" || method === "none") return base;
  const failedReasons: string[] = [];
  const passedReasons: string[] = [];
  const failed: string[] = [];
  for (const cr of criteria.filter((c) => c.check?.type === "registered")) {
    const name = (cr.check as { name: string }).name;
    const where = cr.artifact !== undefined ? ` (artifact ${cr.artifact})` : "";
    const check = registry.get(name);
    let r: { passed: boolean; reason: string };
    if (!check) r = { passed: false, reason: `no registered check named ${name}` };
    else if (cr.artifact !== undefined && !artifacts.has(cr.artifact)) r = { passed: false, reason: `artifact "${cr.artifact}" is not part of the deliverable` };
    else {
      const target = cr.artifact !== undefined ? artifacts.get(cr.artifact) : (content as { result?: unknown })?.result ?? content;
      // Fail closed (batch 2.5, add-on A): a check that errors, times out or
      // answers with anything but a boolean counts as failed, never passed. A
      // check declared flaky-prone runs twice by policy; different answers are
      // reported as "flaky" and fail. Nothing is silently rerun or skipped.
      const once = async () => {
        const out = await withTimeout(check({ text: artifactText(target), content: target, ...task }), opts.checkTimeoutMs ?? CHECK_TIMEOUT_MS, name);
        if (!out || typeof out.passed !== "boolean") return { passed: false, reason: `check ${name} gave an unknown result (counted as failed)` };
        return out;
      };
      try {
        r = await once();
        if ((check as RegisteredCheck & { flakyProbe?: boolean }).flakyProbe) {
          const second = await once();
          if (second.passed !== r.passed) r = { passed: false, reason: `flaky check ${name}: two runs disagreed (${r.passed ? "pass" : "fail"}, then ${second.passed ? "pass" : "fail"}); reported as flaky and counted as failed` };
        }
      } catch (err) {
        r = { passed: false, reason: `check ${name} failed to run: ${(err as Error).message} (counted as failed)` };
      }
    }
    if (r.passed) passedReasons.push(`${cr.id}: ${r.reason}${where}`);
    else {
      failed.push(cr.id);
      failedReasons.push(`${cr.id}: ${r.reason}${where}`);
    }
  }
  if (base.decision === "fail" || failed.length) {
    return { decision: "fail", reasons: [...(base.decision === "fail" ? base.reasons : []), ...failedReasons], failedCriteria: [...new Set([...base.failedCriteria, ...failed])] };
  }
  return { decision: "pass", reasons: [...base.reasons, ...passedReasons], failedCriteria: [] };
}
