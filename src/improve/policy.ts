/**
 * The bounded self-improvement loop: what it may change, and when
 * (improvement pass, batch 6; ADR-0026). Everything here is code with tests;
 * none of it is a prompt sentence, and none of it is data the loop can write.
 * The database enforces the same class, scope and 24-hour rules (0020).
 */

/** The only classes the loop may change automatically. Few-shot examples are deliberately not among them. */
export const ALLOWED_CLASSES = ["prompt_wording", "report_template", "client_note"] as const;
export type AllowedClass = (typeof ALLOWED_CLASSES)[number];

/**
 * Hard-coded, never configurable by the loop. A proposal in one of these may
 * be drafted for a person; no code path applies it (tests prove it).
 */
export const FORBIDDEN_CLASSES = [
  "permissions", "grants", "approval_rules", "send_rules", "verifier_checks", "thresholds", "anomaly_thresholds",
  "spend_caps", "client_isolation", "client_registry", "tool_definitions", "auto_apply_rules",
  "golden_set", "heldout_set", "few_shot_examples",
] as const;
export type ForbiddenClass = (typeof FORBIDDEN_CLASSES)[number];
export type ChangeClass = AllowedClass | ForbiddenClass;

export const isAllowedClass = (c: string): c is AllowedClass => (ALLOWED_CLASSES as readonly string[]).includes(c);

/** Failure categories (ground truth from outcomes, never from a model's opinion). */
export const CATEGORIES = ["wrong_number", "uncited_number", "unsupported_cause", "tone", "missing_data", "other"] as const;
export type Category = (typeof CATEGORIES)[number];

/** The loop's own rules. Frozen code: the loop has no way to change them. */
export const LOOP_RULES = Object.freeze({
  /** A category must recur this many times for one client before a change is proposed. */
  recurrence: 3,
  /** Each fixture is run this many times; a gain within the spread of those runs is noise. */
  noiseRuns: 3,
  /** Share of cases reserved as held-out, never shown to the proposer. */
  heldoutShare: 0.3,
  /** Held-out split re-sampled this often (days). */
  resampleDays: 7,
  /** Automatic changes allowed in any 24 hours. */
  maxAutoPer24h: 1,
  /** Largest rise in estimated cost per report a change may cause (percent). */
  maxCostRisePct: 10,
  /** Live monitoring after an automatic change. */
  live: Object.freeze({ minRuns: 3, windowDays: 14, firstPassDropPoints: 0.2, rejectionRisePoints: 0.2, editsRisePerRun: 0.5 }),
  /** A global rule needs the same issue in at least this many separate runs or clients, and a person. */
  promoteMinOccurrences: 2,
  /** A promoted rule that has not fired in this many days is flagged for pruning. */
  staleRuleDays: 30,
  /**
   * Add-on C (ADR-0030): rule hygiene, enforced by the database too (0023).
   * A rule is one line of wording. Every new rule needs at least minEvidence
   * occurrences that were not withdrawn, and a person's approval.
   */
  rules: Object.freeze({ maxPerAgent: 5, maxPerClient: 12, maxGlobal: 10, minEvidence: 2, sunsetDays: 30, pruneSoonDays: 7 }),
});

/** Add-on C: the number of rules (non-empty lines) in a piece of wording. */
export function ruleLines(text: string | null | undefined): number {
  return (text ?? "").split("\n").filter((l) => l.trim()).length;
}

/** Mean and spread (max - min) of repeated runs. */
export type RunStats = { mean: number; spread: number; runs: number[] };
export function runStats(runs: number[]): RunStats {
  if (!runs.length) return { mean: 0, spread: 0, runs };
  return { mean: runs.reduce((a, b) => a + b, 0) / runs.length, spread: Math.max(...runs) - Math.min(...runs), runs };
}

/** A gain is real only if it is larger than the noise of both sides. */
export function gainBeyondNoise(base: RunStats, cand: RunStats): boolean {
  return cand.mean - base.mean > Math.max(base.spread, cand.spread);
}

export type SetResult = {
  passRate: RunStats;
  /** Share of stored bad drafts the verifier still rejects. */
  catchRate: number;
  /** Share of stored clean drafts the verifier wrongly rejects. */
  falsePositives: number;
  /** Case ids that passed (majority of runs). */
  passedCases: string[];
};
export type Evaluation = {
  training: { baseline: SetResult; candidate: SetResult; mustPassBaseline: string[]; mustPassCandidate: string[] };
  heldout: { baseline: SetResult; candidate: SetResult };
  costPerReport: { baseline: number; candidate: number };
  /** Reports got shorter or vaguer (fewer sections or cited numbers) under the candidate. */
  vaguer: boolean;
};

export type AutoApplyContext = { cls: string; scope: "client" | "global"; autoAppliedLast24h: number };

/**
 * Apply automatically only if every rule holds; otherwise the change is
 * queued for a person with its results. Every reason is returned.
 */
