import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { validatePlan, type PlannerOutput } from "../../src/orchestrator/plan.ts";
import { ArtifactConflictError, QueueRefusal, StaleWriteError, type Claim, type Queue } from "../../src/queue/queue.ts";
import { asRole, freshDb, pgCode, type TestDb } from "./helpers.ts";
import { lastProject, newObjective, queueFor } from "./queue-helpers.ts";

let db: TestDb;
let q: Queue;
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
});
afterAll(async () => db?.drop());

const LIMITS = { maxTasks: 20, defaultAgent: "worker", taskAgents: new Set(["worker"]) };
const CHECK = [{ text: "not empty", check: { type: "non_empty" } }];

/** writer -> reader chain, both granted the "notes" artifact. */
async function chain(objective: string, extra: Partial<PlannerOutput> = {}) {
  const raw: PlannerOutput = {
    mode: "sequential",
    delegationReason: "independent_parallel_work",
    estimatedTokenMultiple: 2,
    tasks: [
      { key: "writer", description: "write notes", dependsOn: [], acceptanceCriteria: CHECK, artifacts: [{ name: "notes", access: "write" }] },
      { key: "reader", description: "use notes", dependsOn: ["writer"], acceptanceCriteria: CHECK },
    ],
    ...extra,
  };
  const v = validatePlan(raw, LIMITS);
  if (!v.ok) throw new Error(v.problems.join("; "));
  return q.persistPlan(objective, v.plan);
}

async function claimStart(worker: string): Promise<Claim> {
  const c = await q.claim(worker, 30, { project: lastProject });
  if (!c) throw new Error("nothing to claim");
  await q.start(c, worker);
  return c;
}

describe("plan validation for shared artifacts", () => {
  it("rejects two tasks that could write the same artifact at the same time, and bad names", () => {
    const v = validatePlan(
      {
        mode: "fan_out_synthesis",
        delegationReason: "independent_parallel_work",
        estimatedTokenMultiple: 3,
        tasks: [
          { key: "a", description: "a", dependsOn: [], acceptanceCriteria: CHECK, artifacts: [{ name: "doc", access: "write" }] },
          { key: "b", description: "b", dependsOn: [], acceptanceCriteria: CHECK, artifacts: [{ name: "doc", access: "write" }, { name: "Bad Name", access: "read" }] },
          { key: "s", description: "s", dependsOn: ["a", "b"], acceptanceCriteria: CHECK },
        ],
      },
      LIMITS,
    );
    expect(v.ok).toBe(false);
    const problems = (v as { problems: string[] }).problems.join("\n");
    expect(problems).toContain('"Bad Name"');
  });

  it("rejects concurrent writers once names are valid", () => {
    const v = validatePlan(
      {
        mode: "fan_out_synthesis",
        delegationReason: "independent_parallel_work",
        estimatedTokenMultiple: 3,
        tasks: [
          { key: "a", description: "a", dependsOn: [], acceptanceCriteria: CHECK, artifacts: [{ name: "doc", access: "write" }] },
          { key: "b", description: "b", dependsOn: [], acceptanceCriteria: CHECK, artifacts: [{ name: "doc", access: "write" }] },
          { key: "s", description: "s", dependsOn: ["a", "b"], acceptanceCriteria: CHECK },
        ],
      },
      LIMITS,
    );
    expect(v.ok).toBe(false);
    expect((v as { problems: string[] }).problems.join("\n")).toContain('shared resource "artifact:doc"');
  });
});

