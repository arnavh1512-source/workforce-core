import { ConfigError } from "../core/errors.ts";
import type { AgentDefinition } from "../agents/loader.ts";
import type { Deliverable } from "../queue/queue.ts";
import type { AcceptanceDecision } from "../verification/acceptance.ts";
import type { Criterion } from "../verification/checks.ts";
import { indiaTime } from "../core/india.ts";

/**
 * Verification that can be trusted (improvement pass, batch 2; ADR-0026).
 * Every rule here is code; none is a prompt sentence. New gates start in
 * observe mode and are promoted to enforce only by a person.
 */

// ---- 2.1 quorum ------------------------------------------------------------------
/** One independent check of a deliverable. It may throw: that counts as failed, never passed. */
export type Voter = { id: string; judge: (d: Deliverable, criteria: Criterion[]) => Promise<AcceptanceDecision> };

/**
 * Several independent checks per finding; a finding stands only if at least
 * `need` voters raise it (default 2 of 3). Fail closed: a voter that errors,
 * escalates or returns an unknown decision is not a pass. If fewer than
 * `need` voters gave a valid answer, the result is a failure ("not enough
 * independent checks ran"), never a pass.
 */
export async function quorumDecision(voters: readonly Voter[], d: Deliverable, criteria: Criterion[], need = 2): Promise<AcceptanceDecision & { votes: Array<{ voter: string; decision: string; failed: string[] }> }> {
  if (need < 1 || need > voters.length) throw new ConfigError(`a quorum of ${need} needs at least that many voters (have ${voters.length})`);
  const votes: Array<{ voter: string; decision: string; failed: string[] }> = [];
  let valid = 0;
  const raised = new Map<string, number>();
  for (const v of voters) {
    let r: AcceptanceDecision | null = null;
    try {
      r = await v.judge(d, criteria);
    } catch (err) {
      votes.push({ voter: v.id, decision: `error: ${(err as Error).message}`.slice(0, 200), failed: [] });
      continue;
    }
    if (!r || (r.decision !== "pass" && r.decision !== "fail")) {
      votes.push({ voter: v.id, decision: `not counted: ${String(r?.decision)}`, failed: [] });
      continue;
    }
    valid++;
    votes.push({ voter: v.id, decision: r.decision, failed: r.failedCriteria });
    for (const id of new Set(r.failedCriteria)) raised.set(id, (raised.get(id) ?? 0) + 1);
  }
  if (valid < need) return { decision: "fail", reasons: [`not enough independent checks ran: ${valid} valid of ${voters.length}, ${need} needed (counted as failed)`], failedCriteria: [], votes };
  const standing = [...raised.entries()].filter(([, n]) => n >= need).map(([id]) => id).sort();
  const dropped = [...raised.entries()].filter(([, n]) => n < need).map(([id, n]) => `${id}: raised by ${n} of ${valid} checks, below the quorum of ${need} (not standing)`);
  if (standing.length) return { decision: "fail", reasons: [...standing.map((id) => `${id}: raised by ${raised.get(id)} of ${valid} independent checks`), ...dropped], failedCriteria: standing, votes };
  return { decision: "pass", reasons: [`no finding reached the quorum of ${need} (${valid} checks)`, ...dropped], failedCriteria: [], votes };
}

/** Deterministic fake voters for fake mode: each applies the criteria with a fixed, known blind spot. */
export function fakeVoters(base: (d: Deliverable, criteria: Criterion[]) => Promise<AcceptanceDecision> | AcceptanceDecision, blindSpots: ReadonlyArray<readonly string[]> = [[], [], []]): Voter[] {
  return blindSpots.map((blind, i) => ({
    id: `fake-voter-${i + 1}`,
    judge: async (d, criteria) => {
      const r = await base(d, criteria.filter((c) => !blind.includes(c.id)));
      return r;
    },
  }));
}

// ---- 2.2 verifier independence ------------------------------------------------------
export type IndependenceOverride = { approvedBy: string; note: string };

