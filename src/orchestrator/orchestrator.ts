import type { AgentDefinition } from "../agents/loader.ts";
import { selectModel } from "../agents/model-selector.ts";
import { runAgent } from "../agents/runtime.ts";
import type { PriceTable } from "../providers/pricing.ts";
import type { ModelProvider } from "../providers/types.ts";
import { QueueRefusal, type Queue, type TaskStatus } from "../queue/queue.ts";
import { MemoryEventSink, ToolGateway } from "../tools/gateway.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import { evaluateBasic } from "../verification/acceptance.ts";
import { validatePlan, type PlannerOutput, type ValidatedPlan } from "./plan.ts";

export type OrchestratorOptions = {
  queue: Queue;
  definitions: ReadonlyMap<string, AgentDefinition>;
  registry: ToolRegistry;
  providerFor: (def: AgentDefinition, model: string) => ModelProvider;
  prices: PriceTable;
  plannerId?: string;
  defaultTaskAgent?: string;
  /** Planning attempts in total, including the first; bounded so planning cannot loop. */
  maxPlanningAttempts?: number;
};

export type ObjectiveSpec = {
  projectId: string;
  statement: string;
  hardConstraints: string[];
  maxCostUsd: number;
  maxTasks?: number;
  maxConcurrentAgents?: number;
  maxAgentSpawns?: number;
  maxApprovalRequests?: number;
  deadline?: Date | null;
};

export type ObjectiveSummary = {
  objectiveId: string;
  status: string;
  tasks: Array<{ key: string; status: TaskStatus; completionKind: string | null; blockedReason: string | null }>;
  spentUsd: number;
  capUsd: number;
};

/**
 * Coordinates; never does the delegated work. It asks the planner definition
 * for a plan, validates and persists it, reviews deliverables against stored
 * criteria, and keeps the queue moving (reaping expired leases, enforcing
 * deadlines and budgets). Workers do the work.
 */
export class Orchestrator {
  private readonly o: Required<Omit<OrchestratorOptions, "plannerId" | "defaultTaskAgent" | "maxPlanningAttempts">> & {
    plannerId: string;
    defaultTaskAgent: string;
    maxPlanningAttempts: number;
  };
  constructor(o: OrchestratorOptions) {
    this.o = { plannerId: "planner", defaultTaskAgent: "worker", maxPlanningAttempts: 2, ...o };
  }

  async submit(spec: ObjectiveSpec): Promise<string> {
    return this.o.queue.createObjective({ ...spec, deadline: spec.deadline ?? null });
  }

