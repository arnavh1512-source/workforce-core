import type { Pool } from "pg";
import { decideAutoApply, inHeldout, isAllowedClass, isVaguer, LOOP_RULES, liveWorse, type Category, type Evaluation } from "../../../../src/improve/policy.ts";
import { HeldoutJudge, ImprovementStore } from "../../../../src/improve/store.ts";
import type { BiHost } from "../host.ts";
import { captureFailures } from "./capture.ts";
import { proposeWording, type Candidate } from "./proposer.ts";
import { estimateCostPerReport, evaluateSet, type EvalCase } from "./simulate.ts";

/**
 * The bounded self-improvement loop for the BI product (batch 6; ADR-0026).
 * One tick: capture failures from outcomes; promote them to evaluation cases
 * (about 30% held out, by the judge); for a category that recurs for a client,
 * propose a wording change from the library; evaluate it against the training
 * and held-out sets (noise-checked); apply it automatically only if every rule
 * holds (policy.decideAutoApply, and the database's own guard), otherwise queue
 * it for a person; watch the live effect of automatic changes and roll back
 * when it worsens. A person is notified (console, audit) and can undo any change.
 */
/**
 * applied is always false since add-on C (ADR-0030): every new rule needs a
 * person. recommended: it passed every check the loop used to auto-apply on.
 */
export type ConsiderResult = { changeId: number; applied: boolean; recommended: boolean; reasons: string[]; evaluation: Evaluation | null };
export type TickReport = { captured: number; promoted: number; considered: ConsiderResult[]; rolledBack: Array<{ changeId: number; reason: string }> };

/** Monday of an ISO week key such as "2026-W47". */
export function mondayOf(weekKey: string): string | null {
  const m = /^(\d{4})-W(\d{2})$/.exec(weekKey);
  if (!m) return null;
  const jan4 = new Date(Date.UTC(Number(m[1]), 0, 4));
  const mon1 = new Date(jan4.getTime() - ((jan4.getUTCDay() + 6) % 7) * 86_400_000);
  return new Date(mon1.getTime() + (Number(m[2]) - 1) * 7 * 86_400_000).toISOString().slice(0, 10);
}

export class ImprovementLoop {
  readonly store: ImprovementStore;
  readonly judge: HeldoutJudge;
  private readonly pool: Pool;
  private readonly host: BiHost;
  private seed: number;
  private readonly defaultAgent: string;
  private readonly now: () => Date;

  constructor(o: { pool: Pool; host: BiHost; store?: ImprovementStore; judge?: HeldoutJudge; seed?: number; defaultAgent?: string; now?: () => Date }) {
    this.pool = o.pool;
    this.host = o.host;
    this.store = o.store ?? new ImprovementStore(o.pool);
    this.judge = o.judge ?? new HeldoutJudge(o.pool);
    this.seed = o.seed ?? 1;
    this.defaultAgent = o.defaultAgent ?? "bi-report-agent";
    this.now = o.now ?? (() => new Date());
  }

  async tick(): Promise<TickReport> {
    const captured = await captureFailures(this.pool, this.store);
    const promoted = await this.promote();
    const considered: ConsiderResult[] = [];
    const recurring = await this.store.recurring(LOOP_RULES.recurrence);
    for (const r of recurring) {
      if (!this.host.has(r.projectId)) continue; // a client the loop cannot replay
      const failures = (await this.store.failures(r.projectId)).filter((f) => r.ids.includes(f.id));
      const current = await this.store.activeArtifact("prompt_wording", this.defaultAgent, r.projectId);
      const cand = proposeWording({ projectId: r.projectId, agentKey: this.defaultAgent, category: r.category, failures, current: current?.content ?? null });
      if (cand) considered.push(await this.consider(cand));
    }
    // A lesson seen for several clients may become a global rule, but only a person promotes it.
    const byCategory = new Map<Category, Set<string>>();
    for (const r of recurring) byCategory.set(r.category, (byCategory.get(r.category) ?? new Set()).add(r.projectId));
    for (const [category, projects] of byCategory) {
      if (projects.size < LOOP_RULES.promoteMinOccurrences) continue;
      const queued = (await this.store.changes("queued")).some((c) => c.scope === "global" && c.eval.category === category);
      if (queued) continue;
      const ids = recurring.filter((r) => r.category === category).flatMap((r) => r.ids);
      const failures = (await this.store.failures()).filter((f) => ids.includes(f.id));
      const current = await this.store.activeArtifact("prompt_wording", this.defaultAgent, null);
      const cand = proposeWording({ projectId: [...projects][0]!, agentKey: this.defaultAgent, category, failures, current: current?.content ?? null, scope: "global" });
      if (cand) considered.push({ changeId: await this.store.queue({ cls: cand.cls, key: cand.key, projectId: null, scope: "global", text: cand.text, reason: `${cand.reason} (seen for ${projects.size} clients)`, failures: cand.failures, evaluation: { category, reasons: ["a global rule is promoted only by a person"] } }), applied: false, recommended: false, reasons: ["a global rule is promoted only by a person"], evaluation: null });
    }
    const rolledBack = await this.monitor();
    return { captured, promoted, considered, rolledBack };
  }

