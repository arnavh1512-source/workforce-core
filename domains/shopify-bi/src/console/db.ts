import { stampFor } from "../../../../src/quality/verification.ts";
import type { Criterion } from "../../../../src/verification/checks.ts";
import type { Pool, PoolClient } from "pg";
import { listBlockedTasks, type BlockedTask } from "../../../../src/db/blocked.ts";

/**
 * The console's database access. Reads run read-only as wf_human; decisions
 * run as wf_human through the existing guarded paths (approval column grants
 * and their trigger, resolve_blocked, decide_gate_promotion,
 * operator_document_put); audit records go through wf.audit_event as
 * wf_orchestrator. The console never connects as the schema owner for a
 * decision, and never writes around these paths (ADR-0025).
 */
export async function asRole<T>(pool: Pool, role: "wf_human" | "wf_orchestrator", readOnly: boolean, fn: (c: PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query(readOnly ? "BEGIN READ ONLY" : "BEGIN");
    await c.query(`SET LOCAL ROLE ${role}`);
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
export const read = <T>(pool: Pool, fn: (c: PoolClient) => Promise<T>) => asRole(pool, "wf_human", true, fn);

/** One audit record per console action. Never pass passwords, tokens or full phone numbers. */
export async function audit(pool: Pool, operator: string, action: string, subject: string, detail: Record<string, unknown> = {}): Promise<void> {
  await asRole(pool, "wf_orchestrator", false, (c) => c.query(`SELECT wf.audit_event($1, $2, $3)`, [`console:${action}`, subject.slice(0, 500), JSON.stringify({ operator, ...detail })]));
}

/**
 * Review C5: the console must not run with more power than its roles give it.
 * A superuser or the owner of the wf schema would bypass every grant, so the
 * CLI refuses to start; the login must be a member of the roles it switches to.
 */
export async function consoleLoginProblems(pool: Pool): Promise<string[]> {
  const r = (
    await pool.query(
      `SELECT current_user AS u, r.rolsuper AS su, r.rolbypassrls AS bypass,
              (SELECT n.nspowner = r.oid FROM pg_namespace n WHERE n.nspname = 'wf') AS owner,
              ARRAY(SELECT g FROM unnest($1::text[]) g WHERE NOT pg_has_role(current_user, g, 'MEMBER')) AS missing
         FROM pg_roles r WHERE r.rolname = current_user`,
      [["wf_human", "wf_orchestrator", "wf_worker"]],
    )
  ).rows[0] as { u: string; su: boolean; bypass: boolean; owner: boolean; missing: string[] };
  const out: string[] = [];
  if (r.su) out.push(`${r.u} is a superuser; create a console login with: pnpm console:login`);
  else if (r.bypass) out.push(`${r.u} can bypass row security; use a console login from: pnpm console:login`);
  if (r.owner) out.push(`${r.u} owns the wf schema (it would bypass every grant); use a console login from: pnpm console:login`);
  if (!r.su && r.missing.length) out.push(`${r.u} is not a member of ${r.missing.join(", ")}`);
  return out;
}

// ---- needs me ---------------------------------------------------------------
export type PendingApproval = { id: string; tool: string | null; kind: string; summary: string; view: Record<string, unknown> | null; requestedAt: Date; client: string; objectiveId: string; taskId: string | null };

export async function pendingApprovals(pool: Pool): Promise<PendingApproval[]> {
  return read(pool, async (c) =>
    (await c.query(
      `SELECT a.id, a.tool, a.kind, a.summary, a.action_view, a.requested_at, o.project_id, a.objective_id, a.task_id
         FROM wf.approvals a JOIN wf.objectives o ON o.id = a.objective_id
        WHERE a.status = 'PENDING' AND NOT EXISTS (SELECT 1 FROM wf.approval_voids v WHERE v.approval_id = a.id)
        ORDER BY a.requested_at, a.id`,
    )).rows.map((r) => ({ id: r.id, tool: r.tool, kind: r.kind, summary: r.summary, view: r.action_view, requestedAt: r.requested_at, client: r.project_id, objectiveId: r.objective_id, taskId: r.task_id })),
  );
}

export async function blockedTasks(pool: Pool): Promise<BlockedTask[]> {
  return read(pool, (c) => listBlockedTasks(c));
}

export async function pendingGatePromotions(pool: Pool): Promise<Array<{ id: number; gate: string; evidence: string; requestedBy: string; requestedAt: Date }>> {
  return read(pool, async (c) =>
    (await c.query(`SELECT id, gate, evidence, requested_by, requested_at FROM wf.gate_promotion_requests WHERE status = 'PENDING' ORDER BY id`)).rows.map((r) => ({
      id: Number(r.id), gate: r.gate, evidence: r.evidence, requestedBy: r.requested_by, requestedAt: r.requested_at,
    })),
  );
}

// ---- one approval -----------------------------------------------------------
export type ApprovalDetail = PendingApproval & {
  status: string;
  /** An action approval (a send), decided by its content hash; otherwise decided with a note (review C8). */
  actionApproval: boolean;
  /** For accept-with-caveats: the attempt that would be accepted (fewest unmet criteria). */
  bestVersion: number | null;
  contentHash: string | null;
  decidedContentHash: string | null;
  decidedOperator: string | null;
  decidedAt: Date | null;
  rationale: string | null;
  voided: { reason: string; at: Date } | null;
  used: { at: Date } | null;
  verifier: { decision: string | null; reasons: string[]; outputVersion: number; at: Date } | null;
};

export async function approvalDetail(pool: Pool, id: string): Promise<ApprovalDetail | null> {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  return read(pool, async (c) => {
    const a = (await c.query(
      `SELECT a.*, o.project_id, v.reason AS void_reason, v.voided_at, u.used_at
         FROM wf.approvals a JOIN wf.objectives o ON o.id = a.objective_id
         LEFT JOIN wf.approval_voids v ON v.approval_id = a.id LEFT JOIN wf.approval_uses u ON u.approval_id = a.id
        WHERE a.id = $1`,
      [id],
    )).rows[0];
    if (!a) return null;
    // The verifier result for the report this send belongs to: the latest enforced verdict on the objective's draft task.
    const ver = (await c.query(
      `SELECT v.decision, v.reasons, v.output_version, v.created_at FROM wf.verdicts v JOIN wf.tasks t ON t.id = v.task_id
        WHERE t.objective_id = $1 AND t.idempotency_key = 'plan:draft' AND v.enforced ORDER BY v.id DESC LIMIT 1`,
      [a.objective_id],
    )).rows[0];
    return {
      id: a.id, tool: a.tool, kind: a.kind, summary: a.summary, view: a.action_view, requestedAt: a.requested_at, client: a.project_id, objectiveId: a.objective_id, taskId: a.task_id,
      status: a.status, contentHash: a.content_hash, decidedContentHash: a.decided_content_hash, decidedOperator: a.decided_operator, decidedAt: a.decided_at, rationale: a.rationale,
      voided: a.void_reason ? { reason: a.void_reason, at: a.voided_at } : null,
      used: a.used_at ? { at: a.used_at } : null,
      verifier: ver ? { decision: ver.decision, reasons: ver.reasons, outputVersion: ver.output_version, at: ver.created_at } : null,
      actionApproval: a.action_hash !== null,
      bestVersion: a.task_id && a.kind === "accept_with_caveats" ? (((await c.query(BEST_ATTEMPT, [a.task_id])).rows[0].v as number | null) ?? null) : null,
    };
  });
}

/**
 * Approve exactly the content the operator was shown. The trigger refuses a
 * hash that differs from the request's (WF100), a void approval, and anyone
 * but a wf_human member. The waiting task is then released to continue.
 */
/**
 * Approve an action: the operator signs off on the exact content (batch 5.5).
 * When the system set more than one sign-off for the action's risk and gate
 * risk_review enforces, the approval waits for sign-offs from different
 * people; the database refuses an approval with too few (WF101).
 */
export async function approve(pool: Pool, id: string, contentHash: string, operator: string): Promise<{ approved: boolean; signoffs: number; required: number }> {
  return asRole(pool, "wf_human", false, async (c) => {
    const a = (await c.query(`SELECT required_signoffs, status FROM wf.approvals WHERE id = $1`, [id])).rows[0] as { required_signoffs: number; status: string } | undefined;
    if (!a || a.status !== "PENDING") throw new Error("this approval is no longer pending");
    const already = (await c.query(`SELECT 1 FROM wf.approval_signoffs WHERE approval_id = $1 AND operator = $2`, [id, operator])).rowCount;
    if (!already) await c.query(`INSERT INTO wf.approval_signoffs (approval_id, operator, content_hash) VALUES ($1, $2, $3)`, [id, operator, contentHash]);
    const signoffs = Number((await c.query(`SELECT count(DISTINCT operator)::int AS n FROM wf.approval_signoffs WHERE approval_id = $1 AND content_hash = $2`, [id, contentHash])).rows[0].n);
    const enforce = (await c.query(`SELECT mode FROM wf.gates WHERE id = 'risk_review'`)).rows[0]?.mode === "enforce";
    if (enforce && signoffs < a.required_signoffs) return { approved: false, signoffs, required: a.required_signoffs };
    const r = await c.query(
      `UPDATE wf.approvals SET status = 'APPROVED', rationale = $3, decided_operator = $2, decided_content_hash = $4
        WHERE id = $1 AND status = 'PENDING' RETURNING task_id`,
      [id, operator, `approved in the console by ${operator}`, contentHash],
    );
    if (r.rowCount !== 1) throw new Error("this approval is no longer pending");
    const task = r.rows[0].task_id as string | null;
    if (task) {
      const t = (await c.query(`SELECT status, blocked_reason FROM wf.tasks WHERE id = $1`, [task])).rows[0];
      if (t?.status === "BLOCKED" && t.blocked_reason === "awaiting_approval") await c.query(`SELECT wf.resolve_blocked($1, 'retry', $2)`, [task, `approval ${id} approved by ${operator}`]);
    }
    return { approved: true, signoffs, required: a.required_signoffs };
  });
}

// ---- batch 6: the self-improvement loop ------------------------------------------
/** `closed`: companies whose quality and cost are their own; the weekly trends leave them out. */
export async function improvements(pool: Pool, closed: ReadonlySet<string> = new Set()) {
  return read(pool, async (c) => {
    const changes = (await c.query(`SELECT ch.*, a.sunset_at, a.rejustifications FROM wf.improvement_changes ch LEFT JOIN wf.improvement_artifacts a ON a.id = ch.artifact_id ORDER BY ch.id DESC`)).rows as Array<Record<string, any>>;
    // Add-on C: the notices (failure records) rules rest on; a person can withdraw one.
    const notices = (await c.query(`SELECT id, project_id, category, source, recorded_at, withdrawn_at, withdrawn_reason FROM wf.improvement_failures ORDER BY id DESC LIMIT 50`)).rows;
    const failures = (await c.query(`SELECT project_id, category, count(*)::int AS n, max(recorded_at) AS last FROM wf.improvement_failures GROUP BY project_id, category ORDER BY project_id, category`)).rows;
    const heldout = (await c.query(`SELECT project_id, n::int FROM wf.heldout_counts()`)).rows;
    const cases = (await c.query(`SELECT project_id, set_name, count(*)::int AS n FROM wf.eval_cases GROUP BY project_id, set_name ORDER BY 1, 2`)).rows;
    // Weekly trends over report drafts (test runs excluded): first-pass and rejection rates, escalations, operator edits, cost per report.
    const trends = (await c.query(
      `WITH d AS (
         SELECT t.id, date_trunc('week', o.created_at, 'Asia/Kolkata') AS wk,
                (SELECT v.decision FROM wf.verdicts v WHERE v.task_id = t.id AND v.enforced ORDER BY v.id LIMIT 1) AS first,
                EXISTS (SELECT 1 FROM wf.verdicts v WHERE v.task_id = t.id AND v.enforced AND v.decision = 'fail') AS rejected,
                EXISTS (SELECT 1 FROM wf.messages m WHERE m.task_id = t.id AND m.type = 'escalation') AS escalated,
                COALESCE((SELECT sum(u.cost_usd) FROM wf.usage_records u WHERE u.objective_id = o.id), 0)::float8 AS cost
           FROM wf.tasks t JOIN wf.objectives o ON o.id = t.objective_id
          WHERE t.idempotency_key = 'plan:draft' AND o.statement NOT LIKE 'TEST RUN%'
            AND NOT EXISTS (SELECT 1 FROM unnest($1::text[]) x WHERE x = o.project_id))
       SELECT wk, count(*)::int AS runs, count(*) FILTER (WHERE first = 'pass')::int AS first_pass, count(*) FILTER (WHERE rejected)::int AS rejected,
              count(*) FILTER (WHERE escalated)::int AS escalated, avg(cost)::float8 AS cost,
              (SELECT count(*)::int FROM wf.improvement_failures f WHERE f.source = 'operator_edit' AND date_trunc('week', f.recorded_at, 'Asia/Kolkata') = d.wk) AS edits
         FROM d WHERE first IS NOT NULL GROUP BY wk ORDER BY wk DESC LIMIT 12`, [[...closed]],
    )).rows;
    return { changes, failures, heldout, cases, trends, notices };
  });
}

export async function improvementDecide(pool: Pool, id: number, decision: "undo" | "reject" | "apply", operator: string, note: string): Promise<void> {
  await asRole(pool, "wf_human", false, (c) =>
    decision === "apply" ? c.query(`SELECT wf.improvement_apply_by_operator($1, $2, $3)`, [id, operator, note]) : c.query(`SELECT wf.improvement_decide($1, $2, $3, $4)`, [id, decision, operator, note]),
  );
}

/** Add-on C: a person re-justifies a rule for 1 to 90 more days, with the reason. */
export async function rejustifyRule(pool: Pool, id: number, operator: string, note: string, days: number): Promise<void> {
  await asRole(pool, "wf_human", false, (c) => c.query(`SELECT wf.improvement_rejustify($1, $2, $3, $4)`, [id, operator, note, days]));
}

/** Which company a notice is about. */
export async function noticeProject(pool: Pool, id: number): Promise<string | null> {
  return asRole(pool, "wf_human", true, async (c) => (await c.query(`SELECT project_id FROM wf.improvement_failures WHERE id = $1`, [id])).rows[0]?.project_id ?? null);
}
/** Add-on C: a person withdraws a notice; every rule resting on it is flagged. Returns how many. */
export async function withdrawNotice(pool: Pool, id: number, operator: string, reason: string): Promise<number> {
  return asRole(pool, "wf_human", false, async (c) => Number((await c.query(`SELECT wf.withdraw_failure($1, $2, $3) AS n`, [id, operator, reason])).rows[0].n));
}

// ---- batch 5: problem reports and maybe-sent decisions ------------------------
export async function problemReports(pool: Pool) {
  return read(pool, async (c) =>
    (await c.query(`SELECT id, task_id, project_id, kind, detail, reported_at FROM wf.problem_reports WHERE resolved_at IS NULL ORDER BY id`)).rows as Array<{ id: string; task_id: string; project_id: string; kind: string; detail: string; reported_at: Date }>,
  );
}

export async function resolveProblem(pool: Pool, id: number, note: string, operator: string): Promise<void> {
  await asRole(pool, "wf_human", false, (c) => c.query(`SELECT wf.resolve_problem($1, $2, $3)`, [id, note, operator]));
}

/** Sends whose outcome is unknown: the task is blocked, the operation waits for a person. Nothing is resent automatically. */
export async function maybeSent(pool: Pool) {
  return read(pool, async (c) =>
    (await c.query(
      `SELECT op.op_key, op.tool, op.status, op.attempts, op.updated_at, t.id AS task_id, o.project_id
         FROM wf.tool_operations op JOIN wf.tasks t ON t.id = op.task_id JOIN wf.objectives o ON o.id = t.objective_id
        WHERE op.status IN ('AMBIGUOUS', 'STARTED') AND t.status = 'BLOCKED' AND t.blocked_reason = 'ambiguous_side_effect'
        ORDER BY op.updated_at`,
    )).rows as Array<{ op_key: string; tool: string; status: string; attempts: number; updated_at: Date; task_id: string; project_id: string }>,
  );
}

/** A person's decision: "sent" records it as done (a retry replays, never resends); "not_sent" allows one send. */
export async function decideMaybeSent(pool: Pool, opKey: string, outcome: "sent" | "not_sent", note: string, operator: string): Promise<void> {
  await asRole(pool, "wf_human", false, async (c) => {
    const task = (await c.query(`SELECT task_id FROM wf.tool_operations WHERE op_key = $1`, [opKey])).rows[0]?.task_id as string | undefined;
    await c.query(`SELECT wf.resolve_maybe_sent($1, $2, $3, $4)`, [opKey, outcome, note, operator]);
    if (!task) return;
    const t = (await c.query(`SELECT status, blocked_reason FROM wf.tasks WHERE id = $1`, [task])).rows[0];
    if (t?.status === "BLOCKED" && t.blocked_reason === "ambiguous_side_effect") await c.query(`SELECT wf.resolve_blocked($1, 'retry', $2)`, [task, `maybe-sent decided by ${operator}: ${outcome}`]);
  });
}

/** The same rule as wf._best_attempt (0009), which wf_human may not execute: fewest unmet criteria, latest on a tie. */
const BEST_ATTEMPT = `SELECT COALESCE(
    (SELECT v.output_version FROM wf.verdicts v WHERE v.task_id = $1 AND v.enforced AND v.decision = 'fail'
      ORDER BY cardinality(v.failed_criteria), v.output_version DESC LIMIT 1),
    (SELECT max(version) FROM wf.task_outputs WHERE task_id = $1)) AS v`;

/**
 * Review C8: an approval that is not an action approval (no content to hash,
 * such as accepting an escalated task's best attempt with caveats) is decided
 * with a required note. Accepting with caveats then completes the escalated
 * task on its best attempt through wf.resolve_blocked; a task waiting on the
 * approval continues. Nothing here applies to send approvals.
 */
export async function approveNonAction(pool: Pool, id: string, note: string, operator: string): Promise<{ accepted: number | null }> {
  return asRole(pool, "wf_human", false, async (c) => {
    const r = await c.query(
      `UPDATE wf.approvals SET status = 'APPROVED', rationale = $3, decided_operator = $2
        WHERE id = $1 AND status = 'PENDING' AND action_hash IS NULL RETURNING task_id, kind`,
      [id, operator, note],
    );
    if (r.rowCount !== 1) throw new Error("this approval is not a pending approval of this kind");
    const { task_id: task, kind } = r.rows[0] as { task_id: string | null; kind: string };
    if (!task) return { accepted: null };
    const t = (await c.query(`SELECT status, blocked_reason FROM wf.tasks WHERE id = $1`, [task])).rows[0];
    if (t?.status !== "BLOCKED") return { accepted: null };
    if (kind === "accept_with_caveats" && t.blocked_reason === "escalated") {
      const best = (await c.query(BEST_ATTEMPT, [task])).rows[0].v as number;
      await c.query(`SELECT wf.resolve_blocked($1, 'accept_with_caveats', $2, $3)`, [task, `${note} (accepted by ${operator})`, best]);
      return { accepted: best };
    }
    if (t.blocked_reason === "awaiting_approval") await c.query(`SELECT wf.resolve_blocked($1, 'retry', $2)`, [task, `approval ${id} approved by ${operator}`]);
    return { accepted: null };
  });
}

/** Reject with a reason (required by the trigger); the waiting send task is cancelled, so it can never send. */
export async function reject(pool: Pool, id: string, reason: string, operator: string): Promise<void> {
  await asRole(pool, "wf_human", false, async (c) => {
    const r = await c.query(
      `UPDATE wf.approvals SET status = 'REJECTED', rationale = $3, decided_operator = $2 WHERE id = $1 AND status = 'PENDING' RETURNING task_id`,
      [id, operator, reason],
    );
    if (r.rowCount !== 1) throw new Error("this approval is no longer pending");
    const task = r.rows[0].task_id as string | null;
    if (task) {
      const t = (await c.query(`SELECT status FROM wf.tasks WHERE id = $1`, [task])).rows[0];
      if (t?.status === "BLOCKED") await c.query(`SELECT wf.resolve_blocked($1, 'cancel', $2)`, [task, `send rejected by ${operator}: ${reason}`]);
    }
  });
}

export async function decideGate(pool: Pool, requestId: number, decision: "APPROVED" | "REJECTED", note: string, operator: string): Promise<void> {
  await asRole(pool, "wf_human", false, (c) => c.query(`SELECT wf.decide_gate_promotion($1, $2, $3, $4)`, [requestId, decision, note, operator]));
}

/** The operator's only document write: imports and edited proposals, through the audited definer function. */
export async function operatorPut(pool: Pool, client: string, kind: "import" | "proposal", key: string, content: unknown, operator: string, note: string): Promise<number> {
  return asRole(pool, "wf_human", false, async (c) => {
    const head = (await c.query(`SELECT COALESCE(max(version), 0) AS v FROM wf.project_documents WHERE project_id = $1 AND kind = $2 AND key = $3`, [client, kind, key])).rows[0].v as number;
    return (await c.query(`SELECT wf.operator_document_put($1, $2, $3, $4, $5, $6, $7) AS v`, [client, kind, key, head, JSON.stringify(content), operator, note])).rows[0].v as number;
  });
}

/**
 * Review C1: an edited proposal. One wf_human transaction writes the new version
 * (audited definer function), voids every approval of this proposal that was not
 * used yet, pending or approved (wf.operator_void_approval, audited), and lets a
 * task waiting on one of them continue so it asks again for the new version.
 */
export async function editProposal(pool: Pool, client: string, key: string, content: unknown, operator: string, note: string): Promise<{ version: number; voided: number }> {
  return asRole(pool, "wf_human", false, async (c) => {
    const head = (await c.query(`SELECT COALESCE(max(version), 0) AS v FROM wf.project_documents WHERE project_id = $1 AND kind = 'proposal' AND key = $2`, [client, key])).rows[0].v as number;
    const version = (await c.query(`SELECT wf.operator_document_put($1, 'proposal', $2, $3, $4, $5, $6) AS v`, [client, key, head, JSON.stringify(content), operator, note])).rows[0].v as number;
    const open = (
      await c.query(
        `SELECT a.id, a.task_id FROM wf.approvals a JOIN wf.objectives o ON o.id = a.objective_id
          WHERE o.project_id = $1 AND a.action_view->>'proposalKey' = $2 AND a.status IN ('PENDING', 'APPROVED')
            AND NOT EXISTS (SELECT 1 FROM wf.approval_voids v WHERE v.approval_id = a.id)
            AND NOT EXISTS (SELECT 1 FROM wf.approval_uses u WHERE u.approval_id = a.id)`,
        [client, key],
      )
    ).rows as Array<{ id: string; task_id: string | null }>;
    for (const a of open) {
      await c.query(`SELECT wf.operator_void_approval($1, $2, $3)`, [a.id, `draft edited to version ${version}`, operator]);
      if (!a.task_id) continue;
      const t = (await c.query(`SELECT status, blocked_reason FROM wf.tasks WHERE id = $1`, [a.task_id])).rows[0];
      if (t?.status === "BLOCKED" && t.blocked_reason === "awaiting_approval") await c.query(`SELECT wf.resolve_blocked($1, 'retry', $2)`, [a.task_id, `draft edited to version ${version} by ${operator}`]);
    }
    return { version, voided: open.length };
  });
}

export async function latestDocument(pool: Pool, client: string, kind: string, key: string): Promise<{ version: number; content: unknown; createdAt: Date } | null> {
  return read(pool, async (c) => {
    const r = (await c.query(`SELECT version, content, created_at FROM wf.project_documents WHERE project_id = $1 AND kind = $2 AND key = $3 ORDER BY version DESC LIMIT 1`, [client, kind, key])).rows[0];
    return r ? { version: r.version, content: r.content, createdAt: r.created_at } : null;
  });
}

export async function documentVersions(pool: Pool, client: string, kind: string): Promise<Array<{ key: string; version: number; createdAt: Date; createdBy: string; content: unknown }>> {
  return read(pool, async (c) =>
    (await c.query(`SELECT key, version, created_at, created_by, content FROM wf.project_documents WHERE project_id = $1 AND kind = $2 ORDER BY key, version DESC`, [client, kind])).rows.map((r) => ({
      key: r.key, version: r.version, createdAt: r.created_at, createdBy: r.created_by, content: r.content,
    })),
  );
}

// ---- runs, verifier, costs, alerts ---------------------------------------------
export async function runs(pool: Pool) {
  return read(pool, async (c) =>
    (await c.query(
      `SELECT r.project_id, r.schedule_id, r.period_key, o.id AS objective_id, o.status, o.created_at,
              (SELECT jsonb_agg(jsonb_build_object('id', t.id, 'key', t.idempotency_key, 'status', t.status, 'blocked', t.blocked_detail,
                                                   'failure', t.failure, 'cancel', t.cancel_reason) ORDER BY t.created_at)
                 FROM wf.tasks t WHERE t.objective_id = o.id) AS tasks
         FROM wf.schedule_runs r JOIN wf.objectives o ON o.id = r.objective_id
        ORDER BY r.project_id, r.period_key DESC, r.schedule_id`,
    )).rows,
  );
}

export async function taskDetail(pool: Pool, id: string) {
  if (!/^[0-9a-f-]{36}$/.test(id)) return null;
  return read(pool, async (c) => {
    const t = (await c.query(`SELECT t.*, o.project_id AS client FROM wf.tasks t JOIN wf.objectives o ON o.id = t.objective_id WHERE t.id = $1`, [id])).rows[0];
    if (!t) return null;
    const events = (await c.query(`SELECT from_status, to_status, actor, at FROM wf.task_events WHERE task_id = $1 ORDER BY at`, [id])).rows;
    const outputs = (await c.query(`SELECT version, content, trust, created_at FROM wf.task_outputs WHERE task_id = $1 ORDER BY version`, [id])).rows;
    const verdicts = (await c.query(`SELECT output_version, gate, method, enforced, decision, reasons, artifact_versions, created_at FROM wf.verdicts WHERE task_id = $1 ORDER BY id`, [id])).rows;
    const criteria = ((await c.query(`SELECT criteria FROM wf.acceptance_criteria WHERE task_id = $1`, [id])).rows[0]?.criteria ?? []) as Criterion[];
    return { task: t, events, outputs, verdicts, stamps: verdicts.map((v) => stampFor(v, criteria)) };
  });
}

export async function verifierRows(pool: Pool) {
  return read(pool, async (c) =>
    (await c.query(
      `SELECT v.id, v.decision, v.reasons, v.failed_criteria, v.output_version, v.created_at, v.gate, v.enforced, t.id AS task_id, o.project_id, o.statement
         FROM wf.verdicts v JOIN wf.tasks t ON t.id = v.task_id JOIN wf.objectives o ON o.id = t.objective_id
        WHERE t.idempotency_key = 'plan:draft' ORDER BY v.created_at DESC, v.id DESC LIMIT 500`,
    )).rows,
  );
}

export async function costRows(pool: Pool) {
  return read(pool, async (c) =>
    (await c.query(
      `SELECT o.id, o.project_id, o.statement, o.created_at,
              COALESCE((SELECT sum(u.cost_usd) FROM wf.usage_records u WHERE u.objective_id = o.id), 0)::text AS model_usd,
              COALESCE((SELECT sum(x.cost_usd) FROM wf.tool_costs x WHERE x.objective_id = o.id), 0)::text AS tool_usd,
              (SELECT r.schedule_id || ' ' || r.period_key FROM wf.schedule_runs r WHERE r.objective_id = o.id) AS run
         FROM wf.objectives o ORDER BY o.project_id, o.created_at`,
    )).rows,
  );
}

export async function alertRows(pool: Pool) {
  return read(pool, async (c) => ({
    expired: (await c.query(`SELECT t.id, o.project_id, t.status, t.lease_owner, t.lease_expires_at FROM wf.tasks t JOIN wf.objectives o ON o.id = t.objective_id WHERE t.status IN ('CLAIMED','IN_PROGRESS') AND t.lease_expires_at < clock_timestamp() ORDER BY t.lease_expires_at`)).rows,
    // Review C14: updated_at moves on every heartbeat (0003 trigger), so "stuck" is time since the last status change.
    stuck: (await c.query(
      `SELECT * FROM (SELECT t.id, o.project_id, t.status, COALESCE((SELECT max(e.at) FROM wf.task_events e WHERE e.task_id = t.id), t.created_at) AS changed_at
                        FROM wf.tasks t JOIN wf.objectives o ON o.id = t.objective_id WHERE t.status IN ('CLAIMED','IN_PROGRESS','REVIEW')) s
        WHERE s.changed_at < clock_timestamp() - interval '30 minutes' ORDER BY s.changed_at`,
    )).rows,
    retrying: (await c.query(`SELECT t.id, o.project_id, t.status, t.task_attempt, t.correction_round, t.provider_attempt FROM wf.tasks t JOIN wf.objectives o ON o.id = t.objective_id WHERE t.status NOT IN ('COMPLETED','FAILED','CANCELLED') AND (t.task_attempt > 0 OR t.correction_round > 0) ORDER BY t.updated_at DESC`)).rows,
    spend: (await c.query(
      `SELECT o.id, o.project_id, o.max_cost_usd::text AS cap, COALESCE(sum(u.cost_usd), 0)::text AS spent
         FROM wf.objectives o LEFT JOIN wf.usage_records u ON u.objective_id = o.id
        WHERE o.status IN ('ACTIVE','PARTIAL') GROUP BY o.id HAVING COALESCE(sum(u.cost_usd), 0) >= 0.8 * o.max_cost_usd ORDER BY o.project_id`,
    )).rows,
    ambiguous: (await c.query(`SELECT t.id, o.project_id, t.blocked_detail FROM wf.tasks t JOIN wf.objectives o ON o.id = t.objective_id WHERE t.status = 'BLOCKED' AND t.blocked_reason = 'ambiguous_side_effect' ORDER BY t.updated_at`)).rows,
    // Add-on E: security alerts (honeytokens): hints only, never a token.
    security: (await c.query(`SELECT id, kind, project_id, objective_id, task_id, detail, raised_at, acknowledged_by, acknowledged_at, note FROM wf.security_alerts ORDER BY id DESC LIMIT 100`)).rows,
    // Batch 4: spend caps near or reached (observe: alert only; enforce: the run was stopped).
    capAlerts: (await c.query(`SELECT task_id, detail, at FROM wf.spend_cap_alerts ORDER BY id DESC LIMIT 100`)).rows,
    // Batch 4: cache hit rate per agent, today against the 7 days before.
    cache: (await c.query(
      `SELECT agent,
              sum(cache_read_tokens) FILTER (WHERE created_at >= date_trunc('day', clock_timestamp(), 'Asia/Kolkata'))::float8 AS read_today,
              sum(input_tokens + cache_read_tokens + cache_write_tokens) FILTER (WHERE created_at >= date_trunc('day', clock_timestamp(), 'Asia/Kolkata'))::float8 AS total_today,
              sum(cache_read_tokens) FILTER (WHERE created_at < date_trunc('day', clock_timestamp(), 'Asia/Kolkata'))::float8 AS read_before,
              sum(input_tokens + cache_read_tokens + cache_write_tokens) FILTER (WHERE created_at < date_trunc('day', clock_timestamp(), 'Asia/Kolkata'))::float8 AS total_before
         FROM wf.usage_records WHERE created_at >= date_trunc('day', clock_timestamp(), 'Asia/Kolkata') - interval '7 days' GROUP BY agent ORDER BY agent`,
    )).rows,
  }));
}

export async function lastReports(pool: Pool): Promise<Map<string, { key: string; version: number; createdAt: Date }>> {
  return read(pool, async (c) => {
    const rows = (await c.query(`SELECT DISTINCT ON (project_id) project_id, key, version, created_at FROM wf.project_documents WHERE kind = 'report' ORDER BY project_id, created_at DESC`)).rows;
    return new Map(rows.map((r) => [r.project_id, { key: r.key, version: r.version, createdAt: r.created_at }]));
  });
}

/** ADR-0045: each company's AI spend this month against its cap (every model call, every program). */
export type SpendRow = { project_id: string; used_usd: string; reserved_usd: string; cap_usd: string; set_by: string | null; reason: string | null };
export type SpendEvent = { action: string; project_id: string; detail: { usedUsd?: number; capUsd?: number; agent?: string }; at: Date };
export async function spendMonth(pool: Pool, clients: string[]) {
  return asRole(pool, "wf_human", true, async (c) => ({
    rows: (await c.query(`SELECT * FROM wf.spend_month_overview($1)`, [clients])).rows as SpendRow[],
    mode: ((await c.query(`SELECT mode FROM wf.gates WHERE id = 'spend_caps'`)).rows[0]?.mode ?? "enforce") as string,
    events: (await c.query(`SELECT action, project_id, detail, at FROM wf.spend_month_events ORDER BY id DESC LIMIT 20`)).rows as SpendEvent[],
  }));
}

/** A person sets a company's monthly cap, with a reason; returns how many stopped tasks go on. */
export async function setSpendCap(pool: Pool, project: string, capUsd: string, reason: string, operator: string): Promise<number> {
  return asRole(pool, "wf_human", false, async (c) => (await c.query(`SELECT wf.set_project_spend_cap($1, $2, $3, $4) AS n`, [project, capUsd, reason, operator])).rows[0].n as number);
}

/** Add-on E: a person acknowledges a security alert, with a note. */
export async function acknowledgeAlert(pool: Pool, id: number, operator: string, note: string): Promise<void> {
  await asRole(pool, "wf_human", false, (c) => c.query(`SELECT wf.acknowledge_alert($1, $2, $3)`, [id, operator, note]));
}
