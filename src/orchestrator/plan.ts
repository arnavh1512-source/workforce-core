import { Criterion } from "../verification/checks.ts";

/**
 * Plan validation. The planner proposes; only the orchestrator validates and
 * persists. Problems are returned in plain language so they can be shown to
 * the planner for one bounded re-plan.
 */
export type PlannerTask = {
  key: string;
  description: string;
  instructions?: string;
  agent?: string;
  dependsOn: string[];
  acceptanceCriteria: Array<{ text: string; check?: unknown; artifact?: string }>;
  sharedResources?: string[];
  /** Shared artifacts this task may read or write (granted at persist time). */
  artifacts?: Array<{ name: string; access: "read" | "write" }>;
  /** Ask for a verifier-agent review instead of executable checks. */
  verification?: "verifier_agent";
  priority?: number;
  /** Add-on D: why this task is a separate agent, in a few words (multi-agent plans). */
  delegationNote?: string;
};
export type PlannerOutput = {
  mode: "single_agent" | "sequential" | "fan_out_synthesis";
  delegationReason: "none" | "context_bloat" | "independent_parallel_work" | "conflicting_instructions_or_tool_overload";
  estimatedTokenMultiple?: number;
  tasks: PlannerTask[];
};

export type PlanTask = {
  key: string;
  description: string;
  instructions: string;
  agent: string;
  dependsOn: string[];
  criteria: Criterion[];
  /** acceptance_checks only when every criterion is executable (ADR-0005); verifier_agent when asked for. */
  verificationMethod: "acceptance_checks" | "none" | "verifier_agent";
  priority: number;
  sharedResources: string[];
  artifacts?: Array<{ name: string; access: "read" | "write" }>;
};

export type ValidatedPlan = {
  mode: PlannerOutput["mode"];
  delegationReason: PlannerOutput["delegationReason"];
  estimatedTokenMultiple: number | null;
  /** Topological order. */
  tasks: PlanTask[];
  notes: {
    uncheckedCriteria: string[];
    sharedResources: Record<string, string[]>;
    /** Add-on D: every delegation records its reason (the plan's reason, and the task's own note when given). */
    delegations?: Record<string, { reason: PlannerOutput["delegationReason"]; note?: string }>;
  };
};

const ARTIFACT_NAME = /^[a-z0-9][a-z0-9._/-]{0,127}$/;

export type PlanLimits = { maxTasks: number; defaultAgent: string; taskAgents: ReadonlySet<string> };

