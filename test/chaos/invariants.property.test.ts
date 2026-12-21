import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { StaleWriteError, QueueRefusal, type Claim, type Queue } from "../../src/queue/queue.ts";
import type { TestDb } from "../db/helpers.ts";
import { chaosDb, newObjective, orchestratorFor, planOf, project, sleep } from "./harness.ts";

/**
 * Model-based property test against real PostgreSQL. Three simulated workers
 * and an orchestrator act in random order; leases are short (0.3 s) and
 * random waits let them expire, so stale workers keep trying to write with
 * old fence tokens. Whatever happens, the invariants below must hold after
 * every single operation.
 */
let db: TestDb;
let cleanup: () => Promise<void>;
let q: Queue;
const stats = { ops: 0, accepted: 0, staleRejected: 0, otherRefused: 0, runs: 0 };

beforeAll(async () => {
  let w;
  ({ db, worker: w, cleanup } = await chaosDb());
  void w;
  ({ queue: q } = await orchestratorFor(db));
});
afterAll(async () => cleanup?.());

const WORKERS = ["w0", "w1", "w2"] as const;
type Op =
  | { k: "claim" | "start" | "heartbeat" | "checkpoint" | "submit" | "fail" | "block"; w: number; flag: boolean }
  | { k: "review"; pick: number; decision: "pass" | "fail" | "escalate" }
  | { k: "reap" }
  | { k: "wait" }
  /** Composite: let leases expire, reap, and have worker w claim; the old holders keep their stale claims. */
  | { k: "takeover"; w: number }
  | { k: "cancel"; pick: number }
  | { k: "resolve"; pick: number; decision: "retry" | "cancel" | "fail" };

const opArb: fc.Arbitrary<Op> = fc.oneof(
  { weight: 4, arbitrary: fc.record({ k: fc.constant("claim" as const), w: fc.nat(2), flag: fc.boolean() }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant("start" as const), w: fc.nat(2), flag: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("heartbeat" as const), w: fc.nat(2), flag: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("checkpoint" as const), w: fc.nat(2), flag: fc.boolean() }) },
  { weight: 4, arbitrary: fc.record({ k: fc.constant("submit" as const), w: fc.nat(2), flag: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("fail" as const), w: fc.nat(2), flag: fc.boolean() }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("block" as const), w: fc.nat(2), flag: fc.boolean() }) },
  { weight: 4, arbitrary: fc.record({ k: fc.constant("review" as const), pick: fc.nat(), decision: fc.constantFrom("pass" as const, "pass" as const, "fail" as const, "escalate" as const) }) },
  { weight: 2, arbitrary: fc.record({ k: fc.constant("reap" as const) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("wait" as const) }) },
  { weight: 3, arbitrary: fc.record({ k: fc.constant("takeover" as const), w: fc.nat(2) }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("cancel" as const), pick: fc.nat() }) },
  { weight: 1, arbitrary: fc.record({ k: fc.constant("resolve" as const), pick: fc.nat(), decision: fc.constantFrom("retry" as const, "cancel" as const, "fail" as const) }) },
);

const scenarioArb = fc.record({
  size: fc.integer({ min: 2, max: 6 }),
  edges: fc.array(fc.tuple(fc.nat(), fc.nat()), { maxLength: 8 }),
  cap: fc.integer({ min: 1, max: 3 }),
  ops: fc.array(opArb, { minLength: 15, maxLength: 50 }),
});

