import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Queue } from "../../src/queue/queue.ts";
import type { Orchestrator } from "../../src/orchestrator/orchestrator.ts";
import { EffectService } from "../../src/testing/effect-service.ts";
import type { TestDb } from "../db/helpers.ts";
import { chaosDb, newObjective, orchestratorFor, planOf, project, sleep, waitUntil, WorkerProc, type PgSettings } from "./harness.ts";

let db: TestDb;
let workerPg: PgSettings;
let cleanup: () => Promise<void>;
let q: Queue;
let orch: Orchestrator;
const effects = new EffectService();
const procs: WorkerProc[] = [];
const start = (cfg: ConstructorParameters<typeof WorkerProc>[0]) => {
  const p = new WorkerProc({ effectUrl: effects.url, ...cfg }, workerPg);
  procs.push(p);
  return p;
};

beforeAll(async () => {
  ({ db, worker: workerPg, cleanup } = await chaosDb());
  ({ queue: q, orch } = await orchestratorFor(db));
  await effects.start();
});
afterEach(async () => {
  await Promise.all(procs.splice(0).map((p) => p.stop()));
  effects.stallBeforeReplyMs = 0;
  effects.stallBeforeApplyMs = 0;
});
afterAll(async () => {
  await effects.stop();
  await cleanup?.();
});

const taskIds = async (o: string) => (await db.pool.query(`SELECT id FROM wf.tasks WHERE objective_id = $1 ORDER BY created_at`, [o])).rows.map((r) => r.id as string);
const outputs = async (o: string) =>
  (await db.pool.query(`SELECT x.task_id, x.fence_token::text AS fence, x.worker FROM wf.task_outputs x JOIN wf.tasks t ON t.id = x.task_id WHERE t.objective_id = $1`, [o])).rows;

describe("parallel worker processes", () => {
  it("three processes share a fan-out: every task runs once, in parallel, within every cap", async () => {
    const proj = project();
    const o = await newObjective(q, proj, { maxConcurrentAgents: 6 });
    const spec: Record<string, string[]> = {};
    for (let i = 0; i < 12; i++) spec[`p${i}`] = [];
    spec.synth = Object.keys(spec);
    await q.persistPlan(o, planOf("worker", spec));
    const t0 = Date.now();
    const ps = [0, 1, 2].map((i) => start({ workerId: `proc-${i}`, project: proj, concurrency: 2, behavior: "echo", delayMs: 300, leaseSeconds: 3, heartbeatMs: 500 }));
    const s = await orch.runUntilSettled(o, { timeoutMs: 60_000 });
    const elapsed = Date.now() - t0;
    expect(s.status).toBe("COMPLETED");
    const outs = await outputs(o);
    expect(outs).toHaveLength(13); // one output per task, no duplicates
    expect(new Set(outs.map((x) => x.task_id)).size).toBe(13);
    expect(new Set(outs.map((x) => x.worker)).size).toBe(3); // the work really was shared
    for (const p of ps) expect(Math.max(...p.events.map((e) => (e.inFlight as number) ?? 0))).toBeLessThanOrEqual(2); // per-process backpressure
    // Peak overlap of executions, from the database's own history.
    const ev = await db.pool.query(
      `SELECT to_status, extract(epoch from at) AS t FROM wf.task_events e JOIN wf.tasks t ON t.id = e.task_id WHERE t.objective_id = $1 AND to_status IN ('CLAIMED','REVIEW') ORDER BY at`, [o]);
    let live = 0, peak = 0;
    for (const r of ev.rows) { live += r.to_status === "CLAIMED" ? 1 : -1; peak = Math.max(peak, live); }
    expect(peak).toBeGreaterThanOrEqual(4);
    expect(peak).toBeLessThanOrEqual(6); // the objective's concurrency cap held across processes
    expect(elapsed).toBeLessThan(13 * 300); // faster than running the 13 tasks one by one
    console.log(`parallel: 13 tasks, 3 processes x 2, peak overlap ${peak}, ${elapsed} ms`);
  });

  it("backpressure: a busy process leaves work in the queue instead of hoarding it", async () => {
    const proj = project();
    const o = await newObjective(q, proj);
    const spec: Record<string, string[]> = {};
    for (let i = 0; i < 8; i++) spec[`p${i}`] = [];
    spec.synth = Object.keys(spec);
    await q.persistPlan(o, planOf("worker", spec));
    start({ workerId: "busy", project: proj, concurrency: 2, behavior: "echo", delayMs: 600, leaseSeconds: 3, heartbeatMs: 500 });
    await waitUntil(async () => (await db.pool.query(`SELECT count(*)::int AS n FROM wf.tasks WHERE objective_id = $1 AND status IN ('CLAIMED','IN_PROGRESS')`, [o])).rows[0].n === 2, 10_000, "two tasks in flight");
    await sleep(300);
    const r = await db.pool.query(`SELECT status, count(*)::int AS n FROM wf.tasks WHERE objective_id = $1 GROUP BY 1`, [o]);
    const by = Object.fromEntries(r.rows.map((x) => [x.status, x.n]));
    expect((by.CLAIMED ?? 0) + (by.IN_PROGRESS ?? 0)).toBe(2);
    expect(by.READY).toBe(6);
  });
});

