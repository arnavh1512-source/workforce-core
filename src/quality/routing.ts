import { ConfigError } from "../core/errors.ts";
import type { AgentDefinition } from "../agents/loader.ts";
import { selectModel, type ModelChoice, type Tier } from "../agents/model-selector.ts";

/**
 * Money and model hygiene (improvement pass, batch 4; ADR-0026).
 *
 * Model routing is decided by code, per step type, never by an agent: a cheap
 * model for lookups, log reading, test runs and summaries; the main model for
 * judgment and anything that writes client-facing text. A definition states
 * its step type; the router picks the tier. The choice is fixed for the whole
 * task (the runtime refuses a reply from another model); a different model
 * is only used by a separate subagent task.
 */
export const STEP_TYPES = ["lookup", "log_reading", "test_run", "summary", "judgment", "client_text"] as const;
export type StepType = (typeof STEP_TYPES)[number];
export type ModelClass = "cheap" | "main";

export type RoutingConfig = {
  /** Which class of model each step type uses. */
  byStep: Record<StepType, ModelClass>;
  /** Which definition tier each class means (first tier the definition has, in order). */
  tiers: Record<ModelClass, readonly Tier[]>;
};

export const DEFAULT_ROUTING: RoutingConfig = {
  byStep: { lookup: "cheap", log_reading: "cheap", test_run: "cheap", summary: "cheap", judgment: "main", client_text: "main" },
  tiers: { cheap: ["small", "medium", "large"], main: ["large", "medium", "small"] },
};

/** The model a definition runs on, chosen by code from its step type. */
export function routeModel(def: AgentDefinition, config: RoutingConfig = DEFAULT_ROUTING): ModelChoice & { stepType: StepType; modelClass: ModelClass } {
  const stepType = (def as AgentDefinition & { stepType?: StepType }).stepType ?? "judgment";
  const cls = config.byStep[stepType];
  if (!cls) throw new ConfigError(`no routing for step type "${stepType}"`);
  const tier = config.tiers[cls].find((t) => def.model.tiers[t] !== undefined);
  if (!tier) throw new ConfigError(`agent "${def.id}" has no model for the ${cls} class (step type ${stepType})`);
  const choice = selectModel(def, { tier, justification: `routing by code: step type ${stepType} uses the ${cls} model` });
  return { ...choice, stepType, modelClass: cls };
}

/** Keep each agent's tool list small: a warning above the limit (default 15). */
export const TOOL_WARNING_LIMIT = 15;
export function toolCountWarnings(defs: Iterable<Pick<AgentDefinition, "id" | "tools">>, limit = TOOL_WARNING_LIMIT): string[] {
  return [...defs].filter((d) => d.tools.length > limit).map((d) => `agent "${d.id}" has ${d.tools.length} tools, above the limit of ${limit}: split it or drop tools it does not need`);
}

// ---- spend caps --------------------------------------------------------------------
/**
 * A cap at a multiple (3 to 5, default 4) of a normal run. The gate
 * "spend_caps" decides what happens at the cap: observe records an alert;
 * enforce stops the run (a hard stop). Promotion needs a person.
 */
export function capFromNormal(normalRunUsd: number, multiplier = 4): number {
  if (!(normalRunUsd > 0)) throw new ConfigError("a normal run cost must be positive");
  if (multiplier < 3 || multiplier > 5) throw new ConfigError(`the spend cap multiplier must be between 3 and 5 (got ${multiplier})`);
  return normalRunUsd * multiplier;
}

export type SpendCaps = {
  /** Cap for one task (all its attempts), by agent. */
  taskCapUsd?: (agentId: string, def: AgentDefinition) => number | null;
  /** Cap for one client (project) this calendar month. */
  projectMonthCapUsd?: (projectId: string) => number | null;
};

/** The default task cap: 4 times the definition's normal run cost, when it states one. */
export function defaultTaskCap(def: AgentDefinition): number | null {
  const normal = (def as AgentDefinition & { normalRunUsd?: number }).normalRunUsd;
  return normal ? capFromNormal(normal, 4) : null;
}

/** Cache hit rate of a set of calls, and whether it dropped against a baseline (default: by 20 points or more). */
export function cacheHitRate(u: { inputTokens: number; cacheReadTokens: number; cacheWriteTokens: number }): number | null {
  const total = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens;
  return total ? u.cacheReadTokens / total : null;
}
export function cacheDrop(current: number | null, baseline: number | null, points = 0.2): boolean {
  return current !== null && baseline !== null && baseline - current >= points;
}
