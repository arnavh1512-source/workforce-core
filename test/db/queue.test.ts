import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { QueueRefusal, StaleWriteError, type Claim, type Queue } from "../../src/queue/queue.ts";
import { ADMIN_USER, freshDb, pgCode, sleep, type TestDb } from "./helpers.ts";
import { newObjective, plan, queueFor, projectOf } from "./queue-helpers.ts";
import * as H from "./queue-helpers.ts";

let db: TestDb;
let q: Queue;
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
});
afterAll(async () => db?.drop());

const statusOf = async (id: string) => (await db.pool.query(`SELECT status FROM wf.tasks WHERE id = $1`, [id])).rows[0].status;

/** Claim within the most recently created test objective's project. */
const claim = (worker: string, lease: number) => q.claim(worker, lease, { project: H.lastProject });

async function claimStart(worker = "w1", lease = 30): Promise<Claim> {
  const c = await claim(worker, lease);
  if (!c) throw new Error("nothing to claim");
  await q.start(c, worker);
  return c;
}

describe("claiming", () => {
  it("claims READY tasks by priority, once each, with strictly increasing fence tokens", async () => {
    const o = await newObjective(q);
    const ids = await q.persistPlan(o, plan({ a: [], b: [], s: ["a", "b"] }));
    expect([...ids.keys()].sort()).toEqual(["a", "b", "s"]);
    const c1 = await claim("w1", 30);
    const c2 = await claim("w2", 30);
    expect(await claim("w3", 30)).toBeNull(); // s waits for a and b
    expect(new Set([c1!.taskId, c2!.taskId])).toEqual(new Set([ids.get("a"), ids.get("b")]));
    expect(BigInt(c2!.fenceToken)).toBeGreaterThan(BigInt(c1!.fenceToken));
  });

  it("concurrent claimers never get the same task (FOR UPDATE SKIP LOCKED)", async () => {
    const o = await newObjective(q, { maxTasks: 40 });
    const spec: Record<string, string[]> = {};
    for (let i = 0; i < 30; i++) spec[`t${i}`] = [];
    await q.persistPlan(o, plan(spec, { mode: "fan_out_synthesis" }));
    // Add-on D: a client runs at most 10 agents at once, so 40 claimers race in rounds; each round finishes before the next.
    const mine: Claim[] = [];
    for (let round = 0; mine.length < 30 && round < 10; round++) {
      const got = await Promise.all(Array.from({ length: 40 }, async (_, i) => ({ w: `c${round}-${i}`, c: await q.claim(`c${round}-${i}`, 30, { project: projectOf.get(o) }) })));
      const won = got.filter((x) => x.c) as Array<{ w: string; c: Claim }>;
      expect(won.length).toBeLessThanOrEqual(10);
      for (const { w, c } of won) {
        await q.start(c, w);
        await q.submitOutput(c, w, { status: "completed", result: "done" }, "trusted");
      }
      mine.push(...won.map((x) => x.c).filter((c) => c.objectiveId === o));
    }
    expect(mine).toHaveLength(30);
    expect(new Set(mine.map((c) => c.taskId)).size).toBe(30);
    expect(new Set(mine.map((c) => c.fenceToken)).size).toBe(30);
  });

  it("rejects absurd lease lengths", async () => {
    await expect(q.claim("w", 0)).rejects.toBeInstanceOf(QueueRefusal);
  });
});

