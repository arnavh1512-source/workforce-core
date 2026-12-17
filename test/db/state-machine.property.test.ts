import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createObjective, createTask, entryPatch, freshDb, STATUSES, TERMINAL, type Status, type TestDb } from "./helpers.ts";

/**
 * Property tests against real PostgreSQL. Random task graphs receive random
 * operation sequences (biased toward legal moves, but many are illegal).
 * Whatever the database accepts or rejects, these invariants must hold:
 *   I1 a task is never past PENDING while a dependency is not COMPLETED
 *   I2 terminal tasks never change
 *   I3 event history is a gap-free chain of legal transitions ending at the current status
 *   I4 fence tokens never decrease and strictly increase on every claim
 *   I5 retry counters never decrease
 *   I6 every acknowledged (committed) update is still there afterwards
 */
let db: TestDb;
let rules: Map<Status, Status[]>;
let accepted = 0;
let rejected = 0;

beforeAll(async () => {
  db = await freshDb();
  rules = new Map();
  for (const r of (await db.pool.query(`SELECT from_status, to_status FROM wf.task_transition_rules`)).rows) {
    rules.set(r.from_status, [...(rules.get(r.from_status) ?? []), r.to_status]);
  }
});
afterAll(async () => db?.drop());

const ACTIVE_AFTER_DEPS: Status[] = ["READY", "CLAIMED", "IN_PROGRESS", "REVIEW", "COMPLETED"];

type Op = { task: number; legal: boolean; pick: number; counters: boolean; kind: number; dropLease: boolean };
const opArb = fc.record({
  task: fc.nat(),
  legal: fc.integer({ min: 0, max: 4 }).map((n) => n > 0), // ~80% legal-biased
  pick: fc.nat(),
  counters: fc.boolean(),
  kind: fc.nat(2),
  dropLease: fc.boolean(),
});
const scenarioArb = fc.record({
  size: fc.integer({ min: 2, max: 6 }),
  edges: fc.array(fc.tuple(fc.nat(), fc.nat()), { maxLength: 8 }),
  methods: fc.array(fc.boolean(), { minLength: 6, maxLength: 6 }),
  ops: fc.array(opArb, { minLength: 5, maxLength: 30 }),
});

async function snapshot(ids: string[]) {
  const r = await db.pool.query(`SELECT id, status, to_jsonb(t) AS row FROM wf.tasks t WHERE id = ANY($1)`, [ids]);
  return new Map(r.rows.map((x) => [x.id as string, { status: x.status as Status, row: x.row as Record<string, unknown> }]));
}

async function checkInvariants(ids: string[], terminalSnap: Map<string, unknown>, lastAck: Map<string, Status>) {
  const q = db.pool;
  // I1
  const early = await q.query(
    `SELECT t.id FROM wf.tasks t JOIN wf.task_dependencies d ON d.task_id = t.id JOIN wf.tasks u ON u.id = d.depends_on
      WHERE t.id = ANY($1) AND t.status = ANY($2) AND u.status <> 'COMPLETED'`,
    [ids, ACTIVE_AFTER_DEPS],
  );
  expect(early.rows, "I1: task active before its dependencies completed").toEqual([]);
  const snap = await snapshot(ids);
  // I2
  for (const [id, row] of terminalSnap) expect(snap.get(id)!.row, "I2: terminal task changed").toEqual(row);
  // I6
  for (const [id, st] of lastAck) expect(snap.get(id)!.status, "I6: acknowledged update lost").toBe(st);
  // I3, I4, I5
  const ev = await q.query(
    `SELECT task_id, from_status, to_status, detail FROM wf.task_events WHERE task_id = ANY($1) ORDER BY id`,
    [ids],
  );
  const byTask = new Map<string, typeof ev.rows>();
  for (const e of ev.rows) byTask.set(e.task_id, [...(byTask.get(e.task_id) ?? []), e]);
  for (const id of ids) {
    const chain = byTask.get(id)!;
    expect(chain[0]!.to_status).toBe("PENDING");
    let prevFence = -1;
    let prev = { task_attempt: 0, correction_round: 0, unstarted_expiries: 0 };
    for (let i = 1; i < chain.length; i++) {
      const e = chain[i]!;
      expect(e.from_status, "I3: gap in event chain").toBe(chain[i - 1]!.to_status);
      expect(rules.get(e.from_status)?.includes(e.to_status), `I3: illegal ${e.from_status}->${e.to_status} recorded`).toBe(true);
      const fence = e.detail.fence_token === null ? -1 : Number(e.detail.fence_token);
      expect(fence, "I4: fence token decreased").toBeGreaterThanOrEqual(prevFence);
      if (e.to_status === "CLAIMED") expect(fence, "I4: claim without a new fence token").toBeGreaterThan(prevFence);
      prevFence = fence;
      for (const k of ["task_attempt", "correction_round", "unstarted_expiries"] as const) {
        expect(e.detail[k], `I5: ${k} decreased`).toBeGreaterThanOrEqual(prev[k]);
      }
      prev = { task_attempt: e.detail.task_attempt, correction_round: e.detail.correction_round, unstarted_expiries: e.detail.unstarted_expiries };
    }
    expect(chain.at(-1)!.to_status, "I3: chain does not end at current status").toBe(snap.get(id)!.status);
  }
}

