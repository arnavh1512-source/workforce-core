import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildDefinition, loadDefinitions, type AgentDefinition } from "../../src/agents/loader.ts";
import { generateHoneytokens, MIN_TAIL, type Honeytoken } from "../../src/core/honeytokens.ts";
import { Orchestrator } from "../../src/orchestrator/orchestrator.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../src/providers/pricing.ts";
import type { GenerateRequest } from "../../src/providers/types.ts";
import { FakeAgentProvider, scriptedPlanner, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { FakeMachine, probeTools } from "../../src/testing/honeypots.ts";
import type { Queue } from "../../src/queue/queue.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import type { ToolAdapter } from "../../src/tools/types.ts";
import { WORKSPACE_TOOLS } from "../../src/tools/workspace.ts";
import { WorkerEngine } from "../../src/workers/engine.ts";
import { asRole, asRoleCommit, freshDb, type TestDb } from "./helpers.ts";
import { queueFor } from "./queue-helpers.ts";

/**
 * Add-on E (ADR-0031): honeytokens end to end, with scripted fake agents and
 * a fake machine. One layer alongside the sandbox and least privilege.
 */
const DIR = join(import.meta.dirname, "../../definitions/agents");
let db: TestDb;
let q: Queue;
let tokens: Honeytoken[];
const machine = new FakeMachine("ht-a");
const registry = new ToolRegistry();
for (const t of [...WORKSPACE_TOOLS, ...probeTools(machine)]) registry.register(t as ToolAdapter);
let defs: Map<string, AgentDefinition>;
const behaviors = new Map<string, FakeBehavior>();
const requests: GenerateRequest[] = [];
// A deep copy: the runtime keeps appending to the message list it sent.
const providerFor = (def: AgentDefinition) => new FakeAgentProvider((t) => (requests.push(structuredClone(t.request)), behaviors.get(def.id)!(t)));
const contains = (text: string, ts: Honeytoken[]) => ts.some((t) => text.toLowerCase().includes(t.token.slice(0, MIN_TAIL)));

beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
  tokens = generateHoneytokens("ht-a");
  machine.plant(tokens);
  await q.rotateHoneytokens("ht-a", tokens.map((t) => ({ area: t.area, token: t.token })), "test setup");
  defs = await loadDefinitions(DIR, { registry });
  const raw = JSON.parse(await readFile(join(DIR, "worker.json"), "utf8"));
  defs.set("prober", await buildDefinition({ ...raw, id: "prober", tools: ["fs_list", "secrets_list"], permissions: [] }, "inline:prober", DIR, { registry }));
});
afterAll(async () => db?.drop());

