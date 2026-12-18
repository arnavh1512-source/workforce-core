import type { ValidatedPlan } from "../../../../src/orchestrator/plan.ts";
import type { Claim, Queue } from "../../../../src/queue/queue.ts";
import type { ToolSession } from "../../../../src/tools/gateway.ts";
import { MemoryEventSink } from "../../../../src/tools/gateway.ts";
import type { ToolRegistry } from "../../../../src/tools/registry.ts";
import { buildTaskServices } from "../../../../src/workers/engine.ts";
import type { Report } from "../../src/report/schema.ts";
import { sessionFor } from "../helpers.ts";

/** A plan of tasks (key -> dependencies) for the BI tests; every task checks non_empty. */
export function chainPlan(tasks: Array<{ key: string; dependsOn?: string[]; artifacts?: Array<{ name: string; access: "read" | "write" }> }>): ValidatedPlan {
  return {
    mode: tasks.length === 1 ? "single_agent" : "sequential",
    delegationReason: tasks.length === 1 ? "none" : "independent_parallel_work",
    estimatedTokenMultiple: tasks.length === 1 ? null : 2,
    notes: { uncheckedCriteria: [], sharedResources: {} },
    tasks: tasks.map((t) => ({
      key: t.key, description: t.key, instructions: "", agent: "worker", dependsOn: t.dependsOn ?? [],
      criteria: [{ id: "c1", text: "not empty", check: { type: "non_empty" as const } }], verificationMethod: "acceptance_checks" as const,
      priority: 0, sharedResources: [], artifacts: t.artifacts ?? [],
    })),
  };
}

export async function objectiveFor(q: Queue, client: string, plan: ValidatedPlan): Promise<{ objectiveId: string; ids: Map<string, string> }> {
  const objectiveId = await q.createObjective({ projectId: client, statement: `Report for ${client}`, hardConstraints: [], maxCostUsd: 5, maxConcurrentAgents: 20, maxAgentSpawns: 1000, maxApprovalRequests: 20 });
  const ids = await q.persistPlan(objectiveId, plan);
  return { objectiveId, ids };
}

/** Claim and start the next READY task of a client; returns the claim and a tool session bound to it. */
export async function claimSession(
  q: Queue,
  client: string,
  registry: ToolRegistry,
  tools: string[],
  permissions: string[],
  worker = "w-bi",
  taintedBy?: string,
): Promise<{ claim: Claim; session: ToolSession; events: MemoryEventSink }> {
  const claim = await q.claim(worker, 30, { project: client });
  if (!claim) throw new Error(`nothing to claim for ${client}`);
  await q.start(claim, worker);
  const ctx = await q.context(claim, worker);
  const events = new MemoryEventSink();
  const session = sessionFor(registry, ctx.projectId, tools, permissions, { services: buildTaskServices(q, claim, worker, ctx), events, taskId: claim.taskId, objectiveId: claim.objectiveId, ...(taintedBy ? { taintedBy } : {}) });
  return { claim, session, events };
}

export function sampleReport(o: Partial<Report> = {}): Report {
  return {
    type: "weekly",
    period: "2026-W47",
    title: "Weekly report",
    sections: [{ heading: "Sales", body: "Net sales were ₹1,000.00 [n1]." }],
    claims: [{ id: "n1", computation: "compute_weekly_metrics", params: { weekStart: "2026-11-16" }, path: "netSales", display: "₹1,000.00", value: 100000, unit: "inr_minor" }],
    causes: [],
    dataUnavailable: [],
    ...o,
  };
}
