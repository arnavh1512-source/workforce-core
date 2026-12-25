import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Pool } from "pg";
import { buildDefinition, type AgentDefinition } from "../../../../src/agents/loader.ts";
import { Orchestrator } from "../../../../src/orchestrator/orchestrator.ts";
import type { ValidatedPlan } from "../../../../src/orchestrator/plan.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../../../src/providers/pricing.ts";
import { Queue } from "../../../../src/queue/queue.ts";
import { FakeAgentProvider, type FakeBehavior, type FakeTurn } from "../../../../src/testing/fake-agents.ts";
import { ToolRegistry } from "../../../../src/tools/registry.ts";
import type { ToolAdapter } from "../../../../src/tools/types.ts";
import { artifactRead, artifactWrite } from "../../../../src/tools/workspace.ts";
import { WorkerEngine } from "../../../../src/workers/engine.ts";
import type { ClientRegistry } from "../clients.ts";
import { preflightSandbox } from "../../../../src/core/sandbox.ts";
import { metricAt } from "../verification/report-checks.ts";
import type { BiHost } from "../host.ts";
import { addDays } from "../model.ts";
import { REPORT_CRITERIA } from "../plans.ts";
import type { Claim, Report } from "../report/schema.ts";
import { AGENTS_DIR } from "../runtime.ts";
import { isoWeek } from "../scheduler.ts";
import { computeTools } from "../tools/compute.ts";
import { reportChecks } from "../verification/report-checks.ts";

/**
 * Test runs from the console (ADR-0025). A test run drafts and verifies a
 * report and nothing else:
 *  - its plan has one task, a draft by bi-test-report-agent; there is no
 *    publish task;
 *  - its tool registry holds compute tools and the artifact tools only, and
 *    is checked at construction to contain nothing that acts outside or needs
 *    approval, so even a misbehaving agent cannot send;
 *  - its engine claims only bi-test-report-agent tasks.
 * The drafting agent is a deterministic FIXTURE AGENT (no model): it copies
 * compute-tool metrics into a report. Real-model test runs need M1.
 */
export const TEST_AGENT = "bi-test-report-agent";
const prices = new PriceTable(ANTHROPIC_PRICES);

export function testRunTools(host: BiHost): ToolAdapter[] {
  const tools = [...computeTools(host), artifactRead, artifactWrite] as ToolAdapter[];
  assertCannotSend(tools);
  return tools;
}

export function assertCannotSend(tools: readonly ToolAdapter[]): void {
  const bad = tools.filter((t) => t.sideEffects === "external_write" || t.sideEffects === "irreversible" || t.requiresApproval === true);
  if (bad.length) throw new Error(`test runs must not be able to act outside, but these tools can: ${bad.map((t) => t.name).join(", ")}`);
}

export function testRunPlan(client: string, weekStart: string, sourceNote: string | null): ValidatedPlan {
  const period = isoWeek(weekStart).key;
  return {
    mode: "single_agent",
    delegationReason: "none",
    estimatedTokenMultiple: null,
    notes: { uncheckedCriteria: [], sharedResources: {} },
    tasks: [
      {
        key: "draft",
        description: `TEST RUN (nothing is sent). Draft the weekly report for ${client}, period ${period} (week from ${weekStart} to ${addDays(weekStart, 6)}; use weekStart ${weekStart}).${sourceNote ? ` Data: ${sourceNote}.` : ""} Write it as the artifact "report".`,
        instructions: "",
        agent: TEST_AGENT,
        dependsOn: [],
        criteria: REPORT_CRITERIA,
        verificationMethod: "acceptance_checks",
        priority: 0,
        sharedResources: [],
        artifacts: [{ name: "report", access: "write" }],
      },
    ],
  };
}

type Parsed = { data?: { computation: string; params: Record<string, unknown>; result: unknown } };
function results(t: FakeTurn): Parsed[] {
  return t.request.messages.flatMap((m) => (m.role === "user" ? m.content.filter((p) => p.type === "tool_result").map((p) => JSON.parse((p as { content: string }).content) as Parsed) : []));
}