  /** Failures become evaluation cases: about 30% held out (by the judge), the rest golden; first-pass drafts become must-pass cases. */
  async promote(): Promise<number> {
    let n = 0;
    const c = await this.pool.connect();
    let failures: Array<{ id: number; project_id: string; period: string | null; category: string; task_id: string | null; output_version: number | null; draft: unknown }>;
    let clean: Array<{ task_id: string; project_id: string; period: string | null; draft: unknown }>;
    let counts: Map<string, number>;
    try {
      await c.query("BEGIN READ ONLY");
      await c.query("SET LOCAL ROLE wf_orchestrator");
      const draftOf = `(SELECT av.content FROM wf.task_outputs o2, jsonb_each_text(o2.artifact_versions) b JOIN wf.artifacts a ON a.id = b.key::uuid JOIN wf.artifact_versions av ON av.artifact_id = a.id AND av.version = b.value::integer
                         WHERE o2.task_id = t.id AND o2.version = %V AND a.name = 'report' LIMIT 1)`;
      failures = (await c.query(
        `SELECT f.id::int, f.project_id, f.period, f.category, f.task_id, f.output_version, ${draftOf.replace("%V", "f.output_version")} AS draft
           FROM wf.improvement_failures f JOIN wf.tasks t ON t.id = f.task_id
          WHERE f.source IN ('verifier', 'escalation') AND NOT EXISTS (SELECT 1 FROM wf.eval_cases e WHERE e.source_failure = f.id)`,
      )).rows;
      clean = (await c.query(
        `SELECT t.id AS task_id, o.project_id, (SELECT r.period_key FROM wf.schedule_runs r WHERE r.objective_id = o.id) AS period, ${draftOf.replace("%V", "1")} AS draft
           FROM wf.tasks t JOIN wf.objectives o ON o.id = t.objective_id
          WHERE t.idempotency_key = 'plan:draft' AND o.statement NOT LIKE 'TEST RUN%'
            AND (SELECT v.decision FROM wf.verdicts v WHERE v.task_id = t.id AND v.enforced ORDER BY v.id LIMIT 1) = 'pass'
            AND NOT EXISTS (SELECT 1 FROM wf.eval_cases e WHERE e.set_name = 'must_pass' AND e.case_data->>'taskId' = t.id::text)`,
      )).rows;
      counts = new Map((await c.query(`SELECT project_id, n::int FROM wf.heldout_counts()`)).rows.map((r) => [r.project_id, r.n]));
      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK").catch(() => {});
      throw err;
    } finally {
      c.release();
    }
    for (const f of failures) {
      if (await this.store.hasCaseFor(f.id)) continue;
      const weekStart = f.period ? mondayOf(f.period) : null;
      if (!weekStart) continue;
      const data: EvalCase = { projectId: f.project_id, weekStart, defect: f.category as Category, ...(f.draft ? { badDraft: f.draft } : {}) };
      const golden = (await this.store.cases(f.project_id, "golden")).length;
      // About 30% held out; the first case beyond two golden ones goes to the held-out set if it is still empty.
      const toHeldout = inHeldout(`failure:${f.id}`, this.seed) || ((counts.get(f.project_id) ?? 0) === 0 && golden >= 2);
      if (toHeldout) {
        await this.judge.add(f.project_id, f.category, data, f.id);
        counts.set(f.project_id, (counts.get(f.project_id) ?? 0) + 1);
      } else await this.store.addCase(f.project_id, "golden", f.category, data, f.id);
      n++;
    }
    for (const k of clean) {
      const weekStart = k.period ? mondayOf(k.period) : null;
      if (!weekStart) continue;
      await this.store.addCase(k.project_id, "must_pass", null, { projectId: k.project_id, weekStart, defect: null, taskId: k.task_id, ...(k.draft ? { cleanDraft: k.draft } : {}) }, null);
      n++;
    }
    return n;
  }