describe("lease fencing (the specification's five-step test)", () => {
  it("a worker whose lease expired and whose task was reclaimed cannot commit anything", async () => {
    const o = await newObjective(q);
    const ids = await q.persistPlan(o, plan({ only: [] }));
    // 1. Worker A acquires a lease.
    const a = await claim("worker-a", 0.3);
    expect(a!.taskId).toBe(ids.get("only"));
    await q.start(a!, "worker-a");
    // 2. Its lease expires (real time).
    await sleep(450);
    // 3. The task is reclaimed by worker B.
    expect(await q.reapExpired()).toContainEqual({ taskId: a!.taskId, outcome: "requeued_after_crash" });
    const b = await claim("worker-b", 30);
    expect(b!.taskId).toBe(a!.taskId);
    expect(BigInt(b!.fenceToken)).toBeGreaterThan(BigInt(a!.fenceToken));
    await q.start(b!, "worker-b");
    // 4. Worker A attempts every kind of write.
    const attempts = {
      submit: q.submitOutput(a!, "worker-a", { status: "completed", result: "stale" }, "trusted"),
      checkpoint: q.checkpoint(a!, "worker-a", { messages: [] }, { tainted: false }),
      fail: q.failAttempt(a!, "worker-a", { reason: "x" }, true),
      block: q.block(a!, "worker-a", "provider_unavailable", "x"),
      ledger: q.ledgerBegin(a!, "worker-a", "a".repeat(64), "tool", "h"),
      context: q.context(a!, "worker-a"),
    };
    // 5. Every write is rejected as stale. (A handler is attached to each attempt
    // at once; awaiting them one by one left early rejections unhandled.)
    const settled = await Promise.all(Object.entries(attempts).map(([name, p]) => p.then(() => [name, "accepted"] as const, (e: unknown) => [name, e] as const)));
    for (const [name, outcome] of settled) expect(outcome, name).toBeInstanceOf(StaleWriteError);
    expect(await q.heartbeat(a!, "worker-a", 30)).toBe("lost");
    // B is unaffected and its write lands.
    expect(await q.submitOutput(b!, "worker-b", { status: "completed", result: "fresh" }, "trusted")).toBe(1);
    const out = await q.latestOutput(b!.taskId);
    expect(out?.content).toEqual({ status: "completed", result: "fresh" });
    const outputs = await db.pool.query(`SELECT count(*)::int AS n FROM wf.task_outputs WHERE task_id = $1`, [a!.taskId]);
    expect(outputs.rows[0].n).toBe(1);
  });

  it("records unpriced usage for the lease that spent it, and refuses any other attribution", async () => {
    const o = await newObjective(q);
    await q.persistPlan(o, plan({ only: [] }));
    const c = (await claim("auditor", 30))!;
    await q.start(c, "auditor");
    await expect(q.auditUnpricedUsage(c, "other", {})).rejects.toMatchObject({ sqlState: "WF074" });
    await expect(q.auditUnpricedUsage({ ...c, fenceToken: String(BigInt(c.fenceToken) + 1000n) }, "auditor", {})).rejects.toMatchObject({ sqlState: "WF074" });
    await expect(q.audit("unpriced_provider_usage", c.taskId, {})).rejects.toMatchObject({ sqlState: "WF074" });
    await expect(q.audit("unpriced_provider_usage", "not-a-uuid", {})).rejects.toMatchObject({ sqlState: "WF074" });
    expect(await q.auditUnpricedUsage(c, "auditor", {
      model: "unknown", worker: "other", objectiveId: "incorrect", fenceToken: "0", leaseHeld: false, costUsd: 99,
    })).toBe(true);
    const audit = await db.pool.query("SELECT detail FROM wf.audit_log WHERE action = 'unpriced_provider_usage' AND subject = $1", [c.taskId]);
    expect(audit.rows).toEqual([{ detail: { model: "unknown", worker: "auditor", objectiveId: o, fenceToken: c.fenceToken, leaseHeld: true } }]);
    await q.submitOutput(c, "auditor", { status: "completed", result: "done" }, "trusted");
  });

  it("still records unpriced usage after the lease was lost or taken over: the money was spent", async () => {
    const o = await newObjective(q);
    await q.persistPlan(o, plan({ only: [] }));
    const a = await claimStart("slow", 0.3);
    await sleep(400);
    expect(await q.auditUnpricedUsage(a, "slow", { turn: 1 })).toBe(false); // expired, not reclaimed yet
    await q.reapExpired();
    const b = await claimStart("next");
    expect(b.taskId).toBe(a.taskId);
    expect(await q.auditUnpricedUsage(a, "slow", { turn: 2 })).toBe(false); // another worker holds it now
    await q.submitOutput(b, "next", { status: "completed", result: "done" }, "trusted");
    expect(await q.auditUnpricedUsage(b, "next", { turn: 3 })).toBe(false);
    const audit = await db.pool.query("SELECT detail FROM wf.audit_log WHERE action = 'unpriced_provider_usage' AND subject = $1 ORDER BY id", [a.taskId]);
    expect(audit.rows.map((r) => r.detail)).toEqual([
      { turn: 1, objectiveId: o, worker: "slow", fenceToken: a.fenceToken, leaseHeld: false },
      { turn: 2, objectiveId: o, worker: "slow", fenceToken: a.fenceToken, leaseHeld: false },
      { turn: 3, objectiveId: o, worker: "next", fenceToken: b.fenceToken, leaseHeld: false },
    ]);
  });

  it("even before reclaim, an expired lease cannot write (database clock, no reaper needed)", async () => {
    const o = await newObjective(q);
    await q.persistPlan(o, plan({ only: [] }));
    const a = await claimStart("lonely", 0.2);
    await sleep(300);
    await expect(q.submitOutput(a, "lonely", { status: "completed", result: "late" }, "trusted")).rejects.toBeInstanceOf(StaleWriteError);
    expect(await q.heartbeat(a, "lonely", 30)).toBe("lost");
  });

  it("rejects invalid heartbeat durations without changing the live lease", async () => {
    const o = await newObjective(q);
    await q.persistPlan(o, plan({ only: [] }));
    const c = await claimStart("bounded");
    const expiry = async () =>
      (await db.pool.query("SELECT lease_expires_at::text AS expiry FROM wf.tasks WHERE id = $1", [c.taskId])).rows[0].expiry;
    const original = await expiry();
    for (const duration of [3600.001, 86400, 0, -1, 0.0000001, NaN]) {
      await expect(q.heartbeat(c, "bounded", duration)).rejects.toMatchObject({ sqlState: "WF072" });
      expect(await expiry()).toBe(original);
    }
    expect(await q.heartbeat(c, "other", 86400)).toBe("lost");
    expect(await q.heartbeat(c, "bounded", 3600)).toBe("ok");
    expect(await expiry()).not.toBe(original);
    await q.submitOutput(c, "bounded", { status: "completed", result: "done" }, "trusted");
  });

  it("heartbeats extend a live lease", async () => {
    const o = await newObjective(q);
    await q.persistPlan(o, plan({ only: [] }));
    const a = await claimStart("beater", 0.3);
    for (let i = 0; i < 4; i++) {
      await sleep(150);
      expect(await q.heartbeat(a, "beater", 0.3)).toBe("ok");
    }
    expect(await q.submitOutput(a, "beater", { status: "completed", result: "ok" }, "trusted")).toBe(1);
  });
});