describe("SIGKILL during a task (a real process crash)", () => {
  it("killed after a side effect: the next process resumes from the checkpoint and the effect is not repeated", async () => {
    const proj = project();
    const o = await newObjective(q, proj);
    await q.persistPlan(o, planOf("tool-worker", { only: [] }));
    const before = effects.effects;
    const p1 = start({ workerId: "victim", project: proj, behavior: "effect-then-hang", tool: "record_effect" });
    await waitUntil(() => effects.effects === before + 1, 15_000, "the effect");
    await sleep(300); // now hanging in the second model call
    p1.signal("SIGKILL");
    expect((await p1.exited).signal).toBe("SIGKILL");
    start({ workerId: "rescuer", project: proj, behavior: "effect-then-submit", tool: "record_effect" });
    const s = await orch.runUntilSettled(o, { timeoutMs: 30_000 });
    expect(s.status).toBe("COMPLETED");
    expect(effects.effects).toBe(before + 1); // exactly one committed effect
    const [task] = await taskIds(o);
    const op = await db.pool.query(`SELECT status, attempts FROM wf.tool_operations WHERE task_id = $1`, [task]);
    expect(op.rows).toEqual([{ status: "SUCCEEDED", attempts: 1 }]);
    const audit = await db.pool.query(`SELECT count(*)::int AS n FROM wf.audit_log WHERE subject = $1 AND action = 'tool:ledger_replayed'`, [task]);
    expect(audit.rows[0].n).toBe(1);
  });

  for (const [tool, expectStatus, label] of [
    ["record_effect", "ACTIVE", "non-idempotent: in doubt, so the task stops and is escalated instead of repeating"],
    ["record_effect_idem", "COMPLETED", "natively idempotent: the retry reuses the key and the service deduplicates"],
    ["record_effect_recon", "COMPLETED", "reconcilable: the retry looks the effect up instead of repeating it"],
  ] as const) {
    it(`killed while the effect's reply is in flight: ${label}`, async () => {
      const proj = project();
      const o = await newObjective(q, proj);
      await q.persistPlan(o, planOf("tool-worker", { only: [] }));
      const before = effects.effects;
      const postsBefore = effects.requests;
      effects.stallBeforeReplyMs = 4000; // applied, but the worker never hears back
      const p1 = start({ workerId: "victim", project: proj, behavior: "effect-then-hang", tool });
      await waitUntil(() => effects.effects === before + 1, 15_000, "the effect");
      p1.signal("SIGKILL");
      await p1.exited;
      effects.stallBeforeReplyMs = 0;
      start({ workerId: "rescuer", project: proj, behavior: "effect-then-submit", tool });
      const s = await orch.runUntilSettled(o, { timeoutMs: 30_000 });
      expect(s.status).toBe(expectStatus);
      if (expectStatus === "ACTIVE") expect(s.tasks[0]).toMatchObject({ status: "BLOCKED", blockedReason: "ambiguous_side_effect" });
      expect(effects.effects).toBe(before + 1); // never duplicated
      const requests = effects.requests - postsBefore;
      console.log(`${tool}: ${requests} requests to the effect service, effects +${effects.effects - before}, objective ${s.status}`);
    });
  }
});

