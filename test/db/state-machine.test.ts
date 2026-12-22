import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createObjective, createTask, driveTo, entryPatch, freshDb, pgCode, setStatus, SHORT_LEASE, status, STATUSES, TERMINAL,
  waitPastShortLease, type Status, type TestDb,
} from "./helpers.ts";

let db: TestDb;
let obj: string;
beforeAll(async () => {
  db = await freshDb();
  obj = await createObjective(db.pool);
});
afterAll(async () => db?.drop());

const q = () => db.pool;

describe("task state machine (enforced by trigger)", () => {
  it("follows the happy path and records every transition as an event", async () => {
    const id = await createTask(q(), obj);
    for (const s of ["READY", "CLAIMED", "IN_PROGRESS", "REVIEW", "COMPLETED"] as Status[]) await setStatus(q(), id, s);
    const ev = await q().query(`SELECT event, from_status, to_status FROM wf.task_events WHERE task_id = $1 ORDER BY id`, [id]);
    expect(ev.rows.map((r) => `${r.from_status ?? "-"}>${r.to_status}`)).toEqual([
      "->PENDING", "PENDING>READY", "READY>CLAIMED", "CLAIMED>IN_PROGRESS", "IN_PROGRESS>REVIEW", "REVIEW>COMPLETED",
    ]);
    const t = (await q().query(`SELECT started_at, finished_at, lease_owner FROM wf.tasks WHERE id = $1`, [id])).rows[0];
    expect(t.started_at).not.toBeNull();
    expect(t.finished_at).not.toBeNull();
    expect(t.lease_owner).toBeNull();
  });

  it("rejects every status change that is not in the rule table (exhaustive)", async () => {
    const rules = new Set(
      (await q().query(`SELECT from_status || '>' || to_status AS k FROM wf.task_transition_rules`)).rows.map((r) => r.k as string),
    );
    let checked = 0;
    for (const from of STATUSES) {
      for (const to of STATUSES) {
        if (from === to || rules.has(`${from}>${to}`)) continue;
        const id = await driveTo(q(), obj, from);
        const code = await pgCode(q().query(`UPDATE wf.tasks SET ${entryPatch(to)} WHERE id = $1`, [id]));
        // Terminal states fail first with WF001; everything else hits the rule check (WF000).
        expect({ from, to, code }).toEqual({ from, to, code: TERMINAL.includes(from) ? "WF001" : "WF000" });
        expect(await status(q(), id)).toBe(from);
        checked++;
      }
    }
    // 9 statuses -> 72 ordered pairs, minus the legal rules.
    expect(checked).toBe(72 - rules.size);
    expect(rules.size).toBe(26); // 25 from 0001, plus READY -> BLOCKED (0006)
  });

  it("terminal tasks cannot change at all, not even priority", async () => {
    for (const t of TERMINAL) {
      const id = await driveTo(q(), obj, t);
      expect(await pgCode(q().query(`UPDATE wf.tasks SET priority = 5 WHERE id = $1`, [id]))).toBe("WF001");
    }
  });

  it("tasks are inserted PENDING only, in their objective's project, and cannot be deleted", async () => {
    expect(
      await pgCode(q().query(
        `INSERT INTO wf.tasks (objective_id, project_id, idempotency_key, description, agent_definition_id, verification_method, status)
         VALUES ($1, 'proj-a', 'x-ready', 'd', 'worker', 'none', 'READY')`, [obj])),
    ).toBe("WF022");
    expect(await pgCode(createTask(q(), obj, { project: "proj-b" }))).toBe("WF020");
    const id = await createTask(q(), obj);
    expect(await pgCode(q().query(`DELETE FROM wf.tasks WHERE id = $1`, [id]))).toBe("WF010");
  });

  it("identity, scope, verification method and limits are immutable", async () => {
    const id = await createTask(q(), obj);
    for (const set of [`project_id = 'proj-z'`, `verification_method = 'none'`, `max_task_attempts = 99`, `idempotency_key = 'new'`]) {
      expect(await pgCode(q().query(`UPDATE wf.tasks SET ${set} WHERE id = $1`, [id]))).toBe("WF002");
    }
  });

  it("counters never decrease", async () => {
    const id = await driveTo(q(), obj, "IN_PROGRESS");
    await setStatus(q(), id, "READY", "task_attempt = task_attempt + 1");
    expect(await pgCode(q().query(`UPDATE wf.tasks SET task_attempt = 0 WHERE id = $1`, [id]))).toBe("WF003");
  });
});

