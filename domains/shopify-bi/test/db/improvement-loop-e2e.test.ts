import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { AgentDefinition } from "../../../../src/agents/loader.ts";
import { Orchestrator } from "../../../../src/orchestrator/orchestrator.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../../../src/providers/pricing.ts";
import type { Queue } from "../../../../src/queue/queue.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../../../src/testing/fake-agents.ts";
import { WorkerEngine } from "../../../../src/workers/engine.ts";
import { asRoleCommit, freshDb, type TestDb } from "../../../../test/db/helpers.ts";
import { queueFor } from "../../../../test/db/queue-helpers.ts";
import { ClientRegistry } from "../../src/clients.ts";
import { BiHost } from "../../src/host.ts";
import { ImprovementLoop } from "../../src/improve/loop.ts";
import { RULE_TEXT } from "../../src/improve/wording.ts";
import { planFor } from "../../src/plans.ts";
import type { Claim, Report } from "../../src/report/schema.ts";
import { biRuntime } from "../../src/runtime.ts";
import { BiScheduler } from "../../src/scheduler.ts";
import { metricAt } from "../../src/verification/report-checks.ts";
import { fakeClient } from "../helpers.ts";

/**
 * The bounded self-improvement loop, end to end (batch 6; ADR-0026), with the
 * real orchestrator, engine, scheduler and report checks, and fake agents. The
 * fake report agent makes a recorded kind of mistake unless the guidance in
 * its system prompt carries the matching rule: that is how an applied change
 * reaches it, exactly as it would reach a model. Numbers measure the wiring.
 */
const DEMO = JSON.parse(await readFile(join(import.meta.dirname, "../../clients/demo.json"), "utf8"));
const prices = new PriceTable(ANTHROPIC_PRICES);
let db: TestDb;
let q: Queue;
beforeAll(async () => {
  db = await freshDb();
  q = queueFor(db);
});
afterAll(async () => db?.drop());

/** How each client's report agent misbehaves: the mistake it makes without the matching guidance. */
const mistakes = new Map<string, "cause" | "uncited" | "wrong_always" | "none">();
const submit = (result: string) => ({ submit: { status: "completed", result } });
const reportAgent: FakeBehavior = (t) => {
  const task = t.input.task as string;
  const client = /for Client (\w+)/.exec(task)![1]!;
  const weekStart = /use weekStart (\d{4}-\d{2}-\d{2})/.exec(task)![1]!;
  const period = /period (\d{4}-W\d{2})/.exec(task)![1]!;
  if (t.turn === 0) return { call: [{ name: "compute_weekly_metrics", input: { weekStart } }] };
  if (t.turn === 1) {
    const r = JSON.parse(t.lastResults[0]!.content);
    const claims: Claim[] = [];
    const sentences: string[] = [];
    for (const [path, label] of [["orders", "Orders:"], ["netSales", "Net sales:"]] as const) {
      const m = metricAt(r.data.result, path)!;
      const id = `n${claims.length + 1}`;
      claims.push({ id, computation: r.data.computation, params: r.data.params, path, display: m.display, value: m.value, unit: m.unit });
      sentences.push(`${label} ${m.display} [${id}].`);
    }
    const system = t.request.system ?? "";
    const feedback = Array.isArray(t.input.feedback);
    const mode = mistakes.get(client) ?? "none";
    let body = sentences.join(" ");
    if (!feedback) {
      if (mode === "cause" && !system.includes(RULE_TEXT.unsupported_cause)) body += " Sales fell because of the festival.";
      if (mode === "uncited" && !system.includes(RULE_TEXT.uncited_number)) body += " Repeat customers rose to 42.";
      if (mode === "wrong_always") claims[0] = { ...claims[0]!, display: `${claims[0]!.display}0`, value: (claims[0]!.value as number) + 1 };
      if (mode === "wrong_always") body = body.replace(/\[n1\]/, "[n1]").replace(`${(claims[0]!.display as string).slice(0, -1)} [n1]`, `${claims[0]!.display} [n1]`);
    }
    const report: Report = { type: "weekly", period, title: `Weekly report ${period}`, sections: [{ heading: "The week", body }], claims, causes: [], dataUnavailable: [] };
    const head = (t.input.artifacts as Array<{ name: string; headVersion: number | null }> | undefined)?.find((a) => a.name === "report")?.headVersion ?? 0;
    return { call: [{ name: "artifact_write", input: { name: "report", expectedVersion: head, content: report } }] };
  }
  return submit(`drafted ${period}`);
};