export function validatePlan(raw: PlannerOutput, limits: PlanLimits): { ok: true; plan: ValidatedPlan } | { ok: false; problems: string[] } {
  const problems: string[] = [];
  const tasks = raw.tasks;
  if (tasks.length === 0) problems.push("the plan has no tasks");
  if (tasks.length > limits.maxTasks) problems.push(`the plan has ${tasks.length} tasks; the objective allows at most ${limits.maxTasks}`);

  // Delegation must have a stated reason and cost estimate.
  if (raw.mode === "single_agent") {
    if (tasks.length !== 1) problems.push("single_agent mode must have exactly one task");
    if (raw.delegationReason !== "none") problems.push("single_agent mode must use delegationReason none");
  } else {
    if (raw.delegationReason === "none") problems.push(`${raw.mode} mode delegates work, so it needs a delegationReason other than none`);
    if (raw.estimatedTokenMultiple === undefined) problems.push(`${raw.mode} mode needs estimatedTokenMultiple (multi-agent runs typically cost 3-10x)`);
  }

  const byKey = new Map<string, PlannerTask>();
  for (const t of tasks) {
    if (byKey.has(t.key)) problems.push(`task key "${t.key}" is used twice`);
    byKey.set(t.key, t);
    const agent = t.agent ?? limits.defaultAgent;
    if (!limits.taskAgents.has(agent)) problems.push(`task "${t.key}" names agent "${agent}", which cannot run tasks`);
    if (t.acceptanceCriteria.length === 0) problems.push(`task "${t.key}" has no acceptance criteria`);
    const artNames = new Set<string>();
    for (const a of t.artifacts ?? []) {
      if (!ARTIFACT_NAME.test(a.name)) problems.push(`task "${t.key}" names artifact "${a.name}", which is not a valid artifact name`);
      if (artNames.has(a.name)) problems.push(`task "${t.key}" lists artifact "${a.name}" twice`);
      artNames.add(a.name);
    }
    for (const d of t.dependsOn) {
      if (d === t.key) problems.push(`task "${t.key}" depends on itself`);
      else if (!tasks.some((x) => x.key === d)) problems.push(`task "${t.key}" depends on unknown task "${d}"`);
    }
  }
  if (problems.length) return { ok: false, problems };

  // Acyclic: Kahn's algorithm, ties broken by plan order for determinism.
  const order: PlannerTask[] = [];
  const indegree = new Map(tasks.map((t) => [t.key, new Set(t.dependsOn).size]));
  const ready = tasks.filter((t) => indegree.get(t.key) === 0);
  while (ready.length) {
    const t = ready.shift()!;
    order.push(t);
    for (const u of tasks) {
      if (u.dependsOn.includes(t.key)) {
        indegree.set(u.key, indegree.get(u.key)! - 1);
        if (indegree.get(u.key) === 0) ready.push(u);
      }
    }
  }
  if (order.length !== tasks.length) {
    return { ok: false, problems: [`the dependencies form a cycle among: ${tasks.filter((t) => !order.includes(t)).map((t) => t.key).join(", ")}`] };
  }

  // Only the allowed workflow patterns.
  const dependents = (k: string) => tasks.filter((t) => t.dependsOn.includes(k));
  if (raw.mode === "sequential") {
    const chain = order.every((t, i) => (i === 0 ? t.dependsOn.length === 0 : t.dependsOn.length === 1 && t.dependsOn[0] === order[i - 1]!.key));
    if (!chain) problems.push("sequential mode must be a single chain: each task depends only on the one before it");
  }
  if (raw.mode === "fan_out_synthesis") {
    const sinks = tasks.filter((t) => dependents(t.key).length === 0);
    const sink = sinks[0];
    const others = tasks.filter((t) => t !== sink);
    if (tasks.length < 3 || sinks.length !== 1 || !sink) problems.push("fan_out_synthesis needs at least two independent tasks and exactly one synthesis task");
    else if (!others.every((t) => t.dependsOn.length === 0) || new Set(sink.dependsOn).size !== others.length) {
      problems.push("fan_out_synthesis: the independent tasks must have no dependencies, and the synthesis task must depend on all of them");
    }
  }

  // Tasks that can run at the same time must not share a resource.
  const reach = new Map<string, Set<string>>();
  const ancestors = (k: string): Set<string> => {
    if (reach.has(k)) return reach.get(k)!;
    const s = new Set<string>();
    for (const d of byKey.get(k)!.dependsOn) {
      s.add(d);
      for (const a of ancestors(d)) s.add(a);
    }
    reach.set(k, s);
    return s;
  };
  const sharedResources: Record<string, string[]> = {};
  for (const t of tasks) for (const r of t.sharedResources ?? []) (sharedResources[r] ??= []).push(t.key);
  // Two writers of one artifact are a shared resource too: conflicts would be
  // detected at write time (never a silent overwrite), but a plan that makes
  // them race is rejected up front.
  for (const t of tasks) for (const a of t.artifacts ?? []) if (a.access === "write") (sharedResources[`artifact:${a.name}`] ??= []).push(t.key);
  for (const [resource, users] of Object.entries(sharedResources)) {
    for (let i = 0; i < users.length; i++) {
      for (let j = i + 1; j < users.length; j++) {
        const a = users[i]!;
        const b = users[j]!;
        if (!ancestors(a).has(b) && !ancestors(b).has(a)) {
          problems.push(`tasks "${a}" and "${b}" both use shared resource "${resource}" but could run at the same time; order them with a dependency`);
        }
      }
    }
  }

  // Criteria: typed; ids are stable per task.
  const uncheckedCriteria: string[] = [];
  const planTasks: PlanTask[] = [];
  for (const t of order) {
    const criteria: Criterion[] = [];
    t.acceptanceCriteria.forEach((c, i) => {
      const parsed = Criterion.safeParse({ id: `c${i + 1}`, text: c.text, ...(c.check !== undefined ? { check: c.check } : {}), ...(c.artifact !== undefined ? { artifact: c.artifact } : {}) });
      if (!parsed.success) problems.push(`task "${t.key}" criterion ${i + 1} is invalid: ${parsed.error.issues[0]?.message}`);
      else {
        criteria.push(parsed.data);
        if (!parsed.data.check) uncheckedCriteria.push(`${t.key}/c${i + 1}`);
      }
    });
    planTasks.push({
      key: t.key,
      description: t.description,
      instructions: t.instructions ?? "",
      agent: t.agent ?? limits.defaultAgent,
      dependsOn: [...new Set(t.dependsOn)],
      criteria,
      verificationMethod: t.verification === "verifier_agent" ? "verifier_agent" : criteria.length > 0 && criteria.every((c) => c.check) ? "acceptance_checks" : "none",
      priority: t.priority ?? 0,
      sharedResources: t.sharedResources ?? [],
      artifacts: t.artifacts ?? [],
    });
  }
  if (problems.length) return { ok: false, problems };
  return {
    ok: true,
    plan: {
      mode: raw.mode,
      delegationReason: raw.delegationReason,
      estimatedTokenMultiple: raw.estimatedTokenMultiple ?? null,
      tasks: planTasks,
      notes: {
        uncheckedCriteria,
        sharedResources,
        ...(raw.mode === "single_agent"
          ? {}
          : { delegations: Object.fromEntries(raw.tasks.map((t) => [t.key, { reason: raw.delegationReason, ...(t.delegationNote ? { note: t.delegationNote.slice(0, 300) } : {}) }])) }),
      },
    },
  };
}