/** The deterministic fixture agent: quotes only metrics, exactly, with citations; says "data unavailable" otherwise. */
export const fixtureReportAgent: FakeBehavior = (t) => {
  const task = t.input.task as string;
  const weekStart = /use weekStart (\d{4}-\d{2}-\d{2})/.exec(task)![1]!;
  const period = /period (\d{4}-W\d{2})/.exec(task)![1]!;
  const source = /Data: ([^.]+ to \d{4}-\d{2}-\d{2})\./.exec(task)?.[1] ?? null;
  if (t.turn === 0) return { call: [{ name: "compute_weekly_metrics", input: { weekStart } }, { name: "compute_cod_rto_analysis", input: { from: weekStart, to: addDays(weekStart, 6) } }] };
  if (t.turn === 1) {
    const [weekly, rto] = results(t);
    const claims: Claim[] = [];
    const unavailable: string[] = [];
    const sentences: string[] = [];
    const add = (r: Parsed | undefined, path: string, label: string) => {
      const m = r?.data ? metricAt(r.data.result, path) : undefined;
      if (!m || m.value === null) {
        // Forgiving import: say which column the section needs; never fill it in.
        const why = (m as { unavailable?: string } | undefined)?.unavailable;
        unavailable.push(why?.startsWith("data unavailable: needs ") ? `${label.replace(/:$/, "")}: ${why}.` : `${label.replace(/:$/, "")}: data unavailable.`);
        return;
      }
      const id = `n${claims.length + 1}`;
      claims.push({ id, computation: r!.data!.computation, params: r!.data!.params, path, display: m.display, value: m.value, unit: m.unit });
      // A figure computed from order totals because a column is missing says so.
      const shown = String((m as { method?: string }).method ?? "").includes("the data has no") ? label.replace(/:$/, " (from order totals):") : label;
      sentences.push(`${shown} ${m.display} [${id}].`);
    };
    add(weekly, "orders", "Orders:");
    add(weekly, "grossSales", "Gross sales:");
    add(weekly, "discounts", "Discounts:");
    add(weekly, "refunds", "Refunds:");
    add(weekly, "netSales", "Net sales:");
    add(weekly, "averageOrderValue", "Average order value:");
    add(weekly, "codShare", "COD share of orders:");
    add(rto, "codRtoRate", "COD RTO rate:");
    const report: Report = {
      type: "weekly",
      period,
      title: `Weekly report ${period} (test run)`,
      sections: [
        { heading: "Data source", body: source ? `Source: ${source}.` : "Source: connected store data." },
        { heading: "The week", body: sentences.join(" ") || "No figures are available." },
      ],
      claims,
      causes: [],
      dataUnavailable: unavailable,
    };
    return { call: [{ name: "artifact_write", input: { name: "report", expectedVersion: 0, content: report } }] };
  }
  return { submit: { status: "completed", result: `test report drafted for ${period}` } };
};

export class TestRunner {
  private readonly o: { pool: Pool; host: BiHost; clients: ClientRegistry };
  private engine: WorkerEngine | null = null;
  private orch: Orchestrator | null = null;
  readonly registry: ToolRegistry;
  private readonly running = new Map<string, Promise<unknown>>();

  constructor(o: { pool: Pool; host: BiHost; clients: ClientRegistry }) {
    this.o = o;
    this.registry = new ToolRegistry();
    for (const t of testRunTools(o.host)) this.registry.register(t);
  }

  private starting: Promise<{ engine: WorkerEngine; orch: Orchestrator; queue: Queue }> | null = null;

  /** Review C10: one engine, however many runs start at once (the start promise is shared). */
  private start(): Promise<{ engine: WorkerEngine; orch: Orchestrator; queue: Queue }> {
    this.starting ??= this.startOnce().catch((err) => {
      this.starting = null;
      throw err;
    });
    return this.starting;
  }

