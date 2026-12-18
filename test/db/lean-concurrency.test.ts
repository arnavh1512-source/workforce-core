import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Claim, Queue } from "../../src/queue/queue.ts";
import { validatePlan } from "../../src/orchestrator/plan.ts";
import { asRole, freshDb, type TestDb } from "./helpers.ts";
import { newObjective, plan, queueFor } from "./queue-helpers.ts";

/** Add-on D (ADR-0028): per-client concurrency with a hard cap of 10, and every delegation records its reason. */
let db: TestDb;
let q: Queue;
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
});
afterAll(async () => db?.drop());

const code = (p: Promise<unknown>) => p.then(() => "ok", (e: { code?: string; sqlState?: string }) => e.sqlState ?? e.code);
describe("per-client concurrency", () => {
  it("a client is set to 1 to 10 agents at once; outside that is refused, and only the orchestrator or a person sets it", async () => {
    expect(await code(q.setProjectConcurrency("lc-a", 0, "x"))).toBe("WF112");
    expect(await code(q.setProjectConcurrency("lc-a", 11, "x"))).toBe("WF112");
    await q.setProjectConcurrency("lc-a", 2, "client registry");
    expect(await q.projectConcurrency("lc-a")).toBe(2);
    expect(await code(asRole(db.pool, "wf_worker", (c) => c.query(`SELECT wf.set_project_concurrency('lc-a', 9, 'x')`)))).toBe("42501");
    expect(await code(asRole(db.pool, "wf_worker", (c) => c.query(`INSERT INTO wf.project_limits (project_id, max_concurrent, set_by) VALUES ('lc-z', 10, 'x')`)))).toBe("42501");
  });

  it("the client's cap holds across all its objectives; another client is unaffected", async () => {
    const o1 = await newObjective(q);
    const p = (await db.pool.query(`SELECT project_id FROM wf.objectives WHERE id = $1`, [o1])).rows[0].project_id as string;
    await q.persistPlan(o1, plan({ a: [], b: [], c: [] }));
    const o2 = await q.createObjective({ projectId: p, statement: "second objective, same client", hardConstraints: [], maxCostUsd: 1, maxConcurrentAgents: 100 });
    await q.persistPlan(o2, plan({ d: [], e: [], f: [] }));
    await q.setProjectConcurrency(p, 2, "test");
    const claims: Claim[] = [];
    for (let i = 0; i < 6; i++) {
      const c = await q.claim(`w${i}`, 30, { project: p });
      if (c) claims.push(c);
    }
    expect(claims).toHaveLength(2);
    // Another client is not held back by this one.
    const other = await newObjective(q);
    const op = (await db.pool.query(`SELECT project_id FROM wf.objectives WHERE id = $1`, [other])).rows[0].project_id as string;
    await q.persistPlan(other, plan({ x: [] }));
    expect(await q.claim("wx", 30, { project: op })).not.toBeNull();
    // One finishes: the next may start.
    await q.start(claims[0]!, "w0");
    await q.submitOutput(claims[0]!, "w0", { status: "completed", result: "done" }, "trusted");
    expect(await q.claim("w9", 30, { project: p })).not.toBeNull();
    expect(await q.claim("w10", 30, { project: p })).toBeNull();
  });

  it("a client with no setting is held to the hard cap of 10, even with a looser objective cap", async () => {
    const o = await newObjective(q, { maxConcurrentAgents: 100 });
    const p = (await db.pool.query(`SELECT project_id FROM wf.objectives WHERE id = $1`, [o])).rows[0].project_id as string;
    await q.persistPlan(o, plan(Object.fromEntries(Array.from({ length: 15 }, (_, i) => [`t${i}`, []]))));
    let n = 0;
    for (let i = 0; i < 15; i++) if (await q.claim(`w${i}`, 30, { project: p })) n++;
    expect(n).toBe(10);
  });

  it("20 claims at once across 4 objectives of a client set to 3: exactly 3 run (the check is serialised per client)", async () => {
    // Each objective's tasks belong to a different agent, and each claimer asks for one agent only,
    // so the claimers lock different objectives at the same moment: the race the per-client lock closes.
    const tasksFor = (agent: string) => {
      const v = validatePlan(
        { mode: "fan_out_synthesis", delegationReason: "independent_parallel_work", estimatedTokenMultiple: 2,
          tasks: [...Array.from({ length: 4 }, (_, i) => ({ key: `t${i}`, description: "d", dependsOn: [], agent, acceptanceCriteria: [{ text: "x", check: { type: "non_empty" as const } }] })),
            { key: "s", description: "s", dependsOn: ["t0", "t1", "t2", "t3"], agent, acceptanceCriteria: [{ text: "x", check: { type: "non_empty" as const } }] }] },
        { maxTasks: 10, defaultAgent: agent, taskAgents: new Set([agent]) },
      );
      if (!v.ok) throw new Error(v.problems.join("; "));
      return v.plan;
    };
    for (let round = 0; round < 5; round++) {
      const p = `lc-race-${round}`;
      for (let k = 0; k < 4; k++) {
        const o = await q.createObjective({ projectId: p, statement: `objective ${k}`, hardConstraints: [], maxCostUsd: 1, maxConcurrentAgents: 100 });
        await q.persistPlan(o, tasksFor(`agent-${k}`));
      }
      await q.setProjectConcurrency(p, 3, "test");
      const got = await Promise.all(Array.from({ length: 20 }, (_, i) => q.claim(`r${round}-${i}`, 30, { project: p, agents: [`agent-${i % 4}`] })));
      expect(got.filter(Boolean)).toHaveLength(3);
    }
  });
});

describe("every delegation records its reason", () => {
  it("each task of a multi-agent plan gets an audit entry with the plan's reason; a single-agent plan delegates nothing", async () => {
    const o = await newObjective(q);
    const ids = await q.persistPlan(o, plan({ a: [], b: ["a"] }));
    const rows = (await db.pool.query(`SELECT subject, detail FROM wf.audit_log WHERE action = 'task_delegated' AND detail->>'objective' = $1 ORDER BY id`, [o])).rows;
    expect(rows.map((r) => [r.subject, r.detail.key, r.detail.reason])).toEqual([
      [ids.get("a"), "a", "independent_parallel_work"],
      [ids.get("b"), "b", "independent_parallel_work"],
    ]);
    const s = await newObjective(q);
    await q.persistPlan(s, plan({ only: [] }));
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.audit_log WHERE action = 'task_delegated' AND detail->>'objective' = $1`, [s])).rows[0].n).toBe(0);
  });
});
