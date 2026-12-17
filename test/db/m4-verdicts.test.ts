import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { validatePlan, type PlannerOutput } from "../../src/orchestrator/plan.ts";
import type { Claim, Queue } from "../../src/queue/queue.ts";
import { asRole, asRoleCommit, freshDb, pgCode, type TestDb } from "./helpers.ts";
import { lastProject, newObjective, queueFor } from "./queue-helpers.ts";

let db: TestDb;
let q: Queue;
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
});
afterAll(async () => db?.drop());

const LIMITS = { maxTasks: 20, defaultAgent: "worker", taskAgents: new Set(["worker"]) };
const THREE = [
  { text: "has a total", check: { type: "contains", value: "Total:" } },
  { text: "no TODO", check: { type: "not_contains", value: "TODO" } },
  { text: "short", check: { type: "max_length", value: 60 } },
];

async function persist(raw: PlannerOutput) {
  const v = validatePlan(raw, LIMITS);
  if (!v.ok) throw new Error(v.problems.join("; "));
  return v.plan;
}
async function single(objective: string, extra: Partial<PlannerOutput["tasks"][number]> = {}) {
  return q.persistPlan(objective, await persist({ mode: "single_agent", delegationReason: "none", tasks: [{ key: "only", description: "d", dependsOn: [], acceptanceCriteria: THREE, ...extra }] }));
}
async function claimStart(worker = "w"): Promise<Claim> {
  const c = await q.claim(worker, 30, { project: lastProject });
  if (!c) throw new Error("nothing to claim");
  await q.start(c, worker);
  return c;
}
const rv = (taskId: string, outputVersion: number, decision: "pass" | "fail" | "escalate", failedCriteria: string[] = [], reasons: string[] = []) =>
  q.reviewVersion({ taskId, outputVersion, gate: "acceptance_checks", decision, method: "acceptance_checks", reasons, failedCriteria });
const verdicts = async (task: string) =>
  (await db.pool.query(`SELECT output_version, gate, enforced, decision, failed_criteria FROM wf.verdicts WHERE task_id = $1 ORDER BY id`, [task])).rows;

