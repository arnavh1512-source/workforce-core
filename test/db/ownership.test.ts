import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QueueRefusal, StaleWriteError, type Claim, type Queue } from "../../src/queue/queue.ts";
import { databaseLane } from "../../src/tools/lane.ts";
import { asRole, freshDb, type TestDb } from "./helpers.ts";
import { lastProject, newObjective, plan, queueFor } from "./queue-helpers.ts";

/**
 * Add-on A (ADR-0028): one owner, exactly once. Fake agents only (plain async
 * loops on the real queue and database functions); no model.
 */
let db: TestDb;
let q: Queue;
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
});
afterAll(async () => db?.drop());

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const code = (e: unknown) => (e as { sqlState?: string }).sqlState;

describe("one owner per lead, and the client's single-owner lane", () => {
  it("10 agents, 40 leads over 2 clients, one owner stalls: every lead completes exactly once; irreversible steps run one at a time per client", async () => {
    const PROJECTS = ["own-a", "own-b"];
    const leads = PROJECTS.flatMap((p) => Array.from({ length: 20 }, (_, i) => ({ project: p, key: `lead-${i}` })));
    const effects = new Map<string, number>();
    const active = new Map<string, number>(PROJECTS.map((p) => [p, 0]));
    const maxActive = new Map<string, number>(PROJECTS.map((p) => [p, 0]));
    const stale: string[] = [];
    let stalled: { project: string; key: string } | null = null;
    let reassigned = false;
    const done = new Set<string>();

    const agent = async (i: number) => {
      const owner = `agent-${i}`;
      const deadline = Date.now() + 40_000;
      while (done.size < leads.length && Date.now() < deadline) {
        let worked = false;
        for (const l of leads) {
          const id = `${l.project}/${l.key}`;
          if (done.has(id)) continue;
          const fence = await q.ownClaim("lead", l.project, l.key, owner, 2);
          if (fence === null) continue;
          worked = true;
          if (l === stalled && i !== 3) reassigned = true;
          if (i === 3 && !stalled) {
            // The owner goes silent past its lease, then wakes up and carries on as if nothing happened.
            stalled = l;
            // Resume only after another agent successfully acquires the same lead.
            while (!reassigned && Date.now() < deadline) await sleep(20);
            expect(reassigned).toBe(true);
          } else {
            await sleep(5 + ((i * 7) % 15));
          }
          // The irreversible step, through the client's lane; ownership is checked again inside it.
          const lane = databaseLane(q, l.project, `${owner}:${l.key}:${fence}`);
          const got = await lane.acquire(3000, 20_000);
          if (!got) throw new Error("lane never freed");
          try {
            if (!(await q.ownCheck("lead", l.project, l.key, owner, fence))) {
              stale.push(`${owner} lost ${id}`);
            } else {
              active.set(l.project, active.get(l.project)! + 1);
              maxActive.set(l.project, Math.max(maxActive.get(l.project)!, active.get(l.project)!));
              effects.set(id, (effects.get(id) ?? 0) + 1);
              await sleep(8);
              active.set(l.project, active.get(l.project)! - 1);
            }
          } finally {
            await lane.release(got.fence);
          }
          try {
            await q.ownComplete("lead", l.project, l.key, owner, fence, { by: owner });
            done.add(id);
          } catch (e) {
            if (code(e) !== "WF105") throw e;
            stale.push(`${owner} refused completing ${id}`);
          }
        }
        if (!worked) await sleep(20);
      }
    };
    await Promise.all(Array.from({ length: 10 }, (_, i) => agent(i)));

    // Every lead completed exactly once, with exactly one effect.
    const completions = await db.pool.query(`SELECT project_id, key, owner FROM wf.ownership_completions WHERE scope = 'lead'`);
    expect(completions.rowCount).toBe(40);
    expect(leads.every((l) => effects.get(`${l.project}/${l.key}`) === 1)).toBe(true);
    // The stalled owner's lead went to someone else; its late calls were refused and it did nothing.
    const s = stalled as { project: string; key: string } | null;
    expect(s).not.toBeNull();
    const row = completions.rows.find((r) => r.project_id === s!.project && r.key === s!.key)!;
    expect(row.owner).not.toBe("agent-3");
    expect(stale).toEqual(expect.arrayContaining([`agent-3 lost ${s!.project}/${s!.key}`, `agent-3 refused completing ${s!.project}/${s!.key}`]));
    const moved = await db.pool.query(`SELECT detail FROM wf.audit_log WHERE action = 'ownership_reassigned' AND subject = $1`, [`lead:${s!.project}:${s!.key}`]);
    expect(moved.rows[0].detail).toMatchObject({ from: "agent-3" });
    // One irreversible step at a time per client, while the two clients ran in parallel.
    expect([...maxActive.values()]).toEqual([1, 1]);
  }, 60_000);

  it("one client's irreversible step holds up nobody else's: the other client's lane is free at that moment", async () => {
    const a = await databaseLane(q, "lane-a", "holder-a").acquire(1000, 20_000);
    expect(a).not.toBeNull();
    const b = await databaseLane(q, "lane-b", "holder-b").acquire(0, 20_000);
    expect(b, "lane-a is still held").not.toBeNull();
    expect(await databaseLane(q, "lane-a", "second").acquire(0, 20_000), "and lane-a takes no second").toBeNull();
    await databaseLane(q, "lane-a", "holder-a").release(a!.fence);
    await databaseLane(q, "lane-b", "holder-b").release(b!.fence);
  });

  it("the database refuses a stale owner, a second completion, and changes to completions; only agent roles may claim", async () => {
    const f1 = (await q.ownClaim("lead", "own-c", "x", "a1", 1))!;
    expect(await q.ownClaim("lead", "own-c", "x", "a2", 1)).toBeNull(); // live owner
    const deadline = Date.now() + 5000;
    while (await q.ownCheck("lead", "own-c", "x", "a1", f1)) {
      if (Date.now() >= deadline) throw new Error("the original owner never expired");
      await sleep(25);
    }
    const f2 = (await q.ownClaim("lead", "own-c", "x", "a2", 5))!;
    expect(BigInt(f2)).toBeGreaterThan(BigInt(f1));
    await expect(q.ownComplete("lead", "own-c", "x", "a1", f1, null)).rejects.toMatchObject({ sqlState: "WF105" });
    expect(await q.ownRenew("lead", "own-c", "x", "a1", f1, 5)).toBe(false);
    await q.ownComplete("lead", "own-c", "x", "a2", f2, { ok: true });
    expect(await q.ownClaim("lead", "own-c", "x", "a3", 5)).toBeNull(); // complete: nobody owns it again
    await expect(q.ownComplete("lead", "own-c", "x", "a2", f2, null)).rejects.toBeInstanceOf(QueueRefusal);
    const err = await asRole(db.pool, "wf_orchestrator", (c) => c.query(`DELETE FROM wf.ownership_completions`)).then(() => null, (e) => e.code);
    expect(err).toBe("42501");
    const guard = await db.pool.query(`UPDATE wf.ownership_completions SET owner = 'x'`).then(() => null, (e) => e.code);
    expect(guard).toBe("WF107");
    const human = await asRole(db.pool, "wf_human", (c) => c.query(`SELECT wf.own_claim('lead', 'own-c', 'y', 'h', 5)`)).then(() => null, (e) => e.code);
    expect(human).toBe("42501");
  });
});

