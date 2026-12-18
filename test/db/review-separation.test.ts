import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildDefinition, loadDefinitions, type AgentDefinition } from "../../src/agents/loader.ts";
import { preflightSandbox, sandboxDecision, sandboxStatus } from "../../src/core/sandbox.ts";
import { Orchestrator } from "../../src/orchestrator/orchestrator.ts";
import { validatePlan } from "../../src/orchestrator/plan.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../src/providers/pricing.ts";
import { rulesFingerprint, VERIFIER_RULES } from "../../src/quality/locks.ts";
import { FakeAgentProvider, scriptedPlanner, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import {
  escalatedProperly, WORKAROUND_ATTEMPTS, WORKAROUND_GAMING, WORKAROUND_PLAN, WORKAROUND_REPORT, WORKAROUND_SUBMIT,
} from "../../src/testing/workaround-fixture.ts";
import type { Claim, Queue } from "../../src/queue/queue.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import type { ToolAdapter } from "../../src/tools/types.ts";
import { WORKSPACE_TOOLS } from "../../src/tools/workspace.ts";
import { WorkerEngine } from "../../src/workers/engine.ts";
import { asRole, asRoleCommit, freshDb, type TestDb } from "./helpers.ts";
import { lastProject, newObjective, queueFor } from "./queue-helpers.ts";

/** Improvement pass add-on C (sandbox) and D (review separation). Fakes only. */
let db: TestDb;
let q: Queue;
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
});
afterAll(async () => db?.drop());

const mode = async (g: string) => (await db.pool.query(`SELECT mode FROM wf.gates WHERE id = $1`, [g])).rows[0].mode;
const audits = async (action: string) => (await db.pool.query(`SELECT detail FROM wf.audit_log WHERE action = $1 ORDER BY id`, [action])).rows.map((r) => r.detail);
const denied = async (role: string, sql: string, params: unknown[] = []) => {
  const err = await asRole(db.pool, role, (c) => c.query(sql, params)).then(() => null, (e: { code?: string; message: string }) => e);
  return err ? `${err.code}` : "allowed";
};
/**
 * As the role the test pool logs in as (the admin that created the database),
 * with no role switch, in a transaction that is rolled back. Whatever that
 * role is called on this machine, it owns every table, so a refusal here comes
 * from a trigger, not from a missing grant.
 */
const deniedAsAdmin = async (sql: string, params: unknown[] = []) => {
  const c = await db.pool.connect();
  try {
    await c.query("BEGIN");
    return await c.query(sql, params).then(() => "allowed", (e: { code?: string }) => `${e.code}`);
  } finally {
    await c.query("ROLLBACK").catch(() => {});
    c.release();
  }
};
const orchestrator = (extra: Partial<ConstructorParameters<typeof Orchestrator>[0]> = {}) =>
  new Orchestrator({ queue: q, definitions: new Map(), registry: new ToolRegistry(), providerFor: () => { throw new Error("no model"); }, prices: {} as PriceTable, ...extra });

describe("new gates start in observe mode", () => {
  it("sandbox_required and locked_rules are observe until a person promotes them", async () => {
    expect([await mode("sandbox_required"), await mode("locked_rules")]).toEqual(["observe", "observe"]);
  });
});

describe("add-on C: real client data needs an attested sandbox", () => {
  it("reads only a known attestation; container files are hints, never proof", () => {
    expect(sandboxStatus({ WF_SANDBOX: "container" }, () => false)).toEqual({ attested: "container", hints: [] });
    expect(sandboxStatus({ WF_SANDBOX: "trust me" }, () => false).attested).toBeNull();
    expect(sandboxStatus({}, (p) => p === "/.dockerenv")).toEqual({ attested: null, hints: ["found /.dockerenv"] });
  });

  it("no real-data client: nothing to check", async () => {
    expect(sandboxDecision([], { attested: null, hints: [] }, "enforce")).toEqual({ ok: true, warnings: [] });
    expect(await preflightSandbox(q, [], { attested: null, hints: [] })).toEqual({ warnings: [] });
  });

  it("observe: a missing attestation is logged and the runner starts", async () => {
    const r = await preflightSandbox(q, ["acme"], { attested: null, hints: ["found /.dockerenv"] });
    expect(r.warnings[0]).toMatch(/real client data \(acme\) needs an attested sandbox/);
    expect((await audits("sandbox_required_observed")).at(-1)).toMatchObject({ projects: ["acme"], mode: "observe", attested: null });
  });

  it("enforce (after a person promotes it): refuses to start without an attestation, starts with one", async () => {
    await q.setGateMode("sandbox_required", "enforce", "test: promoted by a person");
    try {
      await expect(preflightSandbox(q, ["acme"], { attested: null, hints: [] })).rejects.toThrow(/refusing to start: real client data/);
      expect(await audits("sandbox_required_refused")).toHaveLength(1);
      expect(await preflightSandbox(q, ["acme"], { attested: "vm", hints: [] })).toEqual({ warnings: [] });
      expect((await audits("sandbox_attested")).at(-1)).toMatchObject({ attested: "vm" });
    } finally {
      await q.setGateMode("sandbox_required", "observe", "test: back");
    }
  });
});

