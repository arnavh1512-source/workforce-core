import type { ValidatedPlan } from "../../src/orchestrator/plan.ts";
import type { Claim, Queue } from "../../src/queue/queue.ts";
import type { TaskServices } from "../../src/tools/types.ts";
import { buildTaskServices } from "../../src/workers/engine.ts";

/** Shared by domain db tests (a domain's tests may not import another domain's helpers). */
export function chainPlan(tasks: Array<{ key: string; dependsOn?: string[] }>): ValidatedPlan {
  return {
    mode: tasks.length === 1 ? "single_agent" : "sequential",
    delegationReason: tasks.length === 1 ? "none" : "independent_parallel_work",
    estimatedTokenMultiple: tasks.length === 1 ? null : 2,
    notes: { uncheckedCriteria: [], sharedResources: {} },
    tasks: tasks.map((t) => ({
      key: t.key, description: t.key, instructions: "", agent: "worker", dependsOn: t.dependsOn ?? [],
      criteria: [{ id: "c1", text: "not empty", check: { type: "non_empty" as const } }], verificationMethod: "acceptance_checks" as const,
      priority: 0, sharedResources: [], artifacts: [],
    })),
  };
}

export async function objectiveFor(q: Queue, project: string, plan: ValidatedPlan): Promise<{ objectiveId: string; ids: Map<string, string> }> {
  const objectiveId = await q.createObjective({ projectId: project, statement: `Work for ${project}`, hardConstraints: [], maxCostUsd: 5, maxConcurrentAgents: 20, maxAgentSpawns: 1000, maxApprovalRequests: 20 });
  const ids = await q.persistPlan(objectiveId, plan);
  return { objectiveId, ids };
}

/** Claim and start the next READY task of a project; returns the claim and the task's services. */
export async function claimServices(q: Queue, project: string, worker = "w-domain"): Promise<{ claim: Claim; services: TaskServices }> {
  const claim = await q.claim(worker, 30, { project });
  if (!claim) throw new Error(`nothing to claim for ${project}`);
  await q.start(claim, worker);
  const ctx = await q.context(claim, worker);
  return { claim, services: buildTaskServices(q, claim, worker, ctx) };
}