describe("verdicts bound to versions", () => {
  it("refuses a verdict for anything but the current output version", async () => {
    const o = await newObjective(q);
    const ids = await single(o);
    const t = ids.get("only")!;
    const c1 = await claimStart();
    await q.submitOutput(c1, "w", { status: "completed", result: "no total" }, "trusted");
    expect(await rv(t, 1, "fail", ["c1"])).toBe("READY");
    const c2 = await claimStart();
    await q.submitOutput(c2, "w", { status: "completed", result: "Total: 1" }, "trusted");
    // A verifier that judged version 1 cannot pass version 2.
    await expect(rv(t, 1, "pass")).rejects.toMatchObject({ sqlState: "WF094" });
    await expect(q.recordObservation({ taskId: t, outputVersion: 1, gate: "verifier_agent", decision: "pass", reasons: [], failedCriteria: [] })).rejects.toMatchObject({ sqlState: "WF094" });
    expect(await rv(t, 2, "pass")).toBe("COMPLETED");
  });

  it("voids a deliverable whose bound artifact changed after submission and sends it back; validity follows later changes", async () => {
    const o = await newObjective(q);
    const ids = await q.persistPlan(
      o,
      await persist({
        mode: "sequential",
        delegationReason: "independent_parallel_work",
        estimatedTokenMultiple: 2,
        tasks: [
          { key: "author", description: "write", dependsOn: [], acceptanceCriteria: [{ text: "x", check: { type: "non_empty" } }], artifacts: [{ name: "spec", access: "write" }] },
          { key: "editor", description: "edit", dependsOn: ["author"], acceptanceCriteria: [{ text: "x", check: { type: "non_empty" } }], artifacts: [{ name: "spec", access: "write" }] },
        ],
      }),
    );
    const author = ids.get("author")!;
    const a1 = await claimStart("wa");
    await q.artifactCreate(a1, "wa", "spec", "draft 1");
    await q.submitOutput(a1, "wa", { status: "completed", result: "spec written" }, "trusted");
    const out = await db.pool.query(`SELECT artifact_versions FROM wf.task_outputs WHERE task_id = $1`, [author]);
    expect(Object.values(out.rows[0].artifact_versions)).toEqual([1]);

    // Another writer moves the artifact while the deliverable waits for review.
    // A worker can only write while it holds a lease, so the concurrent write
    // is made here as the schema owner, exactly as artifact_write records it.
    const art = await db.pool.query(`SELECT id FROM wf.artifacts WHERE objective_id = $1 AND name = 'spec'`, [o]);
    await db.pool.query(
      `INSERT INTO wf.artifact_versions (artifact_id, version, content, checksum, trust, source_task, fence_token, worker, created_by)
       VALUES ($1, 2, '"draft 2"', md5('"draft 2"'), 'trusted', $2, 1, 'other', 'test')`,
      [art.rows[0].id, author],
    );
    await db.pool.query(`UPDATE wf.artifacts SET head_version = 2 WHERE id = $1`, [art.rows[0].id]);

    expect(await rv(author, 1, "pass")).toBe("READY");
    const vs = await verdicts(author);
    expect(vs.at(-1)).toMatchObject({ output_version: 1, decision: "void", enforced: true });
    const corr = await q.messages(o, { type: "correction_request" });
    expect(corr.at(-1)?.payload.reasons).toEqual([expect.stringContaining("spec v1 -> v2")]);

    // Resubmit against the current artifact and pass; then a later change makes that verdict non-current.
    const a2 = await claimStart("wa");
    await q.artifactWrite(a2, "wa", "spec", 2, "draft 3");
    await q.submitOutput(a2, "wa", { status: "completed", result: "spec revised" }, "trusted");
    expect(await rv(author, 2, "pass")).toBe("COMPLETED");
    const validity = async () => (await db.pool.query(`SELECT decision, current FROM wf.verdict_validity WHERE task_id = $1 ORDER BY verdict_id`, [author])).rows;
    expect((await validity()).at(-1)).toEqual({ decision: "pass", current: true });
    await db.pool.query(
      `INSERT INTO wf.artifact_versions (artifact_id, version, content, checksum, trust, source_task, fence_token, worker, created_by)
       VALUES ($1, 4, '"late edit"', md5('"late edit"'), 'trusted', $2, 1, 'other', 'test')`,
      [art.rows[0].id, author],
    );
    await db.pool.query(`UPDATE wf.artifacts SET head_version = 4 WHERE id = $1`, [art.rows[0].id]);
    expect((await validity()).at(-1)).toEqual({ decision: "pass", current: false });
    // The dependent still receives exactly the verified version.
    const ed = await claimStart("we");
    const ctx = await q.context(ed, "we");
    expect(ctx.inputs[0]!.artifacts).toEqual([{ name: "spec", version: 3 }]);
  });
});