describe("context, outputs, review and corrections", () => {
  it("gives the worker the objective and hard constraints verbatim, its criteria, and its inputs", async () => {
    const o = await newObjective(q);
    const ids = await q.persistPlan(o, plan({ first: [], second: ["first"] }));
    const c1 = await claimStart("w");
    await q.submitOutput(c1, "w", { status: "completed", result: "first result" }, "untrusted");
    expect(await q.review(c1.taskId, "pass", "acceptance_checks", [])).toBe("COMPLETED");
    const c2 = await claimStart("w");
    expect(c2.taskId).toBe(ids.get("second"));
    const ctx = await q.context(c2, "w");
    expect(ctx.objective).toBe("Produce the test deliverable.");
    expect(ctx.hardConstraints).toEqual(["Never touch production.", "Stay under budget."]);
    expect(ctx.acceptanceCriteria).toEqual([{ id: "c1", text: "result is not empty", check: { type: "non_empty" } }]);
    expect(ctx.inputs).toEqual([{ fromTask: ids.get("first"), description: "task first", trust: "untrusted", content: { status: "completed", result: "first result" }, version: 1, artifacts: [] }]);
    expect(ctx.lastVerdict).toBeNull();
    expect(ctx.checkpoint).toBeNull();
  });

  it("fail -> correction round with reasons visible to the next attempt -> new output version -> pass", async () => {
    const o = await newObjective(q);
    const ids = await q.persistPlan(o, plan({ only: [] }));
    const c1 = await claimStart("w");
    await q.submitOutput(c1, "w", { status: "partial", result: "" }, "trusted");
    expect(await q.review(c1.taskId, "fail", "acceptance_checks", ["c1: result is empty"])).toBe("READY");
    const c2 = await claimStart("w");
    const ctx = await q.context(c2, "w");
    expect(ctx.correctionRound).toBe(1);
    expect(ctx.lastVerdict).toEqual({ outputVersion: 1, passed: false, reasons: ["c1: result is empty"], decision: "fail", failedCriteria: [] });
    // The correction request reached the task as a typed message.
    expect(ctx.messages).toMatchObject([{ from: "orchestrator", type: "correction_request", payload: { outputVersion: 1, round: 1, reasons: ["c1: result is empty"] } }]);
    expect(await q.submitOutput(c2, "w", { status: "completed", result: "done" }, "trusted")).toBe(2);
    expect(await q.review(c2.taskId, "pass", "acceptance_checks", [])).toBe("COMPLETED");
    const t = await db.pool.query(`SELECT completion_kind FROM wf.tasks WHERE id = $1`, [ids.get("only")]);
    expect(t.rows[0].completion_kind).toBe("verified");
    const v = await db.pool.query(`SELECT output_version, passed FROM wf.verdicts WHERE task_id = $1 ORDER BY id`, [ids.get("only")]);
    expect(v.rows).toEqual([{ output_version: 1, passed: false }, { output_version: 2, passed: true }]);
  });

  it("text-only criteria complete as policy_pass, never verified", async () => {
    const o = await newObjective(q);
    const ids = await q.persistPlan(o, plan({ only: [] }, { unchecked: true }));
    const c = await claimStart("w");
    await q.submitOutput(c, "w", { status: "completed", result: "x" }, "trusted");
    await expect(q.review(c.taskId, "pass", "acceptance_checks", [])).rejects.toMatchObject({ sqlState: "WF077" });
    expect(await q.review(c.taskId, "pass", "none", [])).toBe("COMPLETED");
    const t = await db.pool.query(`SELECT completion_kind FROM wf.tasks WHERE id = $1`, [ids.get("only")]);
    expect(t.rows[0].completion_kind).toBe("policy_pass");
  });

  it("at the correction limit the task is escalated and the objective becomes PARTIAL; a human decides", async () => {
    const o = await newObjective(q);
    const ids = await q.persistPlan(o, plan({ only: [] }));
    let status = "";
    for (let round = 0; round <= 3; round++) {
      const c = await claimStart("w");
      // A different (still failing) deliverable each round; resubmitting the
      // same one is oscillation and escalates earlier (M4, tested separately).
      await q.submitOutput(c, "w", { status: "completed", result: "", attempt: round }, "trusted");
      status = await q.review(c.taskId, "fail", "acceptance_checks", [`round ${round}: empty`]);
    }
    expect(status).toBe("BLOCKED");
    expect((await q.getObjective(o)).status).toBe("PARTIAL");
    // Accepting with caveats needs a recorded approval; without one it is refused.
    await expect(q.resolveBlocked(ids.get("only")!, "accept_with_caveats", "best attempt")).rejects.toMatchObject({ sqlState: "WF040" });
    expect(await q.resolveBlocked(ids.get("only")!, "cancel", "not worth more rounds")).toBe("CANCELLED");
    expect((await q.getObjective(o)).status).toBe("FAILED");
  });

  it("a worker reporting infeasible is escalated, never cancelled by itself", async () => {
    const o = await newObjective(q);
    await q.persistPlan(o, plan({ only: [] }));
    const c = await claimStart("w");
    await q.submitOutput(c, "w", { status: "infeasible", result: "cannot be done as specified" }, "trusted");
    expect(await q.review(c.taskId, "escalate", "acceptance_checks", ["worker reported infeasible"])).toBe("BLOCKED");
    expect(await statusOf(c.taskId)).toBe("BLOCKED");
  });
});

