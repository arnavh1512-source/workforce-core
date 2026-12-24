import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { buildDefinition, loadDefinitions, type AgentDefinition } from "../../src/agents/loader.ts";
import { runDrill } from "../../src/cli/stop-drill.ts";
import { loadMigrations, migrateUp } from "../../src/db/migrate.ts";
import { Orchestrator } from "../../src/orchestrator/orchestrator.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../src/providers/pricing.ts";
import { FakeAgentProvider, echoWorker, scriptedPlanner, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import type { ToolAdapter } from "../../src/tools/types.ts";
import { WorkerEngine } from "../../src/workers/engine.ts";
import { asRole, asRoleCommit, freshDb, migrateDownThrough, MIGRATIONS, pgCode, sleep, type TestDb } from "./helpers.ts";
import { queueFor } from "./queue-helpers.ts";
import { agents, calls } from "./workspace-helpers.ts";

/** "Stop everything" (ADR-0051): the database refuses, the programs stop at a safe point, work resumes. */
const DIR = join(import.meta.dirname, "../../definitions/agents");
const prices = new PriceTable(ANTHROPIC_PRICES);

const ran: string[] = [];
let onTool: (note: string) => Promise<void> = async () => {};
const sendNote: ToolAdapter<{ note: string }> = {
  name: "send_note", description: "Send a note outside (not idempotent).", intent: "write",
  inputSchema: z.strictObject({ note: z.string() }), requiredPermissions: ["notes:write"], sideEffects: "external_write",
  idempotency: "none", outputTrust: "trusted", interruptible: false, timeoutMs: 5000,
  execute: async (i) => {
    ran.push(i.note);
    await onTool(i.note);
    return { sent: i.note };
  },
};
const registry = new ToolRegistry().register(sendNote);

let db: TestDb;
let api: ReturnType<typeof calls>;
let defs: Map<string, AgentDefinition>;
const behaviors = new Map<string, FakeBehavior>();
let modelCalls = 0;
const providerFor = (def: AgentDefinition) => new FakeAgentProvider((t) => (modelCalls++, behaviors.get(def.id)!(t)));

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  defs = await loadDefinitions(DIR, { registry });
  const raw = JSON.parse(await (await import("node:fs/promises")).readFile(join(DIR, "worker.json"), "utf8"));
  defs.set("sender", await buildDefinition({ ...raw, id: "sender", tools: ["send_note"], permissions: ["notes:write"] }, "inline:sender", DIR, { registry }));
});
afterAll(async () => db?.drop());
// Each test starts with nothing stopped, whatever the one before left.
beforeEach(async () => {
  await db.pool.query(`ALTER TABLE wf.stops DISABLE TRIGGER USER;
    UPDATE wf.stops SET ended_at = now() - interval '1 hour', ended_by = 'test';
    ALTER TABLE wf.stops ENABLE TRIGGER USER`);
  ran.length = 0;
  modelCalls = 0;
  onTool = async () => {};
});

const code = (p: Promise<unknown>) => pgCode(p);
const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;
const human = (sql: string, args: unknown[] = []) => asRoleCommit(db.pool, "wf_human", async (c) => (await c.query(sql, args)).rows);
const worker = (sql: string, args: unknown[] = []) => asRoleCommit(db.pool, "wf_worker", async (c) => (await c.query(sql, args)).rows);
const stop = (project: string | null, reason = "something is wrong") => human(`SELECT wf.stop_set($1, $2, 'olive')`, [project, reason]);
const lift = (project: string | null, level = "owner") => human(`SELECT wf.stop_lift($1, $2, 'fine now', 'olive')`, [project, level]);
const isStopped = async (p: string) => (await worker(`SELECT wf.is_stopped($1) AS s`, [p]))[0].s as boolean;
const until = async (ok: () => Promise<boolean> | boolean, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await ok())) {
    if (Date.now() > end) throw new Error("did not happen in time");
    await sleep(15);
  }
};

