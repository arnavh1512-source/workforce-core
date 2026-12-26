import type pg from "pg";
import { eraseAgain } from "../leaving/erase.ts";
import type { Removal } from "./removals.ts";

/**
 * What a restore does before anything may use the database again (ADR-0058).
 * A backup is the past: what was waiting in it may have been done since. So
 * sign-ins end, agents are stopped, and waiting work is listed and cancelled,
 * never run again. Then what was deleted since the backup is deleted again.
 * Run as the database's owner, inside one transaction.
 */
export type Held = { what: string; company: string; id: string };

const HOLD_REASON = "restored from a backup: not run again";

export async function holdAfterRestore(c: pg.ClientBase, backupMade: string, by: string): Promise<{ ended: Record<string, number>; held: Held[] }> {
  const ended: Record<string, number> = {};
  const held: Held[] = [];
  const count = async (name: string, sql: string) => { ended[name] = (await c.query(sql)).rowCount ?? 0; };
  const list = async (what: string, sql: string, args: unknown[] = []) => {
    for (const r of (await c.query<{ company: string; id: string }>(sql, args)).rows) held.push({ what, company: r.company, id: r.id });
  };

  // Sign-ins, and everything that would let one finish.
  await count("sign-ins", `UPDATE wf.ws_sessions SET revoked_at = clock_timestamp() WHERE revoked_at IS NULL`);
  await count("sign-in challenges", `UPDATE wf.ws_challenges SET used_at = COALESCE(used_at, clock_timestamp()), spent_at = clock_timestamp() WHERE spent_at IS NULL`);
  await count("confirmations", `UPDATE wf.ws_fresh SET used_at = clock_timestamp() WHERE used_at IS NULL`);
  await count("invite and reset links", `UPDATE wf.ws_invites SET revoked_at = clock_timestamp() WHERE used_at IS NULL AND revoked_at IS NULL`);

  // Agent work of the engine. Cancelled, so no lease of it is ever taken up again.
  const open = (await c.query<{ company: string; id: string }>(`SELECT project_id AS company, id FROM wf.objectives WHERE status IN ('ACTIVE', 'PARTIAL') ORDER BY id`)).rows;
  for (const o of open) {
    await c.query(`SELECT wf.cancel_objective($1, $2)`, [o.id, HOLD_REASON]);
    held.push({ what: "agent objective", company: o.company, id: o.id });
  }
  await c.query(`UPDATE wf.ownerships SET expires_at = clock_timestamp() WHERE expires_at > clock_timestamp()`);
  await list("approved action, approval withdrawn",
    `WITH v AS (INSERT INTO wf.approval_voids (approval_id, reason, voided_by)
       SELECT a.id, $1, $2 FROM wf.approvals a WHERE a.status = 'APPROVED'
          AND NOT EXISTS (SELECT 1 FROM wf.approval_uses u WHERE u.approval_id = a.id) AND NOT EXISTS (SELECT 1 FROM wf.approval_voids x WHERE x.approval_id = a.id)
       RETURNING approval_id)
     SELECT o.project_id AS company, a.id::text AS id FROM v JOIN wf.approvals a ON a.id = v.approval_id JOIN wf.objectives o ON o.id = a.objective_id`, [HOLD_REASON, by]);

  // Regular work whose day has come counts as done for this week or month, so it is not made again.
  await list("regular work, this round skipped",
    `INSERT INTO wf.ws_asks (company, department, asked_by, question, schedule_id, period, state, advisor, admins_only)
     SELECT s.company, s.department, s.made_by, s.question, s.id,
            CASE s.every WHEN 'day' THEN to_char(t.today, 'YYYY-MM-DD') WHEN 'week' THEN to_char(t.today, 'IYYY-"W"IW') ELSE to_char(t.today, 'YYYY-MM') END, 'cancelled', s.advisor, s.advisor
       FROM wf.ws_schedules s, (SELECT (clock_timestamp() AT TIME ZONE 'Asia/Kolkata')::date AS today) t
      CROSS JOIN LATERAL (SELECT date_trunc(s.every, t.today)::date + (s.day - 1) AS due) d
      WHERE s.ended_at IS NULL AND t.today >= d.due AND d.due >= (s.created_at AT TIME ZONE 'Asia/Kolkata')::date
     ON CONFLICT (schedule_id, period) DO NOTHING
     RETURNING company, id::text AS id`);
  await list("request", `UPDATE wf.ws_asks SET state = 'cancelled', lease_until = NULL WHERE state IN ('asked', 'working') RETURNING company, id::text AS id`);
  // It may have been answered or taken back since. Whoever still needs the file asks again.
  await list("request for a file of another department", `UPDATE wf.ws_wanted SET state = 'withdrawn' WHERE state = 'open' RETURNING company, id::text AS id`);
  // After the requests: asking makes a job.
  await list("department agent job",
    `WITH j AS (UPDATE wf.ws_jobs SET state = 'failed', reason = 'restored', lease_until = NULL, finished_at = clock_timestamp()
        WHERE state IN ('waiting', 'working') RETURNING company, id, ask_id)
     SELECT company, id::text AS id FROM j WHERE NOT EXISTS (SELECT 1 FROM wf.ws_asks a WHERE a.id = j.ask_id AND a.schedule_id IS NOT NULL AND a.created_at >= transaction_timestamp())`);
  await list("file sorting job",
    `UPDATE wf.ws_agent_jobs SET state = 'cancelled', lease_until = NULL, fence = NULL, worker = NULL, masked_text = NULL, finished_at = clock_timestamp()
      WHERE state IN ('queued', 'running') RETURNING company, id::text AS id`);
  // A yes to a change in a shop or an ad account was given then. The admin may have taken it back, or closed the tool, since.
  await list("approved change in a connected tool, approval withdrawn",
    `UPDATE wf.ws_tool_changes SET state = 'failed', reason = 'not_allowed', fence = NULL, lease_until = NULL
      WHERE state = 'approved' RETURNING company, id::text AS id`);
  await list("connected tool, check that the company still wants it", `UPDATE wf.ws_links SET may_change = false, wanted_at = NULL WHERE removed_at IS NULL RETURNING company, id::text AS id`);
  // So is "this file may go without asking".
  await list("file that went to other departments without asking, check that it still may", `DELETE FROM wf.ws_wanted_open RETURNING company, file_id::text AS id`);
  await c.query(`UPDATE wf.ws_errands SET state = 'waiting', lease_until = NULL WHERE state = 'carrying'`);
  await list("approved message, check it was not sent already", `SELECT project_id AS company, id::text AS id FROM wf.sales_drafts WHERE status = 'approved' ORDER BY id`);
  await c.query(`UPDATE wf.ws_help_threads SET paged_at = clock_timestamp() WHERE paged_at IS NULL AND sent_at IS NOT NULL`);

  // Everything stays stopped until the owner presses start.
  if (!(await c.query(`SELECT 1 FROM wf.stops WHERE ended_at IS NULL AND project_id IS NULL AND level = 'owner'`)).rowCount) {
    await c.query(`SELECT wf._stop_set(NULL, 'owner', $1, $2, NULL)`, [`Restored from the backup of ${backupMade}. Check the list of held work, then start agents.`, by]);
  }
  await c.query(`INSERT INTO wf.audit_log (actor, action, subject, detail) VALUES (session_user, 'restored_from_backup', 'database', $1)`, [{ backup: backupMade, by, held: held.length }]);
  return { ended, held };
}