describe("shared artifacts", () => {
  it("records owner, version, source task, fence and time; creation needs a write grant and never overwrites", async () => {
    const o = await newObjective(q);
    const ids = await chain(o);
    const w = await claimStart("w1");
    expect(w.taskId).toBe(ids.get("writer"));
    await expect(q.artifactCreate(w, "w1", "other", { x: 1 })).rejects.toMatchObject({ sqlState: "WF092" });
    const created = await q.artifactCreate(w, "w1", "notes", { text: "first" });
    expect(created.version).toBe(1);
    await expect(q.artifactCreate(w, "w1", "notes", { text: "again" })).rejects.toMatchObject({ sqlState: "WF090" });
    const a = await q.artifactRead(w, "w1", "notes");
    expect(a).toMatchObject({ name: "notes", version: 1, headVersion: 1, content: { text: "first" }, sourceTask: w.taskId, owner: w.taskId, trust: "trusted" });
    const row = await db.pool.query(`SELECT fence_token, worker, created_by, created_at FROM wf.artifact_versions WHERE artifact_id = $1`, [a.artifactId]);
    expect(String(row.rows[0].fence_token)).toBe(w.fenceToken);
    expect(row.rows[0].worker).toBe("w1");
    expect(row.rows[0].created_by).toMatch(/\/artifact_create\/w1$/);
    expect(row.rows[0].created_at).toBeInstanceOf(Date);
  });

  it("a write naming an old version is a conflict with the current version, never a silent overwrite", async () => {
    const o = await newObjective(q);
    await chain(o);
    const w = await claimStart("w1");
    await q.artifactCreate(w, "w1", "notes", "v1");
    expect(await q.artifactWrite(w, "w1", "notes", 1, "v2")).toBe(2);
    const err = await q.artifactWrite(w, "w1", "notes", 1, "lost update?").catch((e) => e);
    expect(err).toBeInstanceOf(ArtifactConflictError);
    expect(err.currentVersion).toBe(2);
    expect((await q.artifactRead(w, "w1", "notes")).content).toBe("v2");
    expect((await q.artifactRead(w, "w1", "notes", 1)).content).toBe("v1");
  });

  it("concurrent writers on separate connections: exactly one wins per version, the rest get conflicts", async () => {
    const o = await newObjective(q);
    await chain(o);
    const w = await claimStart("w1");
    await q.artifactCreate(w, "w1", "notes", 0);
    // Eight writers all read version 1 and write at once.
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => q.artifactWrite(w, "w1", "notes", 1, i + 1)));
    const ok = results.filter((r) => r.status === "fulfilled");
    const conflicts = results.filter((r) => r.status === "rejected" && r.reason instanceof ArtifactConflictError);
    expect(ok).toHaveLength(1);
    expect(conflicts).toHaveLength(7);
    // Read-modify-write with retry on conflict loses no update.
    const inc = async () => {
      for (;;) {
        const cur = await q.artifactRead(w, "w1", "notes");
        try {
          return await q.artifactWrite(w, "w1", "notes", cur.version, (cur.content as number) + 100);
        } catch (e) {
          if (!(e instanceof ArtifactConflictError)) throw e;
        }
      }
    };
    const before = (await q.artifactRead(w, "w1", "notes")).content as number;
    await Promise.all(Array.from({ length: 6 }, inc));
    expect((await q.artifactRead(w, "w1", "notes")).content).toBe(before + 600);
    const versions = await db.pool.query(`SELECT count(*)::int AS n FROM wf.artifact_versions v JOIN wf.artifacts a ON a.id = v.artifact_id WHERE a.objective_id = $1`, [o]);
    expect(versions.rows[0].n).toBe(1 + 1 + 6);
  });

  it("is fenced: a worker that lost its lease cannot write", async () => {
    const o = await newObjective(q);
    await chain(o);
    const w = await claimStart("w1");
    await q.artifactCreate(w, "w1", "notes", "x");
    const stale = { ...w, fenceToken: String(BigInt(w.fenceToken) - 1n) };
    await expect(q.artifactWrite(stale, "w1", "notes", 1, "y")).rejects.toBeInstanceOf(StaleWriteError);
    await expect(q.artifactWrite(w, "intruder", "notes", 1, "y")).rejects.toBeInstanceOf(StaleWriteError);
  });

  it("readers need a grant, except for the exact version bound into a dependency's delivered output", async () => {
    const o = await newObjective(q);
    const ids = await chain(o);
    const w = await claimStart("w1");
    await q.artifactCreate(w, "w1", "notes", "draft");
    expect(await q.artifactWrite(w, "w1", "notes", 1, "final")).toBe(2);
    await q.submitOutput(w, "w1", { status: "completed", result: "see notes" }, "trusted");
    expect(await q.review(w.taskId, "pass", "acceptance_checks", [])).toBe("COMPLETED");
    const r = await claimStart("w2");
    expect(r.taskId).toBe(ids.get("reader"));
    const ctx = await q.context(r, "w2");
    expect(ctx.inputs[0]).toMatchObject({ version: 1, artifacts: [{ name: "notes", version: 2 }] });
    expect((await q.artifactRead(r, "w2", "notes", 2)).content).toBe("final");
    await expect(q.artifactRead(r, "w2", "notes", 1)).rejects.toMatchObject({ sqlState: "WF092" });
    await expect(q.artifactRead(r, "w2", "notes")).rejects.toMatchObject({ sqlState: "WF092" });
    await expect(q.artifactWrite(r, "w2", "notes", 2, "hijack")).rejects.toMatchObject({ sqlState: "WF092" });
  });

  it("versions are immutable and roles cannot write artifact tables directly", async () => {
    const o = await newObjective(q);
    await chain(o);
    const w = await claimStart("w1");
    const { artifactId } = await q.artifactCreate(w, "w1", "notes", "x");
    expect(await pgCode(db.pool.query(`UPDATE wf.artifact_versions SET content = '"y"' WHERE artifact_id = $1`, [artifactId]))).toBe("WF010");
    expect(await pgCode(db.pool.query(`UPDATE wf.artifacts SET head_version = 5 WHERE id = $1`, [artifactId]))).toBe("WF091");
    for (const role of ["wf_worker", "wf_orchestrator", "wf_verifier", "wf_human"]) {
      expect(await asRole(db.pool, role, (c) => pgCode(c.query(`INSERT INTO wf.artifact_versions (artifact_id, version, content, checksum, trust, source_task, fence_token, worker, created_by) VALUES ($1, 9, '1', 'x', 'trusted', $2, 1, 'w', 'w')`, [artifactId, w.taskId])))).toBe("42501");
      expect(await asRole(db.pool, role, (c) => pgCode(c.query(`UPDATE wf.artifacts SET head_version = head_version + 1`)))).toBe("42501");
    }
    // The verifier can read artifacts, never verdicts (ADR-0016).
    expect(await asRole(db.pool, "wf_verifier", (c) => pgCode(c.query(`SELECT 1 FROM wf.artifact_versions LIMIT 1`)))).toBe("no-error");
    expect(await asRole(db.pool, "wf_verifier", (c) => pgCode(c.query(`SELECT 1 FROM wf.verdicts LIMIT 1`)))).toBe("42501");
  });
});