let seq = 0;
const check = [{ text: "result is present", check: { type: "non_empty" } }];
function setup(agent = "sender", o: { deadline?: Date } = {}) {
  const q = queueFor(db);
  const project = `stop-${++seq}`;
  const orch = new Orchestrator({ queue: q, definitions: defs, registry, providerFor, prices });
  const engine = () => new WorkerEngine({ queue: q, definitions: defs, registry, providerFor, prices, workerId: `w-${seq}`, project, concurrency: 2, leaseSeconds: 2, heartbeatMs: 200, pollMs: 15, runtime: { sleep: async () => {} } });
  behaviors.set("planner", scriptedPlanner({ mode: "single_agent", delegationReason: "none", tasks: [{ key: "only", description: "Do it.", dependsOn: [], acceptanceCriteria: check }] }));
  const objective = async () => {
    const id = await orch.submit({ projectId: project, statement: "Do the thing.", hardConstraints: ["None."], maxCostUsd: 1, ...(o.deadline ? { deadline: o.deadline } : {}) });
    const planned = await orch.plan(id);
    if (!planned.ok) throw new Error(planned.problems.join());
    if (agent !== "worker") await db.pool.query(`ALTER TABLE wf.tasks DISABLE TRIGGER USER; UPDATE wf.tasks SET agent_definition_id = '${agent}' WHERE objective_id = '${id}'; ALTER TABLE wf.tasks ENABLE TRIGGER USER`);
    modelCalls = 0;
    return id;
  };
  return { q, orch, engine, objective, project };
}
const task = async (objective: string) => (await rows(`SELECT id, status, blocked_reason, task_attempt FROM wf.tasks WHERE objective_id = $1`, [objective]))[0];
const note = (n: string) => ({ name: "send_note", input: { note: n } });
/** Calls a then b then submits, unless the notes are already there. */
const twoNotes: FakeBehavior = ({ turn }) => (turn === 0 ? { call: [note("a"), note("b")] } : { submit: { status: "completed", result: "done" } });

