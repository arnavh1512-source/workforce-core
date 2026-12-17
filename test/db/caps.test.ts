import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadDefinitions } from "../../src/agents/loader.ts";
import { listBlockedTasks } from "../../src/db/blocked.ts";
import { Orchestrator } from "../../src/orchestrator/orchestrator.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../src/providers/pricing.ts";
import { QueueRefusal, type Claim, type Queue } from "../../src/queue/queue.ts";
import { FakeAgentProvider, echoWorker, scriptedPlanner } from "../../src/testing/fake-agents.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { WorkerEngine } from "../../src/workers/engine.ts";
import { ADMIN_USER, asRole, asRoleCommit, freshDb, pgCode, type TestDb } from "./helpers.ts";
import * as H from "./queue-helpers.ts";

let db: TestDb;
let q: Queue;
beforeAll(async () => {
  db = await freshDb();
  q = H.queueFor(db);
});
afterAll(async () => db?.drop());

const claim = (w: string) => q.claim(w, 30, { project: H.lastProject });
const fanOut = (n: number) => {
  const spec: Record<string, string[]> = {};
  for (let i = 0; i < n; i++) spec[`p${i}`] = [];
  spec.synth = Object.keys(spec);
  return H.plan(spec);
};
const objectiveRow = async (o: string) => (await db.pool.query(`SELECT status, agents_spawned FROM wf.objectives WHERE id = $1`, [o])).rows[0];

describe("concurrency cap (max_agents: agents running at once)", () => {
  it("claims stop at the cap and resume when a running agent finishes", async () => {
    const o = await H.newObjective(q, { maxConcurrentAgents: 2 });
    await q.persistPlan(o, fanOut(5));
    const a = (await claim("a"))!;
    const b = (await claim("b"))!;
    expect(await claim("c")).toBeNull(); // 3 READY tasks remain, but 2 agents are running
    await q.start(a, "a");
    await q.submitOutput(a, "a", { status: "completed", result: "x" }, "trusted");
    expect(await claim("c")).not.toBeNull(); // a slot was freed
    expect(await claim("d")).toBeNull();
    void b;
  });

  it("a capped objective does not hold up other objectives", async () => {
    const capped = await H.newObjective(q, { maxConcurrentAgents: 1 });
    await q.persistPlan(capped, fanOut(3));
    const cappedProject = H.lastProject;
    expect(await q.claim("x", 30, { project: cappedProject })).not.toBeNull();
    const other = await H.newObjective(q);
    await q.persistPlan(other, H.plan({ only: [] }));
    const c = await q.claim("y", 30); // no project filter: the capped objective is skipped
    expect(c?.objectiveId).not.toBe(capped);
  });
});

describe("spawn cap (max_agent_spawns: agent executions over the objective's life)", () => {
  it("each claim counts; at the cap the objective stops and escalates its remaining work", async () => {
    const o = await H.newObjective(q, { maxAgentSpawns: 3 });
    await q.persistPlan(o, fanOut(4));
    for (let i = 0; i < 3; i++) expect(await claim(`w${i}`)).not.toBeNull(); // three agents spawned (p0..p2)
    expect((await objectiveRow(o)).agents_spawned).toBe(3);
    expect(await claim("w3")).toBeNull(); // p3 is READY, but the spawn cap is reached
    expect((await objectiveRow(o)).status).toBe("PARTIAL");
    const blocked = await listBlockedTasks(db.pool, { objectiveId: o });
    expect(blocked.map((b) => [b.reason, b.detail])).toEqual([["escalated", "agent spawn cap (3) reached"]]);
    const audit = await db.pool.query(`SELECT count(*)::int AS n FROM wf.audit_log WHERE action = 'agent_spawn_cap_reached' AND subject = $1`, [o]);
  });

  it("planner runs count too: planning stops at the cap and the objective ends", async () => {
    const registry = new ToolRegistry();
    const defs = await loadDefinitions(join(import.meta.dirname, "../../definitions/agents"), { registry });
    let plannerRuns = 0;
    const orch = new Orchestrator({
      queue: q, definitions: defs, registry, prices: new PriceTable(ANTHROPIC_PRICES), maxPlanningAttempts: 3,
      providerFor: () => new FakeAgentProvider((t) => { if (t.turn === 0) plannerRuns++; return { submit: { mode: "single_agent", delegationReason: "none", tasks: [] } }; }),
    });
    const o = await H.newObjective(q, { maxAgentSpawns: 1 });
    const r = await orch.plan(o);
    expect(r.ok).toBe(false);
    expect(plannerRuns).toBe(1); // the second attempt was refused before running
    expect(r.ok === false && r.problems.join(" ")).toMatch(/agent spawn cap reached during planning/);
    expect((await objectiveRow(o)).status).toBe("CANCELLED");
    await expect(q.registerSpawn(o, "planner")).rejects.toBeInstanceOf(QueueRefusal);
  });

  it("the worker engine respects the objective's concurrency cap even with spare engine capacity", async () => {
    const registry = new ToolRegistry();
    const defs = await loadDefinitions(join(import.meta.dirname, "../../definitions/agents"), { registry });
    const providerFor = (d: { id: string }) => new FakeAgentProvider(d.id === "planner" ? scriptedPlanner({
      mode: "fan_out_synthesis", delegationReason: "independent_parallel_work", estimatedTokenMultiple: 4,
      tasks: [
        ...[0, 1, 2, 3, 4].map((i) => ({ key: `p${i}`, description: `part ${i}`, dependsOn: [], acceptanceCriteria: [{ text: "x", check: { type: "non_empty" } }] })),
        { key: "s", description: "synth", dependsOn: ["p0", "p1", "p2", "p3", "p4"], acceptanceCriteria: [{ text: "x", check: { type: "non_empty" } }] },
      ],
    }) : echoWorker({ delayMs: 80 }));
    const prices = new PriceTable(ANTHROPIC_PRICES);
    const orch = new Orchestrator({ queue: q, definitions: defs, registry, providerFor, prices });
    const o = await orch.submit({ projectId: "caps-engine", statement: "s", hardConstraints: [], maxCostUsd: 1, maxConcurrentAgents: 2 });
    await orch.plan(o);
    const e = new WorkerEngine({ queue: q, definitions: defs, registry, providerFor, prices, workerId: "e", project: "caps-engine", concurrency: 6, leaseSeconds: 2, heartbeatMs: 200, pollMs: 10 });
    e.start();
    const s = await orch.runUntilSettled(o);
    await e.stop();
    expect(s.status).toBe("COMPLETED");
    expect(e.maxObservedInFlight).toBe(2);
  });
});

