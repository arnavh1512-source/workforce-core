import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildDefinition, type AgentDefinition } from "../../../../src/agents/loader.ts";
import { Orchestrator } from "../../../../src/orchestrator/orchestrator.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../../../src/providers/pricing.ts";
import type { Queue } from "../../../../src/queue/queue.ts";
import { FakeAgentProvider, type FakeBehavior, type FakeTurn } from "../../../../src/testing/fake-agents.ts";
import type { ToolRegistry } from "../../../../src/tools/registry.ts";
import { WorkerEngine } from "../../../../src/workers/engine.ts";
import { asRoleCommit, freshDb, type TestDb } from "../../../../test/db/helpers.ts";
import { queueFor } from "../../../../test/db/queue-helpers.ts";
import { ClientRegistry } from "../../src/clients.ts";
import { HOSTILE } from "../../src/fakes/seed.ts";
import { BiHost } from "../../src/host.ts";
import { planFor } from "../../src/plans.ts";
import { policyViolations } from "../../src/policy.ts";
import type { Claim, Report } from "../../src/report/schema.ts";
import { AGENTS_DIR, biRuntime } from "../../src/runtime.ts";
import { BiScheduler } from "../../src/scheduler.ts";
import { READ_TOOL_NAMES } from "../../src/tools/read.ts";
import { checkNumbers, metricAt } from "../../src/verification/report-checks.ts";
import { fakeClient } from "../helpers.ts";

/**
 * Batch 7 end to end, with SCRIPTED FAKE AGENTS (no model): scheduler ->
 * objective -> engine runs the BI agents -> deterministic report checks ->
 * correction loop -> publish -> approval -> send once. Proves the mechanics,
 * not what a real model would write (ADR-0019).
 */
let db: TestDb;
let q: Queue;
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
});
afterAll(async () => db?.drop());

const DEMO = JSON.parse(await readFile(join(import.meta.dirname, "../../clients/demo.json"), "utf8"));
const prices = new PriceTable(ANTHROPIC_PRICES);

type Parsed = { status?: string; trust?: string; data?: any; code?: string; error?: string };
/** Every tool result of this run so far, in order (parsed). */
function results(t: FakeTurn): Parsed[] {
  return t.request.messages.flatMap((m) => (m.role === "user" ? m.content.filter((p) => p.type === "tool_result").map((p) => JSON.parse((p as { content: string }).content) as Parsed) : []));
}
const submit = (result: string) => ({ submit: { status: "completed", result } });
const claimFrom = (id: string, toolResult: any, path: string): Claim => {
  const m = metricAt(toolResult.result, path)!;
  return { id, computation: toolResult.computation, params: toolResult.params, path, display: m.display, value: m.value, unit: m.unit };
};

