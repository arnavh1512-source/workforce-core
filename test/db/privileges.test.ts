import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { asRole, asRoleCommit, createObjective, createTask, freshDb, pgCode, type TestDb } from "./helpers.ts";

let db: TestDb;
let obj: string;
let task: string;
beforeAll(async () => {
  db = await freshDb();
  obj = await createObjective(db.pool);
  task = await createTask(db.pool, obj);
  await db.pool.query(`INSERT INTO wf.acceptance_criteria (task_id, criteria) VALUES ($1, '["c1"]')`, [task]);
});
afterAll(async () => db?.drop());

const PERMISSION_DENIED = "42501";

describe("unprivileged roles cannot write tasks or acceptance criteria directly", () => {
  for (const role of ["wf_worker", "wf_verifier", "wf_human"]) {
    it(`${role}: tasks are read-only`, async () => {
      await asRole(db.pool, role, async (c) => {
        expect((await c.query(`SELECT count(*)::int AS n FROM wf.tasks`)).rows[0].n).toBeGreaterThan(0);
      });
      for (const sql of [
        `UPDATE wf.tasks SET priority = 1 WHERE id = '${task}'`,
        `UPDATE wf.tasks SET status = 'READY' WHERE id = '${task}'`,
        `DELETE FROM wf.tasks WHERE id = '${task}'`,
        `INSERT INTO wf.tasks (objective_id, project_id, idempotency_key, description, agent_definition_id, verification_method)
         VALUES ('${obj}', 'proj-a', 'r-${role}', 'd', 'worker', 'none')`,
      ]) {
        expect({ role, sql: sql.slice(0, 30), code: await asRole(db.pool, role, (c) => pgCode(c.query(sql))) }).toMatchObject({ code: PERMISSION_DENIED });
      }
    });

    it(`${role}: acceptance criteria cannot be written`, async () => {
      for (const sql of [
        `UPDATE wf.acceptance_criteria SET criteria = '["weaker"]' WHERE task_id = '${task}'`,
        `DELETE FROM wf.acceptance_criteria WHERE task_id = '${task}'`,
        `INSERT INTO wf.acceptance_criteria (task_id, criteria) VALUES ('${task}', '["x"]')`,
      ]) {
        expect(await asRole(db.pool, role, (c) => pgCode(c.query(sql)))).toBe(PERMISSION_DENIED);
      }
    });
  }

  it("wf_orchestrator can persist plans but cannot UPDATE tasks or change criteria", async () => {
    await asRole(db.pool, "wf_orchestrator", async (c) => {
      const t = await createTask(c, obj);
      await c.query(`INSERT INTO wf.acceptance_criteria (task_id, criteria) VALUES ($1, '["c"]')`, [t]);
      expect(await pgCode(c.query(`UPDATE wf.tasks SET status = 'READY' WHERE id = $1`, [t]))).toBe(PERMISSION_DENIED);
    });
    for (const sql of [
      `UPDATE wf.acceptance_criteria SET criteria = '["x"]'`,
      `DELETE FROM wf.acceptance_criteria`,
      `UPDATE wf.task_events SET event = 'x'`,
      `DELETE FROM wf.task_events`,
    ]) {
      expect(await asRole(db.pool, "wf_orchestrator", (c) => pgCode(c.query(sql)))).toBe(PERMISSION_DENIED);
    }
  });
});