describe("dependencies", () => {
  it("PENDING -> READY only when every dependency is COMPLETED (diamond A->{B,C}->D)", async () => {
    const o = await createObjective(q());
    const a = await createTask(q(), o);
    const b = await createTask(q(), o, { deps: [a] });
    const c = await createTask(q(), o, { deps: [a] });
    const d = await createTask(q(), o, { deps: [b, c] });
    const complete = async (id: string) => {
      for (const s of ["READY", "CLAIMED", "IN_PROGRESS", "REVIEW", "COMPLETED"] as Status[]) await setStatus(q(), id, s);
    };
    expect(await pgCode(setStatus(q(), b, "READY"))).toBe("WF030");
    await complete(a);
    await complete(b);
    expect(await pgCode(setStatus(q(), d, "READY"))).toBe("WF030"); // C still pending
    await complete(c);
    await setStatus(q(), d, "READY");
    expect(await status(q(), d)).toBe("READY");
  });

  it("rejects cycles, self-dependencies and cross-objective edges", async () => {
    const o = await createObjective(q());
    const a = await createTask(q(), o);
    const b = await createTask(q(), o, { deps: [a] });
    const c = await createTask(q(), o, { deps: [b] });
    expect(await pgCode(q().query(`INSERT INTO wf.task_dependencies VALUES ($1, $2)`, [a, c]))).toBe("WF052");
    expect(await pgCode(q().query(`INSERT INTO wf.task_dependencies VALUES ($1, $1)`, [a]))).toBe("23514");
    const other = await createTask(q(), await createObjective(q()));
    expect(await pgCode(q().query(`INSERT INTO wf.task_dependencies VALUES ($1, $2)`, [other, a]))).toBe("WF050");
  });

  it("dependencies can only be added to PENDING tasks and are immutable", async () => {
    const o = await createObjective(q());
    const a = await createTask(q(), o);
    const b = await driveTo(q(), o, "READY");
    expect(await pgCode(q().query(`INSERT INTO wf.task_dependencies VALUES ($1, $2)`, [b, a]))).toBe("WF051");
    const c = await createTask(q(), o, { deps: [a] });
    expect(await pgCode(q().query(`DELETE FROM wf.task_dependencies WHERE task_id = $1`, [c]))).toBe("WF010");
  });

  it("a task blocked by a failed upstream cannot become READY; other blocks can clear", async () => {
    const o = await createObjective(q());
    const up = await createTask(q(), o);
    const down = await createTask(q(), o, { deps: [up] });
    await setStatus(q(), up, "FAILED");
    await q().query(`UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'upstream_failed' WHERE id = $1`, [down]);
    expect(await pgCode(setStatus(q(), down, "READY"))).toBe("WF030");
    await setStatus(q(), down, "CANCELLED");
    expect(await status(q(), down)).toBe("CANCELLED");

    const t = await driveTo(q(), o, "BLOCKED"); // provider_unavailable
    await setStatus(q(), t, "READY");
    expect(await status(q(), t)).toBe("READY");
  });
});