async function checkInvariants(o: string, writeFences: Map<string, bigint>, terminalSnap: Map<string, unknown>, acked: Array<{ task: string; version: number }>) {
  const one = async (sql: string) => (await db.pool.query(sql, [o])).rows;
  // A. no task past PENDING while a dependency is incomplete
  expect(await one(`SELECT t.id FROM wf.tasks t JOIN wf.task_dependencies d ON d.task_id = t.id JOIN wf.tasks u ON u.id = d.depends_on
                     WHERE t.objective_id = $1 AND t.status IN ('READY','CLAIMED','IN_PROGRESS','REVIEW','COMPLETED') AND u.status <> 'COMPLETED'`), "A: premature promotion").toEqual([]);
  // B. concurrency cap
  const b = (await one(`SELECT (SELECT count(*)::int FROM wf.tasks WHERE objective_id = $1 AND status IN ('CLAIMED','IN_PROGRESS')) AS running, max_agents FROM wf.objectives WHERE id = $1`))[0];
  expect(b.running, "B: concurrency cap").toBeLessThanOrEqual(b.max_agents);
  // C. spawn counter == claims
  const c = (await one(`SELECT o.agents_spawned AS spawned, (SELECT count(*)::int FROM wf.task_events e JOIN wf.tasks t ON t.id = e.task_id WHERE t.objective_id = $1 AND e.to_status = 'CLAIMED') AS claims FROM wf.objectives o WHERE o.id = $1`))[0];
  expect(c.spawned, "C: spawn counter").toBe(c.claims);
  // D and E. legal, gap-free event chains; fence tokens strictly increase on claim
  const ev = await one(`SELECT e.task_id, e.from_status, e.to_status, (e.detail->>'fence_token')::bigint AS fence FROM wf.task_events e JOIN wf.tasks t ON t.id = e.task_id WHERE t.objective_id = $1 ORDER BY e.id`);
  const rules = new Set((await db.pool.query(`SELECT from_status || '>' || to_status AS k FROM wf.task_transition_rules`)).rows.map((r) => r.k));
  const claims = new Map<string, bigint>();
  const last = new Map<string, { to: string; fence: bigint }>();
  for (const e of ev) {
    if (e.to_status === "CLAIMED") claims.set(e.task_id, BigInt(e.fence));
    const prev = last.get(e.task_id);
    if (prev) {
      expect(e.from_status, "D: gap in history").toBe(prev.to);
      expect(rules.has(`${e.from_status}>${e.to_status}`), `D: illegal ${e.from_status}>${e.to_status}`).toBe(true);
      if (e.to_status === "CLAIMED") expect(BigInt(e.fence) > prev.fence, "E: claim without a larger fence").toBe(true);
    }
    last.set(e.task_id, { to: e.to_status, fence: e.fence === null ? -1n : BigInt(e.fence) });
  }
  // F/G. Operations are serial and checked after every step. The only composite
  // step reaps and claims, never writes an output or checkpoint. Each new row
  // must therefore match the latest claim in event order at first observation.
  // Keep that claim across takeovers, independent of wall-clock adjustments.
  const writes = await one(`
    SELECT 'F' AS kind, x.task_id, x.version AS n, x.fence_token FROM wf.task_outputs x
      JOIN wf.tasks t ON t.id = x.task_id WHERE t.objective_id = $1
    UNION ALL
    SELECT 'G', x.task_id, x.seq, x.fence_token FROM wf.task_checkpoints x
      JOIN wf.tasks t ON t.id = x.task_id WHERE t.objective_id = $1`);
  for (const row of writes) {
    const key = `${row.kind}:${row.task_id}:${row.n}`;
    const expected = writeFences.get(key) ?? claims.get(row.task_id);
    expect(expected, `${key}: write without a claim`).toBeDefined();
    expect(BigInt(row.fence_token), `${key}: write from a stale fence`).toBe(expected);
    writeFences.set(key, expected!);
  }
  expect(writes.length, "F/G: a previously observed write disappeared").toBe(writeFences.size);
  // H. terminal tasks never change
  const rows = await one(`SELECT id, to_jsonb(t) - 'last_actor' AS row FROM wf.tasks t WHERE objective_id = $1`);
  for (const r of rows) {
    if (terminalSnap.has(r.id)) expect(r.row, "H: terminal task changed").toEqual(terminalSnap.get(r.id));
    else if (["COMPLETED", "FAILED", "CANCELLED"].includes(r.row.status)) terminalSnap.set(r.id, r.row);
  }
  // I. objective status consistent with its tasks
  const s = (await one(`SELECT o.status,
      count(t.*)::int AS total,
      count(t.*) FILTER (WHERE t.status NOT IN ('COMPLETED','FAILED','CANCELLED'))::int AS open,
      count(t.*) FILTER (WHERE t.status = 'COMPLETED')::int AS done,
      count(t.*) FILTER (WHERE t.status = 'BLOCKED' AND t.blocked_reason IN ('upstream_failed','escalated'))::int AS needs_decision
    FROM wf.objectives o LEFT JOIN wf.tasks t ON t.objective_id = o.id WHERE o.id = $1 GROUP BY o.status`))[0];
  if (s.status === "COMPLETED") expect(s.done, "I: completed objective with unfinished tasks").toBe(s.total);
  if (s.open === 0 && s.total > 0) expect(["COMPLETED", "FAILED", "CANCELLED"], `I: all tasks ended but objective is ${s.status}`).toContain(s.status);
  if (s.open > 0 && s.status !== "CANCELLED") expect(s.status, "I: objective state vs decisions needed").toBe(s.needs_decision > 0 ? "PARTIAL" : "ACTIVE");
  // J. acknowledged submits are persisted
  for (const a of acked) {
    const n = await db.pool.query(`SELECT 1 FROM wf.task_outputs WHERE task_id = $1 AND version = $2`, [a.task, a.version]);
    expect(n.rowCount, "J: acknowledged output lost").toBe(1);
  }
  // K. promotion liveness: nothing PENDING once all its dependencies are COMPLETED
  expect(await one(`SELECT t.id FROM wf.tasks t WHERE t.objective_id = $1 AND t.status = 'PENDING'
                     AND NOT EXISTS (SELECT 1 FROM wf.task_dependencies d JOIN wf.tasks u ON u.id = d.depends_on WHERE d.task_id = t.id AND u.status <> 'COMPLETED')`), "K: promotion missed").toEqual([]);
}

