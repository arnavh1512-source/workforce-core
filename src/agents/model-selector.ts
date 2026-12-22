import { ConfigError } from "../core/errors.ts";
import type { Effort } from "../providers/types.ts";
import type { AgentDefinition } from "./loader.ts";

const ORDER = ["small", "medium", "large"] as const;
export type Tier = (typeof ORDER)[number];
export type ModelChoice = { provider: string; model: string; tier: Tier; justification: string | null };

/**
 * One run's model for one role, used to compare models. The definition itself never changes.
 * `maxCostUsd` replaces the definition's cost cap for that run: a cap sized for a small model stops a large one.
 */
export type ModelOverride = { model: string; tier: Tier; effort?: Effort; maxCostUsd?: number; justification: string };

/**
 * Start from the definition's default tier. Choosing a costlier tier needs a
 * stated justification, which is recorded with the run. So does naming any
 * model other than the default one, whatever tier the caller calls it.
 */
export function selectModel(def: AgentDefinition, request: { tier?: Tier; model?: string; justification?: string } = {}): ModelChoice {
  const tier = request.tier ?? def.model.defaultTier;
  const model = request.model ?? def.model.tiers[tier];
  if (!model) throw new ConfigError(`agent "${def.id}" has no model for tier "${tier}"`);
  const costlier = ORDER.indexOf(tier) > ORDER.indexOf(def.model.defaultTier);
  const justification = request.justification?.trim() || null;
  if (costlier && !justification) throw new ConfigError(`choosing tier "${tier}" over the default "${def.model.defaultTier}" for "${def.id}" needs a justification`);
  const named = request.model !== undefined && request.model !== def.model.tiers[def.model.defaultTier];
  if (named && !justification) throw new ConfigError(`choosing model "${model}" over the default for "${def.id}" needs a justification`);
  return { provider: def.model.provider, model, tier, justification: costlier || named ? justification : null };
}