  /** Evaluate a candidate and apply it automatically only if every rule holds; otherwise queue it for a person. */
  async consider(cand: Candidate): Promise<ConsiderResult> {
    const evalReasonsOnly = async (reasons: string[]) => ({ changeId: await this.store.queue({ cls: cand.cls, key: cand.key, projectId: cand.projectId, scope: cand.scope, text: cand.text, reason: cand.reason, failures: cand.failures, evaluation: { category: cand.category, reasons } }), applied: false, recommended: false, reasons, evaluation: null });
    if (!isAllowedClass(cand.cls)) return evalReasonsOnly([`class ${cand.cls} is never applied automatically; drafted for a person`]);
    if (cand.scope !== "client" || !cand.projectId) return evalReasonsOnly(["a global rule is promoted only by a person"]);
    const project = cand.projectId;
    const base = (await this.store.activeArtifact(cand.cls, cand.key, project))?.content ?? "";
    const golden = await this.store.cases(project, "golden");
    const must = await this.store.cases(project, "must_pass");
    const tb = await evaluateSet(this.host, golden, base);
    const tc = await evaluateSet(this.host, golden, cand.text);
    const mb = await evaluateSet(this.host, must, base);
    const mc = await evaluateSet(this.host, must, cand.text);
    const hb = await this.judge.evaluate(project, (cases) => evaluateSet(this.host, cases, base));
    const hc = await this.judge.evaluate(project, (cases) => evaluateSet(this.host, cases, cand.text));
    const all = [...golden, ...must];
    const vb = await evaluateSet(this.host, all, base);
    const vc = await evaluateSet(this.host, all, cand.text);
    const evaluation: Evaluation = {
      training: { baseline: tb, candidate: tc, mustPassBaseline: mb.passedCases, mustPassCandidate: mc.passedCases },
      heldout: { baseline: hb, candidate: hc },
      costPerReport: { baseline: estimateCostPerReport(base), candidate: estimateCostPerReport(cand.text) },
      vaguer: isVaguer({ sections: vb.sections, citedNumbers: vb.citedNumbers }, { sections: vc.sections, citedNumbers: vc.citedNumbers }),
    };
    const decision = decideAutoApply(evaluation, { cls: cand.cls, scope: cand.scope, autoAppliedLast24h: await this.store.autoAppliedSince(24) });
    const summary = { category: cand.category, reasons: decision.reasons, ...summarise(evaluation) };
    if (decision.apply) {
      // Add-on C: every rule passed every check, and still a person applies it. It is queued as recommended,
      // with the live baseline, so the rollback monitor can watch it once a person applies it.
      const now = this.now();
      const baselineLive = await this.store.liveStats(project, new Date(now.getTime() - LOOP_RULES.live.windowDays * 86_400_000), now);
      const changeId = await this.store.queue({ cls: cand.cls, key: cand.key, projectId: project, scope: cand.scope, text: cand.text, reason: cand.reason, failures: cand.failures, evaluation: { ...summary, recommended: true, reasons: ["passed every check; recommended: a person approves every new rule"] }, baselineLive });
      return { changeId, applied: false, recommended: true, reasons: [], evaluation };
    }
    const changeId = await this.store.queue({ cls: cand.cls, key: cand.key, projectId: project, scope: cand.scope, text: cand.text, reason: cand.reason, failures: cand.failures, evaluation: { ...summary, reasons: decision.reasons } });
    return { changeId, applied: false, recommended: false, reasons: decision.reasons, evaluation };
  }