describe("failure and cancellation propagation", () => {
  it("a failed task blocks its whole downstream for a decision; the objective becomes PARTIAL", async () => {
    const o = await newObjective(q);
    const ids = await q.persistPlan(o, plan({ a: [], b: ["a"], c: ["b"], other: [] }));
    const ca = (await claim("w", 30))!;
    const first = ca.taskId === ids.get("a") ? ca : (await claim("w", 30))!;
    await q.start(first, "w");
    expect(first.taskId).toBe(ids.get("a"));
    expect(await q.failAttempt(first, "w", { reason: "bad input" }, false)).toBe("FAILED");
    for (const k of ["b", "c"]) {
      const r = await db.pool.query(`SELECT status, blocked_reason FROM wf.tasks WHERE id = $1`, [ids.get(k)]);
      expect(r.rows[0]).toEqual({ status: "BLOCKED", blocked_reason: "upstream_failed" });
    }
    expect((await q.getObjective(o)).status).toBe("PARTIAL");
    // Retrying a task blocked by a failed upstream is refused.
    await expect(q.resolveBlocked(ids.get("b")!, "retry", "try anyway")).rejects.toBeInstanceOf(QueueRefusal);
  });

  it("retryable failures requeue until attempts run out, then fail", async () => {
    const o = await newObjective(q);
    await q.persistPlan(o, plan({ only: [] }));
    const outcomes: string[] = [];
    for (let i = 0; i < 3; i++) {
      const c = await claimStart("w");
      outcomes.push(await q.failAttempt(c, "w", { reason: `attempt ${i}` }, true, 2));
    }
    expect(outcomes).toEqual(["READY", "READY", "FAILED"]);
  });

  it("cancelling a task cancels everything downstream", async () => {
    const o = await newObjective(q);
    const ids = await q.persistPlan(o, plan({ a: [], b: ["a"], c: ["b"] }));
    expect(await q.cancelTask(ids.get("a")!, "no longer needed")).toBe(3);
    for (const k of ["a", "b", "c"]) expect(await statusOf(ids.get(k)!)).toBe("CANCELLED");
    expect((await q.getObjective(o)).status).toBe("FAILED");
  });

  it("cancelling an objective stops queued work, tells running workers, and rejects their commits", async () => {
    const o = await newObjective(q);
    const ids = await q.persistPlan(o, plan({ a: [], b: [], s: ["a", "b"] }));
    const running = await claimStart("runner");
    expect(await q.cancelObjective(o, "user asked")).toBe(3);
    expect(await q.heartbeat(running, "runner", 30)).toBe("cancelled");
    await expect(q.submitOutput(running, "runner", { status: "completed", result: "too late" }, "trusted")).rejects.toBeInstanceOf(StaleWriteError);
    expect(await claim("anyone", 30)).toBeNull();
    for (const id of ids.values()) expect(await statusOf(id)).toBe("CANCELLED");
    expect((await q.getObjective(o)).status).toBe("CANCELLED");
  });
});