describe("the database gives nothing while stopped", () => {
  it("no claim or start, for that company only; another company's work goes on", async () => {
    const a = setup("worker");
    const b = setup("worker");
    const oa = await a.objective();
    const ob = await b.objective();
    const held = await a.q.claim("w", 30, { project: a.project });
    await db.pool.query(`ALTER TABLE wf.tasks DISABLE TRIGGER USER; UPDATE wf.tasks SET status = 'READY', lease_owner = NULL, lease_expires_at = NULL; ALTER TABLE wf.tasks ENABLE TRIGGER USER`);
    await stop(a.project);
    expect(await a.q.claim("w", 30, { project: a.project })).toBeNull();
    expect((await b.q.claim("w", 30, { project: b.project }))?.objectiveId).toBe(ob);
    expect((await task(oa)).status).toBe("READY");
    expect(held).not.toBeNull();
    // Even the owner of the tables cannot make a claim by writing the row.
    expect(await code(db.pool.query(`UPDATE wf.tasks SET status = 'CLAIMED', lease_owner = 'x', lease_expires_at = now() + interval '1 minute', fence_token = nextval('wf.fence_token_seq') WHERE objective_id = $1`, [oa]))).toBe("WF190");
    await lift(a.project);
    expect((await a.q.claim("w", 30, { project: a.project }))?.objectiveId).toBe(oa);
    await stop(a.project);
  });

  it("no money for a model call, no ownership, no new tool operation; what already happened is still recorded", async () => {
    const t = setup("worker");
    const o = await t.objective();
    const claim = (await t.q.claim("w", 60, { project: t.project }))!;
    await t.q.start(claim, "w");
    await t.q.ledgerBegin(claim, "w", "a".repeat(64), "send_note", "h");
    const held = await t.q.spendReserve({ projectId: t.project, agent: "x", model: "m", worstUsd: 0.01, ttlSeconds: 60 });
    const lane = await t.q.ownClaim("lane_irreversible", t.project, "lane", "me", 60);
    await stop(t.project);
    expect(await code(t.q.spendReserve({ projectId: t.project, agent: "x", model: "m", worstUsd: 0, ttlSeconds: 60 }))).toBe("queue_refusal");
    await expect(t.q.spendReserve({ projectId: t.project, agent: "x", model: "m", worstUsd: 0, ttlSeconds: 60 })).rejects.toMatchObject({ sqlState: "WF190" });
    await expect(t.q.ownClaim("sales_lead", t.project, "lead-1", "me", 60)).rejects.toMatchObject({ sqlState: "WF190" });
    await expect(t.q.ledgerBegin(claim, "w", "b".repeat(64), "send_note", "h")).rejects.toMatchObject({ sqlState: "WF190" });
    // Recording: the action already under way, and the call already paid for.
    await t.q.ledgerFinish("w", "a".repeat(64), "SUCCEEDED", { ok: true }, null);
    const settle = (reservationId: string) => t.q.spendSettle({ reservationId, projectId: t.project, objectiveId: o, taskId: claim.taskId, fenceToken: claim.fenceToken, agent: "x", model: "m", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, costUsd: 0.001, correlationId: "c" });
    await settle(held.id!);
    await expect(settle("00000000-0000-0000-0000-000000000000")).rejects.toMatchObject({ sqlState: "WF190" });
    expect((await rows(`SELECT count(*)::int AS n FROM wf.usage_records WHERE project_id = $1 AND agent = 'x'`, [t.project]))[0].n).toBe(1);
    await t.q.ownRelease("lane_irreversible", t.project, "lane", "me", lane!);
  });

  it("everything: every company, also one that is not in the workspace", async () => {
    const t = setup("worker");
    await t.objective();
    await stop(null);
    expect(await isStopped(t.project)).toBe(true);
    expect(await isStopped("never-heard-of")).toBe(true);
    expect(await t.q.claim("w", 30, { project: t.project })).toBeNull();
    await lift(null);
    expect(await isStopped(t.project)).toBe(false);
  });

  it("a claim being made as the stop is pressed is waited for; one that never ends cannot hold the stop back", async () => {
    const t = setup("worker");
    await t.objective();
    const c = await db.pool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`SELECT * FROM wf.claim_task('slow', 30, NULL, $1)`, [t.project]);
      let done = false;
      const stopping = stop(t.project).then(() => (done = true));
      await sleep(300);
      expect(done).toBe(false);
      await c.query("COMMIT");
      await stopping;
      await lift(t.project);
      await c.query("BEGIN");
      await c.query(`SELECT * FROM wf.claim_task('stuck', 30, NULL, $1)`, [t.project]);
      const at = Date.now();
      await stop(t.project);
      expect(Date.now() - at).toBeLessThan(4000);
      await c.query("ROLLBACK");
      expect(await isStopped(t.project)).toBe(true);
    } finally {
      c.release();
    }
  });

  it("the File Sorter: no job is given out, a running one goes back in line and its late answer is refused", async () => {
    const boss = await api.company("acme");
    const sam = await api.person(boss, "sam", ["sales"]);
    const x = agents(db.pool, api);
    await x.drop(sam.token, "sales", "one.txt");
    await x.drop(sam.token, "sales", "two.txt");
    const job = (await x.claim())!;
    await stop("acme");
    expect(await x.claim()).toBeNull();
    expect(await code(x.suggest(job, "sales"))).toBe("WF182");
    expect(await code(x.ask(job, ["sales"]))).toBe("WF182");
    expect(await code(x.agent("wa_job_text", job.job, job.fence))).toBe("WF182");
    expect(await rows(`SELECT state, attempts, masked_text IS NOT NULL AS text FROM wf.ws_agent_jobs WHERE company = 'acme' ORDER BY created_at`)).toEqual([
      { state: "queued", attempts: 0, text: true }, { state: "queued", attempts: 0, text: true },
    ]);
    // A job that was not taken back (its claim was stuck as the stop went in) is refused just the same.
    await db.pool.query(`UPDATE wf.ws_agent_jobs SET state = 'running', fence = $2, lease_until = now() + interval '1 minute' WHERE id = $1`, [job.job, job.fence]);
    for (const late of [() => x.agent("wa_job_text", job.job, job.fence), () => x.suggest(job, "sales"), () => x.ask(job, ["sales"])]) expect(await code(late())).toBe("WF190");
    await db.pool.query(`UPDATE wf.ws_agent_jobs SET state = 'queued', fence = NULL, lease_until = NULL WHERE id = $1`, [job.job]);
    // People work by hand meanwhile.
    const item = (await api.member("ws_inbox", sam.token, null) as { items: Array<{ id: string }> }).items[0]!;
    await api.member("ws_inbox_place", sam.token, item.id, "sales", null);
    await lift("acme");
    expect((await x.claim())?.name).toBe("one.txt");
  });
});

