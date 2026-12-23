import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { buildDefinition, type AgentDefinition } from "../../../src/agents/loader.ts";
import { preflightSandbox } from "../../../src/core/sandbox.ts";
import { Orchestrator } from "../../../src/orchestrator/orchestrator.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../../src/providers/pricing.ts";
import { ToolRegistry } from "../../../src/tools/registry.ts";
import type { Adapter, Reason } from "../../../src/workspace/runner.ts";
import { WorkerEngine } from "../../../src/workers/engine.ts";
import { customerKeyFromEnv, importOrders, ImportError, NeedsConfirmation, type ImportedOrders } from "./console/csv-import.ts";
import { sourcesFromImports } from "./console/imports.ts";
import { fixtureReportAgent, TEST_AGENT, testRunPlan, testRunTools } from "./console/test-runs.ts";
import { FakeEmail, FakeWhatsApp } from "./fakes/messaging.ts";
import { BiHost, DEFAULT_SETTINGS } from "./host.ts";
import { addDays } from "./model.ts";
import { AGENTS_DIR } from "./runtime.ts";
import { isoWeek, weekdayOf } from "./scheduler.ts";
import { localizeSources } from "./timezone.ts";
import { reportChecks } from "./verification/report-checks.ts";

/**
 * Reports (ADR-0057): the weekly numbers of an uploaded orders export. The same
 * draft and checks as a console test run: compute tools only, no tool that can
 * send, and the report is verified before it is stored (and so carried).
 */
const ZONE = "Asia/Kolkata";
/** The newest whole week in the export; where it has none, the week of its last day. */
export function weekOf(from: string, to: string): string {
  const monday = isoWeek(to).monday;
  const whole = weekdayOf(to) === "SUN" ? monday : addDays(monday, -7);
  return addDays(whole, 6) >= from ? whole : monday;
}

export const reportsAdapter: Adapter = async (c) => {
  // The newest chosen export that reads.
  const csv = (await c.files()).filter((f) => f.kind === "csv").reverse();
  let orders: (ImportedOrders & { fileName: string }) | null = null;
  let why: Reason = "bad_file";
  for (const f of csv) {
    try {
      orders = { ...importOrders(c.company, f.data.toString("utf8"), ZONE, undefined, customerKeyFromEnv()), fileName: f.name };
      break;
    } catch (err) {
      if (err instanceof NeedsConfirmation) why = "dates";
      else if (err instanceof ImportError) why = /customer/i.test(err.message) ? "no_customer_key" : "bad_file";
      else throw err;
    }
  }
  if (!orders) return { status: "failed", reason: why };

  const { sources, label } = sourcesFromImports({ version: 1, content: orders }, null);
  const host = new BiHost();
  host.replace(c.company, { sources: localizeSources(sources, ZONE), calls: [], settings: DEFAULT_SETTINGS, outbound: { whatsapp: new FakeWhatsApp(), email: new FakeEmail() }, timezone: ZONE, dataLabel: label });
  const registry = new ToolRegistry();
  for (const t of testRunTools(host)) registry.register(t);
  const raw = JSON.parse(await readFile(join(AGENTS_DIR, `${TEST_AGENT}.json`), "utf8"));
  // The same definition under a name of its own, so the console's test runs and these never take each other's tasks.
  const def: AgentDefinition = { ...(await buildDefinition(raw, `${TEST_AGENT}.json`, AGENTS_DIR, { registry })), id: "bi-workspace-report-agent" };
  const definitions = new Map([[def.id, def]]);
  const prices = new PriceTable(ANTHROPIC_PRICES);
  const providerFor = () => c.provider(() => fixtureReportAgent);
  const orch = new Orchestrator({ queue: c.queue, definitions, registry, providerFor, prices, checks: reportChecks(host), honeytokens: async () => c.honeytokens });
  await orch.preflight();
  await preflightSandbox(c.queue, [c.company]);

  const weekStart = weekOf(label.from, label.to);
  const planned = testRunPlan(c.company, weekStart, `${label.label}, covering ${label.from} to ${label.to}`);
  const [draft] = planned.tasks;
  const plan = { ...planned, tasks: [{ ...draft!, agent: def.id, description: draft!.description.replace("TEST RUN (nothing is sent)", "Nothing is sent") }] };
  const objective = await c.objective(`Weekly report for ${c.company}, week from ${weekStart}`);
  const ids = await c.queue.persistPlan(objective, plan);
  const engine = new WorkerEngine({
    queue: c.queue, definitions, registry, providerFor, prices, workerId: c.owner, agents: [def.id], project: c.company,
    concurrency: 1, leaseSeconds: 15, heartbeatMs: 1000, pollMs: 50, honeytokens: async () => c.honeytokens,
  });
  engine.start();
  let settled;
  try {
    settled = await orch.runUntilSettled(objective, { timeoutMs: 120_000 });
  } finally {
    await engine.stop();
  }
  if (await c.spend.stopped!(c.company)) return { status: "stopped" };
  if (settled.status !== "COMPLETED") {
    return { status: "failed", reason: settled.tasks.some((t) => /spend/.test(t.blockedReason ?? "")) ? "spend_cap" : "failed" };
  }
  const report = (await c.queue.deliverable([...ids.values()][0]!))!.artifacts.find((a) => a.name === "report")!;
  const content = (typeof report.content === "string" ? JSON.parse(report.content) : report.content) as { type: string; period: string };
  // Stored as a verified report of the company, which is what Dash carries (ADR-0055).
  const task = await c.task();
  const key = `${content.type}/${content.period}`;
  const before = await task.services.documents!.get("report", key);
  const contentHash = JSON.stringify(content);
  if ((before?.content as { contentHash?: string } | undefined)?.contentHash !== contentHash) {
    await task.services.documents!.put("report", key, before?.version ?? 0, { report: content, contentHash });
  }
  return { status: "done" };
};