describe("reaper and poison-pill guard", () => {
  it("unstarted expiries requeue without using attempts, then fail at the limit", async () => {
    const o = await newObjective(q);
    const ids = await q.persistPlan(o, plan({ only: [] }));
    const outcomes: string[] = [];
    for (let i = 0; i < 3; i++) {
      const c = await claim("flaky", 0.15);
      expect(c?.taskId).toBe(ids.get("only"));
      await sleep(220);
      outcomes.push(...(await q.reapExpired()).filter((r) => r.taskId === c!.taskId).map((r) => r.outcome));
    }
    expect(outcomes).toEqual(["requeued_unstarted", "requeued_unstarted", "failed_unstarted_limit"]);
    const t = await db.pool.query(`SELECT status, task_attempt, failure->>'reason' AS r FROM wf.tasks WHERE id = $1`, [ids.get("only")]);
    expect(t.rows[0]).toEqual({ status: "FAILED", task_attempt: 0, r: "poison_pill_unstarted" });
  });

  it("a task that keeps crashing its workers fails after max attempts and blocks its downstream", async () => {
    const o = await newObjective(q);
    const ids = await q.persistPlan(o, plan({ bad: [], after: ["bad"] }));
    const outcomes: string[] = [];
    for (let i = 0; i < 3; i++) {
      const c = await claimStart(`victim-${i}`, 0.15);
      expect(c.taskId).toBe(ids.get("bad"));
      await sleep(220); // the worker "crashed": no heartbeat, no result
      outcomes.push(...(await q.reapExpired()).filter((r) => r.taskId === c.taskId).map((r) => r.outcome));
    }
    expect(outcomes).toEqual(["requeued_after_crash", "requeued_after_crash", "failed_attempt_limit"]);
    expect(await statusOf(ids.get("after")!)).toBe("BLOCKED");
  });
});

