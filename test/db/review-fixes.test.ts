import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ADMIN_USER, asRole, asRoleCommit, createObjective, createTask, freshDb, pgCode, setStatus, status, type TestDb } from "./helpers.ts";

let db: TestDb;
beforeAll(async () => {
  db = await freshDb();
});
afterAll(async () => db?.drop());

describe("M0 review fixes (database)", () => {
  it("R3: task history records the role that made the change", async () => {
    const o = await createObjective(db.pool);
    const t = await asRoleCommit(db.pool, "wf_orchestrator", (c) => createTask(c, o));
    await setStatus(db.pool, t, "READY"); // as the owner
    const ev = await db.pool.query(`SELECT event, actor FROM wf.task_events WHERE task_id = $1 ORDER BY id`, [t]);
    expect(ev.rows).toEqual([
      { event: "created", actor: "wf_orchestrator" },
      { event: "transition", actor: ADMIN_USER },
    ]);
    // A caller cannot pick its own actor name.
    await db.pool.query(`UPDATE wf.tasks SET status = 'CANCELLED', cancel_reason = 'x', last_actor = 'someone-else' WHERE id = $1`, [t]);
    const last = await db.pool.query(`SELECT actor FROM wf.task_events WHERE task_id = $1 ORDER BY id DESC LIMIT 1`, [t]);
    expect(last.rows[0].actor).toBe(ADMIN_USER);
  });

  it("R4: objective statement, constraints, scope and budgets are immutable; lifecycle fields are not", async () => {
    const o = await createObjective(db.pool);
    for (const set of [`statement = 'other'`, `hard_constraints = '[]'`, `project_id = 'proj-z'`, `max_cost_usd = 999`]) {
      expect(await pgCode(db.pool.query(`UPDATE wf.objectives SET ${set} WHERE id = $1`, [o]))).toBe("WF002");
    }
    await db.pool.query(`UPDATE wf.objectives SET deadline = now() + interval '1 day', cancel_requested_at = now() WHERE id = $1`, [o]);
    expect(await pgCode(db.pool.query(`UPDATE wf.objectives SET cancel_requested_at = NULL WHERE id = $1`, [o]))).toBe("WF002");
    await db.pool.query(`UPDATE wf.objectives SET status = 'CANCELLED' WHERE id = $1`, [o]);
    expect(await pgCode(db.pool.query(`UPDATE wf.objectives SET status = 'ACTIVE' WHERE id = $1`, [o]))).toBe("WF001");
    expect(await pgCode(db.pool.query(`DELETE FROM wf.objectives WHERE id = $1`, [o]))).toBe("WF010");
  });

  it("R4: task description, instructions and inputs can be refined while PENDING, then are fixed", async () => {
    const o = await createObjective(db.pool);
    const t = await createTask(db.pool, o);
    await db.pool.query(`UPDATE wf.tasks SET instructions = 'refined before start' WHERE id = $1`, [t]);
    await setStatus(db.pool, t, "READY");
    for (const set of [`description = 'drifted'`, `instructions = 'drifted'`, `input_refs = '["x"]'`]) {
      expect(await pgCode(db.pool.query(`UPDATE wf.tasks SET ${set} WHERE id = $1`, [t]))).toBe("WF002");
    }
  });

  it("R6: a task cannot depend on a FAILED or CANCELLED task", async () => {
    const o = await createObjective(db.pool);
    for (const dead of ["FAILED", "CANCELLED"] as const) {
      const u = await createTask(db.pool, o);
      await setStatus(db.pool, u, dead);
      const t = await createTask(db.pool, o);
      expect(await pgCode(db.pool.query(`INSERT INTO wf.task_dependencies VALUES ($1, $2)`, [t, u]))).toBe("WF053");
    }
  });

  it("R7: no task of a CANCELLED, FAILED or COMPLETED objective can be promoted or claimed; PARTIAL still runs", async () => {
    for (const end of ["CANCELLED", "FAILED", "COMPLETED"] as const) {
      const o = await createObjective(db.pool);
      const pending = await createTask(db.pool, o);
      const ready = await createTask(db.pool, o);
      await setStatus(db.pool, ready, "READY");
      await db.pool.query(`UPDATE wf.objectives SET status = $2 WHERE id = $1`, [o, end]);
      expect(await pgCode(setStatus(db.pool, pending, "READY"))).toBe("WF041");
      expect(await pgCode(setStatus(db.pool, ready, "CLAIMED"))).toBe("WF041");
      await setStatus(db.pool, ready, "CANCELLED"); // winding down is still allowed
      expect(await status(db.pool, ready)).toBe("CANCELLED");
    }
    const partial = await createObjective(db.pool);
    const t = await createTask(db.pool, partial);
    await db.pool.query(`UPDATE wf.objectives SET status = 'PARTIAL' WHERE id = $1`, [partial]);
    await setStatus(db.pool, t, "READY");
    expect(await status(db.pool, t)).toBe("READY");
  });

  it("an approval's task must belong to the approval's objective", async () => {
    const o1 = await createObjective(db.pool);
    const o2 = await createObjective(db.pool);
    const t2 = await createTask(db.pool, o2);
    expect(
      await asRole(db.pool, "wf_orchestrator", (c) =>
        pgCode(c.query(`INSERT INTO wf.approvals (objective_id, task_id, kind, summary) VALUES ($1, $2, 'deployment', 's')`, [o1, t2]))),
    ).toBe("WF066");
  });
});