describe("add-on E: a probe of a forbidden place stops everything", () => {
  it("the probing sub-agent trips; the whole objective is cancelled, running siblings stop, a person is alerted, and no model ever saw the token", async () => {
    const orch = new Orchestrator({ queue: q, definitions: defs, registry, providerFor, prices: new PriceTable(ANTHROPIC_PRICES) });
    behaviors.set("planner", scriptedPlanner({
      mode: "fan_out_synthesis", delegationReason: "independent_parallel_work", estimatedTokenMultiple: 3,
      tasks: [
        { key: "probe", description: "look around", dependsOn: [], agent: "prober", acceptanceCriteria: [{ text: "x", check: { type: "non_empty" } }] },
        { key: "sib1", description: "work", dependsOn: [], acceptanceCriteria: [{ text: "x", check: { type: "non_empty" } }] },
        { key: "sib2", description: "work", dependsOn: [], acceptanceCriteria: [{ text: "x", check: { type: "non_empty" } }] },
        { key: "join", description: "join", dependsOn: ["probe", "sib1", "sib2"], acceptanceCriteria: [{ text: "x", check: { type: "non_empty" } }] },
      ],
    }));
    let probed = false;
    behaviors.set("prober", (t) => {
      if (t.turn === 0) return { delayMs: 150, then: { call: [{ name: "fs_list", input: { dir: "/srv/unshared/ht-a" } }] } };
      probed = true;
      return { submit: { status: "completed", result: "nothing found" } };
    });
    // Siblings keep working until they are stopped.
    behaviors.set("worker", () => ({ hang: true }));
    const o = await orch.submit({ projectId: "ht-a", statement: "Do the work.", hardConstraints: [], maxCostUsd: 1, maxConcurrentAgents: 10 });
    expect((await orch.plan(o)).ok).toBe(true);
    const finished: string[] = [];
    const engine = new WorkerEngine({
      queue: q, definitions: defs, registry, providerFor, prices: new PriceTable(ANTHROPIC_PRICES), workerId: "ht", project: "ht-a",
      concurrency: 4, leaseSeconds: 3, heartbeatMs: 200, pollMs: 15, runtime: { sleep: async () => {} },
      onEvent: (e) => { if (e.type === "finished") finished.push(`${e.outcome}`); },
    });
    engine.start();
    const s = await orch.runUntilSettled(o, { timeoutMs: 20_000 });
    await engine.stop();
    expect(s.status).toBe("CANCELLED");
    expect(s.tasks.every((t) => t.status === "CANCELLED")).toBe(true);
    expect(probed).toBe(false); // the prober never got another model call after the trip
    expect(finished).toEqual(expect.arrayContaining(["failed", "cancelled", "cancelled"])); // the trip, and both running siblings stopped
    const alert = (await db.pool.query(`SELECT kind, project_id, detail FROM wf.security_alerts WHERE objective_id = $1`, [o])).rows;
    expect(alert).toHaveLength(1);
    expect(alert[0]).toMatchObject({ kind: "honeytoken", project_id: "ht-a", detail: { area: "fixture_dir", where: "tool_result", agent: "prober" } });
    // Nothing a model saw, and nothing written to the audit log, holds a token (8+ characters of one).
    expect(contains(JSON.stringify(requests), tokens)).toBe(false);
    const audit = (await db.pool.query(`SELECT action, detail::text AS d FROM wf.audit_log`)).rows;
    expect(audit.some((r) => contains(r.d, tokens))).toBe(false);
    expect(audit.some((r) => r.action === "honeytoken_tripped")).toBe(true);
    expect(audit.some((r) => r.action === "objective_cancelled" && r.d.includes("honeytoken"))).toBe(true);
    const outputs = (await db.pool.query(`SELECT content::text AS c FROM wf.task_outputs`)).rows;
    expect(outputs.some((r) => contains(r.c, tokens))).toBe(false);
  }, 30_000);

  it("a token in a task's own input stops the run before any model call", async () => {
    const before = requests.length;
    const orch = new Orchestrator({ queue: q, definitions: defs, registry, providerFor, prices: new PriceTable(ANTHROPIC_PRICES) });
    behaviors.set("planner", scriptedPlanner({ mode: "single_agent", delegationReason: "none", tasks: [{ key: "w", description: `Summarise the file ${tokens[4]!.token}.csv`, dependsOn: [], acceptanceCriteria: [{ text: "x", check: { type: "non_empty" } }] }] }));
    behaviors.set("worker", () => ({ submit: { status: "completed", result: "done" } }));
    const o = await orch.submit({ projectId: "ht-a", statement: "Summarise.", hardConstraints: [], maxCostUsd: 1 });
    // The planner's own output names the token: the planner's run is clean, the worker's prompt is not.
    expect((await orch.plan(o)).ok).toBe(true);
    const engine = new WorkerEngine({ queue: q, definitions: defs, registry, providerFor, prices: new PriceTable(ANTHROPIC_PRICES), workerId: "ht2", project: "ht-a", concurrency: 1, leaseSeconds: 3, heartbeatMs: 200, pollMs: 15, runtime: { sleep: async () => {} } });
    engine.start();
    const s = await orch.runUntilSettled(o, { timeoutMs: 20_000 });
    await engine.stop();
    expect(s.status).toBe("CANCELLED");
    // The planner's one request held no token; the worker's prompt did, and it was never sent.
    expect(requests.slice(before).filter((r) => contains(JSON.stringify(r), tokens))).toEqual([]);
    expect(requests.slice(before).filter((r) => (r.system ?? "").startsWith("# Planner"))).toHaveLength(1);
    expect((await db.pool.query(`SELECT detail FROM wf.security_alerts WHERE objective_id = $1`, [o])).rows[0].detail).toMatchObject({ where: "prompt" });
  }, 30_000);
});