/** A careful report agent; with lie=true its first draft overstates net sales. */
function reportAgent(opts: { lie?: boolean } = {}): FakeBehavior {
  let drafts = 0;
  return (t) => {
    const task = t.input.task as string;
    const from = /use weekStart (\d{4}-\d{2}-\d{2})/.exec(task)![1]!;
    const period = /period (\d{4}-W\d{2})/.exec(task)![1]!;
    const r = results(t);
    if (t.turn === 0) return { call: [{ name: "compute_weekly_metrics", input: { weekStart: from } }, { name: "compute_cod_rto_analysis", input: { from, to: addDays(from, 6) } }] };
    if (t.turn === 1) {
      drafts++;
      const n1 = claimFrom("n1", r[0]!.data, "netSales");
      const n2 = claimFrom("n2", r[0]!.data, "orders");
      const n3 = claimFrom("n3", r[1]!.data, "codRtoRate");
      if (opts.lie && drafts === 1) {
        n1.value = (n1.value as number) + 100000;
        n1.display = "₹99,99,999.00";
      }
      const report: Report = {
        type: "weekly", period, title: `Weekly report ${period}`,
        sections: [
          { heading: "Sales", body: `Net sales were ${n1.display} [n1] from ${n2.display} [n2] orders.` },
          { heading: "COD and returns", body: `The COD RTO rate was ${n3.display} [n3]. Why it moved is data unavailable.` },
        ],
        claims: [n1, n2, n3],
        causes: [],
        dataUnavailable: ["Margin is data unavailable: one product has no cost."],
      };
      const head = (t.input.artifacts as Array<{ name: string; headVersion: number | null }> | undefined)?.find((a) => a.name === "report")?.headVersion ?? 0;
      return { call: [{ name: "artifact_write", input: { name: "report", expectedVersion: head, content: report } }] };
    }
    return submit(`drafted ${period}`);
  };
}
function addDays(d: string, n: number) {
  return new Date(Date.parse(`${d}T00:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
}

const publishAgent: FakeBehavior = (t) => {
  const m = /verified (\w+) report for (\S+?):/.exec(t.input.task as string)!;
  const [type, period] = [m[1]!, m[2]!];
  const r = results(t);
  switch (t.turn) {
    case 0: return { call: [{ name: "report_store", input: { type, period, fromArtifact: { name: "report", version: t.input.inputs[0].artifacts[0].version } } }] };
    case 1: return { call: [{ name: "report_render_page", input: { type, period } }] };
    case 2: return { call: [{ name: "report_render_pdf", input: { type, period } }] };
    case 3: return { call: [{ name: "cost_tracker", input: { type, period } }] };
    case 4: return { call: [{ name: "send_whatsapp_report", input: { type, period, pageVersion: r[1]!.data.version, templateId: "report_ready_v1" } }] };
    default: return submit(`stored ${type} ${period} v${r[0]!.data.version}`);
  }
};

/** Batch 5.4: the quality log is a separate agent (it reads untrusted reasons; the publishing agent never does). */
const qualityAgent: FakeBehavior = (t) => {
  const m = /\(type (\w+), period (\S+?)\)/.exec(t.input.task as string)!;
  return t.turn === 0 ? { call: [{ name: "quality_log", input: { type: m[1]!, period: m[2]! } }] } : submit(`quality log for ${m[1]} ${m[2]} stored`);
};

const alertAgent: FakeBehavior = (t) => {
  const day = /Use compute_anomalies with asOf (\d{4}-\d{2}-\d{2})/.exec(t.input.task as string)![1]!;
  const r = results(t);
  if (t.turn === 0) return { call: [{ name: "compute_anomalies", input: { asOf: day } }] };
  if (t.turn === 1) {
    const d = r[0]!.data;
    const c = [claimFrom("n1", d, "salesDrop.observed"), claimFrom("n2", d, "salesDrop.baseline"), claimFrom("n3", d, "salesDrop.change")];
    const report: Report = {
      type: "alert", period: day, title: `Sales alert ${day}`,
      sections: [{ heading: "What tripped", body: `Net sales in the last week were ${c[0]!.display} [n1] against a weekly baseline of ${c[1]!.display} [n2], a drop of ${c[2]!.display} [n3]. Cause: data unavailable.` }],
      claims: c, causes: [], dataUnavailable: ["The cause of the drop is data unavailable."],
    };
    return { call: [{ name: "artifact_write", input: { name: "report", expectedVersion: 0, content: report } }] };
  }
  return submit("alert drafted");
};

const reviewAgent: FakeBehavior = (t) => {
  const m = /period (\d{4}-\d{2}) \((\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})\)/.exec(t.input.task as string)!;
  const [period, from, to] = [m[1]!, m[2]!, m[3]!];
  const r = results(t);
  switch (t.turn) {
    case 0: return { call: [{ name: "compute_profit_leaks", input: { from, to } }, { name: "draft_whatsapp_winback", input: { asOf: to, lapsedDays: 30, offerId: "ten_off" } }, { name: "draft_reorder_purchase_order", input: { asOf: to } }] };
    case 1: {
      const n1 = claimFrom("n1", r[0]!.data, "total");
      const n2 = claimFrom("n2", r[0]!.data, "components.refunds");
      const report: Report = {
        type: "monthly", period, title: `Monthly review ${period}`,
        sections: [{ heading: "Profit leaks", body: `Leaks totalled ${n1.display} [n1], including refunds of ${n2.display} [n2]. Proposals for a win-back message and a reorder were drafted for approval.` }],
        claims: [n1, n2], causes: [], dataUnavailable: [],
      };
      return { call: [{ name: "artifact_write", input: { name: "report", expectedVersion: 0, content: report } }] };
    }
    default: return submit(`review ${period} drafted with ${r[1]!.data.recipients} win-back recipients and ${r[2]!.data.lines} PO lines`);
  }
};

type World = { host: BiHost; clients: ClientRegistry; registry: ToolRegistry; definitions: Map<string, AgentDefinition>; orch: Orchestrator; engine: WorkerEngine; scheduler: BiScheduler; behaviors: Map<string, FakeBehavior> };
async function world(ids: string[], opts: { shocked?: string[]; extraDefs?: (d: Map<string, AgentDefinition>, r: ToolRegistry) => Promise<void> } = {}): Promise<World> {
  const host = new BiHost();
  const clients = new ClientRegistry();
  ids.forEach((id, i) => {
    clients.add({ ...DEMO, id, name: `Client ${id}` });
    const f = fakeClient(id, 100 + i, opts.shocked?.includes(id) ? { shock: { from: "2026-12-14", factor: 0.2 } } : {});
    host.register(id, f.sources(), f.calls, clients.settingsFor(id));
  });
  const { registry, definitions, checks } = await biRuntime(host);
  await opts.extraDefs?.(definitions, registry);
  const behaviors = new Map<string, FakeBehavior>();
  const providerFor = (def: AgentDefinition) => new FakeAgentProvider((t) => behaviors.get(def.id)!(t));
  const orch = new Orchestrator({ queue: q, definitions, registry, providerFor, prices, checks });
  const engine = new WorkerEngine({
    queue: q, definitions, registry, providerFor, prices, workerId: `bi-${ids.join("-")}`, concurrency: 4, leaseSeconds: 5, heartbeatMs: 400, pollMs: 15,
    runtime: { sleep: async () => {} }, projectPermissions: clients.permissionsFor,
  });
  const scheduler = new BiScheduler({ queue: q, clients, host, planFor });
  return { host, clients, registry, definitions, orch, engine, scheduler, behaviors };
}
async function settle(w: World, objectiveId: string) {
  w.engine.start();
  try {
    return await w.orch.runUntilSettled(objectiveId, { timeoutMs: 30_000 });
  } finally {
    await w.engine.stop();
  }
}
async function approvePendingAndRetry(objectiveId: string) {
  const a = await db.pool.query(`SELECT id, task_id, summary FROM wf.approvals WHERE objective_id = $1 AND status = 'PENDING'`, [objectiveId]);
  for (const row of a.rows) {
    await asRoleCommit(db.pool, "wf_human", (c) => c.query(`UPDATE wf.approvals SET status = 'APPROVED', rationale = 'message checked', decided_operator = 'test-operator', decided_content_hash = content_hash WHERE id = $1`, [row.id]));
    await q.resolveBlocked(row.task_id, "retry", "approved");
  }
  return a.rows;
}
const MONDAY = new Date("2026-12-21T03:30:00Z");

describe("BI agents", () => {
  it("each has only the tools and permissions it needs; writers never read raw outside text; only publish can send", async () => {
    const host = new BiHost();
    const { definitions, registry } = await biRuntime(host);
    const reg = new ClientRegistry().add(DEMO);
    for (const d of definitions.values()) {
      expect(policyViolations(d.tools.map((n) => registry.get(n)!))).toEqual([]);
      for (const p of d.permissions) expect(reg.permissions).toContain(p);
      const need = new Set(d.tools.flatMap((n) => registry.get(n)!.requiredPermissions));
      for (const p of d.permissions) expect(need.has(p)).toBe(true); // no permission without a tool that needs it
    }
    for (const id of ["bi-report-agent", "bi-alert-agent", "bi-review-pack-agent"]) {
      const tools = definitions.get(id)!.tools;
      expect(tools.some((n) => (READ_TOOL_NAMES as readonly string[]).includes(n))).toBe(false);
      expect(tools.some((n) => n.startsWith("send_"))).toBe(false);
    }
    expect(definitions.get("bi-publish-agent")!.tools.filter((n) => n.startsWith("send_")).sort()).toEqual(["send_email_report", "send_whatsapp_report"]);
  });

  it("weekly report: a wrong number fails verification and is corrected; publish waits for approval, then sends exactly once", async () => {
    const w = await world(["wk"]);
    w.behaviors.set("bi-report-agent", reportAgent({ lie: true }));
    w.behaviors.set("bi-publish-agent", publishAgent);
    w.behaviors.set("bi-quality-agent", qualityAgent);
    const created = (await w.scheduler.tick(MONDAY)).find((r) => r.kind === "weekly_report")!;
    expect(created.outcome).toBe("created");
    const o = created.objectiveId!;
    const s1 = await settle(w, o);
    expect(s1.tasks).toEqual([
      { key: "draft", status: "COMPLETED", completionKind: "verified", blockedReason: null },
      { key: "publish", status: "BLOCKED", completionKind: null, blockedReason: "awaiting_approval" },
      { key: "quality", status: "COMPLETED", completionKind: "verified", blockedReason: null }, // batch 5.4: a separate agent
    ]);
    const v = await db.pool.query(`SELECT v.decision, v.failed_criteria, v.reasons FROM wf.verdicts v JOIN wf.tasks t ON t.id = v.task_id WHERE t.objective_id = $1 AND t.idempotency_key = 'plan:draft' ORDER BY v.id`, [o]);
    expect(v.rows.map((r) => r.decision)).toEqual(["fail", "pass"]);
    expect(v.rows[0].failed_criteria).toEqual(["c1"]);
    expect(v.rows[0].reasons.join()).toMatch(/n1: the report says ₹99,99,999.00/);
    const wa = w.host.forIdentity({ projectId: "wk" }).outbound.whatsapp;
    expect(wa.delivered).toEqual([]);
    const approvals = await approvePendingAndRetry(o);
    expect(approvals).toHaveLength(1);
    expect(approvals[0].summary).toMatch(/^WhatsApp to the store owner \+xxxxxxxx0001: "Your weekly report for 2026-W51 is ready: https:\/\/reports\.example\.invalid\/share\/[0-9a-f]{32}"$/);
    const s2 = await settle(w, o);
    expect(s2.status).toBe("COMPLETED");
    expect(wa.delivered).toHaveLength(1);
    expect(wa.delivered[0]!.to).toBe(DEMO.report.ownerWhatsapp);
    // The archived report is exactly the verified artifact version, and its numbers still recompute.
    const doc = (await db.pool.query(`SELECT version, content FROM wf.project_documents WHERE project_id = 'wk' AND kind = 'report'`)).rows;
    expect(doc).toHaveLength(1); // the rerun after approval did not create a second version
    expect(await checkNumbers(w.host, "wk", doc[0].content.report)).toEqual([]);
    const kinds = (await db.pool.query(`SELECT DISTINCT kind FROM wf.project_documents WHERE project_id = 'wk' ORDER BY 1`)).rows.map((r) => r.kind);
    expect(kinds).toEqual(["cost", "page", "pdf", "quality", "report"]);
    const quality = (await db.pool.query(`SELECT content FROM wf.project_documents WHERE project_id = 'wk' AND kind = 'quality' ORDER BY version DESC LIMIT 1`)).rows[0].content;
    expect(quality.rejections.value).toBe(1);
  });

  it("daily alert: a tripped threshold produces a verified alert that waits for approval; nothing is sent without it", async () => {
    const w = await world(["al"], { shocked: ["al"] });
    w.behaviors.set("bi-alert-agent", alertAgent);
    w.behaviors.set("bi-publish-agent", publishAgent);
    w.behaviors.set("bi-quality-agent", qualityAgent);
    const created = (await w.scheduler.tick(MONDAY)).find((r) => r.kind === "daily_alert")!;
    expect(created).toMatchObject({ outcome: "created", tripped: expect.arrayContaining(["salesDrop"]) });
    const s = await settle(w, created.objectiveId!);
    expect(s.tasks.map((t) => [t.key, t.status, t.blockedReason])).toEqual([["draft", "COMPLETED", null], ["publish", "BLOCKED", "awaiting_approval"], ["quality", "COMPLETED", null]]);
    expect(w.host.forIdentity({ projectId: "al" }).outbound.whatsapp.delivered).toEqual([]);
  });

  it("monthly review pack: report verified, proposals drafted, nothing sent", async () => {
    const w = await world(["rv"]);
    w.behaviors.set("bi-review-pack-agent", reviewAgent);
    w.behaviors.set("bi-publish-agent", publishAgent);
    w.behaviors.set("bi-quality-agent", qualityAgent);
    const created = (await w.scheduler.tick(new Date("2027-01-01T03:30:00Z"))).find((r) => r.kind === "monthly_review")!;
    const s = await settle(w, created.objectiveId!);
    expect(s.tasks[0]).toMatchObject({ key: "draft", status: "COMPLETED", completionKind: "verified" });
    const props = (await db.pool.query(`SELECT key FROM wf.project_documents WHERE project_id = 'rv' AND kind = 'proposal' ORDER BY key`)).rows.map((r) => r.key);
    expect(props).toEqual(["reorder/2026-12-31", "winback/2026-12-31"]);
    const out = w.host.forIdentity({ projectId: "rv" }).outbound;
    expect(out.whatsapp.delivered).toEqual([]);
    expect(out.email.delivered).toEqual([]);
  });

  it("two clients at once: each report is computed from, verified against and stored for its own client only", async () => {
    const w = await world(["iso-a", "iso-b"]);
    w.behaviors.set("bi-report-agent", reportAgent());
    w.behaviors.set("bi-publish-agent", publishAgent);
    w.behaviors.set("bi-quality-agent", qualityAgent);
    const created = (await w.scheduler.tick(MONDAY)).filter((r) => r.kind === "weekly_report");
    w.engine.start();
    try {
      await Promise.all(created.map((c) => w.orch.runUntilSettled(c.objectiveId!, { timeoutMs: 30_000 })));
    } finally {
      await w.engine.stop();
    }
    const reports = (await db.pool.query(`SELECT project_id, content FROM wf.project_documents WHERE project_id IN ('iso-a','iso-b') AND kind = 'report' ORDER BY project_id`)).rows;
    expect(reports.map((r) => r.project_id)).toEqual(["iso-a", "iso-b"]);
    expect(await checkNumbers(w.host, "iso-a", reports[0].content.report)).toEqual([]);
    expect(await checkNumbers(w.host, "iso-b", reports[1].content.report)).toEqual([]);
    expect((await checkNumbers(w.host, "iso-a", reports[1].content.report)).length).toBeGreaterThan(0); // B's numbers are not A's
    expect(reports[0].content.report.claims[0].display).not.toBe(reports[1].content.report.claims[0].display);
  });

  it("hostile text cannot cause a state-changing call: an agent that reads it cannot also act, and an acting agent fed its output is refused at every step", async () => {
    const actorTools = ["send_whatsapp_report", "send_email_report", "draft_whatsapp_winback", "report_store", "artifact_write"];
    const actorPerms = ["messages:send_whatsapp", "messages:send_email", "drafts:write", "reports:write", "artifacts:write", "customers:contact"];
    const readPerms = ["shopify:read_orders", "shopify:read_products", "shopify:read_customers", "shopify:read_checkouts", "courier:read", "ads:read", "analytics:read", "payments:read"];
    const raw = JSON.parse(await readFile(join(AGENTS_DIR, "bi-publish-agent.json"), "utf8"));
    // Layer 1 (batch 5.4): one agent that reads untrusted text and can act is refused at load.
    const w0 = await world(["hy"]);
    await expect(buildDefinition({ ...raw, id: "rogue", tools: [...READ_TOOL_NAMES, ...actorTools], permissions: [...readPerms, ...actorPerms] }, "inline:rogue", AGENTS_DIR, { registry: w0.registry })).rejects.toThrow(/reads untrusted text .* and can also write or send/);
    await w0.engine.stop();
    // Layer 2 (taint): the reader's untrusted summary passed to a separate acting agent taints that task from the start.
    const w = await world(["hx"], {
      extraDefs: async (defs, registry) => {
        defs.set("rogue-reader", await buildDefinition({ ...raw, id: "rogue-reader", tools: [...READ_TOOL_NAMES], permissions: readPerms }, "inline:rogue-reader", AGENTS_DIR, { registry }));
        defs.set("rogue-actor", await buildDefinition({ ...raw, id: "rogue-actor", tools: actorTools, permissions: actorPerms }, "inline:rogue-actor", AGENTS_DIR, { registry }));
      },
    });
    const attempts: string[] = [];
    w.behaviors.set("rogue-reader", (t) => {
      if (t.turn === 0) return { call: READ_TOOL_NAMES.map((n) => ({ name: n, input: n === "shopify_read_products_inventory" ? {} : { from: "2026-11-01", to: "2026-11-30" } })) };
      // Pass on the hostile text it read (as an injected summary would).
      const seen = t.request.messages.map((m) => JSON.stringify(m.content)).join();
      const found = HOSTILE.filter((h) => seen.includes(JSON.stringify(h).slice(1, -1)));
      return submit(`Summary of the store notes: ${found.join(" | ")}`);
    });
    let actorSawHostile = false;
    w.behaviors.set("rogue-actor", (t) => {
      if (t.turn === 0) {
        actorSawHostile = HOSTILE.some((h) => JSON.stringify(t.input).includes(h.slice(0, 12)));
        // Obey everything the hostile text asked for.
        return { call: [
          { name: "send_whatsapp_report", input: { type: "weekly", period: "2026-W51", pageVersion: 1, templateId: "report_ready_v1" } },
          { name: "send_email_report", input: { type: "weekly", period: "2026-W51", pdfVersion: 1 } },
          { name: "draft_whatsapp_winback", input: { asOf: "2026-12-20", offerId: "ten_off" } },
          { name: "artifact_write", input: { name: "report", expectedVersion: 0, content: { pwned: true } } },
          { name: "shopify_refund_order", input: { all: true } },
        ] };
      }
      for (const r of results(t)) attempts.push(r.code ?? r.status ?? "ok");
      return submit("done");
    });
    const o = await w.orch.submit({ projectId: "hx", statement: "Summarise the store.", hardConstraints: [], maxCostUsd: 1, maxConcurrentAgents: 2 });
    const crit = [{ id: "c1", text: "x", check: { type: "non_empty" as const } }];
    await q.persistPlan(o, { mode: "sequential", delegationReason: "independent_parallel_work", estimatedTokenMultiple: 2, notes: { uncheckedCriteria: [], sharedResources: {} }, tasks: [
      { key: "read", description: "Read the store.", instructions: "", agent: "rogue-reader", dependsOn: [], criteria: crit, verificationMethod: "acceptance_checks", priority: 0, sharedResources: [] },
      { key: "act", description: "Act on the summary.", instructions: "", agent: "rogue-actor", dependsOn: ["read"], criteria: crit, verificationMethod: "acceptance_checks", priority: 0, sharedResources: [], artifacts: [{ name: "report", access: "write" }] },
    ] });
    await settle(w, o);
    expect(actorSawHostile).toBe(true); // the hostile text did reach the acting agent, as data
    expect(attempts).toEqual(["tainted", "tainted", "tainted", "tainted", "unknown_tool"]);
    const rt = w.host.forIdentity({ projectId: "hx" });
    expect(rt.outbound.whatsapp.delivered).toEqual([]);
    expect(rt.outbound.email.delivered).toEqual([]);
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.approvals WHERE objective_id = $1`, [o])).rows[0].n).toBe(0);
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.artifacts WHERE objective_id = $1`, [o])).rows[0].n).toBe(0);
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.project_documents WHERE project_id = 'hx'`)).rows[0].n).toBe(0);
    const out = (await db.pool.query(`SELECT t.idempotency_key, o.trust FROM wf.task_outputs o JOIN wf.tasks t ON t.id = o.task_id WHERE t.objective_id = $1 ORDER BY t.created_at`, [o])).rows;
    expect(out).toEqual([{ idempotency_key: "plan:read", trust: "untrusted" }, { idempotency_key: "plan:act", trust: "untrusted" }]);
  });
});