export type Applied = { companies: number; leads: number; doNotContact: number; diagnosisClients: number; runRetentionAgain: string[] };

/** Deletes again what was deleted after the backup was made, and remembers again who said no. */
export async function applyRemovals(c: pg.ClientBase, removals: Removal[], backupMade: string): Promise<Applied> {
  const out: Applied = { companies: 0, leads: 0, doNotContact: 0, diagnosisClients: 0, runRetentionAgain: [] };
  const since = new Date(Date.parse(backupMade) - 5 * 60_000).toISOString();
  // Whole companies first: nothing else of them is then left to do.
  for (const r of removals.filter((x) => x.kind === "company")) if (await eraseAgain(c, r.project, r.at)) out.companies++;
  // Who said no first: the deletions below then keep them on the list.
  for (const r of removals.filter((x) => x.kind === "dnc")) {
    const at = r.ref.indexOf(":");
    const n = await c.query(
      `INSERT INTO wf.sales_do_not_contact (project_id, kind, value_norm, reason, added_by) VALUES ($1, $2, $3, 'kept from before a restore', 'restore') ON CONFLICT DO NOTHING`,
      [r.project, r.ref.slice(0, at), r.ref.slice(at + 1)]);
    out.doNotContact += n.rowCount ?? 0;
  }
  for (const r of removals.filter((x) => x.kind === "lead")) {
    if (!(await c.query(`SELECT 1 FROM wf.sales_leads WHERE project_id = $1 AND id = $2`, [r.project, r.ref])).rowCount) continue;
    await c.query(`SELECT wf._sales_erase($1, ARRAY[$2]::uuid[], $3, 'restore', false)`, [r.project, r.ref, r.at]);
    out.leads++;
  }
  const done = new Set<string>();
  for (const r of removals.filter((x) => x.at > since)) {
    if (r.kind === "diag_client" && !done.has(r.project)) {
      done.add(r.project);
      // A backup taken after the erasure, or before the data arrived, holds nothing to erase.
      const holds = await c.query(`SELECT 1 FROM jsonb_each_text(wf._diag_counts($1, NULL, NULL)) e WHERE e.value <> '0'`, [r.project]);
      if (!holds.rowCount) continue;
      await c.query(`SELECT wf.diag_erase_client($1, 'restore', 'erased before the restore; applied again', $1)`, [r.project]);
      out.diagnosisClients++;
    }
    if (r.kind === "diag_retention" && !out.runRetentionAgain.includes(r.project)) out.runRetentionAgain.push(r.project);
  }
  return out;
}
