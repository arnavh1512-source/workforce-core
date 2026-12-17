import { ConfigError } from "../core/errors.ts";
import type { AgentDefinition } from "./loader.ts";

const ORDER = ["small", "medium", "large"] as const;
export type Tier = (typeof ORDER)[number];
export type ModelChoice = { provider: string; model: string; tier: Tier; justification: string | null };

/**
 * Start from the definition's default tier. Choosing a costlier tier needs a
 * stated justification, which is recorded with the run.
 */
export function selectModel(def: AgentDefinition, request: { tier?: Tier; justification?: string } = {}): ModelChoice {
  const tier = request.tier ?? def.model.defaultTier;
  const model = def.model.tiers[tier];
  if (!model) throw new ConfigError(`agent "${def.id}" has no model for tier "${tier}"`);
  const costlier = ORDER.indexOf(tier) > ORDER.indexOf(def.model.defaultTier);
  const justification = request.justification?.trim() || null;
  if (costlier && !justification) throw new ConfigError(`choosing tier "${tier}" over the default "${def.model.defaultTier}" for "${def.id}" needs a justification`);
  return { provider: def.model.provider, model, tier, justification: costlier ? justification : null };
}
