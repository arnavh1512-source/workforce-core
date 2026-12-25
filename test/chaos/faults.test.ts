import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { Orchestrator } from "../../src/orchestrator/orchestrator.ts";
import type { Queue } from "../../src/queue/queue.ts";
import { EffectService } from "../../src/testing/effect-service.ts";
import { FakeAnthropicServer } from "../../src/testing/fake-anthropic-server.ts";
import { createPool } from "../../src/db/pool.ts";
import { Queue as QueueClient } from "../../src/queue/queue.ts";
import type { TestDb } from "../db/helpers.ts";
import { chaosDb, ClaimTrapProxy, newObjective, orchestratorFor, planOf, project, sleep, waitUntil, WorkerProc, type PgSettings } from "./harness.ts";

let db: TestDb;
let workerPg: PgSettings;
let cleanup: () => Promise<void>;
let q: Queue;
let orch: Orchestrator;
const effects = new EffectService();
const model = new FakeAnthropicServer();
let proxy: ClaimTrapProxy;
const procs: WorkerProc[] = [];
const start = (cfg: ConstructorParameters<typeof WorkerProc>[0], via: "direct" | "proxy" = "direct") => {
  const p = new WorkerProc({ effectUrl: effects.url, modelUrl: model.url, ...cfg }, via === "proxy" ? { ...workerPg, port: proxy.port } : workerPg);
  procs.push(p);
  return p;
};

beforeAll(async () => {
  ({ db, worker: workerPg, cleanup } = await chaosDb());
  ({ queue: q, orch } = await orchestratorFor(db));
  await effects.start();
  await model.start();
  proxy = new ClaimTrapProxy({ host: workerPg.host, port: workerPg.port }); // the same server the workers reach directly
  await proxy.start();
});
afterEach(async (ctx) => {
  if (ctx.task.result?.state === "fail") {
    for (const p of procs) if (p.proc.exitCode === null) p.signal("SIGUSR2");
    await sleep(300);
    for (const p of procs) console.log(`--- ${p.pid} last events:\n${p.events.slice(-25).map((e) => JSON.stringify(e)).join("\n")}\n--- stderr: ${p.stderr.slice(-1500)}`);
  }
  proxy.resume();
  proxy.blackholeAtClaim(0);
  proxy.blackhole(false);
  proxy.latencyMs = 0;
  await Promise.all(procs.splice(0).map((p) => p.stop()));
  model.faults.length = 0;
  model.persistent = null;
  effects.stallBeforeReplyMs = 0;
});
afterAll(async () => {
  await proxy.stop();
  await effects.stop();
  await model.stop();
  await cleanup?.();
});

const outputs = async (o: string) =>
  (await db.pool.query(`SELECT x.task_id, x.worker FROM wf.task_outputs x JOIN wf.tasks t ON t.id = x.task_id WHERE t.objective_id = $1`, [o])).rows;
const healthy = (p: WorkerProc) => {
  expect(p.proc.exitCode, "worker process must not have died").toBeNull();
  expect(p.count("unhandled_rejection")).toBe(0);
  expect(p.count("fatal")).toBe(0);
};