describe("idempotency ledger", () => {
  const key = (s: string) => s.padEnd(64, "0").slice(0, 64);

  it("new -> succeeded -> a replay returns the recorded result instead of running again", async () => {
    const o = await newObjective(q);
    await q.persistPlan(o, plan({ only: [] }));
    const c = await claimStart("w");
    expect((await q.ledgerBegin(c, "w", key("a1"), "send", "h1")).state).toBe("new");
    await q.ledgerFinish("w", key("a1"), "SUCCEEDED", { id: "msg-1" }, null);
    expect(await q.ledgerBegin(c, "w", key("a1"), "send", "h1")).toEqual({ state: "done", result: { id: "msg-1" }, attempts: 1 });
  });

  it("an operation started but never finished (crash) comes back in doubt; a clean failure may retry", async () => {
    const o = await newObjective(q);
    await q.persistPlan(o, plan({ only: [] }));
    const c = await claimStart("w");
    await q.ledgerBegin(c, "w", key("b1"), "send", "h");
    expect((await q.ledgerBegin(c, "w", key("b1"), "send", "h")).state).toBe("in_doubt");
    await q.ledgerBegin(c, "w", key("b2"), "send", "h");
    await q.ledgerFinish("w", key("b2"), "FAILED", null, "remote said no");
    expect((await q.ledgerBegin(c, "w", key("b2"), "send", "h")).state).toBe("retry");
  });

  it("refuses a replay with different arguments, and outcomes recorded by another worker", async () => {
    const o = await newObjective(q);
    await q.persistPlan(o, plan({ only: [] }));
    const c = await claimStart("w");
    await q.ledgerBegin(c, "w", key("c1"), "send", "args-v1");
    await expect(q.ledgerBegin(c, "w", key("c1"), "send", "args-v2")).rejects.toMatchObject({ sqlState: "WF082" });
    await expect(q.ledgerFinish("intruder", key("c1"), "SUCCEEDED", {}, null)).rejects.toMatchObject({ sqlState: "WF083" });
  });
});