describe("correction loops, oscillation and repeated failure", () => {
  it("oscillation: resubmitting an earlier failed deliverable escalates at once with the best attempt proposed", async () => {
    const o = await newObjective(q);
    const t = (await single(o)).get("only")!;
    const subs = [
      { result: "A TODO", failed: ["c1", "c2"] },
      { result: "Total: 1 TODO", failed: ["c2"] },
      { result: "A TODO", failed: ["c1", "c2"] }, // back to the first deliverable
    ];
    const statuses: string[] = [];
    for (const [i, s] of subs.entries()) {
      const c = await claimStart();
      await q.submitOutput(c, "w", { status: "completed", result: s.result }, "trusted");
      statuses.push(await rv(t, i + 1, "fail", s.failed));
    }
    expect(statuses).toEqual(["READY", "READY", "BLOCKED"]);
    const esc = await q.messages(o, { type: "escalation" });
    expect(esc).toHaveLength(1);
    expect(esc[0]).toMatchObject({ to: "human", from: "orchestrator", payload: { kind: "oscillation", bestVersion: 2 } });
    const task = await db.pool.query(`SELECT correction_round, blocked_reason, blocked_detail FROM wf.tasks WHERE id = $1`, [t]);
    expect(task.rows[0]).toMatchObject({ correction_round: 2, blocked_reason: "escalated" });
    expect(task.rows[0].blocked_detail).toMatch(/^oscillation: /);
  });

  it("repeated failure: the same criteria failing two rounds running escalates before the round limit", async () => {
    const o = await newObjective(q);
    const t = (await single(o)).get("only")!;
    const c1 = await claimStart();
    await q.submitOutput(c1, "w", { status: "completed", result: "no total here" }, "trusted");
    expect(await rv(t, 1, "fail", ["c1"])).toBe("READY");
    const c2 = await claimStart();
    await q.submitOutput(c2, "w", { status: "completed", result: "still no total" }, "trusted");
    expect(await rv(t, 2, "fail", ["c1"])).toBe("BLOCKED");
    expect((await q.messages(o, { type: "escalation" }))[0]?.payload).toMatchObject({ kind: "repeated_failure" });
  });

  it("progress (different failed criteria each round) keeps correcting until the limit, then escalates with the best attempt", async () => {
    const o = await newObjective(q);
    const t = (await single(o)).get("only")!;
    const rounds = [["c1", "c2", "c3"], ["c2", "c3"], ["c3"], ["c1"]];
    const statuses: string[] = [];
    for (const [i, f] of rounds.entries()) {
      const c = await claimStart();
      await q.submitOutput(c, "w", { status: "completed", result: `attempt ${i}` }, "trusted");
      statuses.push(await rv(t, i + 1, "fail", f));
    }
    // Default limit: 3 correction rounds after the first attempt.
    expect(statuses).toEqual(["READY", "READY", "READY", "BLOCKED"]);
    const esc = (await q.messages(o, { type: "escalation" }))[0]!;
    // Versions 3 and 4 each failed one criterion; the later one is proposed.
    expect(esc.payload).toMatchObject({ kind: "correction_limit", bestVersion: 4 });
    expect((await q.messages(o, { type: "correction_request" })).map((m) => m.payload.round)).toEqual([1, 2, 3]);
  });

  it("a person can accept the proposed best attempt with caveats (with approval); dependents receive that version", async () => {
    const o = await newObjective(q);
    const ids = await q.persistPlan(
      o,
      await persist({
        mode: "sequential",
        delegationReason: "independent_parallel_work",
        estimatedTokenMultiple: 2,
        tasks: [
          { key: "make", description: "make", dependsOn: [], acceptanceCriteria: THREE },
          { key: "use", description: "use", dependsOn: ["make"], acceptanceCriteria: [{ text: "x", check: { type: "non_empty" } }] },
        ],
      }),
    );
    const t = ids.get("make")!;
    const subs: Array<[string, string[]]> = [["Total: 1 nearly", ["c2"]], ["worse TODO", ["c1", "c2"]], ["worse TODO", ["c1", "c2"]]];
    for (const [i, [result, failed]] of subs.entries()) {
      const c = await claimStart();
      await q.submitOutput(c, "w", { status: "completed", result }, "trusted");
      await rv(t, i + 1, "fail", failed);
    }
    const esc = (await q.messages(o, { type: "escalation" }))[0]!;
    expect(esc.payload).toMatchObject({ kind: "oscillation", bestVersion: 1 });
    await expect(q.resolveBlocked(t, "accept_with_caveats", "best attempt", 1)).rejects.toMatchObject({ sqlState: "WF040" });
    await expect(q.resolveBlocked(t, "retry", "x", 1)).rejects.toMatchObject({ sqlState: "WF075" });
    await asRoleCommit(db.pool, "wf_orchestrator", (c) => c.query(`INSERT INTO wf.approvals (objective_id, task_id, kind, summary) VALUES ($1, $2, 'accept_with_caveats', 'accept v1')`, [o, t]));
    await asRoleCommit(db.pool, "wf_human", (c) => c.query(`UPDATE wf.approvals SET status = 'APPROVED', rationale = 'good enough' WHERE task_id = $1`, [t]));
    await expect(q.resolveBlocked(t, "accept_with_caveats", "missing", 9)).rejects.toMatchObject({ sqlState: "WF078" });
    expect(await q.resolveBlocked(t, "accept_with_caveats", "v1 meets the important criteria", 1)).toBe("COMPLETED");
    const k = await db.pool.query(`SELECT completion_kind FROM wf.tasks WHERE id = $1`, [t]);
    expect(k.rows[0].completion_kind).toBe("accepted_with_caveats");
    expect((await verdicts(t)).at(-1)).toMatchObject({ output_version: 1, gate: "human", decision: "accepted_with_caveats" });
    const u = await claimStart();
    expect(u.taskId).toBe(ids.get("use"));
    const ctx = await q.context(u, "w");
    expect(ctx.inputs[0]).toMatchObject({ version: 1, content: { result: "Total: 1 nearly" } });
  });
});