describe("SIGSTOP / SIGCONT: lease expiry and fencing with a frozen process", () => {
  async function reapFrozenTask(objectiveId: string) {
    const [task] = await taskIds(objectiveId);
    // Only PostgreSQL can confirm the lease expired and the task was reclaimed.
    await waitUntil(async () => (await q.reapExpired()).some((r) => r.taskId === task), 10_000, "frozen task reaped");
  }

  it("a frozen worker that ignores lease loss is fenced off by the database when it wakes", async () => {
    const proj = project();
    const o = await newObjective(q, proj);
    await q.persistPlan(o, planOf("worker", { only: [] }));
    const frozen = start({ workerId: "frozen", project: proj, behavior: "delay-submit", delayMs: 2500, leaseSeconds: 1, heartbeatMs: 300, trustHeartbeat: false });
    const claimed = await frozen.waitFor((e) => e.type === "claimed", 15_000, "claim");
    const frozenFence = claimed.fence as string;
    await sleep(200);
    frozen.signal("SIGSTOP");
    await reapFrozenTask(o);
    const rescuer = start({ workerId: "rescuer", project: proj, behavior: "echo" });
    await waitUntil(async () => (await outputs(o)).length === 1, 15_000, "rescuer output");
    await rescuer.stop();
    frozen.signal("SIGCONT");
    // It wakes, finishes its model call and tries to write: the database refuses.
    const stale = await frozen.waitFor((e) => e.type === "finished", 15_000, "frozen worker to finish");
    expect(stale.outcome).toBe("lost"); // its checkpoint write was rejected as stale
    const outs = await outputs(o);
    expect(outs).toHaveLength(1);
    expect(outs[0].worker).toBe("rescuer");
    const [task] = await taskIds(o);
    const cps = await db.pool.query(`SELECT count(*)::int AS n FROM wf.task_checkpoints WHERE task_id = $1 AND fence_token = $2`, [task, frozenFence]);
    expect(cps.rows[0].n).toBe(0); // nothing from the stale fence landed
    const usage = await db.pool.query(`SELECT count(*)::int AS n FROM wf.usage_records WHERE task_id = $1 AND fence_token = $2`, [task, frozenFence]);
    expect(usage.rows[0].n).toBe(1); // but the money it spent is still recorded
    expect(frozen.events.filter((e) => e.type === "heartbeat" && e.result === "lost").length).toBeGreaterThan(0);
  });

  it("a frozen worker that honours its heartbeat stops by itself on waking and writes nothing", async () => {
    const proj = project();
    const o = await newObjective(q, proj);
    await q.persistPlan(o, planOf("worker", { only: [] }));
    const frozen = start({ workerId: "frozen-good", project: proj, behavior: "delay-submit", delayMs: 4000, leaseSeconds: 1, heartbeatMs: 300 });
    await frozen.waitFor((e) => e.type === "claimed", 15_000, "claim");
    await sleep(200);
    frozen.signal("SIGSTOP");
    await reapFrozenTask(o);
    frozen.signal("SIGCONT");
    const fin = await frozen.waitFor((e) => e.type === "finished", 15_000, "frozen worker to stop");
    expect(fin.outcome).toBe("lost");
    expect(await outputs(o)).toHaveLength(0);
  });
});
