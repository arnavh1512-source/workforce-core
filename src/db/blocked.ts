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
                       WHERE d.task_id = t.id AND u.status IN ('FAILED','CANCELLED','BLOCKED')), '{}') AS failed_upstream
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
  }));
}
