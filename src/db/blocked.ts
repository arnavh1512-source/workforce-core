import type { Pool, PoolClient } from "pg";

export type BlockedTask = {
  taskId: string;
  objectiveId: string;
  projectId: string;
  objectiveStatus: string;
  description: string;
  reason: string;
  detail: string | null;
  blockedSince: Date;
  /** For upstream_failed: the failed or cancelled tasks this one depends on. */
  failedUpstream: string[];
  /** For escalated tasks: why, and the output version proposed as the best attempt. */
  escalation: { kind: string; bestVersion: number | null; reasons: string[] } | null;
};

/**
 * Tasks waiting for a decision (ADR-0004). A task blocked by a failed
 * upstream stays BLOCKED until a person cancels or fails it, or the
 * objective's deadline or budget ends the objective.
 */
export async function listBlockedTasks(
  db: Pool | PoolClient,
  filter: { projectId?: string; objectiveId?: string } = {},
): Promise<BlockedTask[]> {
  const r = await db.query(
    `SELECT t.id, t.objective_id, t.project_id, o.status AS objective_status, t.description,
            t.blocked_reason, t.blocked_detail,
            (SELECT max(e.at) FROM wf.task_events e WHERE e.task_id = t.id AND e.to_status = 'BLOCKED') AS since,
            COALESCE((SELECT array_agg(u.id::text ORDER BY u.id) FROM wf.task_dependencies d JOIN wf.tasks u ON u.id = d.depends_on
                       WHERE d.task_id = t.id AND u.status IN ('FAILED','CANCELLED','BLOCKED')), '{}') AS failed_upstream,
            (SELECT m.payload FROM wf.messages m WHERE m.task_id = t.id AND m.type = 'escalation' ORDER BY m.id DESC LIMIT 1) AS escalation
       FROM wf.tasks t JOIN wf.objectives o ON o.id = t.objective_id
      WHERE t.status = 'BLOCKED'
        AND ($1::text IS NULL OR t.project_id = $1)
        AND ($2::uuid IS NULL OR t.objective_id = $2)
      ORDER BY since, t.id`,
    [filter.projectId ?? null, filter.objectiveId ?? null],
  );
  return r.rows.map((x) => ({
    taskId: x.id,
    objectiveId: x.objective_id,
    projectId: x.project_id,
    objectiveStatus: x.objective_status,
    description: x.description,
    reason: x.blocked_reason,
    detail: x.blocked_detail,
    blockedSince: x.since,
    failedUpstream: x.failed_upstream,
    escalation: escalationOf(x),
  }));
}

function escalationOf(x: { blocked_reason: string; escalation: { kind: string; bestVersion: number | null; reasons: string[] } | null }) {
  if (x.blocked_reason !== "escalated" || !x.escalation) return null;
  return { kind: x.escalation.kind, bestVersion: x.escalation.bestVersion, reasons: x.escalation.reasons };
}