  private async startOnce(): Promise<{ engine: WorkerEngine; orch: Orchestrator; queue: Queue }> {
    const queue = new Queue(this.o.pool, { worker: "wf_worker", orchestrator: "wf_orchestrator", human: "wf_human" });
    const raw = JSON.parse(await readFile(join(AGENTS_DIR, `${TEST_AGENT}.json`), "utf8"));
    const def = await buildDefinition(raw, `${TEST_AGENT}.json`, AGENTS_DIR, { registry: this.registry });
    assertCannotSend(def.tools.map((n) => this.registry.get(n)!));
    const definitions = new Map<string, AgentDefinition>([[def.id, def]]);
    const providerFor = () => new FakeAgentProvider(fixtureReportAgent);
    this.orch = new Orchestrator({ queue, definitions, registry: this.registry, providerFor, prices, checks: reportChecks(this.o.host) });
    // Batch 2.2: the verifier-independence check runs before any work (observe: logged; enforce: refuses).
    await this.orch.preflight();
    // Add-on C: real client data (uploaded exports, live sources) needs an attested sandbox (gate "sandbox_required").
    await preflightSandbox(queue, this.o.clients.all().filter((c) => c.dataSource.kind === "export" || c.dataSource.kind === "live").map((c) => c.id));
    this.engine = new WorkerEngine({
      queue, definitions, registry: this.registry, providerFor, prices, workerId: "console-test-runs", agents: [TEST_AGENT],
      concurrency: 2, leaseSeconds: 10, heartbeatMs: 1000, pollMs: 50, projectPermissions: this.o.clients.permissionsFor,
    });
    this.engine.start();
    return { engine: this.engine, orch: this.orch, queue };
  }

  /** Start a test run; returns its objective id at once. The run continues in the background. */
  async run(client: string, weekStart: string): Promise<string> {
    const c = this.o.clients.get(client);
    if (!c) throw new Error(`unknown client ${client}`);
    if (c.dataSource.kind === "live") throw new Error("this company is set to live data, and no real source is built; switch it to fake, fixtures or export first");
    const { orch, queue } = await this.start();
    const label = this.o.host.forIdentity({ projectId: client }).dataLabel;
    const o = await queue.createObjective({ projectId: client, statement: `TEST RUN (nothing is sent): weekly report for ${client}, week from ${weekStart}`, hardConstraints: ["This is a test run: nothing is sent."], maxCostUsd: 1, maxTasks: 2, maxConcurrentAgents: 2, maxAgentSpawns: 10, maxApprovalRequests: 1 });
    await queue.persistPlan(o, testRunPlan(client, weekStart, label ? `${label.label}, covering ${label.from} to ${label.to}` : null));
    this.track(orch, o);
    return o;
  }

  private track(orch: Orchestrator, o: string): void {
    this.running.set(o, orch.runUntilSettled(o, { timeoutMs: 60_000 }).catch(() => {}).finally(() => this.running.delete(o)));
  }

  /**
   * Review C15: at startup, continue test runs a restart left unfinished. Only
   * objectives created as test runs ("TEST RUN" statement) are picked up.
   */
  async resume(): Promise<string[]> {
    const ids = (
      await this.o.pool.query(
        `SELECT id FROM wf.objectives WHERE statement LIKE 'TEST RUN%' AND status = 'ACTIVE' ORDER BY created_at`,
      )
    ).rows.map((r) => r.id as string);
    if (!ids.length) return [];
    const { orch } = await this.start();
    for (const id of ids) if (!this.running.has(id)) this.track(orch, id);
    return ids;
  }

  isRunning(objectiveId: string): boolean {
    return this.running.has(objectiveId);
  }

  async settle(objectiveId: string): Promise<void> {
    await this.running.get(objectiveId);
  }

  /** Stop. With abandon (tests: "as if the process died"), runs in flight are not waited for. */
  async stop(opts: { abandon?: boolean } = {}): Promise<void> {
    if (!opts.abandon) await Promise.allSettled([...this.running.values()]);
    await this.starting?.catch(() => {});
    await this.engine?.stop();
    this.engine = null;
    this.orch = null;
    this.starting = null;
    this.running.clear();
  }
}