describe("approval-request cap (max_approval_requests)", () => {
  async function inProgress(w: string): Promise<Claim> {
    const c = (await claim(w))!;
    await q.start(c, w);
    return c;
  }

  it("requests below the cap block the task for a person; at the cap the task is escalated instead", async () => {
    const o = await H.newObjective(q, { maxApprovalRequests: 2 });
    const ids = await q.persistPlan(o, H.plan({ only: [] }));
    const task = ids.get("only")!;
    for (let i = 0; i < 2; i++) {
      const c = await inProgress(`w${i}`);
      const id = await q.requestApproval(c, `w${i}`, "irreversible_action", `delete record ${i}`);
      expect(id).toMatch(/^[0-9a-f-]{36}$/);
      const r = await db.pool.query(`SELECT status, blocked_reason FROM wf.tasks WHERE id = $1`, [task]);
      expect(r.rows[0]).toEqual({ status: "BLOCKED", blocked_reason: "awaiting_approval" });
      // Continuing before the approval is granted is refused.
      await expect(q.resolveBlocked(task, "retry", "not yet")).rejects.toMatchObject({ sqlState: "WF079" });
      // A person grants the approval, then lets the task continue.
      await asRoleCommit(db.pool, "wf_human", (x) => x.query(`UPDATE wf.approvals SET status = 'APPROVED' WHERE id = $1`, [id]));
      expect(await q.resolveBlocked(task, "retry", "approved")).toBe("READY");
    }
    const c = await inProgress("w2");
    expect(await q.requestApproval(c, "w2", "irreversible_action", "one more")).toBeNull();
    const r = await db.pool.query(`SELECT status, blocked_reason, blocked_detail FROM wf.tasks WHERE id = $1`, [task]);
    expect(r.rows[0]).toEqual({ status: "BLOCKED", blocked_reason: "escalated", blocked_detail: "approval request cap (2) reached" });
    expect((await objectiveRow(o)).status).toBe("PARTIAL");
    const n = await db.pool.query(`SELECT count(*)::int AS n FROM wf.approvals WHERE objective_id = $1`, [o]);
    expect(n.rows[0].n).toBe(2);
  });

  it("the cap also holds for direct inserts (trigger backstop), and requests are stamped with their actor", async () => {
    const o = await H.newObjective(q, { maxApprovalRequests: 1 });
    await q.persistPlan(o, H.plan({ only: [] }));
    const c = await inProgress("stamper");
    await q.requestApproval(c, "stamper", "deployment", "ship it");
    const req = await db.pool.query(`SELECT requested_by FROM wf.approvals WHERE objective_id = $1`, [o]);
    expect(req.rows[0].requested_by).toBe(`${ADMIN_USER}/request_approval/stamper`);
    expect(await asRole(db.pool, "wf_orchestrator", (x) => pgCode(x.query(`INSERT INTO wf.approvals (objective_id, kind, summary) VALUES ($1, 'deployment', 'sneaky')`, [o])))).toBe("WF025");
  });
});

describe("cap integrity", () => {
  it("caps are immutable, the spawn counter only grows, and accepting with caveats needs a deliverable", async () => {
    const o = await H.newObjective(q);
    for (const set of [`max_agent_spawns = 1000000`, `max_agents = 1000`, `max_approval_requests = 99`, `agents_spawned = 0`]) {
      await db.pool.query(`UPDATE wf.objectives SET agents_spawned = 1 WHERE id = $1`, [o]).catch(() => {});
      expect(await pgCode(db.pool.query(`UPDATE wf.objectives SET ${set} WHERE id = $1`, [o])), set).toBe("WF002");
    }
    const ids = await q.persistPlan(o, H.plan({ only: [] }));
    await db.pool.query(`UPDATE wf.tasks SET status = 'BLOCKED', blocked_reason = 'escalated' WHERE id = $1`, [ids.get("only")]);
    await expect(q.resolveBlocked(ids.get("only")!, "accept_with_caveats", "nothing to accept")).rejects.toMatchObject({ sqlState: "WF078" });
  });
});