/** Problems if the verifier uses the same provider and model as a writer it checks. */
export function independenceProblems(verifier: AgentDefinition | undefined, writers: readonly AgentDefinition[]): string[] {
  if (!verifier) return [];
  const vm = `${verifier.model.provider}/${verifier.model.tiers[verifier.model.defaultTier]}`;
  return writers
    .filter((w) => w.id !== verifier.id && `${w.model.provider}/${w.model.tiers[w.model.defaultTier]}` === vm)
    .map((w) => `verifier "${verifier.id}" uses the same model as writer "${w.id}" (${vm})`);
}

/**
 * The startup check. In observe mode it reports. In enforce mode it refuses
 * to start unless a person approved an override, which is returned to be
 * logged. An override needs both a person and a note.
 */
export function independenceCheck(problems: string[], mode: "observe" | "enforce", override?: IndependenceOverride): { start: true; warnings: string[]; override: IndependenceOverride | null } {
  if (!problems.length) return { start: true, warnings: [], override: null };
  if (mode === "observe") return { start: true, warnings: problems.map((p) => `observe mode: ${p}`), override: null };
  if (override && override.approvedBy.trim() && override.note.trim()) return { start: true, warnings: problems.map((p) => `overridden by ${override.approvedBy}: ${p}`), override };
  throw new ConfigError(`refusing to start: ${problems.join("; ")}. Give the verifier a different model or provider, or record a person's override.`);
}

// ---- 2.3 a real check must have run --------------------------------------------------
/** Checks that verify content (a recompute, test or build is a registered check; exact-content checks count too). Length and non-empty checks do not. */
const REAL = new Set(["registered", "equals", "one_of", "contains", "not_contains"]);

/** Whether a decision to pass rests on at least one real check. Method "none" never does. */
export function realCheckRan(method: string, criteria: readonly Criterion[]): { ran: boolean; reason: string } {
  if (method === "verifier_agent") return { ran: true, reason: "reviewed by the verifier" };
  if (method === "none") return { ran: false, reason: "no check ran: the task has no executable criteria (policy pass)" };
  const real = criteria.filter((c) => c.kind !== "style" && c.check && REAL.has(c.check.type));
  return real.length ? { ran: true, reason: `real checks ran: ${real.map((c) => c.id).join(", ")}` } : { ran: false, reason: "only length or non-empty checks ran; no test, recompute, build or exact-content check" };
}

// ---- 2.4 how it was verified -----------------------------------------------------------
export type VerificationStamp = {
  outputVersion: number;
  gate: string;
  method: string;
  decision: string;
  enforced: boolean;
  checks: Array<{ id: string; check: string; artifact?: string }>;
  artifactVersions: Record<string, number>;
  at: string;
};

export function stampFor(v: { output_version: number; gate: string; method: string; decision: string; enforced: boolean; artifact_versions: Record<string, number> | null; created_at: Date | string }, criteria: readonly Criterion[]): VerificationStamp {
  return {
    outputVersion: v.output_version,
    gate: v.gate,
    method: v.method,
    decision: v.decision,
    enforced: v.enforced,
    checks: criteria.map((c) => ({ id: c.id, check: c.check ? (c.check.type === "registered" ? `registered:${c.check.name}` : c.check.type) : "none", ...(c.artifact ? { artifact: c.artifact } : {}) })),
    artifactVersions: v.artifact_versions ?? {},
    at: new Date(v.created_at).toISOString(),
  };
}

export function stampText(s: VerificationStamp): string {
  const arts = Object.entries(s.artifactVersions).map(([id, ver]) => `${id.slice(0, 8)} v${ver}`).join(", ");
  return `Verified by ${s.gate} (${s.method}${s.enforced ? "" : ", observe only"}) on output v${s.outputVersion}: ${s.decision}. Checks: ${s.checks.map((c) => `${c.id} ${c.check}${c.artifact ? ` on ${c.artifact}` : ""}`).join("; ") || "none"}${arts ? `. Artifact versions: ${arts}` : ""}. At ${indiaTime(s.at)}.`;
}