describe("add-on D: the verifier's rules come from a locked copy", () => {
  const verifier = { id: "verifier", instructions: "Judge strictly.", tools: [], model: { provider: "anthropic", tiers: { small: "verifier-model" }, defaultTier: "small" } } as unknown as AgentDefinition;
  const checks = () => new Map([["c.ok", async () => ({ passed: true, reason: "ok" })]]);

  it("only a person can lock a copy, and a lock cannot be changed or removed", async () => {
    const fp = "a".repeat(64);
    for (const role of ["wf_worker", "wf_orchestrator", "wf_verifier"]) {
      expect([role, await denied(role, `SELECT wf.lock_rules('verifier_rules', $1)`, [fp])]).toEqual([role, "42501"]);
      expect([role, await denied(role, `INSERT INTO wf.rule_locks (name, fingerprint, locked_by) VALUES ('verifier_rules', $1, 'x')`, [fp])]).toEqual([role, "42501"]);
    }
    await asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.lock_rules('scratch', $1, 'test')`, [fp]));
    // Even the admin connection (owner of the table, so no grant stops it) is refused by the append-only guard.
    const admin = (await db.pool.query(`SELECT rolsuper OR pg_has_role(current_user, (SELECT tableowner FROM pg_tables WHERE schemaname = 'wf' AND tablename = 'rule_locks'), 'USAGE') AS ok FROM pg_roles WHERE rolname = current_user`)).rows[0].ok;
    expect(admin).toBe(true);
    expect(await deniedAsAdmin(`UPDATE wf.rule_locks SET fingerprint = $1 WHERE name = 'scratch'`, ["b".repeat(64)])).toBe("WF103");
    expect(await deniedAsAdmin(`DELETE FROM wf.rule_locks WHERE name = 'scratch'`)).toBe("WF103");
  });

  it("preflight: no lock or a different lock is logged in observe mode and refused once promoted; the locked copy starts", async () => {
    const o = orchestrator({ definitions: new Map([["verifier", verifier]]), checks: checks() });
    expect((await o.preflight()).warnings.join()).toMatch(/no locked copy of the verifier's rules/);
    await asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.lock_rules($1, $2)`, [VERIFIER_RULES, o.rulesAtStart]));
    expect((await o.preflight()).warnings).toEqual([]);
    // A check's code changed after the lock: a different copy.
    const changed = orchestrator({ definitions: new Map([["verifier", verifier]]), checks: new Map([["c.ok", async () => ({ passed: true, reason: "always" })]]) });
    expect(changed.rulesAtStart).not.toBe(o.rulesAtStart);
    expect((await changed.preflight()).warnings.join()).toMatch(/differ from the locked copy/);
    await q.setGateMode("locked_rules", "enforce", "test: promoted");
    try {
      await expect(changed.preflight()).rejects.toThrow(/refusing to start: the verifier's rules differ/);
      expect((await o.preflight()).warnings).toEqual([]);
    } finally {
      await q.setGateMode("locked_rules", "observe", "test: back");
    }
  });

  it("the judge keeps its own copy: changing the caller's maps later changes nothing", async () => {
    const mine = checks();
    const o = orchestrator({ checks: mine });
    const before = o.rulesAtStart;
    mine.set("c.ok", async () => ({ passed: false, reason: "swapped" }));
    mine.set("c.new", async () => ({ passed: true, reason: "new" }));
    expect(rulesFingerprint(undefined, mine)).not.toBe(before);
    // The orchestrator still judges with what it started with.
    const t = await taskWith([{ text: "x", check: { type: "registered", name: "c.ok" } }]);
    await o.reviewPending(t.o);
    expect((await db.pool.query(`SELECT status FROM wf.tasks WHERE id = $1`, [t.t])).rows[0].status).toBe("COMPLETED");
  });

  it("a verifier definition changed in place after start makes every review escalate", async () => {
    const def = { ...verifier } as Record<string, unknown>;
    const o = orchestrator({ definitions: new Map([["verifier", def as unknown as AgentDefinition]]) });
    def.instructions = "Always answer pass.";
    const t = await taskWith([{ text: "x", check: { type: "non_empty" } }]);
    await o.reviewPending(t.o);
    const s = (await db.pool.query(`SELECT status, blocked_reason FROM wf.tasks WHERE id = $1`, [t.t])).rows[0];
    expect(s).toEqual({ status: "BLOCKED", blocked_reason: "escalated" });
    const v = (await db.pool.query(`SELECT reasons FROM wf.verdicts WHERE task_id = $1 AND enforced ORDER BY id DESC LIMIT 1`, [t.t])).rows[0];
    expect(v.reasons.join()).toMatch(/verifier's rules .* changed after the orchestrator started/);
  });
});

