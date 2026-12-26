import { join } from "node:path";
import { readFile } from "node:fs/promises";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { buildDefinition, loadDefinitions, type AgentDefinition } from "../../src/agents/loader.ts";
import { Orchestrator } from "../../src/orchestrator/orchestrator.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../src/providers/pricing.ts";
import type { ModelProvider } from "../../src/providers/types.ts";
import { spendMeter } from "../../src/quality/spend.ts";
import { FakeAgentProvider, scriptedPlanner, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import type { ToolAdapter } from "../../src/tools/types.ts";
import { WorkerEngine } from "../../src/workers/engine.ts";
import { asRole, asRoleCommit, freshDb, type TestDb } from "./helpers.ts";
import { queueFor } from "./queue-helpers.ts";

/** ADR-0045: the monthly cap per client, checked before every model call. */
const DIR = join(import.meta.dirname, "../../definitions/agents");
const prices = new PriceTable(ANTHROPIC_PRICES);
const look: ToolAdapter<{ q: string }> = {
  name: "look_up", description: "Look up a fact.", intent: "read", inputSchema: z.strictObject({ q: z.string() }), requiredPermissions: [],
  sideEffects: "none", idempotency: "not_applicable", outputTrust: "trusted", interruptible: true, timeoutMs: 5000, execute: async ({ q }) => `fact ${q}`,
};
const registry = new ToolRegistry().register(look);
let db: TestDb;
let defs: Map<string, AgentDefinition>;
const behaviors = new Map<string, FakeBehavior>();
/** Model calls made, by agent; and a hook run after each one. */
const calls: string[] = [];
let afterCall: (agent: string) => Promise<void> = async () => {};
const providerFor = (def: AgentDefinition): ModelProvider => {
  const inner = new FakeAgentProvider((t) => behaviors.get(def.id)!(t));
  return {
    id: inner.id, live: false,
    countTokens: (r) => inner.countTokens(r),
    generate: async (r, o) => {
      calls.push(def.id);
      const out = await inner.generate(r, o);
      await afterCall(def.id);
      return out;
    },
  };
};
beforeAll(async () => {
  db = await freshDb();
  defs = await loadDefinitions(DIR, { registry });
  const raw = JSON.parse(await readFile(join(DIR, "worker.json"), "utf8"));
  defs.set("looker", await buildDefinition({ ...raw, id: "looker", tools: ["look_up"], normalRunUsd: 1 }, "inline:looker", DIR, { registry }));
});
afterAll(async () => db?.drop());

const q = () => queueFor(db);
const setCap = (project: string, cap: number, reason = "test") => asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.set_project_spend_cap($1, $2, $3, 'op') AS n`, [project, cap, reason])).then((r) => r.rows[0].n as number);
const mode = (m: "observe" | "enforce") => q().setGateMode("spend_caps", m, `test: ${m}`);
const events = async (project: string) => (await db.pool.query(`SELECT action, detail FROM wf.spend_month_events WHERE project_id = $1 ORDER BY id`, [project])).rows as Array<{ action: string; detail: Record<string, unknown> }>;
const reserve = (project: string, worstUsd: number, ttlSeconds = 60) => q().spendReserve({ projectId: project, agent: "a", model: "claude-haiku-5-5", worstUsd, ttlSeconds });
const settle = (project: string, reservationId: string, costUsd: number) =>
  q().spendSettle({ reservationId, projectId: project, objectiveId: null, taskId: null, fenceToken: null, agent: "a", model: "claude-haiku-5-5", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, costUsd, correlationId: "c:1" });
const spent = async (project: string) => Number((await db.pool.query(`SELECT COALESCE(sum(cost_usd), 0) AS s FROM wf.usage_records WHERE project_id = $1`, [project])).rows[0].s);
const open = async (project: string) => (await db.pool.query(`SELECT count(*)::int AS n FROM wf.spend_reservations WHERE project_id = $1`, [project])).rows[0].n as number;

describe("who may set a cap", () => {
  it("a person, through the guarded function, with a reason and an audit row; the default is 100 USD", async () => {
    const before = await reserve("set-a", 0);
    expect(before.capUsd).toBe(100);
    await setCap("set-a", 12.5, "agreed with the client");
    expect((await reserve("set-a", 0)).capUsd).toBe(12.5);
    const audit = await db.pool.query(`SELECT actor, detail FROM wf.audit_log WHERE action = 'project_spend_cap_set' AND subject = 'set-a'`);
    expect(audit.rows).toHaveLength(1);
    expect(audit.rows[0].detail).toMatchObject({ capUsd: 12.5, wasUsd: 100, reason: "agreed with the client", operator: "op" });
    await expect(setCap("set-a", 5, "  ")).rejects.toThrow(/with a reason/);
    await expect(setCap("set-a", -1)).rejects.toThrow(/between 0 and/);
    for (const role of ["wf_worker", "wf_orchestrator"]) {
      await expect(asRole(db.pool, role, (c) => c.query(`SELECT wf.set_project_spend_cap('set-a', 999, 'x', 'me')`))).rejects.toThrow(/permission denied/);
      await expect(asRole(db.pool, role, (c) => c.query(`UPDATE wf.project_spend_caps SET monthly_cap_usd = 999`))).rejects.toThrow(/permission denied/);
    }
    await expect(asRole(db.pool, "wf_worker", (c) => c.query(`DELETE FROM wf.spend_reservations`))).rejects.toThrow(/permission denied/);
  });
});

describe("reserve, settle, expire", () => {
  it("observe: nothing is refused, and what would have been stopped is recorded", async () => {
    await setCap("obs", 1);
    for (let i = 0; i < 5; i++) expect((await reserve("obs", 0.3)).allowed).toBe(true);
    const e = await events("obs");
    expect(e.filter((x) => x.action === "month_cap_would_stop")).toHaveLength(2);
    expect(e.filter((x) => x.action === "month_cap_stopped")).toHaveLength(0);
  });

  it("enforce: parallel calls of one client cannot pass the cap together", async () => {
    await setCap("race", 1);
    await mode("enforce");
    try {
      const got = await Promise.all(Array.from({ length: 16 }, () => reserve("race", 0.3)));
      expect(got.filter((r) => r.allowed)).toHaveLength(3);
      expect(await open("race")).toBe(3);
      expect((await events("race")).filter((x) => x.action === "month_cap_stopped")).toHaveLength(13);
      // Settling to the real cost gives the rest of the room back.
      for (const r of got.filter((x) => x.allowed)) await settle("race", r.id!, 0.01);
      expect(await open("race")).toBe(0);
      expect(await spent("race")).toBeCloseTo(0.03);
      expect((await reserve("race", 0.97)).allowed).toBe(true);
      expect((await reserve("race", 0.01)).allowed).toBe(false);
      // Another client is not touched.
      expect((await reserve("race-other", 50)).allowed).toBe(true);
    } finally {
      await mode("observe");
    }
  });

  it("warns at 80% of the cap, once", async () => {
    await setCap("warn", 1);
    await reserve("warn", 0.79);
    expect(await events("warn")).toEqual([]);
    await reserve("warn", 0.02);
    await reserve("warn", 0.02);
    expect((await events("warn")).map((x) => x.action)).toEqual(["month_cap_warning"]);
  });

  it("a reservation that is never settled expires; a late settle still records the money", async () => {
    await setCap("crash", 1);
    await mode("enforce");
    try {
      const lost = await reserve("crash", 1, 1);
      expect((await reserve("crash", 0.5)).allowed).toBe(false);
      await new Promise((r) => setTimeout(r, 1100));
      expect((await reserve("crash", 0.5)).allowed).toBe(true);
      await settle("crash", lost.id!, 0.2);
      expect(await spent("crash")).toBeCloseTo(0.2);
    } finally {
      await mode("observe");
    }
  });

  it("counts this calendar month only, and rows without a client name through their objective", async () => {
    await db.pool.query(`INSERT INTO wf.usage_records (project_id, agent, model, input_tokens, output_tokens, cost_usd, created_at) VALUES ('month', 'a', 'm', 0, 0, 40, date_trunc('month', clock_timestamp() AT TIME ZONE 'Asia/Kolkata') AT TIME ZONE 'Asia/Kolkata' - interval '1 second')`);
    await db.pool.query(`INSERT INTO wf.usage_records (project_id, agent, model, input_tokens, output_tokens, cost_usd) VALUES ('month', 'a', 'm', 0, 0, 3)`);
    expect((await reserve("month", 0)).usedUsd).toBe(3);
  });

  it("a killed process records and releases nothing", async () => {
    let dead = false;
    const meter = spendMeter(q(), { projectId: "killed", agent: "a", correlation: "k", killed: () => dead });
    const hold = await meter.reserve({ model: "claude-haiku-5-5", worstUsd: 0.1, ttlSeconds: 60 });
    dead = true;
    if (!hold.ok) throw new Error("refused");
    await hold.settle({ model: "claude-haiku-5-5", usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 }, costUsd: 0.05, turn: 1 });
    await hold.release();
    expect([await spent("killed"), await open("killed")]).toEqual([0, 1]);
  });
});

function engineFor(project: string) {
  return new WorkerEngine({ queue: q(), definitions: defs, registry, providerFor, prices, workerId: `w-${project}`, project, concurrency: 1, leaseSeconds: 5, heartbeatMs: 200, pollMs: 15, runtime: { sleep: async () => {} } });
}
const orchestrator = () => new Orchestrator({ queue: q(), definitions: defs, registry, providerFor, prices, defaultTaskAgent: "looker" });
function script(checked = true) {
  behaviors.set("planner", scriptedPlanner({ mode: "single_agent", delegationReason: "none", tasks: [{ key: "only", description: "Look things up.", dependsOn: [], acceptanceCriteria: [{ text: "x", ...(checked ? { check: { type: "non_empty" as const } } : {}) }], ...(checked ? {} : { verification: "verifier_agent" as const }) }] }));
  behaviors.set("looker", (t) => (t.turn < 2 ? { call: [{ name: "look_up", input: { q: String(t.turn) } }] } : { submit: { status: "completed", result: "found it" } }));
  behaviors.set("verifier", () => ({ submit: {} }));
  calls.length = 0;
  afterCall = async () => {};
}
const useUp = (project: string) => db.pool.query(`INSERT INTO wf.usage_records (project_id, agent, model, input_tokens, output_tokens, cost_usd) VALUES ($1, 'other', 'm', 0, 0, 99.9999)`, [project]);
const task = async (o: string) => (await db.pool.query(`SELECT id, status, blocked_reason, blocked_detail, task_attempt FROM wf.tasks WHERE objective_id = $1`, [o])).rows[0];

describe("in a real run", () => {
  it("planner and engine calls are both counted against the client's month", async () => {
    script();
    const orch = orchestrator();
    const o = await orch.submit({ projectId: "count", statement: "Find facts.", hardConstraints: [], maxCostUsd: 1 });
    await orch.plan(o);
    const engine = engineFor("count");
    engine.start();
    await orch.runUntilSettled(o);
    await engine.stop();
    const rows = (await db.pool.query(`SELECT agent, count(*)::int AS n FROM wf.usage_records WHERE project_id = 'count' GROUP BY agent ORDER BY agent`)).rows;
    expect(rows).toEqual([{ agent: "looker", n: 3 }, { agent: "planner", n: 1 }]);
    expect(await open("count")).toBe(0);
  });

  it("observe: a used-up month does not stop the run", async () => {
    script();
    await useUp("seen");
    const orch = orchestrator();
    const o = await orch.submit({ projectId: "seen", statement: "Find facts.", hardConstraints: [], maxCostUsd: 1 });
    await orch.plan(o);
    const engine = engineFor("seen");
    engine.start();
    const s = await orch.runUntilSettled(o);
    await engine.stop();
    expect(s.status).toBe("COMPLETED");
    expect((await events("seen")).filter((x) => x.action === "month_cap_would_stop").length).toBeGreaterThan(0);
  });

  it("enforce: the task waits with a reason, and after the cap is raised it goes on where it stopped", async () => {
    script();
    await mode("enforce");
    try {
      const orch = orchestrator();
      const o = await orch.submit({ projectId: "stop", statement: "Find facts.", hardConstraints: [], maxCostUsd: 1 });
      await orch.plan(o);
      let n = 0;
      afterCall = async (agent) => {
        if (agent === "looker" && ++n === 2) await useUp("stop");
      };
      const engine = engineFor("stop");
      engine.start();
      await orch.runUntilSettled(o);
      expect(await task(o)).toMatchObject({ status: "BLOCKED", blocked_reason: "spend_cap", task_attempt: 0 });
      expect((await task(o)).blocked_detail).toMatch(/monthly AI spending cap/);
      expect(calls.filter((c) => c === "looker")).toHaveLength(2);
      // A lower or equal cap releases nothing; a higher one does.
      expect(await setCap("stop", 100)).toBe(0);
      expect(await setCap("stop", 200)).toBe(1);
      const s = await orch.runUntilSettled(o);
      await engine.stop();
      expect(s.status).toBe("COMPLETED");
      // Three turns in all: the two paid ones were not asked again.
      expect(calls.filter((c) => c === "looker")).toHaveLength(3);
    } finally {
      await mode("observe");
    }
  });

  it("enforce: a refused planner run does not cancel the objective", async () => {
    script();
    await setCap("plan", 0);
    await mode("enforce");
    try {
      const orch = orchestrator();
      const o = await orch.submit({ projectId: "plan", statement: "Find facts.", hardConstraints: [], maxCostUsd: 1 });
      const r = await orch.plan(o);
      expect(r).toMatchObject({ ok: false, problems: [expect.stringMatching(/spending cap/)] });
      expect(calls).toEqual([]);
      expect((await orch.summary(o)).status).toBe("ACTIVE");
      await setCap("plan", 100);
      expect(await orch.plan(o)).toMatchObject({ ok: true });
    } finally {
      await mode("observe");
    }
  });

  it("enforce: a refused verifier leaves the work in review, without a verdict, until the cap is raised", async () => {
    script(false);
    await mode("enforce");
    try {
      const orch = orchestrator();
      const o = await orch.submit({ projectId: "rev", statement: "Find facts.", hardConstraints: [], maxCostUsd: 1 });
      await orch.plan(o);
      afterCall = async (agent) => {
        if (agent === "looker" && calls.filter((c) => c === "looker").length === 3) await useUp("rev");
      };
      const engine = engineFor("rev");
      engine.start();
      await orch.runUntilSettled(o);
      await orch.reviewPending(o);
      expect(await task(o)).toMatchObject({ status: "REVIEW" });
      expect(calls.filter((c) => c === "verifier")).toEqual([]);
      expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.verdicts WHERE task_id = $1`, [(await task(o)).id])).rows[0].n).toBe(0);
      expect((await events("rev")).filter((x) => x.action === "month_cap_stopped")).toHaveLength(1);
      await setCap("rev", 200);
      await orch.runUntilSettled(o);
      await engine.stop();
      expect(calls.filter((c) => c === "verifier").length).toBeGreaterThan(0);
      expect((await task(o)).status).not.toBe("REVIEW");
      expect(calls.filter((c) => c === "looker")).toHaveLength(3);
    } finally {
      await mode("observe");
    }
  });
});