describe("state machine invariants (property-based, real PostgreSQL)", () => {
  it("hold for random graphs and random operation sequences", async () => {
    await fc.assert(
      fc.asyncProperty(scenarioArb, async ({ size, edges, methods, ops }) => {
        const obj = await createObjective(db.pool);
        const ids: string[] = [];
        for (let i = 0; i < size; i++) ids.push(await createTask(db.pool, obj, { method: methods[i] ? "schema" : "none", maxTaskAttempts: 2, maxCorrections: 1 }));
        for (const [a, b] of edges) {
          const x = a % size;
          const y = b % size;
          if (x === y) continue;
          // Edges only from later to earlier tasks keep the random graph acyclic,
          // and the database would reject a cycle anyway.
          const [child, parent] = x > y ? [x, y] : [y, x];
          await db.pool.query(`INSERT INTO wf.task_dependencies VALUES ($1, $2) ON CONFLICT DO NOTHING`, [ids[child], ids[parent]]);
        }
        const terminalSnap = new Map<string, unknown>();
        const lastAck = new Map<string, Status>(ids.map((id) => [id, "PENDING" as Status]));

        for (const op of ops) {
          const id = ids[op.task % size]!;
          const cur = (await snapshot([id])).get(id)!;
          const legalNext = rules.get(cur.status) ?? [];
          const to: Status = op.legal && legalNext.length ? legalNext[op.pick % legalNext.length]! : STATUSES[op.pick % STATUSES.length]!;
          const extras: string[] = [];
          if (op.counters) {
            if (cur.status === "IN_PROGRESS" && to === "READY") extras.push("task_attempt = task_attempt + 1");
            if (cur.status === "REVIEW" && to === "READY") extras.push("correction_round = correction_round + 1");
            if (cur.status === "CLAIMED" && to === "READY") extras.push("unstarted_expiries = unstarted_expiries + 1");
            if (to === "FAILED" && cur.status === "IN_PROGRESS") extras.push("task_attempt = task_attempt + 1");
          }
          let patch = entryPatch(to);
          if (to === "COMPLETED") patch = patch.replace("'verified'", `'${["verified", "policy_pass", "accepted_with_caveats"][op.kind]}'`);
          if (to === "IN_PROGRESS" && op.dropLease) patch += ", lease_owner = 'someone-else'";
          try {
            await db.pool.query(`UPDATE wf.tasks SET ${[patch, ...extras].join(", ")} WHERE id = $1`, [id]);
            accepted++;
            lastAck.set(id, to);
            if (TERMINAL.includes(to)) terminalSnap.set(id, (await snapshot([id])).get(id)!.row);
          } catch {
            rejected++;
          }
          await checkInvariants(ids, terminalSnap, lastAck);
        }
      }),
      { numRuns: 40, seed: Number(process.env.FC_SEED ?? 20261217) },
    );
    // Non-vacuity: the run exercised both accepted and rejected writes.
    expect(accepted).toBeGreaterThan(100);
    expect(rejected).toBeGreaterThan(50);
    console.log(`state-machine property: ${accepted} accepted, ${rejected} rejected updates`);
  }, 120_000);
});