describe("approvals never auto-approve", () => {
  const request = () =>
    asRoleCommit(db.pool, "wf_orchestrator", async (c) =>
      (await c.query(`INSERT INTO wf.approvals (objective_id, task_id, kind, summary) VALUES ($1, $2, 'irreversible_action', 'delete a record') RETURNING id, requested_by`, [obj, task])).rows[0],
    );

  it("requests are stamped with the requesting role and start PENDING", async () => {
    const row = await request();
    expect(row.requested_by).toBe("wf_orchestrator");
    expect(
      await asRole(db.pool, "wf_orchestrator", (c) =>
        pgCode(c.query(`INSERT INTO wf.approvals (objective_id, kind, summary, status) VALUES ($1, 'deployment', 's', 'APPROVED')`, [obj]))),
    ).toBe(PERMISSION_DENIED); // cannot even name the status column
    expect(
      await pgCode(db.pool.query(`INSERT INTO wf.approvals (objective_id, kind, summary, status, decided_by, decided_at) VALUES ($1, 'deployment', 's', 'APPROVED', 'me', now())`, [obj])),
    ).toBe("WF061"); // even the owner cannot create an approved row
  });

  it("only wf_human can decide, and the decider is stamped by the database", async () => {
    await asRole(db.pool, "wf_orchestrator", async (c) => {
      const id = (await c.query(`INSERT INTO wf.approvals (objective_id, kind, summary) VALUES ($1, 'deployment', 'ship') RETURNING id`, [obj])).rows[0].id;
      expect(await pgCode(c.query(`UPDATE wf.approvals SET status = 'APPROVED' WHERE id = $1`, [id]))).toBe(PERMISSION_DENIED);
    });
    for (const role of ["wf_worker", "wf_verifier"]) {
      expect(await asRole(db.pool, role, (c) => pgCode(c.query(`UPDATE wf.approvals SET status = 'APPROVED'`)))).toBe(PERMISSION_DENIED);
    }
    const { id } = await request();
    const decided = await asRole(db.pool, "wf_human", async (c) => {
      await c.query(`UPDATE wf.approvals SET status = 'APPROVED', rationale = 'checked' WHERE id = $1`, [id]);
      const r = (await c.query(`SELECT status, decided_by FROM wf.approvals WHERE id = $1`, [id])).rows[0];
      expect(await pgCode(c.query(`UPDATE wf.approvals SET status = 'REJECTED' WHERE id = $1`, [id]))).toBe("WF062");
      return r;
    });
    expect(decided).toEqual({ status: "APPROVED", decided_by: "wf_human" });
  });

  it("defence in depth: even with a mistaken UPDATE grant, a non-human role cannot decide, and nobody approves their own request", async () => {
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      // Simulate a misconfiguration inside a transaction that is rolled back.
      await c.query(`GRANT SELECT, UPDATE (status) ON wf.approvals TO wf_verifier`);
      await c.query(`GRANT INSERT (objective_id, kind, summary) ON wf.approvals TO wf_human`);
      const id = (await c.query(`INSERT INTO wf.approvals (objective_id, kind, summary) VALUES ($1, 'deployment', 'x') RETURNING id`, [obj])).rows[0].id;
      await c.query("SAVEPOINT s1");
      await c.query("SET LOCAL ROLE wf_verifier");
      expect(await pgCode(c.query(`UPDATE wf.approvals SET status = 'APPROVED' WHERE id = $1`, [id]))).toBe("WF064");
      await c.query("ROLLBACK TO SAVEPOINT s1");
      await c.query("SET LOCAL ROLE wf_human");
      const own = (await c.query(`INSERT INTO wf.approvals (objective_id, kind, summary) VALUES ($1, 'deployment', 'mine') RETURNING id`, [obj])).rows[0].id;
      expect(await pgCode(c.query(`UPDATE wf.approvals SET status = 'APPROVED' WHERE id = $1`, [own]))).toBe("WF065");
    } finally {
      await c.query("ROLLBACK");
      c.release();
    }
  });
});

describe("function hardening (SECURITY DEFINER rules)", () => {
  it("every wf function pins search_path and none is executable by PUBLIC", async () => {
    const rows = (
      await db.pool.query(`
        SELECT p.proname,
               p.prosecdef AS definer,
               EXISTS (SELECT 1 FROM unnest(coalesce(p.proconfig, '{}')) cfg WHERE cfg LIKE 'search_path=%') AS pinned,
               EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
                        WHERE a.grantee = 0 AND a.privilege_type = 'EXECUTE') AS public_exec
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'wf'`)
    ).rows;
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect({ fn: r.proname, pinned: r.pinned, public_exec: r.public_exec }).toEqual({ fn: r.proname, pinned: true, public_exec: false });
    }
    // The checks above cover every SECURITY DEFINER function, including the M2 queue functions.
    const definers = rows.filter((r) => r.definer).map((r) => r.proname);
    expect(definers).toContain("task_after_change");
    expect(definers).toContain("claim_task");
    expect(definers.length).toBeGreaterThan(20);
    expect(rows.map((r) => r.proname)).toContain("objective_guard");
  });

  it("future functions in wf do not get PUBLIC execute by default (called for real as each role)", async () => {
    await db.pool.query(`CREATE FUNCTION wf.tmp_probe() RETURNS int LANGUAGE sql SET search_path = pg_catalog AS 'SELECT 1'`);
    try {
      for (const role of ["wf_worker", "wf_orchestrator", "wf_verifier", "wf_human"]) {
        expect(await asRole(db.pool, role, (c) => pgCode(c.query(`SELECT wf.tmp_probe()`))), role).toBe(PERMISSION_DENIED);
      }
    } finally {
      await db.pool.query(`DROP FUNCTION wf.tmp_probe()`);
    }
  });
});
