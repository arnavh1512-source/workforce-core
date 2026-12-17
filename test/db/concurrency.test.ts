import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createObjective, createTask, freshDb, pgCode, status, type TestDb } from "./helpers.ts";

/**
 * Real concurrent writers on separate connections (T1). These are the cases a
 * sequential property test cannot reach; R1 was found this way.
 */
let db: TestDb;
beforeAll(async () => {
  db = await freshDb();
});
afterAll(async () => db?.drop());

/** Resolves to "blocked" if p has not settled within ms, else to its outcome. */
const settledWithin = (p: Promise<unknown>, ms: number) =>
  Promise.race([p.then(() => "settled", () => "settled"), new Promise((r) => setTimeout(() => r("blocked"), ms))]);

describe("concurrent writers", () => {
  it("R1: a dependency insert in flight makes a concurrent promotion wait, then fail", async () => {
    const o = await createObjective(db.pool);
    const up = await createTask(db.pool, o);
    const t = await createTask(db.pool, o);
    const a = await db.pool.connect();
    const b = await db.pool.connect();
    try {
      await a.query("BEGIN");
      await a.query("INSERT INTO wf.task_dependencies VALUES ($1, $2)", [t, up]);
      const promote = pgCode(b.query("UPDATE wf.tasks SET status = 'READY' WHERE id = $1", [t]));
      expect(await settledWithin(promote, 300)).toBe("blocked");
      await a.query("COMMIT");
      expect(await promote).toBe("WF030"); // the promotion now sees the new dependency
      expect(await status(db.pool, t)).toBe("PENDING");
    } finally {
      a.release();
      b.release();
    }
  });

  it("R1: a promotion in flight makes a concurrent dependency insert wait, then fail", async () => {
    const o = await createObjective(db.pool);
    const up = await createTask(db.pool, o);
    const t = await createTask(db.pool, o);
    const a = await db.pool.connect();
    const b = await db.pool.connect();
    try {
      await b.query("BEGIN");
      await b.query("UPDATE wf.tasks SET status = 'READY' WHERE id = $1", [t]);
      const insert = pgCode(a.query("INSERT INTO wf.task_dependencies VALUES ($1, $2)", [t, up]));
      expect(await settledWithin(insert, 300)).toBe("blocked");
      await b.query("COMMIT");
      expect(await insert).toBe("WF051"); // task is no longer PENDING
      const n = await db.pool.query("SELECT count(*)::int AS n FROM wf.task_dependencies WHERE task_id = $1", [t]);
      expect(n.rows[0].n).toBe(0);
    } finally {
      a.release();
      b.release();
    }
  });

  it("T1: of many concurrent claims on one READY task, exactly one wins", async () => {
    const o = await createObjective(db.pool);
    const t = await createTask(db.pool, o);
    await db.pool.query("UPDATE wf.tasks SET status = 'READY' WHERE id = $1", [t]);
    const claim = (w: string) =>
      db.pool.query(
        `UPDATE wf.tasks SET status = 'CLAIMED', lease_owner = $2, lease_expires_at = clock_timestamp() + interval '1 minute',
                fence_token = nextval('wf.fence_token_seq'), provider_attempt = 0
          WHERE id = $1 AND status = 'READY'`,
        [t, w],
      );
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => claim(`w${i}`)));
    const won = results.filter((r) => r.status === "fulfilled" && r.value.rowCount === 1).length;
    expect(won).toBe(1);
    const ev = await db.pool.query(`SELECT count(*)::int AS n FROM wf.task_events WHERE task_id = $1 AND to_status = 'CLAIMED'`, [t]);
    expect(ev.rows[0].n).toBe(1);
  });

  it("T1: an unconditional second claim is rejected by the trigger, not silently applied", async () => {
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