describe("database faults through the TCP proxy", () => {
  it("stall: the database goes silent past the lease; the task is reclaimed; the stalled worker's writes never land", async () => {
    const proj = project();
    const o = await newObjective(q, proj);
    await q.persistPlan(o, planOf("worker", { only: [] }));
    const stalled = start({ workerId: "stalled", project: proj, behavior: "delay-submit", delayMs: 1200, leaseSeconds: 1, heartbeatMs: 300 }, "proxy");
    await stalled.waitFor((e) => e.type === "claimed", 15_000, "claim");
    await sleep(150);
    proxy.pause();
    await sleep(1600); // lease expires while the worker cannot reach the database
    await q.reapExpired();
    start({ workerId: "rescuer", project: proj, behavior: "echo" });
    const s = await orch.runUntilSettled(o, { timeoutMs: 30_000 });
    proxy.resume();
    const fin = await stalled.waitFor((e) => e.type === "finished" || e.type === "stale", 20_000, "stalled worker to give up");
    expect(["lost", "stale"]).toContain(fin.outcome ?? fin.type);
    await sleep(500);
    expect(s.status).toBe("COMPLETED");
    const outs = await outputs(o);
    expect(outs.map((x) => x.worker)).toEqual(["rescuer"]);
    healthy(stalled);
  });

  it("connection cuts: every connection is cut repeatedly while work runs; no duplicate outputs, no crash, nothing stuck", async () => {
    const proj = project();
    const o = await newObjective(q, proj);
    const spec: Record<string, string[]> = {};
    for (let i = 0; i < 8; i++) spec[`p${i}`] = [];
    spec.synth = Object.keys(spec);
    await q.persistPlan(o, planOf("worker", spec));
    const w = start({ workerId: "cut", project: proj, concurrency: 2, behavior: "echo", delayMs: 150, leaseSeconds: 2, heartbeatMs: 400 }, "proxy");
    const cutter = setInterval(() => proxy.cutAll(), 500);
    await sleep(3500);
    clearInterval(cutter);
    const s = await orch.runUntilSettled(o, { timeoutMs: 60_000 });
    const perTask = await db.pool.query(`SELECT t.idempotency_key AS k, t.status, t.task_attempt, (SELECT count(*)::int FROM wf.task_outputs x WHERE x.task_id = t.id) AS outputs FROM wf.tasks t WHERE objective_id = $1 ORDER BY 1`, [o]);
    for (const r of perTask.rows) expect(r.outputs, r.k).toBeLessThanOrEqual(1);
    expect(["COMPLETED", "FAILED", "PARTIAL"]).toContain(s.status);
    expect(proxy.connectionsCut).toBeGreaterThan(0);
    healthy(w);
    console.log(`cuts: ${proxy.connectionsCut} connections cut; objective ${s.status}; attempts used ${perTask.rows.map((r) => r.task_attempt).join(",")}; pool errors ${w.count("pool_error")}; engine errors ${w.count("error")}`);
  });

  const halfOpen = async (queryTimeoutMs: number | undefined) => {
    const proj = project();
    const o = await newObjective(q, proj);
    const spec: Record<string, string[]> = {};
    for (let i = 0; i < 4; i++) spec[`p${i}`] = [];
    spec.synth = Object.keys(spec);
    await q.persistPlan(o, planOf("worker", spec));
    // From the worker's second claim on, every open connection silently loses its
    // traffic: one task is in hand, and the claim loop's query is certainly hung.
    proxy.blackholeAtClaim(2);
    const w = start({ workerId: "half-open", project: proj, concurrency: 2, behavior: "echo", delayMs: 300, leaseSeconds: 1, heartbeatMs: 300, ...(queryTimeoutMs !== undefined ? { queryTimeoutMs } : {}) }, "proxy");
    await w.waitFor((e) => e.type === "claimed", 15_000, "claim");
    await waitUntil(() => proxy.swallowedClaim, 15_000, "a claim query lost in the black hole");
    await sleep(1500);
    proxy.blackhole(false); // the network is back, but the connections that lost bytes are broken
    return { o, w };
  };

  it("half-open connections (negative control): without client-side deadlines the worker stalls for good", async () => {
    const { o, w } = await halfOpen(0);
    await sleep(8000);
    const r = await db.pool.query(`SELECT count(*)::int AS n FROM wf.tasks WHERE objective_id = $1 AND status IN ('REVIEW','COMPLETED')`, [o]);
    w.signal("SIGUSR2");
    const diag = await w.waitFor((e) => e.type === "diagnostics", 3000, "diagnostics");
    console.log(`half-open without deadlines: ${r.rows[0].n} of 5 delivered after 8 s; diagnostics ${JSON.stringify(diag.pool)}`);
    expect(r.rows[0].n).toBeLessThan(4); // stuck: the parts are not all delivered
    expect(w.events.filter((e) => String(e.message ?? "").includes("Query read timeout")).length).toBe(0); // no query deadline existed to fire
  });

  it("half-open connections: with client-side deadlines the dead connections time out, are discarded, and the work completes", async () => {
    const { o, w } = await halfOpen(undefined);
    const s = await orch.runUntilSettled(o, { timeoutMs: 60_000 });
    expect(s.status).toBe("COMPLETED");
    // The lost claim must have ended in its deadline; the line may still be on its way from the worker.
    await w.waitFor((e) => e.message === "claim failed: Query read timeout", 10_000, "the lost claim to time out");
    const timeouts = w.events.filter((e) => String(e.message ?? "").includes("Query read timeout")).length;
    console.log(`half-open with deadlines: objective ${s.status}; timeout errors ${timeouts}; pool errors ${w.count("pool_error")}`);
    expect(timeouts).toBeGreaterThan(0);
    healthy(w);
  });

  it("a connection that dies in the middle of a transaction never crashes the process (10 deterministic cuts)", async () => {
    // pg emits 'error' on a checked-out client whenever its socket dies, even mid-query;
    // without a listener Node exits. Each round: warm connection, BEGIN visibly in flight, cut.
    const pool = createPool({ ...workerPg, port: proxy.port, max: 1 }, () => {});
    const qc = new QueueClient(pool);
    const o = await newObjective(q, project());
    let failedCleanly = 0;
    for (let i = 0; i < 10; i++) {
      proxy.latencyMs = 0;
      await qc.audit("warm", o, { i }).catch(() => qc.audit("warm", o, { i })); // connection established and idle
      proxy.latencyMs = 200;
      const call = qc.audit("cut_mid_transaction", o, { i }); // BEGIN takes ~400 ms round trip
      await sleep(100);
      proxy.cutAll(); // dies while the client is checked out
      await call.then(() => {}, () => failedCleanly++);
    }
    proxy.latencyMs = 0;
    const ok = await qc.audit("after", o, {}).then(() => true, () => false);
    await pool.end();
    console.log(`mid-transaction cuts: ${failedCleanly} of 10 transactions failed cleanly; pool usable afterwards: ${ok}`);
    expect(failedCleanly).toBe(10);
    expect(ok).toBe(true);
  });

  it("latency: 150 ms each way on every database round trip; work still completes inside its leases", async () => {
    const proj = project();
    const o = await newObjective(q, proj);
    await q.persistPlan(o, planOf("worker", { a: [], b: [], synth: ["a", "b"] }));
    proxy.latencyMs = 150;
    const w = start({ workerId: "slow-db", project: proj, concurrency: 2, behavior: "echo", leaseSeconds: 3, heartbeatMs: 600 }, "proxy");
    const s = await orch.runUntilSettled(o, { timeoutMs: 60_000 });
    expect(s.status).toBe("COMPLETED");
    expect(w.count("stale")).toBe(0);
    healthy(w);
  });
});