  /** Watch automatic changes; roll back the ones whose live effect worsened beyond the thresholds within the window. */
  async monitor(): Promise<Array<{ changeId: number; reason: string }>> {
    const out: Array<{ changeId: number; reason: string }> = [];
    const now = this.now();
    for (const ch of await this.store.changes("applied")) {
      // Add-on C: applied recommendations (applied by a person) are watched the same way; removing a rule is the safe direction.
      if (!ch.project_id || !ch.applied_at || !ch.baseline_live) continue;
      if (now.getTime() - new Date(ch.applied_at).getTime() > LOOP_RULES.live.windowDays * 86_400_000) continue;
      const after = await this.store.liveStats(ch.project_id, new Date(ch.applied_at), new Date(now.getTime() + 1000));
      const worse = liveWorse(ch.baseline_live, after);
      if (worse) {
        const reason = `automatic rollback: ${worse} after the change (${after.runs} runs)`;
        await this.store.rollback(ch.id, reason);
        out.push({ changeId: ch.id, reason });
      }
    }
    return out;
  }

  /** Re-sample a client's held-out split with a new seed, so it cannot be overfitted. */
  async resample(projectId: string): Promise<number> {
    this.seed++;
    return this.judge.resample(projectId, this.seed);
  }

  /**
   * Promoted (global) rules that have not fired, that is, not been used by any
   * task, in the last LOOP_RULES.staleRuleDays days: flagged for a person to prune.
   */
  async staleRules(): Promise<Array<{ artifactId: number; key: string; version: number; lastUsed: Date | null }>> {
    const c = await this.pool.connect();
    try {
      await c.query("BEGIN READ ONLY");
      await c.query("SET LOCAL ROLE wf_orchestrator");
      const r = await c.query(
        `SELECT a.id::int AS artifact_id, a.key, a.version,
                (SELECT max(v.recorded_at) FROM wf.task_run_versions v WHERE (v.versions ->> ('prompt_wording:' || a.key))::int = a.version) AS last_used
           FROM wf.improvement_artifacts a
          WHERE a.class = 'prompt_wording' AND a.project_id IS NULL AND NOT a.rolled_back
            AND a.version = (SELECT max(b.version) FROM wf.improvement_artifacts b WHERE b.class = a.class AND b.key = a.key AND b.project_id IS NULL AND NOT b.rolled_back)`,
      );
      await c.query("COMMIT");
      const cut = this.now().getTime() - LOOP_RULES.staleRuleDays * 86_400_000;
      return r.rows.filter((x) => !x.last_used || new Date(x.last_used).getTime() < cut).map((x) => ({ artifactId: x.artifact_id, key: x.key, version: x.version, lastUsed: x.last_used }));
    } finally {
      c.release();
    }
  }
}

function summarise(e: Evaluation): Record<string, unknown> {
  const pct = (x: number) => Math.round(x * 1000) / 10;
  return {
    trainingPass: { baseline: pct(e.training.baseline.passRate.mean), candidate: pct(e.training.candidate.passRate.mean), noise: pct(Math.max(e.training.baseline.passRate.spread, e.training.candidate.passRate.spread)) },
    heldoutPass: { baseline: pct(e.heldout.baseline.passRate.mean), candidate: pct(e.heldout.candidate.passRate.mean), noise: pct(Math.max(e.heldout.baseline.passRate.spread, e.heldout.candidate.passRate.spread)) },
    heldoutCatchRate: { baseline: e.heldout.baseline.catchRate, candidate: e.heldout.candidate.catchRate },
    heldoutFalsePositives: { baseline: e.heldout.baseline.falsePositives, candidate: e.heldout.candidate.falsePositives },
    costPerReportUsd: { baseline: e.costPerReport.baseline, candidate: e.costPerReport.candidate },
    vaguer: e.vaguer,
  };
}
