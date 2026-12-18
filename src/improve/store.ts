import type { Pool, PoolClient } from "pg";
import { LOOP_RULES, type Category, type LiveStats, type SetResult } from "./policy.ts";

/**
 * Database access for the improvement loop (batch 6; ADR-0026).
 *  - ImprovementStore runs as wf_orchestrator: it records failures, keeps the
 *    golden and must-pass sets, versions artifacts and records changes. It
 *    has no grant on the held-out set.
 *  - HeldoutJudge runs as wf_verifier: the only role that reads the held-out
 *    set. It hands back aggregate results only, never the cases.
 * In production each runs on its own login; in tests the same pool switches role.
 */
async function asRole<T>(pool: Pool, role: string | null, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("BEGIN");
    if (role) await c.query(`SET LOCAL ROLE ${role}`);
    const out = await fn(c);
    await c.query("COMMIT");
    return out;
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
}

export type FailureInput = {
  projectId: string;
  period: string | null;
  agentId: string | null;
  versionsUsed: Record<string, unknown>;
  taskId: string | null;
  outputVersion: number | null;
  source: "verifier" | "escalation" | "approval_rejection" | "operator_edit" | "client_reply" | "revert";
  category: Category;
  failedCheck: string | null;
  reason: string;
  model: string | null;
  costUsd: number | null;
  operatorNote: string | null;
  /** Unique key of the outcome it came from, so each outcome is recorded once. */
  sourceKey: string;
};
export type FailureRow = { id: number; project_id: string; category: Category; reason: string; source: string; recorded_at: Date; task_id: string | null; period: string | null };
export type Artifact = { id: number; class: string; key: string; project_id: string | null; version: number; content: string; author: string; reason: string; source_label: string | null; motivating_failures: number[]; rolled_back: boolean; created_at: Date };
export type Change = {
  id: number; class: string; key: string; project_id: string | null; scope: "client" | "global"; proposed_text: string; reason: string; motivating_failures: number[];
  status: string; applied_by: string | null; artifact_id: number | null; previous_artifact_id: number | null; eval: Record<string, unknown>; baseline_live: LiveStats | null;
  decided_by: string | null; rollback_reason: string | null; created_at: Date; applied_at: Date | null; ended_at: Date | null;
  flagged_at: Date | null; flag_reason: string | null;
};

/** Add-on C: the weekly prune report. */
export type PruneReport = {
  from: Date; to: Date;
  added: number; removed: number; sunsetInWindow: number;
  expiringSoon: Array<{ changeId: number; project: string | null; key: string; sunsetAt: Date }>;
  pastSunset: Array<{ changeId: number; project: string | null; key: string; sunsetAt: Date }>;
  flagged: Array<{ changeId: number; project: string | null; key: string; reason: string }>;
  nearCap: Array<{ project: string | null; rules: number; cap: number }>;
};

export class ImprovementStore {
  private readonly pool: Pool;
  private readonly role: string | null;
  constructor(pool: Pool, role: string | null = "wf_orchestrator") {
    this.pool = pool;
    this.role = role;
  }
  private tx<T>(fn: (c: PoolClient) => Promise<T>): Promise<T> {
    return asRole(this.pool, this.role, fn);
  }

  async recordFailure(f: FailureInput): Promise<number | null> {
    return this.tx(async (c) => {
      const r = await c.query(
        `INSERT INTO wf.improvement_failures (project_id, period, agent_id, versions_used, task_id, output_version, source, category, failed_check, reason, model, cost_usd, operator_note, source_key)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT (source_key) DO NOTHING RETURNING id`,
        [f.projectId, f.period, f.agentId, JSON.stringify(f.versionsUsed), f.taskId, f.outputVersion, f.source, f.category, f.failedCheck, f.reason.slice(0, 2000), f.model, f.costUsd, f.operatorNote, f.sourceKey],
      );
      return r.rows[0] ? Number(r.rows[0].id) : null;
    });
  }

  async failures(projectId?: string): Promise<FailureRow[]> {
    return this.tx(async (c) => (await c.query(`SELECT id::int, project_id, category, reason, source, recorded_at, task_id, period FROM wf.improvement_failures WHERE ($1::text IS NULL OR project_id = $1) ORDER BY id`, [projectId ?? null])).rows);
  }