describe("who may stop and start", () => {
  it("an admin stops and starts their own company, never what the owner stopped; everyone else is refused", async () => {
    const boss = await api.company("gamma");
    const sam = await api.person(boss, "sam", ["sales"]);
    const other = await api.company("delta");
    expect(await code(api.member("ws_stop", sam.token, "no"))).toBe("WF152");
    expect(await code(api.member("ws_start", sam.token, ""))).toBe("WF152");
    expect(await code(api.member("ws_stop", boss.token, "  "))).toBe("WF194");
    expect(await code(api.member("ws_stop", boss.token, "x".repeat(501)))).toBe("WF194");
    expect(await code(api.member("ws_start", boss.token, ""))).toBe("WF191");
    await api.member("ws_stop", boss.token, "odd\u202esend");
    expect(await isStopped("gamma")).toBe(true);
    expect(await isStopped("delta")).toBe(false);
    expect(await code(api.member("ws_stop", boss.token, "again"))).toBe("WF192");
    // The owner stops it too: ending the admin's own stop does not start it.
    await stop("gamma", "owner looks into it");
    await api.member("ws_start", boss.token, "ours is fine");
    expect(await isStopped("gamma")).toBe(true);
    expect(await code(api.member("ws_start", boss.token, ""))).toBe("WF193");
    expect(await api.member("ws_stop_status", boss.token)).toMatchObject({ stopped: true, byOwner: true, byCompany: false, reason: "owner looks into it" });
    expect(await api.member("ws_stop_status", sam.token)).toMatchObject({ stopped: true, reason: null });
    expect(await api.member("ws_stop_status", other.token)).toMatchObject({ stopped: false });
    await lift("gamma");
    expect(await isStopped("gamma")).toBe(false);
    // The owner may also end an admin's stop.
    await api.member("ws_stop", boss.token, "once more");
    await lift("gamma", "company");
    expect(await isStopped("gamma")).toBe(false);
    expect(await code(lift("gamma"))).toBe("WF191");
    expect(await code(stop(null, ""))).toBe("WF194");
    expect(await code(human(`SELECT wf.stop_set(NULL, 'why', ' ')`))).toBe("WF194");
  });

  it("no program may stop or start, the record only grows, and no role can read it directly", async () => {
    await stop("zeta");
    for (const role of ["wf_member", "wf_worker", "wf_orchestrator", "wf_verifier", "wf_agent"]) {
      for (const sql of [`SELECT wf.stop_set(NULL, 'x', 'y')`, `SELECT wf.stop_lift('zeta', 'owner', '', 'y')`, `SELECT wf._stop_end('zeta', 'owner', '', 'y', NULL)`, `SELECT * FROM wf.stops`, `UPDATE wf.stops SET ended_at = now()`]) {
        expect(await asRole(db.pool, role, (c) => code(c.query(sql))), `${role}: ${sql}`).toBe("42501");
      }
    }
    for (const sql of [`UPDATE wf.stops SET reason = 'x'`, `DELETE FROM wf.stops`, `UPDATE wf.stops SET ended_at = NULL, ended_by = NULL WHERE ended_at IS NOT NULL`]) {
      expect(await code(db.pool.query(sql)), sql).toBe("WF195");
    }
    await lift("zeta");
  });

  it("writes the log, Changes and a notice to each admin of the companies it touches", async () => {
    const boss = await api.company("eta");
    const second = await api.person(boss, "two", [], true);
    const sam = await api.person(boss, "sam", ["sales"]);
    const notices = async (token: string) => ((await api.member("ws_my_notices", token)) as Array<{ kind: string; text: string }>).filter((n) => n.kind.startsWith("agents_"));
    await stop(null, "a bad update");
    await lift(null);
    await api.member("ws_stop", boss.token, "our own check");
    await api.member("ws_start", boss.token, "done");
    const mine = await notices(second.token);
    // Both stops have ended, so their notices have too (0049_basics); all four were sent and are kept.
    expect(mine.map((n) => n.text)).toEqual([
      "The app's owner started all agents, for every company again. Note: fine now",
      "A company admin started your company's agents again. Note: done",
    ]);
    expect((await db.pool.query(`SELECT body FROM wf.ws_notices WHERE user_id = $1 AND kind LIKE 'agents\\_%' ORDER BY id`, [second.id])).rows.map((r) => r.body)).toEqual([
      "The app's owner stopped all agents, for every company. Reason: a bad update",
      "The app's owner started all agents, for every company again. Note: fine now",
      "A company admin stopped your company's agents. Reason: our own check",
      "A company admin started your company's agents again. Note: done",
    ]);
    expect(await notices(sam.token)).toEqual([]);
    const changes = (await api.member("ws_list_changes", boss.token, null)) as Array<{ action: string; by: string | null; after: { reason: string } | null; undoable: boolean }>;
    expect(changes.filter((c) => c.action.startsWith("agents_")).map((c) => [c.action, c.by, c.after?.reason, c.undoable])).toEqual([
      ["agents_started", "Boss (boss@eta.test)", "done", false], ["agents_stopped", "Boss (boss@eta.test)", "our own check", false],
      ["agents_started", null, "fine now", false], ["agents_stopped", null, "a bad update", false],
    ]);
    expect((await rows(`SELECT subject, detail->>'by' AS by, detail->>'reason' AS reason FROM wf.audit_log WHERE action = 'agents_stopped' AND detail->>'reason' = 'a bad update'`))).toEqual([{ subject: "everything", by: "olive", reason: "a bad update" }]);
  });
});

