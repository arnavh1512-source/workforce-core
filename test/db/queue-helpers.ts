import { validatePlan, type PlannerOutput, type ValidatedPlan } from "../../src/orchestrator/plan.ts";
import { Queue } from "../../src/queue/queue.ts";
import type { TestDb } from "./helpers.ts";

export const ROLES = { worker: "wf_worker", orchestrator: "wf_orchestrator", human: "wf_human" } as const;
export const queueFor = (db: TestDb) => new Queue(db.pool, ROLES);

const CHECKED = [{ text: "result is not empty", check: { type: "non_empty" } }];

/** Build and validate a plan from a compact spec: key -> dependencies. */
export function plan(spec: Record<string, string[]>, opts: { mode?: PlannerOutput["mode"]; unchecked?: boolean; shared?: Record<string, string[]> } = {}): ValidatedPlan {
  const keys = Object.keys(spec);
  const mode = opts.mode ?? (keys.length === 1 ? "single_agent" : inferMode(spec));
  const raw: PlannerOutput = {
    mode,
    delegationReason: mode === "single_agent" ? "none" : "independent_parallel_work",
    ...(mode === "single_agent" ? {} : { estimatedTokenMultiple: 3 }),
    tasks: keys.map((k) => ({
      key: k,
      description: `task ${k}`,
      dependsOn: spec[k]!,
      acceptanceCriteria: opts.unchecked ? [{ text: "looks reasonable" }] : CHECKED,
      ...(opts.shared?.[k] ? { sharedResources: opts.shared[k] } : {}),
    })),
  };
  const v = validatePlan(raw, { maxTasks: 100, defaultAgent: "worker", taskAgents: new Set(["worker"]) });
  if (!v.ok) {
    // Tests sometimes need graphs outside the three patterns (diamonds, long chains);
    // validate the graph rules but not the pattern shape.
    const relaxed = validatePlan({ ...raw, mode: "sequential" }, { maxTasks: 100, defaultAgent: "worker", taskAgents: new Set(["worker"]) });
    if (!relaxed.ok && relaxed.problems.some((p) => !p.startsWith("sequential mode"))) throw new Error(v.problems.join("; "));
    const tasks = validatePlanUnchecked(raw);
    return { ...tasks, mode: raw.mode };
  }
  return v.plan;
}

function inferMode(spec: Record<string, string[]>): PlannerOutput["mode"] {
  const keys = Object.keys(spec);
  const chain = keys.every((k, i) => (i === 0 ? spec[k]!.length === 0 : spec[k]!.length === 1 && spec[k]![0] === keys[i - 1]));
  return chain ? "sequential" : "fan_out_synthesis";
}

/** Graph-only construction for test topologies that are not one of the three patterns. */
function validatePlanUnchecked(raw: PlannerOutput): ValidatedPlan {
  const order: PlannerOutput["tasks"] = [];
  const left = [...raw.tasks];
  while (left.length) {
    const i = left.findIndex((t) => t.dependsOn.every((d) => order.some((o) => o.key === d)));
    if (i < 0) throw new Error("cycle");
    order.push(left.splice(i, 1)[0]!);
  }
  return {
    mode: raw.mode,
    delegationReason: raw.delegationReason,
    estimatedTokenMultiple: raw.estimatedTokenMultiple ?? null,
    notes: { uncheckedCriteria: [], sharedResources: {} },
    tasks: order.map((t) => ({
      key: t.key,
      description: t.description,
      instructions: "",
      agent: "worker",
      dependsOn: t.dependsOn,
      criteria: t.acceptanceCriteria.map((c, i) => ({ id: `c${i + 1}`, text: c.text, ...(c.check ? { check: c.check as never } : {}) })),
      verificationMethod: t.acceptanceCriteria.every((c) => c.check) ? "acceptance_checks" : "none",
      priority: 0,
      sharedResources: [],
    })),
  };
}

let projectSeq = 0;
/** Each test objective gets its own project, so claims in one test never pick up another test's tasks. */
export const projectOf = new Map<string, string>();
export let lastProject = "";

export async function newObjective(
  q: Queue,
  opts: { maxCostUsd?: number; maxTasks?: number; deadline?: Date; maxConcurrentAgents?: number; maxAgentSpawns?: number; maxApprovalRequests?: number } = {},
) {
  const projectId = `proj-q${++projectSeq}-${process.pid}`;
  const id = await q.createObjective({
    projectId,
    statement: "Produce the test deliverable.",
    hardConstraints: ["Never touch production.", "Stay under budget."],
    maxCostUsd: opts.maxCostUsd ?? 1,
    maxTasks: opts.maxTasks ?? 50,
    // Queue tests exercise claiming, not the caps (tested in caps.test.ts), so they lift them.
    maxConcurrentAgents: opts.maxConcurrentAgents ?? 100,
    maxAgentSpawns: opts.maxAgentSpawns ?? 1000,
    maxApprovalRequests: opts.maxApprovalRequests ?? 5,
    deadline: opts.deadline ?? null,
  });
  projectOf.set(id, projectId);
  lastProject = projectId;
  return id;
}