describe("leases and fencing in the trigger", () => {
  it("claims need a strictly larger fence token and a live lease", async () => {
    const id = await driveTo(q(), obj, "READY");
    expect(
      await pgCode(q().query(
        `UPDATE wf.tasks SET status='CLAIMED', lease_owner='w', lease_expires_at=clock_timestamp()+interval '1 minute', fence_token=0 WHERE id=$1`, [id])),
    ).toBe("WF032");
    expect(await pgCode(setStatus(q(), id, "CLAIMED", "", { leaseSeconds: -1 }))).toBe("WF032");
    await setStatus(q(), id, "CLAIMED");
    expect(await pgCode(q().query(`UPDATE wf.tasks SET fence_token = fence_token + 1 WHERE id=$1`, [id]))).toBe("WF004");
    expect(await pgCode(q().query(`UPDATE wf.tasks SET lease_owner = 'thief' WHERE id=$1`, [id]))).toBe("WF006");
  });

  it("an expired lease cannot be extended, started on, or used to submit (stale write rejected)", async () => {
    const id = await driveTo(q(), obj, "READY");
    await setStatus(q(), id, "CLAIMED", "", { leaseSeconds: SHORT_LEASE });
    await q().query(`UPDATE wf.tasks SET lease_expires_at = lease_expires_at + interval '0.01 seconds' WHERE id=$1`, [id]); // live heartbeat ok
    await setStatus(q(), id, "IN_PROGRESS");
    await waitPastShortLease(q(), id);
    expect(await pgCode(q().query(`UPDATE wf.tasks SET lease_expires_at = clock_timestamp() + interval '1 minute' WHERE id=$1`, [id]))).toBe("WF006");
    expect(await pgCode(setStatus(q(), id, "REVIEW"))).toBe("WF037");
    expect(await status(q(), id)).toBe("IN_PROGRESS");

    const id2 = await driveTo(q(), obj, "READY");
    await setStatus(q(), id2, "CLAIMED", "", { leaseSeconds: SHORT_LEASE });
    await waitPastShortLease(q(), id2);
    expect(await pgCode(setStatus(q(), id2, "IN_PROGRESS"))).toBe("WF033");
  });
});

describe("crash reclaim and poison-pill guard (ADR-0015)", () => {
  it("an unstarted expired claim returns to READY without using a task attempt, up to the limit", async () => {
    const id = await createTask(q(), obj, { maxUnstarted: 2 });
    await setStatus(q(), id, "READY");
    await setStatus(q(), id, "CLAIMED");
    expect(await pgCode(setStatus(q(), id, "READY", "unstarted_expiries = unstarted_expiries + 1"))).toBe("WF034"); // lease still live
    // Now expire a lease for real and reclaim it.
    const id2 = await createTask(q(), obj, { maxUnstarted: 2 });
    await setStatus(q(), id2, "READY");
    await setStatus(q(), id2, "CLAIMED", "", { leaseSeconds: SHORT_LEASE });
    await waitPastShortLease(q(), id2);
    expect(await pgCode(setStatus(q(), id2, "READY", "unstarted_expiries = unstarted_expiries + 1, task_attempt = task_attempt + 1"))).toBe("WF034");
    await setStatus(q(), id2, "READY", "unstarted_expiries = unstarted_expiries + 1");
    await setStatus(q(), id2, "CLAIMED", "", { leaseSeconds: SHORT_LEASE });
    await waitPastShortLease(q(), id2);
    expect(await pgCode(setStatus(q(), id2, "READY", "unstarted_expiries = unstarted_expiries + 1"))).toBe("WF035");
    await setStatus(q(), id2, "FAILED", "unstarted_expiries = unstarted_expiries + 1");
    expect(await status(q(), id2)).toBe("FAILED");
  });

  it("a task that keeps crashing workers fails after max_task_attempts instead of looping", async () => {
    const id = await createTask(q(), obj, { maxTaskAttempts: 3 });
    await setStatus(q(), id, "READY");
    const crashOnce = async () => {
      await setStatus(q(), id, "CLAIMED");
      await setStatus(q(), id, "IN_PROGRESS");
      return pgCode(setStatus(q(), id, "READY", "task_attempt = task_attempt + 1"));
    };
    expect(await crashOnce()).toBe("no-error"); // attempt 1 used
    expect(await crashOnce()).toBe("no-error"); // attempt 2 used
    expect(await crashOnce()).toBe("WF035"); //   attempt 3 would be the last: must fail
    expect(await pgCode(setStatus(q(), id, "READY"))).toBe("WF036"); // requeue without consuming an attempt
    await setStatus(q(), id, "FAILED", "task_attempt = task_attempt + 1");
    expect(await status(q(), id)).toBe("FAILED");
  });
});