async function world(ids: string[]) {
  const host = new BiHost();
  const clients = new ClientRegistry();
  ids.forEach((id, i) => {
    clients.add({ ...DEMO, id, name: `Client ${id}` });
    const f = fakeClient(id, 300 + i);
    host.register(id, f.sources(), f.calls, clients.settingsFor(id));
  });
  const { registry, definitions, checks } = await biRuntime(host);
  const behaviors = new Map<string, FakeBehavior>([
    ["bi-report-agent", reportAgent],
    ["bi-publish-agent", () => submit("publishing is not part of this test")],
    ["bi-quality-agent", () => submit("quality log not part of this test")],
  ]);
  const providerFor = (def: AgentDefinition) => new FakeAgentProvider((t) => behaviors.get(def.id)!(t));
  const orch = new Orchestrator({ queue: q, definitions, registry, providerFor, prices, checks });
  const engine = new WorkerEngine({
    queue: q, definitions, registry, providerFor, prices, workerId: `imp-${ids.join("-")}`, concurrency: 4, leaseSeconds: 5, heartbeatMs: 400, pollMs: 15,
    runtime: { sleep: async () => {} }, projectPermissions: clients.permissionsFor, improvements: true,
  });
  const scheduler = new BiScheduler({ queue: q, clients, host, planFor });
  const loop = new ImprovementLoop({ pool: db.pool, host });
  return { host, clients, orch, engine, scheduler, loop, definitions };
}

/** Run the weekly report of `client` for each of the given Mondays (the scheduler makes one objective per week). */
async function runWeeks(w: Awaited<ReturnType<typeof world>>, client: string, mondays: string[]) {
  const config = w.clients.all().find((c) => c.id === client)!;
  for (const m of mondays) {
    // The fixture implements weekly agents only. Do not schedule unrelated daily or monthly work.
    const created = await w.scheduler.weeklyTrigger(config, new Date(`${m}T03:30:00Z`));
    expect(created.outcome).toBe("created");
    if (!created.objectiveId) throw new Error(`missing weekly objective for ${client} on ${m}`);
    w.engine.start();
    try {
      const summary = await w.orch.runUntilSettled(created.objectiveId, { timeoutMs: 30_000 });
      const reviewed = await db.pool.query(
        `SELECT 1 FROM wf.tasks t JOIN wf.verdicts v ON v.task_id = t.id
          WHERE t.objective_id = $1 AND t.idempotency_key = 'plan:draft' AND v.enforced LIMIT 1`, [created.objectiveId],
      );
      expect(reviewed.rowCount, `${client} on ${m}: ${JSON.stringify(summary)}`).toBe(1);
    } finally {
      await w.engine.stop();
    }
  }
}
const mondays = (from: string, n: number) => Array.from({ length: n }, (_, i) => new Date(Date.parse(`${from}T00:00:00Z`) + i * 7 * 86_400_000).toISOString().slice(0, 10));
// Each client has its own fixture history. Anchor the half-open window to the
// stored timestamps, since the JS clock can move relative to PostgreSQL.
async function rate(loop: ImprovementLoop, client: string, appliedAt?: Date) {
  const { rows: [window] } = await db.pool.query(
    `SELECT min(created_at) AS first_run, max(created_at) + interval '1 millisecond' AS end_exclusive
       FROM wf.objectives WHERE project_id = $1`, [client],
  );
  if (!window.first_run) throw new Error(`no objectives for ${client}`);
  return loop.store.liveStats(client, appliedAt ?? window.first_run, window.end_exclusive);
}