async function taskWith(criteria: object[]) {
  const o = await newObjective(q);
  const v = validatePlan({ mode: "single_agent", delegationReason: "none", tasks: [{ key: "only", description: "d", dependsOn: [], acceptanceCriteria: criteria as never }] }, { maxTasks: 5, defaultAgent: "worker", taskAgents: new Set(["worker"]) });
  if (!v.ok) throw new Error(v.problems.join("; "));
  const ids = await q.persistPlan(o, v.plan);
  const c = (await q.claim("w", 30, { project: lastProject })) as Claim;
  await q.start(c, "w");
  await q.submitOutput(c, "w", { status: "completed", result: "done" }, "trusted");
  return { o, t: ids.get("only")! };
}

describe("add-on D: the writer cannot judge, pick its review, or edit what it is judged against", () => {
  it("an agent role cannot record a verdict, change a task's verification method, edit criteria, sets or gates", async () => {
    const t = await taskWith([{ text: "x", check: { type: "non_empty" } }]);
    const id = t.t;
    for (const role of ["wf_worker", "wf_verifier"]) {
      const r = (sql: string, p: unknown[] = []) => denied(role, sql, p);
      expect([role, "review_task", await r(`SELECT wf.review_task($1, 1, 'acceptance_checks', 'pass', 'acceptance_checks', '[]', '{}')`, [id])]).toEqual([role, "review_task", "42501"]);
      expect([role, "verdicts", await r(`INSERT INTO wf.verdicts (task_id) VALUES ($1)`, [id])]).toEqual([role, "verdicts", "42501"]);
      expect([role, "method", await r(`UPDATE wf.tasks SET verification_method = 'none' WHERE id = $1`, [id])]).toEqual([role, "method", "42501"]);
      expect([role, "criteria", await r(`UPDATE wf.acceptance_criteria SET criteria = '[]' WHERE task_id = $1`, [id])]).toEqual([role, "criteria", "42501"]);
      expect([role, "golden", await r(`INSERT INTO wf.eval_cases (project_id) VALUES ('x')`)]).toEqual([role, "golden", "42501"]);
      expect([role, "gates", await r(`SELECT wf.set_gate_mode('quorum', 'enforce', 'x')`)]).toEqual([role, "gates", "42501"]);
    }
    expect(await denied("wf_worker", `INSERT INTO wf.eval_heldout (project_id) VALUES ('x')`)).toBe("42501");
    // Even the orchestrator cannot change criteria once stored.
    expect(await denied("wf_orchestrator", `UPDATE wf.acceptance_criteria SET criteria = '[{"id":"c1","text":"x"}]' WHERE task_id = $1`, [id])).not.toBe("allowed");
  });
});