describe("provider faults over HTTP, through the real Anthropic adapter", () => {
  const providerAttempts = async (o: string) => (await db.pool.query(`SELECT provider_attempt, task_attempt FROM wf.tasks WHERE objective_id = $1`, [o])).rows[0];

  it("429, 529, 500 and a hung request are retried on provider_attempt, then the task completes", async () => {
    const proj = project();
    const o = await newObjective(q, proj);
    await q.persistPlan(o, planOf("worker", { only: [] }));
    model.faults.push(
      { kind: "status", status: 429, type: "rate_limit_error", retryAfter: "0" },
      { kind: "status", status: 529, type: "overloaded_error" },
      { kind: "status", status: 500, type: "api_error" },
      { kind: "hang" },
    );
    const before = model.requests;
    start({ workerId: "retrier", project: proj, behavior: "http-model", fastBackoff: true, leaseSeconds: 3, heartbeatMs: 500 });
    const s = await orch.runUntilSettled(o, { timeoutMs: 60_000 });
    expect(s.status).toBe("COMPLETED");
    expect(model.requests - before).toBe(5);
    expect(await providerAttempts(o)).toEqual({ provider_attempt: 4, task_attempt: 0 });
  });

  it("a persistent outage blocks the task after max provider attempts, without using task attempts", async () => {
    const proj = project();
    const o = await newObjective(q, proj);
    await q.persistPlan(o, planOf("worker", { only: [] }));
    model.persistent = { kind: "status", status: 529, type: "overloaded_error" };
    const before = model.requests;
    start({ workerId: "outage", project: proj, behavior: "http-model", fastBackoff: true, leaseSeconds: 3, heartbeatMs: 500 });
    const s = await orch.runUntilSettled(o, { timeoutMs: 60_000 });
    expect(s.tasks[0]).toMatchObject({ status: "BLOCKED", blockedReason: "provider_unavailable" });
    expect(model.requests - before).toBe(5);
    expect(await providerAttempts(o)).toEqual({ provider_attempt: 5, task_attempt: 0 });
  });

  it("an authentication error is not retried: the task fails at once", async () => {
    const proj = project();
    const o = await newObjective(q, proj);
    await q.persistPlan(o, planOf("worker", { only: [] }));
    model.persistent = { kind: "status", status: 401, type: "authentication_error" };
    const before = model.requests;
    start({ workerId: "auth", project: proj, behavior: "http-model", fastBackoff: true });
    const s = await orch.runUntilSettled(o, { timeoutMs: 30_000 });
    expect(s.tasks[0]!.status).toBe("FAILED");
    expect(model.requests - before).toBe(1);
  });

  it("a reset connection and a malformed body: how each is classified (recorded, see M3 report)", async () => {
    for (const fault of [{ kind: "reset" }, { kind: "malformed" }] as const) {
      const proj = project();
      const o = await newObjective(q, proj);
      await q.persistPlan(o, planOf("worker", { only: [] }));
      model.faults.push(fault);
      const before = model.requests;
      const w = start({ workerId: `f-${fault.kind}`, project: proj, behavior: "http-model", fastBackoff: true, leaseSeconds: 3, heartbeatMs: 500 });
      const s = await orch.runUntilSettled(o, { timeoutMs: 30_000 });
      const pa = await providerAttempts(o);
      const fin = w.events.filter((e) => e.type === "finished").map((e) => `${e.outcome}${e.detail ? ": " + e.detail : ""}`);
      console.log(`${fault.kind}: objective ${s.status}, requests ${model.requests - before}, provider_attempt ${pa.provider_attempt}, task_attempt ${pa.task_attempt}, runs ${JSON.stringify(fin)}`);
      expect(s.status).toBe("COMPLETED"); // both are transient: retried, then success
      expect(pa.provider_attempt).toBe(1);
    }
  });
});

