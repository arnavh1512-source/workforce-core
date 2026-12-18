import type { Pool } from "pg";
import type { Category } from "../../../../src/improve/policy.ts";
import type { ImprovementStore } from "../../../../src/improve/store.ts";
import { maskPhones } from "../console/html.ts";

/**
 * Failure capture (improvement pass, batch 6; ADR-0026). Ground truth comes
 * from outcomes: verifier rejections, escalations, approval rejections,
 * operator edits and client replies, never from a model's opinion. Each
 * outcome is recorded once (a unique source key), per client, with its
 * period, agent, the artifact versions the task ran with, model and cost.
 * Reasons are untrusted text: phone-masked and cut to length; no secrets are
 * ever in them (they are verdict reasons, operator notes and reply text).
 */
export function categorize(reason: string): Category {
  const r = reason.toLowerCase();
  if (/without a claim citation|which is not a claim|does not end with its value|claims not cited/.test(r)) return "uncited_number";
  if (/recomputed|has no metric|could not be recomputed|has no source records|wrong number|figure is wrong/.test(r)) return "wrong_number";
  if (/cause without data|cites no data|unsupported cause/.test(r)) return "unsupported_cause";
  if (/data unavailable|missing|not in the data|must say|date range|unreadable|quotes no figures|is empty/.test(r)) return "missing_data";
  if (/\btone\b|wording|too long|jargon|too formal|rude|confusing/.test(r)) return "tone";
  return "other";
}

const clean = (s: string) => maskPhones(s.replace(/\s+/g, " ").trim()).slice(0, 2000);

/** Split "c1: ...; c2: ..." verdict reasons into one entry per failed criterion. */
function perCriterion(reasons: string[], failed: string[]): Array<{ id: string; reason: string }> {
  return failed.map((id) => ({ id, reason: reasons.find((r) => r.startsWith(`${id}:`)) ?? `${id}: not met` }));
}

export async function captureFailures(pool: Pool, store: ImprovementStore): Promise<number> {
  let n = 0;
  const c = await pool.connect();
  let rows: {
    verdicts: Array<Record<string, any>>;
    escalations: Array<Record<string, any>>;
    rejections: Array<Record<string, any>>;
    edits: Array<Record<string, any>>;
  };
  try {
    await c.query("BEGIN READ ONLY");
    await c.query("SET LOCAL ROLE wf_orchestrator");
    const common = `o.project_id, (SELECT r.period_key FROM wf.schedule_runs r WHERE r.objective_id = o.id) AS period, t.agent_definition_id AS agent,
                    COALESCE((SELECT v.versions FROM wf.task_run_versions v WHERE v.task_id = t.id), '{}'::jsonb) AS versions,
                    (SELECT u.model FROM wf.usage_records u WHERE u.task_id = t.id ORDER BY u.id DESC LIMIT 1) AS model,
                    (SELECT sum(u.cost_usd) FROM wf.usage_records u WHERE u.task_id = t.id)::float8 AS cost`;
    rows = {
      verdicts: (await c.query(
        `SELECT v.id, v.reasons, v.failed_criteria, v.output_version, t.id AS task_id, ${common}
           FROM wf.verdicts v JOIN wf.tasks t ON t.id = v.task_id JOIN wf.objectives o ON o.id = t.objective_id
          WHERE v.enforced AND v.decision = 'fail' AND t.idempotency_key = 'plan:draft' AND o.statement NOT LIKE 'TEST RUN%'`,
      )).rows,
      escalations: (await c.query(
        `SELECT m.id, m.payload, t.id AS task_id, ${common}
           FROM wf.messages m JOIN wf.tasks t ON t.id = m.task_id JOIN wf.objectives o ON o.id = t.objective_id
          WHERE m.type = 'escalation' AND t.idempotency_key = 'plan:draft' AND o.statement NOT LIKE 'TEST RUN%'`,
      )).rows,
      rejections: (await c.query(
        `SELECT a.id, a.rationale, a.tool, t.id AS task_id, ${common}
           FROM wf.approvals a JOIN wf.tasks t ON t.id = a.task_id JOIN wf.objectives o ON o.id = t.objective_id
          WHERE a.status = 'REJECTED' AND a.action_hash IS NOT NULL`,
      )).rows,
      edits: (await c.query(
        `SELECT d.project_id, d.key, d.version, d.content->>'editedBy' AS by FROM wf.project_documents d WHERE d.kind = 'proposal' AND d.content ? 'editedBy'`,
      )).rows,
    };
    await c.query("COMMIT");
  } catch (err) {
    await c.query("ROLLBACK").catch(() => {});
    throw err;
  } finally {
    c.release();
  }
  const base = (r: Record<string, any>) => ({ projectId: r.project_id, period: r.period ?? null, agentId: r.agent ?? null, versionsUsed: r.versions ?? {}, taskId: r.task_id ?? null, model: r.model ?? null, costUsd: r.cost ?? null });
  for (const v of rows.verdicts) {
    for (const { id, reason } of perCriterion(v.reasons as string[], v.failed_criteria as string[])) {
      const got = await store.recordFailure({ ...base(v), outputVersion: v.output_version, source: "verifier", category: categorize(reason), failedCheck: id, reason: clean(reason), operatorNote: null, sourceKey: `verdict:${v.id}:${id}` });
      if (got) n++;
    }
  }
  for (const e of rows.escalations) {
    const reasons = ((e.payload?.reasons ?? []) as string[]).join("; ");
    const got = await store.recordFailure({ ...base(e), outputVersion: null, source: "escalation", category: categorize(reasons), failedCheck: e.payload?.kind ?? null, reason: clean(`${e.payload?.kind ?? "escalated"}: ${reasons}`), operatorNote: null, sourceKey: `escalation:${e.id}` });
    if (got) n++;
  }
  for (const a of rows.rejections) {
    const note = clean(String(a.rationale ?? ""));
    const got = await store.recordFailure({ ...base(a), outputVersion: null, source: "approval_rejection", category: categorize(note), failedCheck: a.tool ?? null, reason: note || "rejected", operatorNote: note || null, sourceKey: `approval:${a.id}` });
    if (got) n++;
  }
  for (const d of rows.edits) {
    const got = await store.recordFailure({ projectId: d.project_id, period: null, agentId: null, versionsUsed: {}, taskId: null, outputVersion: null, source: "operator_edit", category: "other", failedCheck: null, reason: clean(`proposal ${d.key} edited by the operator (version ${d.version})`), model: null, costUsd: null, operatorNote: null, sourceKey: `edit:${d.project_id}:${d.key}:${d.version}` });
    if (got) n++;
  }
  return n;
}

/**
 * A client's reply (fake channel in fake mode): recorded as a failure when it
 * corrects or rejects something, and as a client-memory note in every case,
 * labelled by its source and used only in that client's tasks.
 */
export async function recordClientReply(store: ImprovementStore, projectId: string, text: string, opts: { correction: boolean; ref: string }): Promise<void> {
  const t = clean(text);
  if (opts.correction) {
    await store.recordFailure({ projectId, period: null, agentId: null, versionsUsed: {}, taskId: null, outputVersion: null, source: "client_reply", category: categorize(t), failedCheck: null, reason: t, model: null, costUsd: null, operatorNote: null, sourceKey: `reply:${opts.ref}` });
  }
  await store.addClientNote(projectId, t, "client reply");
}
