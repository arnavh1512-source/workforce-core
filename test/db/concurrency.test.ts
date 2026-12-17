import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createObjective, createTask, freshDb, pgCode, status, type TestDb } from "./helpers.ts";

/**
 * Real concurrent writers on separate connections (T1). These are the cases a
 * sequential property test cannot reach; R1 was found this way. Each writer
 * runs as the role that does this in production (SET LOCAL ROLE), through the
 * same SECURITY DEFINER functions, except where a test says it acts as owner.
 */
let db: TestDb;
beforeAll(async () => {
  db = await freshDb();
});
afterAll(async () => db?.drop());

/** Start a transaction on its own connection as a given role. */
async function begin(role: string) {
  const c = await db.pool.connect();
  await c.query("BEGIN");
  await c.query(`SET LOCAL ROLE ${role}`);
  return c;
}

/** Resolves to "blocked" if p has not settled within ms, else to its outcome. */
const settledWithin = (p: Promise<unknown>, ms: number) =>
  Promise.race([p.then(() => "settled", () => "settled"), new Promise((r) => setTimeout(() => r("blocked"), ms))]);

describe("concurrent writers", () => {
  it("R1: a dependency insert in flight (wf_orchestrator) makes a concurrent promotion (wf.promote_roots) wait, then skip the task", async () => {
    const o = await createObjective(db.pool);
    const t = await createTask(db.pool, o);
    const upstream = await createTask(db.pool, o);
    const a = await begin("wf_orchestrator");
    const b = await begin("wf_orchestrator");
    try {
      await a.query("INSERT INTO wf.task_dependencies VALUES ($1, $2)", [t, upstream]);
      const promote = b.query("SELECT wf.promote_roots($1) AS n", [o]);
      expect(await settledWithin(promote, 300)).toBe("blocked");
      await a.query("COMMIT");
      await promote;
      await b.query("COMMIT");
      expect(await status(db.pool, t)).toBe("PENDING"); // the promotion saw the new dependency
      expect(await status(db.pool, upstream)).toBe("READY");
    } finally {
      a.release();
      b.release();
    }
  });

  it("R1: a promotion in flight (wf.promote_roots) makes a concurrent dependency insert (wf_orchestrator) wait, then fail", async () => {
    const o = await createObjective(db.pool);
    const upstream = await createTask(db.pool, o);
    const t = await createTask(db.pool, o);
    const a = await begin("wf_orchestrator");
    const b = await begin("wf_orchestrator");
    try {
      await b.query("SELECT wf.promote_roots($1)", [o]); // t and upstream both become READY
      const insert = pgCode(a.query("INSERT INTO wf.task_dependencies VALUES ($1, $2)", [t, upstream]));
      expect(await settledWithin(insert, 300)).toBe("blocked");
      await b.query("COMMIT");
      expect(await insert).toBe("WF051"); // the task is no longer PENDING
      await a.query("ROLLBACK");
      const n = await db.pool.query("SELECT count(*)::int AS n FROM wf.task_dependencies WHERE task_id = $1", [t]);
      expect(n.rows[0].n).toBe(0);
    } finally {
      a.release();
      b.release();
    }
  });

  it("T1: of many concurrent claims (wf.claim_task as wf_worker) on one READY task, exactly one wins", async () => {
    const o = await createObjective(db.pool, "claim-race");
    const t = await createTask(db.pool, o, { project: "claim-race" });
    await db.pool.query("UPDATE wf.tasks SET status = 'READY' WHERE id = $1", [t]);
    const claim = async (w: string) => {
      const c = await begin("wf_worker");
      try {
        const r = await c.query(`SELECT * FROM wf.claim_task($1, 60, NULL, 'claim-race')`, [w]);
        await c.query("COMMIT");
        return r.rows;
      } finally {
        c.release();
      }
    };
    const results = await Promise.all(Array.from({ length: 8 }, (_, i) => claim(`w${i}`)));
    expect(results.filter((r) => r.length === 1)).toHaveLength(1);
    expect(results.flat().map((r) => r.task_id)).toEqual([t]);
    const ev = await db.pool.query(`SELECT count(*)::int AS n FROM wf.task_events WHERE task_id = $1 AND to_status = 'CLAIMED'`, [t]);
    expect(ev.rows[0].n).toBe(1);
  });

  it("T1 (trigger defence, acting as owner on purpose): an unconditional second claim is rejected, not silently applied", async () => {
    const o = await createObjective(db.pool);
    const t = await createTask(db.pool, o);
    await db.pool.query("UPDATE wf.tasks SET status = 'READY' WHERE id = $1", [t]);
    const a = await db.pool.connect();
    try {
      await a.query("BEGIN");
      await a.query(
        `UPDATE wf.tasks SET status='CLAIMED', lease_owner='w1', lease_expires_at=clock_timestamp()+interval '1 minute',
                fence_token=nextval('wf.fence_token_seq') WHERE id=$1`, [t]);
      const second = pgCode(db.pool.query(
        `UPDATE wf.tasks SET status='CLAIMED', lease_owner='w2', lease_expires_at=clock_timestamp()+interval '1 minute',
                fence_token=nextval('wf.fence_token_seq') WHERE id=$1`, [t]));
      expect(await settledWithin(second, 300)).toBe("blocked");
      await a.query("COMMIT");
      expect(await second).toBe("WF004"); // re-evaluated against CLAIMED: a new fence token outside a claim is refused
      const row = await db.pool.query("SELECT lease_owner FROM wf.tasks WHERE id = $1", [t]);
      expect(row.rows[0].lease_owner).toBe("w1");
    } finally {
      a.release();
    }
  });
});