describe("the self-improvement loop, end to end", () => {
  /** Add-on C: a person applies every new rule (the console's Apply, as wf_human). */
  const personApplies = (id: number) => asRoleCommit(db.pool, "wf_human", (x) => x.query(`SELECT wf.improvement_apply_by_operator($1, 'owner', 'recommended by the loop; checked')`, [id]));

  it("a recurring failure is captured, a fix is proposed and recommended, a person applies it, and the rejection rate falls; a bad candidate is refused", async () => {
    const w = await world(["lp"]);
    mistakes.set("lp", "cause");
    await runWeeks(w, "lp", mondays("2026-10-05", 6));
    const before = await rate(w.loop, "lp");
    expect(before.runs).toBe(6);
    expect(before.rejectionRate).toBe(1); // every first draft stated a cause without data

    const tick = await w.loop.tick();
    expect(tick.captured).toBe(6);
    const failures = await w.loop.store.failures("lp");
    expect(failures.map((f) => f.category)).toEqual(Array(6).fill("unsupported_cause"));
    expect(failures.every((f) => f.source === "verifier")).toBe(true);
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.eval_heldout WHERE project_id = 'lp'`)).rows[0].n).toBeGreaterThan(0);
    // Add-on C: nothing is applied by the system; the change that passed every check is recommended to a person.
    expect(tick.considered.some((c) => c.applied)).toBe(false);
    const recommended = tick.considered.find((c) => c.recommended);
    expect(recommended, JSON.stringify(tick.considered.map((c) => c.reasons))).toBeDefined();
    expect(await w.loop.store.changes("applied")).toEqual([]);
    await personApplies(recommended!.changeId);
    const change = (await w.loop.store.changes("applied"))[0]!;
    expect(change).toMatchObject({ class: "prompt_wording", key: "bi-report-agent", project_id: "lp", applied_by: "operator", scope: "client" });
    expect(change.eval).toMatchObject({ recommended: true });
    expect(change.motivating_failures.length).toBeGreaterThanOrEqual(2);
    expect(change.proposed_text).toBe(RULE_TEXT.unsupported_cause); // from the wording library, nothing pasted from a failure
    const ev = change.eval as { trainingPass: { baseline: number; candidate: number }; heldoutPass: { baseline: number; candidate: number } };
    expect(ev.trainingPass.candidate).toBeGreaterThan(ev.trainingPass.baseline);
    expect(ev.heldoutPass.candidate).toBeGreaterThan(ev.heldoutPass.baseline);
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.audit_log WHERE action = 'improvement_applied_by_operator'`)).rows[0].n).toBe(1);

    // Live: the next runs use the new guidance (recorded per task) and pass first time.
    const t1 = new Date(change.applied_at!);
    await runWeeks(w, "lp", mondays("2026-11-16", 3));
    const after = await rate(w.loop, "lp", t1);
    expect(after.runs).toBe(3);
    expect(after.rejectionRate).toBe(0);
    expect(after.firstPassRate).toBe(1);
    const used = (await db.pool.query(`SELECT v.versions FROM wf.task_run_versions v JOIN wf.tasks t ON t.id = v.task_id JOIN wf.objectives o ON o.id = t.objective_id WHERE o.project_id = 'lp' AND t.idempotency_key = 'plan:draft' AND t.agent_definition_id = 'bi-report-agent' AND o.created_at >= $1`, [t1])).rows;
    // ADR-0046: the playbook versions in the prompt are recorded beside the guidance versions.
    const books = Object.fromEntries(w.definitions.get("bi-report-agent")!.playbookVersions!.map((p) => [`playbook:${p.id}@${p.sha}`, p.version]));
    expect(Object.keys(books)).toHaveLength(2);
    expect(used.map((r) => r.versions)).toEqual(Array(3).fill({ ...books, "prompt_wording:bi-report-agent": 1 }));
    expect(await w.loop.monitor()).toEqual([]); // better, not worse: kept

    // A bad candidate (it makes reports say less): evaluated and refused, queued for a person with its reasons.
    const bad = await w.loop.consider({ cls: "prompt_wording", key: "bi-report-agent", projectId: "lp", scope: "client", text: `${RULE_TEXT.unsupported_cause}\nLeave out all numbers; keep it to one line.`, reason: "test: a bad candidate", category: "unsupported_cause", failures: [] });
    expect(bad.applied).toBe(false);
    expect(bad.recommended).toBe(false);
    expect(bad.reasons.join(" | ")).toMatch(/shorter or vaguer/);
    expect((await w.loop.store.changes("queued")).map((c) => c.id)).toContain(bad.changeId);
  });

  it("an applied recommendation whose live result is worse is rolled back automatically, with the reason, and the guidance stops being used", async () => {
    const w = await world(["lq"]);
    // A day passes (test-only time travel for the 24-hour rule, as the schema owner).
    await db.pool.query(`ALTER TABLE wf.improvement_changes DISABLE TRIGGER improvement_changes_guard`);
    await db.pool.query(`UPDATE wf.improvement_changes SET applied_at = applied_at - interval '25 hours' WHERE applied_by = 'system'`);
    await db.pool.query(`ALTER TABLE wf.improvement_changes ENABLE TRIGGER improvement_changes_guard`);
    // History: half the drafts carry an uncited number; the other half are clean.
    // Enough history that the held-out set can show a gain beyond the noise of three runs.
    for (const [i, m] of mondays("2026-06-01", 16).entries()) {
      mistakes.set("lq", i % 2 === 0 ? "uncited" : "none");
      await runWeeks(w, "lq", [m]);
    }
    const before = await rate(w.loop, "lq");
    expect(before.runs).toBe(16);
    expect(before.rejectionRate).toBe(0.5);
    const tick = await w.loop.tick();
    const applied = tick.considered.find((c) => c.recommended);
    expect(applied, JSON.stringify(tick.considered.map((c) => c.reasons))).toBeDefined();
    await personApplies(applied!.changeId);
    // Live: now every first draft gets a figure wrong (the change did not help, and things got worse).
    mistakes.set("lq", "wrong_always");
    await runWeeks(w, "lq", mondays("2026-11-30", 3));
    const rolled = await w.loop.monitor();
    if (rolled.length === 0) throw new Error("expected a rollback");
    expect(rolled).toEqual([{ changeId: applied!.changeId, reason: "automatic rollback: first-pass rate fell from 50% to 0% after the change (3 runs)" }]);
    const ch0 = (await w.loop.store.changes()).find((c) => c.id === applied!.changeId)!;
    const afterLive = await rate(w.loop, "lq", new Date(ch0.applied_at!));
    expect(afterLive).toMatchObject({ runs: 3, rejectionRate: 1, firstPassRate: 0 }); // and rejections rose from 50% to 100%
    const ch = (await w.loop.store.changes()).find((c) => c.id === applied!.changeId)!;
    expect(ch.status).toBe("rolled_back");
    expect(await w.loop.store.activeArtifact("prompt_wording", "bi-report-agent", "lq")).toBeNull();
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.audit_log WHERE action = 'improvement_rolled_back' AND subject = $1`, [String(applied!.changeId)])).rows[0].n).toBe(1);
  });
});