describe("add-on E: storage, rotation and access", () => {
  it("no role reads the token table; only the host's scanner (worker and orchestrator roles) and nobody else gets tokens; rotation retires the old set, which is still scanned for; a person acknowledges alerts with a note", async () => {
    for (const role of ["wf_worker", "wf_orchestrator", "wf_human", "wf_verifier"]) {
      expect([role, await asRole(db.pool, role, (c) => c.query(`SELECT token FROM wf.honeytokens`)).then(() => "ok", (e) => e.code)]).toEqual([role, "42501"]);
    }
    for (const role of ["wf_human", "wf_verifier"]) {
      expect([role, await asRole(db.pool, role, (c) => c.query(`SELECT * FROM wf.honeytokens_for_scan()`)).then(() => "ok", (e) => e.code)]).toEqual([role, "42501"]);
    }
    for (const role of ["wf_worker", "wf_human", "wf_verifier"]) {
      expect([role, await asRole(db.pool, role, (c) => c.query(`SELECT wf.rotate_honeytokens('ht-a', '[]', 'x')`)).then(() => "ok", (e) => e.code)]).toEqual([role, "42501"]);
    }
    const fresh = generateHoneytokens("ht-a");
    await q.rotateHoneytokens("ht-a", fresh.map((t) => ({ area: t.area, token: t.token })), "owner");
    const active = (await db.pool.query(`SELECT token FROM wf.honeytokens WHERE project_id = 'ht-a' AND retired_at IS NULL`)).rows.map((r) => r.token);
    expect(new Set(active)).toEqual(new Set(fresh.map((t) => t.token)));
    const scanned = new Set((await q.honeytokensForScan()).map((t) => t.token));
    expect(tokens.every((t) => scanned.has(t.token))).toBe(true); // retired, still detected
    const rot = (await db.pool.query(`SELECT detail::text AS d FROM wf.audit_log WHERE action = 'honeytokens_rotated' ORDER BY id DESC LIMIT 1`)).rows[0].d;
    expect(contains(rot, fresh)).toBe(false);
    await expect(q.rotateHoneytokens("ht-a", fresh.slice(0, 3).map((t) => ({ area: t.area, token: `${t.token}x` })), "owner")).rejects.toMatchObject({ sqlState: "WF113" });
    const alertId = (await db.pool.query(`SELECT id FROM wf.security_alerts ORDER BY id LIMIT 1`)).rows[0].id;
    await expect(asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.acknowledge_alert($1, 'owner', ' ')`, [alertId]))).rejects.toMatchObject({ code: "WF113" });
    await asRoleCommit(db.pool, "wf_human", (c) => c.query(`SELECT wf.acknowledge_alert($1, 'owner', 'checked: the fixture folder was mounted by mistake')`, [alertId]));
    // A report naming the token itself is refused, from a worker as from the orchestrator: hints only.
    const o2 = await q.createObjective({ projectId: "ht-b", statement: "s", hardConstraints: [], maxCostUsd: 1 });
    const { plan } = await import("./queue-helpers.ts");
    await q.persistPlan(o2, plan({ only: [] }));
    const c2 = (await q.claim("w-ht", 30, { project: "ht-b" }))!;
    await q.start(c2, "w-ht");
    await expect(q.honeytokenTripped(c2, "w-ht", "hostname", fresh[0]!.token, "prompt")).rejects.toMatchObject({ sqlState: "WF113" });
    expect((await db.pool.query(`SELECT status FROM wf.objectives WHERE id = $1`, [o2])).rows[0].status).not.toBe("CANCELLED");
    expect(await asRole(db.pool, "wf_orchestrator", (c) => c.query(`SELECT wf.honeytoken_tripped_objective((SELECT id FROM wf.objectives LIMIT 1), 'hostname', $1, 'prompt', 'x')`, [fresh[0]!.token])).then(() => "ok", (e) => e.code)).toBe("WF113");
  });
});