describe("queue invariants under random interleavings of workers, reviews, reaping and lease expiry (real PostgreSQL)", () => {
  it("hold after every operation", async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ size, edges, cap, ops }) => {
        stats.runs++;
        const proj = project();
        const o = await newObjective(q, proj, { maxConcurrentAgents: cap });
        const spec: Record<string, string[]> = {};
        for (let i = 0; i < size; i++) spec[`t${i}`] = [];
        for (const [a, b] of edges) {
          const x = a % size, y = b % size;
          if (x !== y) spec[`t${Math.max(x, y)}`]!.push(`t${Math.min(x, y)}`); // later depends on earlier: acyclic
        }
        for (const k of Object.keys(spec)) spec[k] = [...new Set(spec[k])];
        await q.persistPlan(o, planOf("worker", spec));
        const claims: Array<Claim | null> = [null, null, null];
        const writeFences = new Map<string, bigint>();
        const terminalSnap = new Map<string, unknown>();
        const acked: Array<{ task: string; version: number }> = [];
        const pickTask = async (status: string, pick: number) => {
          const r = await db.pool.query(`SELECT id FROM wf.tasks WHERE objective_id = $1 AND status = ANY($2) ORDER BY id`, [o, status.split(",")]);
          return r.rows.length ? (r.rows[pick % r.rows.length].id as string) : null;
        };
        for (const op of ops) {
          stats.ops++;
          try {
            switch (op.k) {
              case "claim": {
                const c = await q.claim(WORKERS[op.w]!, 0.3, { project: proj });
                if (c) claims[op.w] = c; // a worker may drop an old (possibly stale) claim
                break;
              }
              case "start": if (claims[op.w]) await q.start(claims[op.w]!, WORKERS[op.w]!); break;
              case "heartbeat": if (claims[op.w]) await q.heartbeat(claims[op.w]!, WORKERS[op.w]!, 0.3); break;
              case "checkpoint": if (claims[op.w]) await q.checkpoint(claims[op.w]!, WORKERS[op.w]!, { messages: [] }, { tainted: op.flag }); break;
              case "submit": {
                const c = claims[op.w];
                if (c) acked.push({ task: c.taskId, version: await q.submitOutput(c, WORKERS[op.w]!, { status: "completed", result: op.flag ? "x" : "" }, "trusted") });
                break;
              }
              case "fail": if (claims[op.w]) await q.failAttempt(claims[op.w]!, WORKERS[op.w]!, { reason: "random" }, op.flag); break;
              case "block": if (claims[op.w]) await q.block(claims[op.w]!, WORKERS[op.w]!, "provider_unavailable", "random"); break;
              case "review": {
                const t = await pickTask("REVIEW", op.pick);
                if (t) await q.review(t, op.decision, "acceptance_checks", ["random"]);
                break;
              }
              case "reap": await q.reapExpired(); break;
              case "wait": await sleep(350); break;
              case "takeover": {
                await sleep(350);
                await q.reapExpired();
                const c = await q.claim(WORKERS[op.w]!, 0.3, { project: proj });
                if (c) claims[op.w] = c;
                break;
              }
              case "cancel": {
                const t = await pickTask("PENDING,READY,CLAIMED,IN_PROGRESS,REVIEW,BLOCKED", op.pick);
                if (t) await q.cancelTask(t, "random");
                break;
              }
              case "resolve": {
                const t = await pickTask("BLOCKED", op.pick);
                if (t) await q.resolveBlocked(t, op.decision, "random");
                break;
              }
            }
            stats.accepted++;
          } catch (err) {
            if (err instanceof StaleWriteError) stats.staleRejected++;
            else if (err instanceof QueueRefusal) stats.otherRefused++;
            else throw err;
          }
          await checkInvariants(o, writeFences, terminalSnap, acked);
        }
      }),
      { numRuns: Number(process.env.FC_RUNS ?? 25), seed: Number(process.env.FC_SEED ?? 20261218), endOnFailure: true },
    );
    console.log(`invariants: ${stats.runs} runs, ${stats.ops} operations: ${stats.accepted} accepted, ${stats.staleRejected} rejected as stale, ${stats.otherRefused} refused by other guards`);
    expect(stats.staleRejected).toBeGreaterThan(50); // non-vacuous: stale writers really were exercised
    expect(stats.accepted).toBeGreaterThan(200);
  }, 600_000);
});