  /** Plan an objective: run the planner, validate, re-plan once with the problems if needed, persist. */
  async plan(objectiveId: string): Promise<{ ok: true; plan: ValidatedPlan; taskIds: Map<string, string> } | { ok: false; problems: string[] }> {
    const { queue } = this.o;
    const objective = await queue.getObjective(objectiveId);
    const planner = this.o.definitions.get(this.o.plannerId);
    if (!planner) throw new Error(`planner definition "${this.o.plannerId}" not loaded`);
    const taskAgents = new Set([...this.o.definitions.values()].filter((d) => d.id !== planner.id && !d.quarantined).map((d) => d.id));
    let feedback: string[] = [];
    for (let attempt = 1; attempt <= this.o.maxPlanningAttempts; attempt++) {
      try {
        await queue.registerSpawn(objectiveId, planner.id); // planner runs count toward the spawn cap
      } catch (err) {
        if (err instanceof QueueRefusal && err.sqlState === "WF024") {
          feedback = [...feedback, "agent spawn cap reached during planning"];
          break;
        }
        throw err;
      }
      const model = selectModel(planner);
      const session = new ToolGateway(this.o.registry, new MemoryEventSink()).openSession(
        { agentId: planner.id, projectId: objective.projectId, objectiveId, taskId: `plan:${objectiveId}:${attempt}`, grantedPermissions: new Set(planner.permissions), quarantined: planner.quarantined },
        planner.tools,
        planner.outputSchema,
      );
      const run = await runAgent({
        definition: planner,
        input: { objective: objective.statement, hardConstraints: objective.hardConstraints, ...(feedback.length ? { feedback } : {}) },
        provider: this.o.providerFor(planner, model.model),
        session,
        model,
        prices: this.o.prices,
        remainingBudgetUsd: async () => {
          const b = await queue.objectiveBudget(objectiveId);
          return b.capUsd - b.spentUsd;
        },
        onUsage: async (u) => {
          await queue.recordUsage(
            { objectiveId, taskId: null, fenceToken: null, agent: planner.id, model: u.model, inputTokens: u.usage.inputTokens, outputTokens: u.usage.outputTokens, cacheReadTokens: u.usage.cacheReadTokens, cacheWriteTokens: u.usage.cacheWriteTokens, costUsd: u.costUsd, correlationId: `plan:${objectiveId}:${attempt}:${u.turn}` },
            "orchestrator",
          );
        },
      });
      if (run.status !== "submitted") {
        feedback = [`planning run ended with ${run.status}${"detail" in run ? ": " + run.detail : ""}`];
        continue;
      }
      const v = validatePlan(run.output as PlannerOutput, { maxTasks: objective.maxTasks, defaultAgent: this.o.defaultTaskAgent, taskAgents });
      if (!v.ok) {
        feedback = v.problems;
        await queue.audit("plan_rejected", objectiveId, { attempt, problems: v.problems }, "orchestrator");
        continue;
      }
      const taskIds = await queue.persistPlan(objectiveId, v.plan);
      await queue.audit("plan_accepted", objectiveId, { attempt, mode: v.plan.mode, delegationReason: v.plan.delegationReason, estimatedTokenMultiple: v.plan.estimatedTokenMultiple, tasks: v.plan.tasks.length }, "orchestrator");
      return { ok: true, plan: v.plan, taskIds };
    }
    await queue.cancelObjective(objectiveId, `planning_failed: ${feedback.join("; ")}`.slice(0, 1900));
    return { ok: false, problems: feedback };
  }

  /** Review every deliverable waiting in REVIEW (optionally for one objective). */
  async reviewPending(objectiveId?: string): Promise<number> {
    const { queue } = this.o;
    let n = 0;
    for (const t of await queue.tasksInReview(objectiveId)) {
      const output = await queue.latestOutput(t.taskId);
      const criteria = await queue.criteria(t.taskId);
      const d = evaluateBasic(output?.content, criteria, t.method);
      try {
        await queue.review(t.taskId, d.decision, t.method, d.reasons);
        n++;
      } catch {
        // Reviewed concurrently or cancelled meanwhile; the next tick re-reads.
      }
    }
    return n;
  }

  /** One round of coordination. */
  async tick(objectiveId?: string): Promise<void> {
    await this.o.queue.reapExpired();
    await this.o.queue.enforceObjectiveLimits();
    await this.reviewPending(objectiveId);
  }

  /** Coordinate until the objective ends, or until nothing more can happen without a person (PARTIAL). */
  async runUntilSettled(objectiveId: string, opts: { pollMs?: number; timeoutMs?: number } = {}): Promise<ObjectiveSummary> {
    const deadline = Date.now() + (opts.timeoutMs ?? 60_000);
    for (;;) {
      await this.tick(objectiveId);
      const s = await this.summary(objectiveId);
      const active = s.tasks.some((t) => ["READY", "CLAIMED", "IN_PROGRESS", "REVIEW"].includes(t.status));
      if (["COMPLETED", "FAILED", "CANCELLED"].includes(s.status)) return s;
      // Nothing is running or waiting to run: what is left needs a decision
      // (blocked tasks) or is waiting on them. Report instead of waiting forever.
      if (!active) return s;
      if (Date.now() > deadline) throw new Error(`objective ${objectiveId} did not settle in time: ${JSON.stringify(s)}`);
      await new Promise((r) => setTimeout(r, opts.pollMs ?? 25));
    }
  }

  /** One consistent snapshot of the objective, its tasks and its budget. */
  async summary(objectiveId: string): Promise<ObjectiveSummary> {
    const snap = await this.o.queue.objectiveSnapshot(objectiveId);
    const tasks = snap.tasks.map((t) => ({ key: t.key.replace(/^plan:/, ""), status: t.status, completionKind: t.completionKind, blockedReason: t.blockedReason }));
    return { objectiveId, status: snap.objective.status, tasks, spentUsd: snap.budget.spentUsd, capUsd: snap.budget.capUsd };
  }
}