describe("review and completion kinds", () => {
  it("corrections consume one round each and stop at the limit", async () => {
    const id = await createTask(q(), obj, { maxCorrections: 1 });
    for (const s of ["READY", "CLAIMED", "IN_PROGRESS", "REVIEW"] as Status[]) await setStatus(q(), id, s);
    expect(await pgCode(setStatus(q(), id, "READY"))).toBe("WF038");
    await setStatus(q(), id, "READY", "correction_round = correction_round + 1");
    for (const s of ["CLAIMED", "IN_PROGRESS", "REVIEW"] as Status[]) await setStatus(q(), id, s);
    expect(await pgCode(setStatus(q(), id, "READY", "correction_round = correction_round + 1"))).toBe("23514");
  });

  it("method none completes only as policy_pass; verified needs a real method", async () => {
    const none = await createTask(q(), obj, { method: "none" });
    for (const s of ["READY", "CLAIMED", "IN_PROGRESS", "REVIEW"] as Status[]) await setStatus(q(), none, s);
    expect(await pgCode(setStatus(q(), none, "COMPLETED"))).toBe("WF039");
    await q().query(`UPDATE wf.tasks SET status='COMPLETED', completion_kind='policy_pass' WHERE id=$1`, [none]);

    const checked = await driveTo(q(), obj, "REVIEW");
    expect(await pgCode(q().query(`UPDATE wf.tasks SET status='COMPLETED', completion_kind='policy_pass' WHERE id=$1`, [checked]))).toBe("WF039");
  });

  it("accepted_with_caveats requires a recorded human approval", async () => {
    const id = await driveTo(q(), obj, "REVIEW");
    const accept = () => q().query(`UPDATE wf.tasks SET status='COMPLETED', completion_kind='accepted_with_caveats' WHERE id=$1`, [id]);
    expect(await pgCode(accept())).toBe("WF040");
    const ap = (await q().query(
      `INSERT INTO wf.approvals (objective_id, task_id, kind, summary) VALUES ($1, $2, 'accept_with_caveats', 'best attempt') RETURNING id`,
      [obj, id],
    )).rows[0].id;
    expect(await pgCode(accept())).toBe("WF040"); // pending is not approval
    const c = await q().connect();
    try {
      await c.query("SET ROLE wf_human");
      await c.query(`UPDATE wf.approvals SET status='APPROVED', rationale='ok' WHERE id=$1`, [ap]);
    } finally {
      await c.query("RESET ROLE");
      c.release();
    }
    await accept();
    expect(await status(q(), id)).toBe("COMPLETED");
  });
});

describe("append-only and immutable records", () => {
  it("events, audit log and acceptance criteria cannot be changed", async () => {
    const id = await createTask(q(), obj);
    await q().query(`INSERT INTO wf.acceptance_criteria (task_id, criteria) VALUES ($1, '["has a title"]')`, [id]);
    await q().query(`INSERT INTO wf.audit_log (action) VALUES ('test')`);
    expect(await pgCode(q().query(`UPDATE wf.acceptance_criteria SET criteria='["anything"]' WHERE task_id=$1`, [id]))).toBe("WF010");
    expect(await pgCode(q().query(`DELETE FROM wf.acceptance_criteria WHERE task_id=$1`, [id]))).toBe("WF010");
    expect(await pgCode(q().query(`UPDATE wf.task_events SET event='x' WHERE task_id=$1`, [id]))).toBe("WF010");
    expect(await pgCode(q().query(`DELETE FROM wf.audit_log`))).toBe("WF010");
    expect(await pgCode(q().query(`DELETE FROM wf.task_transition_rules`))).toBe("WF010");
  });

  it("enforces write-size caps", async () => {
    expect(
      await pgCode(q().query(
        `INSERT INTO wf.tasks (objective_id, project_id, idempotency_key, description, agent_definition_id, verification_method)
         VALUES ($1, 'proj-a', 'big', repeat('x', 8001), 'worker', 'none')`, [obj])),
    ).toBe("23514");
  });
});