describe("gates", () => {
  it("the verifier gate starts in observe mode: observations are recorded but cannot complete a task, and never reach the producer", async () => {
    const o = await newObjective(q);
    const t = (await single(o, { verification: "verifier_agent" })).get("only")!;
    expect(await q.gateMode("verifier_agent")).toBe("observe");
    const c = await claimStart();
    await q.submitOutput(c, "w", { status: "completed", result: "x" }, "trusted");
    const pass = { taskId: t, outputVersion: 1, gate: "verifier_agent", method: "verifier_agent" as const, reasons: [], failedCriteria: [] };
    await expect(q.reviewVersion({ ...pass, decision: "pass" })).rejects.toMatchObject({ sqlState: "WF095" });
    await q.recordObservation({ taskId: t, outputVersion: 1, gate: "verifier_agent", decision: "fail", reasons: ["observed: c1 unmet"], failedCriteria: ["c1"] });
    expect((await q.taskStatuses(o))[0]!.status).toBe("REVIEW");
    expect(await q.reviewVersion({ ...pass, decision: "escalate", reasons: ["observe mode: a person decides"] })).toBe("BLOCKED");
    expect((await q.messages(o, { type: "escalation" }))[0]?.payload.kind).toBe("gate_in_observe_mode");
    // Retry: the next attempt's context carries only the enforced verdict.
    await q.resolveBlocked(t, "retry", "try again");
    const c2 = await claimStart();
    const ctx = await q.context(c2, "w");
    expect(ctx.lastVerdict).toMatchObject({ decision: "escalate" });
    expect(JSON.stringify(ctx)).not.toContain("observed: c1 unmet");
  });

  it("new gates are registered in observe mode; only a person promotes one, with a note, and it is audited", async () => {
    await q.registerGate("rubric_v2", "verifier_agent");
    expect(await q.gateMode("rubric_v2")).toBe("observe");
    expect(await asRole(db.pool, "wf_orchestrator", (c) => pgCode(c.query(`INSERT INTO wf.gates (id, method, mode, created_by) VALUES ('sneaky', 'human', 'enforce', 'me')`)))).toBe("42501");
    expect(await pgCode(db.pool.query(`INSERT INTO wf.gates (id, method, mode, created_by) VALUES ('sneaky', 'human', 'enforce', 'me')`))).toBe("WF095");
    expect(await asRole(db.pool, "wf_orchestrator", (c) => pgCode(c.query(`SELECT wf.set_gate_mode('rubric_v2', 'enforce', 'x')`)))).toBe("42501");
    await expect(q.setGateMode("rubric_v2", "enforce", " ")).rejects.toMatchObject({ sqlState: "WF095" });
    await q.setGateMode("rubric_v2", "enforce", "recall 10/10 on the seeded corpus (example note)");
    expect(await q.gateMode("rubric_v2")).toBe("enforce");
    const audit = await db.pool.query(`SELECT detail FROM wf.audit_log WHERE action = 'gate_mode_changed' AND subject = 'rubric_v2'`);
    expect(audit.rows[0].detail).toMatchObject({ mode: "enforce" });
    expect(await pgCode(db.pool.query(`UPDATE wf.gates SET method = 'human' WHERE id = 'rubric_v2'`))).toBe("WF095");
    expect(await pgCode(db.pool.query(`DELETE FROM wf.gates WHERE id = 'rubric_v2'`))).toBe("WF010");
  });

  it("a gate must match the task's verification method", async () => {
    const o = await newObjective(q);
    const t = (await single(o)).get("only")!;
    const c = await claimStart();
    await q.submitOutput(c, "w", { status: "completed", result: "Total: 1" }, "trusted");
    await expect(q.reviewVersion({ taskId: t, outputVersion: 1, gate: "human", decision: "pass", method: "acceptance_checks", reasons: [], failedCriteria: [] })).rejects.toMatchObject({ sqlState: "WF077" });
    await expect(q.reviewVersion({ taskId: t, outputVersion: 1, gate: "nope", decision: "pass", method: "acceptance_checks", reasons: [], failedCriteria: [] })).rejects.toMatchObject({ sqlState: "WF095" });
  });
});