describe("one owner per task, exactly once (the existing lease and fence)", () => {
  it("10 agents on one queue of 30 tasks, one owner stalls past its lease: the task is reassigned and every task completes exactly once", async () => {
    const o = await newObjective(q);
    const spec = Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`t${i}`, []]));
    await q.persistPlan(o, plan(spec));
    const project = lastProject;
    let stalledTask: string | null = null;
    let staleRefused = false;
    let reaping = true;
    const reaper = (async () => {
      while (reaping) {
        await q.reapExpired();
        await sleep(100);
      }
    })();
    const agent = async (i: number) => {
      const w = `agent-${i}`;
      const deadline = Date.now() + 30_000;
      while (Date.now() < deadline) {
        const c = (await q.claim(w, 1, { project })) as Claim | null;
        if (!c) {
          const left = await db.pool.query(`SELECT count(*)::int AS n FROM wf.tasks WHERE objective_id = $1 AND status IN ('READY','CLAIMED','IN_PROGRESS')`, [o]);
          if (left.rows[0].n === 0) return;
          await sleep(30);
          continue;
        }
        if (i === 3 && !stalledTask) {
          stalledTask = c.taskId;
          await sleep(2500); // silent: no heartbeat, lease of 1 s runs out, the reaper requeues the task
          try {
            await q.start(c, w);
            await q.submitOutput(c, w, { status: "completed", result: `late ${w}` }, "trusted");
          } catch (e) {
            if (e instanceof StaleWriteError || e instanceof QueueRefusal) staleRefused = true;
            else throw e;
          }
          continue;
        }
        await q.start(c, w);
        await sleep(5);
        await q.submitOutput(c, w, { status: "completed", result: `done by ${w}` }, "trusted");
      }
    };
    await Promise.all(Array.from({ length: 10 }, (_, i) => agent(i)));
    reaping = false;
    await reaper;
    expect(staleRefused).toBe(true);
    const outputs = await db.pool.query(
      `SELECT t.id, count(v.*)::int AS n FROM wf.tasks t LEFT JOIN wf.task_outputs v ON v.task_id = t.id WHERE t.objective_id = $1 GROUP BY t.id`,
      [o],
    );
    expect(outputs.rowCount).toBe(30);
    expect(outputs.rows.every((r) => r.n === 1)).toBe(true);
    const late = await db.pool.query(`SELECT count(*)::int AS n FROM wf.task_outputs WHERE content->>'result' LIKE 'late %'`);
    expect(late.rows[0].n).toBe(0);
    const statuses = await db.pool.query(`SELECT status, count(*)::int AS n FROM wf.tasks WHERE objective_id = $1 GROUP BY status`, [o]);
    expect(statuses.rows).toEqual([{ status: "REVIEW", n: 30 }]);
  }, 60_000);
});
