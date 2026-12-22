import type { ModelOverride } from "../../../../src/agents/model-selector.ts";
import type { Effort } from "../../../../src/providers/types.ts";
import { ROLES, type Role } from "../team/outputs.ts";

/**
 * The model mixes to compare (docs/milestones/claude-models-plan.md). Data
 * only: a mix is passed to one run, and no agent definition changes.
 */
export type Mix = { id: string; label: string; roles: Record<Role, ModelOverride> };

const TIER = { "claude-haiku-5-5": "small", "claude-sonnet-5-6": "medium", "claude-opus-5-6": "large" } as const;
type Model = keyof typeof TIER;
const use = (model: Model, effort: Effort, justification: string): ModelOverride => ({ model, tier: TIER[model], effort, justification });
const all = (id: string, label: string, model: Model): Mix => ({
  id, label, roles: Object.fromEntries(ROLES.map((r) => [r, use(model, "medium", `model comparison: every role on ${model}`)])) as Mix["roles"],
});

const reads = use("claude-haiku-5-5", "high", "model comparison: more judgement than plain reading, still checked by code");
const judges = use("claude-opus-5-6", "medium", "model comparison: few calls, and a wrong verdict costs the most");

export const MIXES: Readonly<Record<string, Mix>> = {
  "all-haiku": all("all-haiku", "All Haiku 5.5", "claude-haiku-5-5"),
  "plan-mix": { id: "plan-mix", label: "The plan's mix: Haiku 5.5 reads, Opus 5.6 judges", roles: { analyst: reads, consolidator: reads, challenger: judges, verifier: judges, synthesiser: judges } },
  "all-opus": all("all-opus", "All Opus 5.6", "claude-opus-5-6"),
  "all-sonnet": all("all-sonnet", "All Sonnet 5.6", "claude-sonnet-5-6"),
};

/** A single-model option: every role on the same model. */
export const isSingleModel = (m: Pick<Mix, "roles">): boolean => new Set(ROLES.map((r) => m.roles[r].model)).size === 1;