describe("structured messages", () => {
  it("stamps the sender, checks payload shapes exactly, and threads replies by correlation id", async () => {
    const o = await newObjective(q);
    const ids = await chain(o);
    const w = await claimStart("w1");
    const qid = await q.sendMessage(w, "w1", { to: "human", type: "question", payload: { question: "Which region?", options: ["eu", "us"] } });
    // Free-form chatter: unknown keys, missing keys, unknown types are refused.
    await expect(q.sendMessage(w, "w1", { to: "human", type: "question", payload: { question: "x", chatter: "hi" } })).rejects.toMatchObject({ code: "23514" });
    await expect(q.sendMessage(w, "w1", { to: "human", type: "handoff", payload: { text: "x" } })).rejects.toMatchObject({ code: "23514" });
    await expect(q.sendMessage(w, "w1", { to: "human", type: "chat" as never, payload: { text: "x" } })).rejects.toMatchObject({ code: "22P02" });
    // A task cannot post system messages or message itself.
    await expect(q.sendMessage(w, "w1", { to: "human", type: "correction_request" as never, payload: { outputVersion: 1, round: 1, reasons: [], failedCriteria: [] } })).rejects.toMatchObject({ sqlState: "WF097" });
    await expect(q.sendMessage(w, "w1", { to: `task:${w.taskId}`, type: "handoff", payload: { summary: "me" } })).rejects.toMatchObject({ sqlState: "WF097" });
    // A person answers; the answer goes back to the asking task with the same correlation id.
    const aid = await q.humanAnswer(qid, "eu");
    const all = await q.messages(o);
    const question = all.find((m) => m.id === qid)!;
    const answer = all.find((m) => m.id === aid)!;
    expect(question).toMatchObject({ from: `task:${w.taskId}`, to: "human", type: "question", taskId: w.taskId });
    expect(answer).toMatchObject({ from: "human:" + (await db.pool.query(`SELECT session_user AS u`)).rows[0].u, to: `task:${w.taskId}`, type: "answer", inReplyTo: qid, correlationId: question.correlationId, payload: { answer: "eu" } });
    expect((await q.inbox(w, "w1")).map((m) => m.id)).toEqual([aid]);
    // Recipient must be in the same objective.
    const o2 = await newObjective(q);
    const ids2 = await chain(o2);
    await expect(q.sendMessage(w, "w1", { to: `task:${ids2.get("writer")}`, type: "handoff", payload: { summary: "x" } })).rejects.toMatchObject({ sqlState: "WF097" });
    expect(ids.get("reader")).toBeTruthy();
  });

  it("caps what agents send per objective, but system escalations still go through", async () => {
    // max_messages is fixed at creation; build one with a cap of 2 directly.
    const small = await db.pool.query(
      `INSERT INTO wf.objectives (project_id, statement, hard_constraints, max_cost_usd, max_messages) VALUES ($1, 's', '[]', 1, 2) RETURNING id`,
      [`capsmall-${process.pid}`],
    );
    const o = small.rows[0].id as string;
    const raw: PlannerOutput = { mode: "single_agent", delegationReason: "none", tasks: [{ key: "only", description: "d", dependsOn: [], acceptanceCriteria: CHECK }] };
    const v = validatePlan(raw, LIMITS);
    if (!v.ok) throw new Error("plan");
    await q.persistPlan(o, v.plan);
    const c = await q.claim("w", 30, { project: `capsmall-${process.pid}` });
    await q.start(c!, "w");
    await q.sendMessage(c!, "w", { to: "orchestrator", type: "handoff", payload: { summary: "1" } });
    await q.sendMessage(c!, "w", { to: "orchestrator", type: "handoff", payload: { summary: "2" } });
    await expect(q.sendMessage(c!, "w", { to: "orchestrator", type: "handoff", payload: { summary: "3" } })).rejects.toMatchObject({ sqlState: "WF096" });
    await q.submitOutput(c!, "w", { status: "infeasible", result: "no" }, "trusted");
    expect(await q.review(c!.taskId, "escalate", "acceptance_checks", ["infeasible"])).toBe("BLOCKED");
    expect((await q.messages(o, { type: "escalation" })).length).toBe(1);
    expect(await pgCode(db.pool.query(`UPDATE wf.objectives SET max_messages = 500 WHERE id = $1`, [o]))).toBe("WF002");
  });

  it("messages are append-only and only writable through the functions", async () => {
    const o = await newObjective(q);
    await chain(o);
    const w = await claimStart("w1");
    const id = await q.sendMessage(w, "w1", { to: "orchestrator", type: "handoff", payload: { summary: "s" } });
    expect(await pgCode(db.pool.query(`UPDATE wf.messages SET payload = '{"summary":"t"}' WHERE id = $1`, [id]))).toBe("WF010");
    expect(await pgCode(db.pool.query(`DELETE FROM wf.messages WHERE id = $1`, [id]))).toBe("WF010");
    for (const role of ["wf_worker", "wf_orchestrator", "wf_verifier", "wf_human"]) {
      expect(await asRole(db.pool, role, (c) => pgCode(c.query(`INSERT INTO wf.messages (objective_id, sender, recipient, type, payload, correlation_id) VALUES ($1, 'orchestrator', 'human', 'handoff', '{"summary":"forged"}', 'x')`, [o])))).toBe("42501");
    }
  });
});

it("QueueRefusal carries WF codes for these guards", () => {
  expect(new QueueRefusal("WF091", "x").sqlState).toBe("WF091");
});