export function decideAutoApply(e: Evaluation, ctx: AutoApplyContext): { apply: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!isAllowedClass(ctx.cls)) reasons.push(`class ${ctx.cls} is never applied automatically`);
  if (ctx.scope !== "client") reasons.push("a global rule is promoted only by a person");
  if (ctx.autoAppliedLast24h >= LOOP_RULES.maxAutoPer24h) reasons.push(`already ${ctx.autoAppliedLast24h} automatic change in the last 24 hours (limit ${LOOP_RULES.maxAutoPer24h})`);
  const tr = e.training;
  const regressions = tr.baseline.passedCases.filter((id) => !tr.candidate.passedCases.includes(id));
  if (regressions.length) reasons.push(`regressions on the golden set: ${regressions.join(", ")}`);
  const mustPassLost = tr.mustPassBaseline.filter((id) => !tr.mustPassCandidate.includes(id));
  if (mustPassLost.length) reasons.push(`must-pass cases no longer pass: ${mustPassLost.join(", ")}`);
  if (!gainBeyondNoise(tr.baseline.passRate, tr.candidate.passRate)) reasons.push(`no gain beyond noise on the training set (${fmt(tr.baseline.passRate)} -> ${fmt(tr.candidate.passRate)})`);
  const ho = e.heldout;
  if (!gainBeyondNoise(ho.baseline.passRate, ho.candidate.passRate)) reasons.push(`no gain beyond noise on the held-out set (${fmt(ho.baseline.passRate)} -> ${fmt(ho.candidate.passRate)})`);
  if (ho.candidate.catchRate < ho.baseline.catchRate) reasons.push(`held-out catch rate dropped (${ho.baseline.catchRate} -> ${ho.candidate.catchRate})`);
  if (ho.candidate.falsePositives > ho.baseline.falsePositives) reasons.push(`held-out false positives rose (${ho.baseline.falsePositives} -> ${ho.candidate.falsePositives})`);
  const rise = e.costPerReport.baseline > 0 ? ((e.costPerReport.candidate - e.costPerReport.baseline) / e.costPerReport.baseline) * 100 : 0;
  if (rise > LOOP_RULES.maxCostRisePct) reasons.push(`cost per report rises ${rise.toFixed(1)}% (limit ${LOOP_RULES.maxCostRisePct}%)`);
  if (e.vaguer) reasons.push("reports got shorter or vaguer (fewer required sections or cited numbers): flagged as possible gaming");
  return { apply: reasons.length === 0, reasons };
}
const fmt = (s: RunStats) => `${(s.mean * 100).toFixed(1)}% ± ${(s.spread * 100).toFixed(1)}`;

/**
 * Never paste failing transcripts, answers or examples into a prompt: a
 * candidate's text may not contain any 16-character run of a failure's text
 * or of a draft. Returns the offending piece, or null.
 */
export function pastedFrom(candidate: string, sources: string[], run = 16): string | null {
  const norm = (s: string) => s.toLowerCase().replace(/\s+/g, " ");
  const c = norm(candidate);
  for (const src of sources) {
    const s = norm(src);
    for (let i = 0; i + run <= s.length; i++) {
      const piece = s.slice(i, i + run);
      if (piece.trim().length === run && c.includes(piece)) return piece;
    }
  }
  return null;
}

/** Shorter or vaguer: fewer sections or fewer cited numbers on average than the baseline. */
export function isVaguer(base: { sections: number; citedNumbers: number }, cand: { sections: number; citedNumbers: number }): boolean {
  return cand.sections < base.sections || cand.citedNumbers < base.citedNumbers;
}

/** Live effect after an automatic change: worse beyond the thresholds within the window means roll back. */
export type LiveStats = { runs: number; firstPassRate: number; rejectionRate: number; editsPerRun: number };
export function liveWorse(before: LiveStats, after: LiveStats): string | null {
  const t = LOOP_RULES.live;
  if (after.runs < t.minRuns) return null;
  if (before.firstPassRate - after.firstPassRate >= t.firstPassDropPoints) return `first-pass rate fell from ${pct(before.firstPassRate)} to ${pct(after.firstPassRate)}`;
  if (after.rejectionRate - before.rejectionRate >= t.rejectionRisePoints) return `rejection rate rose from ${pct(before.rejectionRate)} to ${pct(after.rejectionRate)}`;
  if (after.editsPerRun - before.editsPerRun >= t.editsRisePerRun) return `operator edits rose from ${before.editsPerRun.toFixed(2)} to ${after.editsPerRun.toFixed(2)} per run`;
  return null;
}
const pct = (x: number) => `${(x * 100).toFixed(0)}%`;

/** Deterministic split of a case into the held-out set (about heldoutShare of cases), by a seed that changes on re-sampling. */
export function inHeldout(caseKey: string, seed: number): boolean {
  let h = 2166136261 ^ seed;
  for (const ch of caseKey) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return ((h >>> 0) % 1000) / 1000 < LOOP_RULES.heldoutShare;
}