describe("budgets, deadlines and caps", () => {
  it("usage reaching the objective's cap cancels the objective", async () => {
    const o = await newObjective(q, { maxCostUsd: 0.01 });
    await q.persistPlan(o, plan({ a: [], b: [], s: ["a", "b"] }));
    const c = await claimStart("spender");
    const base = { objectiveId: o, taskId: c.taskId, fenceToken: c.fenceToken, agent: "worker", model: "fake", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, correlationId: null };
    expect(await q.recordUsage({ ...base, costUsd: 0.004 })).toBeCloseTo(0.006);
    await q.recordUsage({ ...base, costUsd: 0.007 });
    expect((await q.getObjective(o)).status).toBe("CANCELLED");
    expect(await q.heartbeat(c, "spender", 30)).toBe("cancelled");
    const audit = await db.pool.query(`SELECT detail->>'reason' AS r FROM wf.audit_log WHERE subject = $1 AND action = 'objective_cancelled'`, [o]);
    expect(audit.rows[0].r).toMatch(/^budget_exhausted/);
  });

  it("usage must name a fence token actually issued for the task", async () => {
    const o = await newObjective(q);
    await q.persistPlan(o, plan({ only: [] }));
    const c = await claimStart("w");
    await expect(
      q.recordUsage({ objectiveId: o, taskId: c.taskId, fenceToken: String(BigInt(c.fenceToken) + 1000n), agent: "w", model: "m", inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0, correlationId: null }),
    ).rejects.toMatchObject({ sqlState: "WF074" });
  });

  it("a passed deadline ends the objective", async () => {
    const o = await newObjective(q, { deadline: new Date(Date.now() + 200) });
    await q.persistPlan(o, plan({ only: [] }));
    await sleep(300);
    expect(await q.enforceObjectiveLimits()).toContainEqual({ objectiveId: o, reason: "deadline_reached" });
    expect((await q.getObjective(o)).status).toBe("CANCELLED");
  });

  it("an objective cannot hold more tasks than its cap", async () => {
    const o = await newObjective(q, { maxTasks: 2 });
    await expect(q.persistPlan(o, plan({ a: [], b: [], s: ["a", "b"] }))).rejects.toMatchObject({ sqlState: "WF023" });
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.tasks WHERE objective_id = $1`, [o])).rows[0].n).toBe(0); // all or nothing
  });
});

describe("roles", () => {
  it("workers cannot call orchestrator or human functions, and the orchestrator cannot act as a worker", async () => {
    const asRole = async (role: string, sql: string) => {
      const c = await db.pool.connect();
      try {
        await c.query("BEGIN");
        await c.query(`SET LOCAL ROLE ${role}`);
        return await pgCode(c.query(sql));
      } finally {
        await c.query("ROLLBACK");
        c.release();
      }
    };
    const z = "00000000-0000-0000-0000-000000000000";
    for (const sql of [`SELECT wf.review_task('${z}', 'pass', 'none', '[]')`, `SELECT wf.cancel_objective('${z}', 'x')`, `SELECT wf.resolve_blocked('${z}', 'retry', 'x')`, `SELECT * FROM wf.reap_expired(1)`]) {
      expect(await asRole("wf_worker", sql)).toBe("42501");
    }
    for (const sql of [`SELECT * FROM wf.claim_task('o', 10)`, `SELECT wf.submit_output('${z}', 'o', 1, '{}', 'trusted')`, `SELECT wf._fenced('${z}', 'o', 1, ARRAY['READY']::wf.task_status[])`]) {
      expect(await asRole("wf_orchestrator", sql)).toBe("42501");
    }
    expect(await asRole("wf_verifier", `SELECT * FROM wf.claim_task('v', 10)`)).toBe("42501");
  });

  it("task history records which function and worker made each change", async () => {
    const o = await newObjective(q);
    const ids = await q.persistPlan(o, plan({ only: [] }));
    const c = await claimStart("named-worker");
    await q.submitOutput(c, "named-worker", { status: "completed", result: "x" }, "trusted");
    const ev = await db.pool.query(`SELECT to_status, actor FROM wf.task_events WHERE task_id = $1 ORDER BY id`, [ids.get("only")]);
    expect(ev.rows.map((r) => `${r.to_status}:${r.actor}`)).toEqual([
      "PENDING:wf_orchestrator",
      `READY:${ADMIN_USER}/promote_roots`,
      `CLAIMED:${ADMIN_USER}/claim_task/named-worker`,
      `IN_PROGRESS:${ADMIN_USER}/start_task/named-worker`,
      `REVIEW:${ADMIN_USER}/submit_output/named-worker`,
    ]);
  });
});

describe("concurrent completion in a diamond", () => {
  it("when B and C pass review at the same moment, D is promoted exactly once (20 rounds)", async () => {
    for (let round = 0; round < 20; round++) {
      const o = await newObjective(q);
      const ids = await q.persistPlan(o, plan({ a: [], b: ["a"], c: ["a"], d: ["b", "c"] }));
      const ca = await claimStart("w");
      await q.submitOutput(ca, "w", { status: "completed", result: "a" }, "trusted");
      await q.review(ca.taskId, "pass", "acceptance_checks", []);
      const cb = await claimStart("wb");
      const cc = await claimStart("wc");
      await q.submitOutput(cb, "wb", { status: "completed", result: "b" }, "trusted");
      await q.submitOutput(cc, "wc", { status: "completed", result: "c" }, "trusted");
      await Promise.all([q.review(cb.taskId, "pass", "acceptance_checks", []), q.review(cc.taskId, "pass", "acceptance_checks", [])]);
      expect(await statusOf(ids.get("d")!), `round ${round}`).toBe("READY");
      const ev = await db.pool.query(`SELECT count(*)::int AS n FROM wf.task_events WHERE task_id = $1 AND to_status = 'READY'`, [ids.get("d")]);
      expect(ev.rows[0].n, `round ${round}`).toBe(1);
    }
  }, 60_000);
});