describe("what is running stops at a safe point and carries on without loss or repeats", () => {
  it("pressed during a model call: the reply is kept, no tool runs, no attempt is used; after the start it finishes", async () => {
    const t = setup();
    const o = await t.objective();
    let release = () => {};
    const waiting = new Promise<void>((r) => (release = r));
    let inCall = false;
    behaviors.set("sender", async (turn) => {
      if (turn.turn === 0) {
        inCall = true;
        await waiting;
      }
      return twoNotes(turn);
    });
    const e = t.engine();
    e.start();
    await until(() => inCall);
    const pressed = Date.now();
    await stop(t.project);
    release();
    await until(async () => (await task(o)).status === "BLOCKED");
    const took = Date.now() - pressed;
    expect(took).toBeLessThan(5000);
    console.log(`stop to a paused task: ${took} ms`);
    expect(await task(o)).toMatchObject({ blocked_reason: "stopped", task_attempt: 0 });
    await sleep(200);
    expect(ran).toEqual([]);
    expect(modelCalls).toBe(1);
    // The call that was under way was paid for and recorded.
    expect((await rows(`SELECT count(*)::int AS n FROM wf.usage_records WHERE objective_id = $1 AND agent = 'sender'`, [o]))[0].n).toBe(1);
    await lift(t.project);
    expect((await t.orch.runUntilSettled(o)).status).toBe("COMPLETED");
    await e.stop();
    expect(ran).toEqual(["a", "b"]);
    expect(modelCalls).toBe(2);
  });

  it("pressed between two tool calls: the second does not run, and the first is not repeated", async () => {
    const t = setup();
    const o = await t.objective();
    behaviors.set("sender", twoNotes);
    onTool = async (n) => {
      if (n === "a") await stop(t.project);
    };
    const e = t.engine();
    e.start();
    await until(async () => (await task(o)).status === "BLOCKED");
    expect(ran).toEqual(["a"]);
    expect((await rows(`SELECT status FROM wf.tool_operations WHERE task_id = $1`, [(await task(o)).id])).map((r) => r.status)).toEqual(["SUCCEEDED"]);
    onTool = async () => {};
    await lift(t.project);
    expect((await t.orch.runUntilSettled(o)).status).toBe("COMPLETED");
    await e.stop();
    expect(ran).toEqual(["a", "b"]);
    expect(modelCalls).toBe(2);
  });

  it("pressed between two model calls: the tool's result is saved, so the tool is not called again", async () => {
    const t = setup();
    const o = await t.objective();
    behaviors.set("sender", ({ turn }) => (turn === 0 ? { call: [note("once")] } : { submit: { status: "completed", result: "done" } }));
    const realStopped = t.q.stopped.bind(t.q);
    let asked = 0;
    t.q.stopped = async (p) => {
      // The first question after the tool ran is the one before the next model call.
      if (ran.length && ++asked === 1) await stop(t.project);
      return realStopped(p);
    };
    const e = t.engine();
    e.start();
    await until(async () => (await task(o)).status === "BLOCKED");
    const state = (await rows(`SELECT state FROM wf.task_checkpoints WHERE task_id = $1 ORDER BY seq DESC LIMIT 1`, [(await task(o)).id]))[0].state;
    expect(state.messages.at(-1).role).toBe("user");
    await lift(t.project);
    expect((await t.orch.runUntilSettled(o)).status).toBe("COMPLETED");
    await e.stop();
    expect(ran).toEqual(["once"]);
    expect(modelCalls).toBe(2);
  });

  it("a switch that cannot be read counts as stopped: nothing is called or run", async () => {
    const t = setup();
    const o = await t.objective();
    behaviors.set("sender", twoNotes);
    t.q.stopped = async () => {
      throw new Error("cannot read");
    };
    const e = t.engine();
    e.start();
    await sleep(600);
    await e.stop();
    expect(modelCalls).toBe(0);
    expect(ran).toEqual([]);
    expect((await task(o)).task_attempt).toBe(0);
    await db.pool.query(`ALTER TABLE wf.tasks DISABLE TRIGGER USER; UPDATE wf.tasks SET status = 'CANCELLED', lease_owner = NULL, lease_expires_at = NULL, cancel_reason = 't' WHERE objective_id = '${o}'; ALTER TABLE wf.tasks ENABLE TRIGGER USER`);
  });

  it("putting a task aside works only while stopped, so it is no way to dodge the attempt count", async () => {
    const t = setup("worker");
    await t.objective();
    const claim = (await t.q.claim("w", 60, { project: t.project }))!;
    await expect(t.q.pause(claim, "w")).rejects.toMatchObject({ sqlState: "WF191" });
    await stop(t.project);
    await expect(t.q.pause({ ...claim, fenceToken: "1" }, "w")).rejects.toMatchObject({ code: "stale_write" });
    await t.q.pause(claim, "w");
    expect(await task(claim.objectiveId)).toMatchObject({ status: "BLOCKED", blocked_reason: "stopped" });
    await lift(t.project);
    expect((await task(claim.objectiveId)).status).toBe("READY");
    // Stopped and started again before the worker noticed: put aside and straight back.
    const again = (await t.q.claim("w", 60, { project: t.project }))!;
    await stop(t.project);
    await lift(t.project);
    await t.q.pause(again, "w");
    expect((await task(claim.objectiveId)).status).toBe("READY");
  });

  it("a deadline does not run out while stopped", async () => {
    const t = setup("worker", { deadline: new Date(Date.now() + 2000) });
    const o = await t.objective();
    await stop(t.project);
    await sleep(2300);
    await t.orch.tick(o);
    expect((await t.orch.summary(o)).status).toBe("ACTIVE");
    await lift(t.project);
    const left = (await rows(`SELECT extract(epoch FROM deadline - clock_timestamp()) AS s FROM wf.objectives WHERE id = $1`, [o]))[0].s;
    expect(Number(left)).toBeGreaterThan(0.5);
    expect(Number(left)).toBeLessThan(2.1);
    await t.orch.tick(o);
    expect((await t.orch.summary(o)).status).toBe("ACTIVE");
  });

  it("work given while stopped has all of its time after the start", async () => {
    const t = setup("worker");
    await stop(t.project);
    const o = await t.orch.submit({ projectId: t.project, statement: "Later.", hardConstraints: ["None."], maxCostUsd: 1, deadline: new Date(Date.now() + 1000) });
    await sleep(1300);
    await t.orch.tick(o);
    await lift(t.project);
    await t.orch.tick(o);
    expect((await t.orch.summary(o)).status).toBe("ACTIVE");
    const left = (await rows(`SELECT extract(epoch FROM deadline - clock_timestamp()) AS s FROM wf.objectives WHERE id = $1`, [o]))[0].s;
    expect(Number(left)).toBeGreaterThan(0.5);
    expect(Number(left)).toBeLessThan(1.1);
  });

  it("nothing is planned or reviewed while stopped, and it is all done after", async () => {
    const t = setup("worker");
    const unplanned = await t.orch.submit({ projectId: t.project, statement: "Later.", hardConstraints: ["None."], maxCostUsd: 1 });
    const o = await t.objective();
    behaviors.set("worker", echoWorker());
    const e = t.engine();
    e.start();
    await until(async () => (await task(o)).status === "REVIEW");
    await e.stop();
    await stop(t.project);
    modelCalls = 0;
    expect(await t.orch.plan(unplanned)).toEqual({ ok: false, problems: ["agents are stopped"] });
    await t.orch.tick(o);
    expect((await task(o)).status).toBe("REVIEW");
    expect(modelCalls).toBe(0);
    expect((await t.orch.summary(unplanned)).status).toBe("ACTIVE");
    await lift(t.project);
    await t.orch.tick(o);
    expect((await task(o)).status).toBe("COMPLETED");
  });
});