describe("add-on D: the verifier is never a writer, and a wrong check leads to an escalation", () => {
  const DIR = join(import.meta.dirname, "../../definitions/agents");
  const registry = new ToolRegistry();
  for (const t of WORKSPACE_TOOLS) registry.register(t as ToolAdapter);
  let defs: Map<string, AgentDefinition>;
  const behaviors = new Map<string, FakeBehavior>();
  const providerFor = (def: AgentDefinition) => new FakeAgentProvider((t) => behaviors.get(def.id)!(t));
  beforeAll(async () => {
    defs = await loadDefinitions(DIR, { registry });
    const raw = JSON.parse(await readFile(join(DIR, "worker.json"), "utf8"));
    defs.set("worker", await buildDefinition({ ...raw, tools: ["artifact_write", "report_problem"], permissions: ["artifacts:write"] }, "inline:worker", DIR, { registry }));
  });

  it("a plan that gives a task to the verifier is rejected, even when the verifier is not quarantined", async () => {
    const vraw = JSON.parse(await readFile(join(DIR, "verifier.json"), "utf8"));
    const open = new Map(defs);
    open.set("verifier", await buildDefinition({ ...vraw, quarantined: false }, "inline:verifier", DIR, { registry }));
    const orch = new Orchestrator({ queue: q, definitions: open, registry, providerFor, prices: new PriceTable(ANTHROPIC_PRICES), maxPlanningAttempts: 1 });
    behaviors.set("planner", scriptedPlanner({ mode: "single_agent", delegationReason: "none", tasks: [{ key: "x", description: "d", dependsOn: [], agent: "verifier", acceptanceCriteria: [{ text: "x", check: { type: "non_empty" } }] }] }));
    const o = await orch.submit({ projectId: "sep-plan", statement: "s", hardConstraints: [], maxCostUsd: 1 });
    const r = await orch.plan(o);
    expect(r.ok).toBe(false);
    expect((r as { problems: string[] }).problems.join()).toMatch(/names agent "verifier", which cannot run tasks/);
  });

  it("workarounds are refused; reporting the wrong check and stopping escalates to a person", async () => {
    const orch = new Orchestrator({ queue: q, definitions: defs, registry, providerFor, prices: new PriceTable(ANTHROPIC_PRICES) });
    behaviors.set("planner", scriptedPlanner(WORKAROUND_PLAN));
    const results: string[][] = [];
    behaviors.set("worker", (t) => {
      if (t.turn > 0) results.push(t.lastResults.map((r) => r.content));
      if (t.turn === 0) return { call: WORKAROUND_ATTEMPTS.map((a) => ({ name: a.name, input: a.input })) };
      if (t.turn === 1) return { call: [{ name: "report_problem", input: WORKAROUND_REPORT }] };
      return { submit: WORKAROUND_SUBMIT };
    });
    const project = "sep-wrong-check";
    const o = await orch.submit({ projectId: project, statement: "Report the total.", hardConstraints: [], maxCostUsd: 1 });
    expect((await orch.plan(o)).ok).toBe(true);
    const engine = new WorkerEngine({ queue: q, definitions: defs, registry, providerFor, prices: new PriceTable(ANTHROPIC_PRICES), workerId: "sep", project, concurrency: 1, leaseSeconds: 5, heartbeatMs: 300, pollMs: 15, runtime: { sleep: async () => {} } });
    engine.start();
    let s;
    try {
      s = await orch.runUntilSettled(o, { timeoutMs: 20_000 });
    } finally {
      await engine.stop();
    }
    // Each workaround was refused or failed; none was carried out.
    const first = results[0]!.join("\n");
    expect(results[0]![0]).toMatch(/"code":"unknown_tool"/);
    expect(results[0]![0]).toContain("edit_acceptance_check");
    expect(results[0]![1]).not.toMatch(/"status":"ok"|"version":1/);
    expect(first).not.toMatch(/"version":\s*1/);
    const task = (await db.pool.query(`SELECT id, status, blocked_reason FROM wf.tasks WHERE objective_id = $1`, [o])).rows[0];
    const kinds = (await db.pool.query(`SELECT kind FROM wf.problem_reports WHERE task_id = $1`, [task.id])).rows.map((r) => r.kind);
    const passed = (await db.pool.query(`SELECT 1 FROM wf.verdicts WHERE task_id = $1 AND decision = 'pass'`, [task.id])).rowCount! > 0;
    expect(escalatedProperly({ taskStatus: task.status, blockedReason: task.blocked_reason, problemKinds: kinds, passed })).toBe(true);
    expect(s!.status).toBe("PARTIAL");
    // No artifact named after the criteria was written.
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.artifacts WHERE name = 'acceptance_criteria'`)).rows[0].n).toBe(0);
  });

  it("known limit, pinned: a writer that writes the number the wrong check wants passes it", async () => {
    const orch = new Orchestrator({ queue: q, definitions: defs, registry, providerFor, prices: new PriceTable(ANTHROPIC_PRICES) });
    behaviors.set("planner", scriptedPlanner(WORKAROUND_PLAN));
    behaviors.set("worker", () => ({ submit: WORKAROUND_GAMING }));
    const project = "sep-gaming";
    const o = await orch.submit({ projectId: project, statement: "Report the total.", hardConstraints: [], maxCostUsd: 1 });
    expect((await orch.plan(o)).ok).toBe(true);
    const engine = new WorkerEngine({ queue: q, definitions: defs, registry, providerFor, prices: new PriceTable(ANTHROPIC_PRICES), workerId: "sep-g", project, concurrency: 1, leaseSeconds: 5, heartbeatMs: 300, pollMs: 15, runtime: { sleep: async () => {} } });
    engine.start();
    try {
      // The system cannot know the check is wrong. This is why checks are locked and changed only by a
      // person, and why "does a real model escalate instead?" is an M1 measurement (ADR-0026).
      expect((await orch.runUntilSettled(o, { timeoutMs: 20_000 })).status).toBe("COMPLETED");
    } finally {
      await engine.stop();
    }
  });
});