  /** (project, category) pairs that recur at least `min` times among failures not yet addressed by a change. */
  async recurring(min: number): Promise<Array<{ projectId: string; category: Category; ids: number[] }>> {
    return this.tx(async (c) =>
      (await c.query(
        `SELECT f.project_id, f.category, array_agg(f.id::int ORDER BY f.id) AS ids FROM wf.improvement_failures f
          WHERE NOT EXISTS (SELECT 1 FROM wf.improvement_changes ch WHERE ch.project_id = f.project_id AND ch.eval->>'category' = f.category AND ch.status IN ('queued', 'applied') AND f.id = ANY (ch.motivating_failures))
          GROUP BY f.project_id, f.category HAVING count(*) >= $1 ORDER BY f.project_id, f.category`,
        [min],
      )).rows.map((r) => ({ projectId: r.project_id, category: r.category, ids: r.ids })),
    );
  }

  async addCase(projectId: string, set: "golden" | "must_pass", category: string | null, data: unknown, sourceFailure: number | null): Promise<number> {
    return this.tx(async (c) => Number((await c.query(`INSERT INTO wf.eval_cases (project_id, set_name, category, case_data, source_failure) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [projectId, set, category, JSON.stringify(data), sourceFailure])).rows[0].id));
  }

  async cases(projectId: string, set: "golden" | "must_pass"): Promise<Array<{ id: number; category: string | null; data: unknown }>> {
    return this.tx(async (c) => (await c.query(`SELECT id::int, category, case_data AS data FROM wf.eval_cases WHERE project_id = $1 AND set_name = $2 AND retired_at IS NULL ORDER BY id`, [projectId, set])).rows);
  }

  async hasCaseFor(failureId: number): Promise<boolean> {
    return this.tx(async (c) => (await c.query(`SELECT 1 FROM wf.eval_cases WHERE source_failure = $1`, [failureId])).rowCount! > 0);
  }

  async activeArtifact(cls: string, key: string, projectId: string | null): Promise<Artifact | null> {
    return this.tx(async (c) => (await c.query(`SELECT * FROM wf.improvement_artifacts WHERE class = $1 AND key = $2 AND project_id IS NOT DISTINCT FROM $3 AND NOT rolled_back ORDER BY version DESC LIMIT 1`, [cls, key, projectId])).rows[0] ?? null);
  }

  async artifact(id: number): Promise<Artifact | null> {
    return this.tx(async (c) => (await c.query(`SELECT * FROM wf.improvement_artifacts WHERE id = $1`, [id])).rows[0] ?? null);
  }

  async autoAppliedSince(hours: number): Promise<number> {
    return this.tx(async (c) => Number((await c.query(`SELECT count(*)::int AS n FROM wf.improvement_changes WHERE applied_by = 'system' AND applied_at > clock_timestamp() - make_interval(hours => $1)`, [hours])).rows[0].n));
  }

  /** Queue a change for a person, with its evaluation. Forbidden classes always end here. */
  async queue(ch: { cls: string; key: string; projectId: string | null; scope: "client" | "global"; text: string; reason: string; failures: number[]; evaluation: Record<string, unknown>; baselineLive?: LiveStats }): Promise<number> {
    return this.tx(async (c) =>
      Number((await c.query(
        `INSERT INTO wf.improvement_changes (class, key, project_id, scope, proposed_text, reason, motivating_failures, status, eval, baseline_live) VALUES ($1,$2,$3,$4,$5,$6,$7,'queued',$8,$9) RETURNING id`,
        [ch.cls, ch.key, ch.projectId, ch.scope, ch.text, ch.reason, ch.failures, JSON.stringify(ch.evaluation), ch.baselineLive ? JSON.stringify(ch.baselineLive) : null],
      )).rows[0].id),
    );
  }

  /**
   * Add-on C: the weekly prune report. Rules added and removed, rules reaching
   * their sunset soon or already past it (no longer used until a person
   * re-justifies them), rules flagged because a notice they rest on was
   * withdrawn, and clients close to the rule cap.
   */
  async pruneReport(from: Date, to: Date): Promise<PruneReport> {
    return this.tx(async (c) => {
      const churn = (await c.query(`SELECT * FROM wf.rule_churn($1, $2)`, [from, to])).rows[0];
      const rows = (await c.query(
        `SELECT ch.id, ch.project_id, ch.key, a.sunset_at, ch.flag_reason FROM wf.improvement_changes ch JOIN wf.improvement_artifacts a ON a.id = ch.artifact_id
          WHERE ch.status = 'applied' AND NOT a.rolled_back ORDER BY ch.id`,
      )).rows;
      const soon = new Date(to.getTime() + LOOP_RULES.rules.pruneSoonDays * 86_400_000);
      const now = new Date();
      const caps = (await c.query(
        `SELECT project_id, sum(lines)::int AS rules FROM (
           SELECT DISTINCT ON (class, key, project_id) project_id, wf._rule_lines(content) AS lines FROM wf.improvement_artifacts
            WHERE class IN ('prompt_wording', 'report_template') AND NOT rolled_back AND sunset_at > clock_timestamp()
            ORDER BY class, key, project_id, version DESC) x GROUP BY project_id`,
      )).rows;
      return {
        from, to, added: churn.added, removed: churn.removed, sunsetInWindow: churn.sunset,
        expiringSoon: rows.filter((r) => r.sunset_at > now && r.sunset_at <= soon).map((r) => ({ changeId: Number(r.id), project: r.project_id, key: r.key, sunsetAt: r.sunset_at })),
        pastSunset: rows.filter((r) => r.sunset_at <= now).map((r) => ({ changeId: Number(r.id), project: r.project_id, key: r.key, sunsetAt: r.sunset_at })),
        flagged: rows.filter((r) => r.flag_reason).map((r) => ({ changeId: Number(r.id), project: r.project_id, key: r.key, reason: r.flag_reason })),
        nearCap: caps
          .map((r) => ({ project: r.project_id, rules: r.rules, cap: r.project_id ? LOOP_RULES.rules.maxPerClient : LOOP_RULES.rules.maxGlobal }))
          .filter((r) => r.rules >= r.cap - 2),
      };
    });
  }

  /**
   * Apply automatically: a new artifact version and an applied change, in one
   * transaction. The database refuses a forbidden class, a global rule or a
   * second automatic change within 24 hours (0020).
   */
  async applyAuto(ch: { cls: string; key: string; projectId: string; text: string; reason: string; failures: number[]; evaluation: Record<string, unknown>; baselineLive: LiveStats }): Promise<{ changeId: number; artifactId: number }> {
    return this.tx(async (c) => {
      const prev = (await c.query(`SELECT id FROM wf.improvement_artifacts WHERE class = $1 AND key = $2 AND project_id IS NOT DISTINCT FROM $3 AND NOT rolled_back ORDER BY version DESC LIMIT 1`, [ch.cls, ch.key, ch.projectId])).rows[0]?.id ?? null;
      const v = Number((await c.query(`SELECT COALESCE(max(version), 0) + 1 AS v FROM wf.improvement_artifacts WHERE class = $1 AND key = $2 AND project_id IS NOT DISTINCT FROM $3`, [ch.cls, ch.key, ch.projectId])).rows[0].v);
      const art = Number((await c.query(
        `INSERT INTO wf.improvement_artifacts (class, key, project_id, version, content, author, reason, motivating_failures) VALUES ($1,$2,$3,$4,$5,'system',$6,$7) RETURNING id`,
        [ch.cls, ch.key, ch.projectId, v, ch.text, ch.reason, ch.failures],
      )).rows[0].id);
      const id = Number((await c.query(
        `INSERT INTO wf.improvement_changes (class, key, project_id, scope, proposed_text, reason, motivating_failures, status, applied_by, artifact_id, previous_artifact_id, eval, baseline_live)
         VALUES ($1,$2,$3,'client',$4,$5,$6,'applied','system',$7,$8,$9,$10) RETURNING id`,
        [ch.cls, ch.key, ch.projectId, ch.text, ch.reason, ch.failures, art, prev, JSON.stringify(ch.evaluation), JSON.stringify(ch.baselineLive)],
      )).rows[0].id);
      await c.query(`SELECT wf.audit_event('improvement_applied', $1, $2)`, [String(id), JSON.stringify({ class: ch.cls, key: ch.key, project: ch.projectId, reason: ch.reason })]);
      return { changeId: id, artifactId: art };
    });
  }

  /** Roll back an automatic change: its artifact version stops being active; the reason is recorded. */
  async rollback(changeId: number, reason: string): Promise<void> {
    await this.tx(async (c) => {
      const ch = (await c.query(`SELECT artifact_id FROM wf.improvement_changes WHERE id = $1 AND status = 'applied'`, [changeId])).rows[0];
      if (!ch) throw new Error(`change ${changeId} is not applied`);
      await c.query(`UPDATE wf.improvement_artifacts SET rolled_back = true WHERE id = $1`, [ch.artifact_id]);
      await c.query(`UPDATE wf.improvement_changes SET status = 'rolled_back', rollback_reason = $2, ended_at = clock_timestamp(), decided_by = 'system' WHERE id = $1`, [changeId, reason.slice(0, 2000)]);
      await c.query(`SELECT wf.audit_event('improvement_rolled_back', $1, $2)`, [String(changeId), JSON.stringify({ reason })]);
    });
  }

  async changes(status?: string): Promise<Change[]> {
    return this.tx(async (c) => (await c.query(`SELECT * FROM wf.improvement_changes WHERE ($1::text IS NULL OR status = $1) ORDER BY id`, [status ?? null])).rows.map((r) => ({ ...r, id: Number(r.id) })));
  }

  /** Write a client note (client memory): labelled by source, versioned, for that client only. */
  async addClientNote(projectId: string, text: string, source: string, failures: number[] = []): Promise<number> {
    return this.tx(async (c) => {
      const v = Number((await c.query(`SELECT COALESCE(max(version), 0) + 1 AS v FROM wf.improvement_artifacts WHERE class = 'client_note' AND key = 'memory' AND project_id = $1`, [projectId])).rows[0].v);
      const prev = (await c.query(`SELECT content FROM wf.improvement_artifacts WHERE class = 'client_note' AND key = 'memory' AND project_id = $1 AND NOT rolled_back ORDER BY version DESC LIMIT 1`, [projectId])).rows[0]?.content as string | undefined;
      const line = `- (${source}) ${text.replace(/\s+/g, " ").slice(0, 300)}`;
      const content = (prev ? `${prev}\n${line}` : line).slice(-4000);
      return Number((await c.query(
        `INSERT INTO wf.improvement_artifacts (class, key, project_id, version, content, author, reason, source_label, motivating_failures) VALUES ('client_note', 'memory', $1, $2, $3, 'system', $4, $5, $6) RETURNING id`,
        [projectId, v, content, `client memory from ${source}`, source, failures],
      )).rows[0].id);
    });
  }

  /**
   * Live effect for a client between two times: draft tasks of report
   * objectives, their first-pass rate (the first output passed), rejection
   * rate (any enforced fail) and operator edits per run.
   */
  async liveStats(projectId: string, from: Date, to: Date): Promise<LiveStats> {
    return this.tx(async (c) => {
      const r = (await c.query(
        `WITH d AS (
           SELECT t.id FROM wf.tasks t JOIN wf.objectives o ON o.id = t.objective_id
            WHERE o.project_id = $1 AND t.idempotency_key = 'plan:draft' AND o.created_at >= $2 AND o.created_at < $3 AND o.statement NOT LIKE 'TEST RUN%'
              AND EXISTS (SELECT 1 FROM wf.verdicts v WHERE v.task_id = t.id AND v.enforced))
         SELECT count(*)::int AS runs,
                count(*) FILTER (WHERE (SELECT v.decision FROM wf.verdicts v WHERE v.task_id = d.id AND v.enforced ORDER BY v.id LIMIT 1) = 'pass')::int AS first_pass,
                count(*) FILTER (WHERE EXISTS (SELECT 1 FROM wf.verdicts v WHERE v.task_id = d.id AND v.enforced AND v.decision = 'fail'))::int AS rejected
           FROM d`,
        [projectId, from, to],
      )).rows[0];
      const edits = Number((await c.query(`SELECT count(*)::int AS n FROM wf.improvement_failures WHERE project_id = $1 AND source = 'operator_edit' AND recorded_at >= $2 AND recorded_at < $3`, [projectId, from, to])).rows[0].n);
      const runs = Number(r.runs);
      return { runs, firstPassRate: runs ? r.first_pass / runs : 0, rejectionRate: runs ? r.rejected / runs : 0, editsPerRun: runs ? edits / runs : 0 };
    });
  }
}

/**
 * The judge of the held-out set. It alone reads the cases (wf_verifier) and
 * returns only aggregate results: the proposer never sees a held-out case.
 */
export class HeldoutJudge {
  private readonly pool: Pool;
  private readonly role: string | null;
  constructor(pool: Pool, role: string | null = "wf_verifier") {
    this.pool = pool;
    this.role = role;
  }

  async add(projectId: string, category: string | null, data: unknown, sourceFailure: number | null): Promise<void> {
    await asRole(this.pool, this.role, (c) => c.query(`INSERT INTO wf.eval_heldout (project_id, category, case_data, source_failure) VALUES ($1,$2,$3,$4)`, [projectId, category, JSON.stringify(data), sourceFailure]));
  }

  /** Run an evaluation over the held-out cases; only the aggregate comes back. */
  async evaluate(projectId: string, run: (cases: Array<{ id: number; category: string | null; data: unknown }>) => Promise<SetResult>): Promise<SetResult> {
    const cases = await asRole(this.pool, this.role, async (c) => (await c.query(`SELECT id::int, category, case_data AS data FROM wf.eval_heldout WHERE project_id = $1 ORDER BY id`, [projectId])).rows);
    const r = await run(cases);
    // Case ids of the held-out set are not passed back either.
    return { ...r, passedCases: [] };
  }

  async resample(projectId: string, seed: number): Promise<number> {
    return asRole(this.pool, this.role, async (c) => Number((await c.query(`SELECT wf.resample_heldout($1, $2) AS n`, [projectId, seed])).rows[0].n));
  }
}