describe("the drill", () => {
  it("stops, checks that nothing moves, starts again and says so", async () => {
    const r = await runDrill(db.pool, { seconds: 1 });
    expect(r.lines.join("\n")).toContain("RESULT: the switch works.");
    expect(r.probes).toEqual({ "take a job": true, "reserve money for an AI call": true, "take ownership of an action": true });
    expect(r.inForceMs).toBeLessThan(5000);
    expect(await isStopped("anyone")).toBe(false);
    expect((await runDrill(db.pool, { project: "stop-1", seconds: 0 })).ok).toBe(true);
  });

  it("does not run, and ends nothing, while something is really stopped", async () => {
    await stop("real-trouble");
    await expect(runDrill(db.pool, { seconds: 0 })).rejects.toThrow(/already stopped/);
    await expect(runDrill(db.pool, { project: "real-trouble", seconds: 0 })).rejects.toThrow(/already stopped/);
    expect(await isStopped("real-trouble")).toBe(true);
  });
});

describe("rollback", () => {
  it("goes down with a stop in place and data, and applies again", async () => {
    const version = (await loadMigrations(MIGRATIONS)).find((m) => m.name === "stop_and_inbox")!.version;
    const d = await freshDb({ fromTemplate: false });
    try {
      await migrateUp(d.pool, MIGRATIONS, version);
      await d.pool.query(`SELECT wf.stop_set(NULL, 'x', 'y')`);
      await migrateDownThrough(d.pool, "stop_and_inbox");
      const left = await d.pool.query(`SELECT proname FROM pg_proc WHERE pronamespace = 'wf'::regnamespace AND proname ~ '(^_?stop|^stops_|is_stopped|pause_task|^ws_st|ws_left)'`);
      expect(left.rows).toEqual([]);
      expect((await d.pool.query(`SELECT to_regclass('wf.stops') AS a`)).rows[0].a).toBeNull();
      await migrateUp(d.pool, MIGRATIONS, version);
      expect((await d.pool.query(`SELECT wf.is_stopped('a') AS s`)).rows[0].s).toBe(false);
    } finally {
      await d.drop();
    }
  });
});