describe("cancellation of running worker processes", () => {
  it("cancelling during a hung model call stops the process's run within a heartbeat; nothing is committed", async () => {
    const proj = project();
    const o = await newObjective(q, proj);
    await q.persistPlan(o, planOf("worker", { only: [] }));
    const w = start({ workerId: "hung", project: proj, behavior: "hang", heartbeatMs: 250, leaseSeconds: 2 });
    await w.waitFor((e) => e.type === "claimed", 15_000, "claim");
    await sleep(300);
    const t0 = Date.now();
    await q.cancelObjective(o, "user cancelled");
    const fin = await w.waitFor((e) => e.type === "finished", 5_000, "run to stop");
    expect(fin.outcome).toBe("cancelled");
    expect(fin.t - t0).toBeLessThan(1000);
    expect(await outputs(o)).toHaveLength(0);
  });

  it("cancelling while a non-interruptible effect is in flight: the run stops, and the operation that could not be interrupted is recorded", async () => {
    const proj = project();
    const o = await newObjective(q, proj);
    await q.persistPlan(o, planOf("tool-worker", { only: [] }));
    effects.stallBeforeReplyMs = 3000;
    const before = effects.effects;
    const w = start({ workerId: "busy", project: proj, behavior: "effect-then-hang", tool: "record_effect", heartbeatMs: 250, leaseSeconds: 2 });
    await waitUntil(() => effects.effects === before + 1, 15_000, "effect applied");
    const t0 = Date.now();
    await q.cancelObjective(o, "user cancelled");
    const fin = await w.waitFor((e) => e.type === "finished", 5_000, "run to stop");
    expect(fin.outcome).toBe("cancelled");
    expect(fin.t - t0).toBeLessThan(1500); // did not wait for the 3 s reply
    const task = (await db.pool.query(`SELECT id, status FROM wf.tasks WHERE objective_id = $1`, [o])).rows[0];
    expect(task.status).toBe("CANCELLED");
    await waitUntil(async () => (await db.pool.query(`SELECT count(*)::int AS n FROM wf.audit_log WHERE subject = $1 AND action = 'tool:uninterruptible_cancel'`, [task.id])).rows[0].n === 1, 5_000, "uninterruptible operation logged");
    const op = await db.pool.query(`SELECT status FROM wf.tool_operations WHERE task_id = $1`, [task.id]);
    expect(op.rows).toEqual([{ status: "AMBIGUOUS" }]); // the effect may have happened; recorded as such
    expect(await outputs(o)).toHaveLength(0);
  });
});
