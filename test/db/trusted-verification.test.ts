import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentDefinition } from "../../src/agents/loader.ts";
import { Orchestrator } from "../../src/orchestrator/orchestrator.ts";
import { validatePlan, type PlannerOutput } from "../../src/orchestrator/plan.ts";
import type { PriceTable } from "../../src/providers/pricing.ts";
import { fakeVoters } from "../../src/quality/verification.ts";
import type { Claim, Queue } from "../../src/queue/queue.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import { evaluateBasic } from "../../src/verification/acceptance.ts";
import { freshDb, type TestDb } from "./helpers.ts";
import { lastProject, newObjective, queueFor } from "./queue-helpers.ts";

/** Improvement pass, batch 2: gates start in observe mode; a person promotes them (ADR-0026). */
let db: TestDb;
let q: Queue;
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
});
afterAll(async () => db?.drop());

const LIMITS = { maxTasks: 20, defaultAgent: "worker", taskAgents: new Set(["worker"]) };
const def = (id: string, model: string) => ({ id, model: { provider: "anthropic", tiers: { small: model }, defaultTier: "small" } }) as unknown as AgentDefinition;
const orchestrator = (extra: Partial<ConstructorParameters<typeof Orchestrator>[0]> = {}) =>
  new Orchestrator({ queue: q, definitions: new Map(), registry: new ToolRegistry(), providerFor: () => { throw new Error("no model"); }, prices: {} as PriceTable, ...extra });
async function oneTask(criteria: PlannerOutput["tasks"][number]["acceptanceCriteria"], verification?: "verifier_agent") {
  const o = await newObjective(q);
  const v = validatePlan({ mode: "single_agent", delegationReason: "none", tasks: [{ key: "only", description: "d", dependsOn: [], acceptanceCriteria: criteria, ...(verification ? { verification } : {}) }] }, LIMITS);
  if (!v.ok) throw new Error(v.problems.join("; "));
  const ids = await q.persistPlan(o, v.plan);
  const c = (await q.claim("w", 30, { project: lastProject })) as Claim;
  await q.start(c, "w");
  return { o, t: ids.get("only")!, c };
}
const obs = async (t: string, gate: string) => (await db.pool.query(`SELECT decision, enforced, reasons FROM wf.verdicts WHERE task_id = $1 AND gate = $2 ORDER BY id`, [t, gate])).rows;
const taskStatus = async (t: string) => (await db.pool.query(`SELECT status, blocked_reason FROM wf.tasks WHERE id = $1`, [t])).rows[0];
const mode = async (g: string) => (await db.pool.query(`SELECT mode FROM wf.gates WHERE id = $1`, [g])).rows[0].mode;

describe("new gates start in observe mode", () => {
  it("quorum, real_check and verifier_independence are observe until a person promotes them", async () => {
    for (const g of ["quorum", "real_check", "verifier_independence"]) expect([g, await mode(g)]).toEqual([g, "observe"]);
  });
});

describe("real_check: a task is not done without a real check", () => {
  it("observe: a task with no real check completes, and the gate records that no real check ran", async () => {
    const { o, t, c } = await oneTask([{ text: "looks fine" }]); // no executable check: method none
    await q.submitOutput(c, "w", { status: "completed", result: "done" }, "trusted");
    await orchestrator().reviewPending(o);
    expect((await taskStatus(t)).status).toBe("COMPLETED");
    expect(await obs(t, "real_check")).toEqual([{ decision: "fail", enforced: false, reasons: ["no check ran: the task has no executable criteria (policy pass)"] }]);
  });

  it("enforce (after a person promotes it): the same task is not reported done; it goes to a person", async () => {
    await q.setGateMode("real_check", "enforce", "test: promoted by a person");
    try {
      const { o, t, c } = await oneTask([{ text: "x", check: { type: "non_empty" } }]);
      await q.submitOutput(c, "w", { status: "completed", result: "done" }, "trusted");
      await orchestrator().reviewPending(o);
      expect(await taskStatus(t)).toEqual({ status: "BLOCKED", blocked_reason: "escalated" });
      const v = (await db.pool.query(`SELECT decision, reasons FROM wf.verdicts WHERE task_id = $1 AND enforced ORDER BY id DESC LIMIT 1`, [t])).rows[0];
      expect(v.reasons[0]).toMatch(/^not reported done: only length or non-empty checks ran/);
    } finally {
      await q.setGateMode("real_check", "observe", "test: back to observe");
    }
  });
});