describe("configurable repeated-failure threshold", () => {
  it("with repeat_failure_limit 3, the same criteria must fail three rounds running before escalating", async () => {
    const id = await q.createObjective({ projectId: `rfl-${process.pid}`, statement: "s", hardConstraints: [], maxCostUsd: 1, maxConcurrentAgents: 10, repeatFailureLimit: 3 });
    const ids = await q.persistPlan(id, await persist({ mode: "single_agent", delegationReason: "none", tasks: [{ key: "only", description: "d", dependsOn: [], acceptanceCriteria: THREE }] }));
    const t = ids.get("only")!;
    const statuses: string[] = [];
    for (let i = 0; i < 3; i++) {
      const c = await q.claim("w", 30, { project: `rfl-${process.pid}` });
      await q.start(c!, "w");
      await q.submitOutput(c!, "w", { status: "completed", result: `no figure, attempt ${i}` }, "trusted");
      statuses.push(await rv(t, i + 1, "fail", ["c1"]));
    }
    expect(statuses).toEqual(["READY", "READY", "BLOCKED"]);
    expect((await q.messages(id, { type: "escalation" }))[0]?.payload).toMatchObject({ kind: "repeated_failure" });
    expect((await q.messages(id, { type: "escalation" }))[0]?.payload.reasons).toEqual(expect.arrayContaining([expect.stringContaining("in 3 rounds running")]));
  });

  it("a different failure in between resets the streak; the limit is validated and immutable", async () => {
    const id = await q.createObjective({ projectId: `rfl2-${process.pid}`, statement: "s", hardConstraints: [], maxCostUsd: 1, maxConcurrentAgents: 10, repeatFailureLimit: 3 });
    const ids = await q.persistPlan(id, await persist({ mode: "single_agent", delegationReason: "none", tasks: [{ key: "only", description: "d", dependsOn: [], acceptanceCriteria: THREE }] }));
    const t = ids.get("only")!;
    const rounds = [["c1"], ["c2"], ["c1"], ["c1"]];
    const statuses: string[] = [];
    for (const [i, f] of rounds.entries()) {
      const c = await q.claim("w", 30, { project: `rfl2-${process.pid}` });
      await q.start(c!, "w");
      await q.submitOutput(c!, "w", { status: "completed", result: `attempt ${i}` }, "trusted");
      statuses.push(await rv(t, i + 1, "fail", f));
    }
    // c1 failed in rounds 3 and 4 only: two in a row, below the limit of 3; round 4 hits the round limit instead.
    expect(statuses).toEqual(["READY", "READY", "READY", "BLOCKED"]);
    expect((await q.messages(id, { type: "escalation" }))[0]?.payload).toMatchObject({ kind: "correction_limit" });
    await expect(q.createObjective({ projectId: "x", statement: "s", hardConstraints: [], maxCostUsd: 1, repeatFailureLimit: 1 })).rejects.toMatchObject({ code: "23514" });
    expect(await pgCode(db.pool.query(`UPDATE wf.objectives SET repeat_failure_limit = 5 WHERE id = $1`, [id]))).toBe("WF002");
  });
});