describe("quorum", () => {
  const voters = fakeVoters((x, cr) => evaluateBasic(x.content, cr, "acceptance_checks"), [[], ["c2"], ["c1", "c2"]]);
  it("observe: the quorum's view is recorded beside the enforcing verdict, which it does not change", async () => {
    const { o, t, c } = await oneTask([{ text: "total", check: { type: "contains", value: "Total:" } }, { text: "no TODO", check: { type: "not_contains", value: "TODO" } }]);
    await q.submitOutput(c, "w", { status: "completed", result: "Total: 1 TODO" }, "trusted");
    await orchestrator({ quorum: { voters } }).reviewPending(o);
    const rows = await obs(t, "quorum");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ decision: "pass", enforced: false }); // c2 raised by only 1 of 3
    expect((await db.pool.query(`SELECT decision FROM wf.verdicts WHERE task_id = $1 AND enforced`, [t])).rows).toEqual([{ decision: "fail" }]); // acceptance checks still decide
  });

  it("enforce: a verifier-reviewed task is judged by the quorum", async () => {
    await q.setGateMode("quorum", "enforce", "test: promoted by a person");
    try {
      const { o, t, c } = await oneTask([{ text: "total", check: { type: "contains", value: "Total:" } }, { text: "no TODO", check: { type: "not_contains", value: "TODO" } }], "verifier_agent");
      await q.submitOutput(c, "w", { status: "completed", result: "no total TODO" }, "trusted");
      await orchestrator({ quorum: { voters } }).reviewPending(o);
      const v = (await db.pool.query(`SELECT gate, decision, failed_criteria FROM wf.verdicts WHERE task_id = $1 AND enforced`, [t])).rows;
      expect(v).toEqual([{ gate: "quorum", decision: "fail", failed_criteria: ["c1"] }]);
    } finally {
      await q.setGateMode("quorum", "observe", "test: back to observe");
    }
  });
});

describe("verifier_independence at startup", () => {
  const defs = new Map([["planner", def("planner", "m1")], ["worker", def("worker", "m1")], ["verifier", def("verifier", "m1")]]);
  const audits = async (action: string) => (await db.pool.query(`SELECT detail FROM wf.audit_log WHERE action = $1 ORDER BY id`, [action])).rows.map((r) => r.detail);

  it("observe: starts, reports the shared model and logs it", async () => {
    const r = await orchestrator({ definitions: defs }).preflight();
    expect(r.warnings).toEqual([
      'observe mode: verifier "verifier" uses the same model as writer "worker" (anthropic/m1)',
      // Add-on D: no person has locked a copy of the verifier's rules in this database yet.
      expect.stringMatching(/^no locked copy of the verifier's rules/),
    ]);
    expect((await audits("verifier_independence_observed")).length).toBeGreaterThan(0);
  });

  it("enforce: refuses to start, unless a person's override is given, which is logged", async () => {
    await q.setGateMode("verifier_independence", "enforce", "test: promoted by a person");
    try {
      await expect(orchestrator({ definitions: defs }).preflight()).rejects.toThrow(/refusing to start/);
      await orchestrator({ definitions: defs, independenceOverride: { approvedBy: "owner", note: "one priced model until M1" } }).preflight();
      expect(await audits("verifier_independence_override")).toEqual([expect.objectContaining({ approvedBy: "owner", note: "one priced model until M1" })]);
      await orchestrator({ definitions: new Map([["worker", def("worker", "m1")], ["verifier", def("verifier", "m2")]]) }).preflight();
    } finally {
      await q.setGateMode("verifier_independence", "observe", "test: back to observe");
    }
  });
});

describe("how it was verified", () => {
  it("each verdict of a task has a stamp with its gate, checks and versions", async () => {
    const { o, t, c } = await oneTask([{ text: "total", check: { type: "contains", value: "Total:" } }]);
    await q.submitOutput(c, "w", { status: "completed", result: "Total: 3" }, "trusted");
    await orchestrator().reviewPending(o);
    const s = await q.verificationStamps(t);
    expect(s).toEqual([expect.objectContaining({ outputVersion: 1, gate: "acceptance_checks", method: "acceptance_checks", decision: "pass", enforced: true, checks: [{ id: "c1", check: "contains" }] })]);
  });
});
