import type { PriceTable } from "../providers/pricing.ts";
import type { Effort } from "../providers/types.ts";
import type { AgentDefinition } from "../agents/loader.ts";
import { PLAYBOOK_TOKEN_CAP } from "../agents/playbooks.ts";

/**
 * What one agent run is likely to cost, and the room its caps must leave
 * (docs/costs.md). EVERY NUMBER HERE IS AN ESTIMATE. No real model has been
 * called. Replace the profiles with measurements after the first real runs.
 */

/** Thinking is billed as output, and is sent back on later turns. A guess per turn. */
export const THINKING_TOKENS_PER_TURN: Record<Effort, number> = { low: 300, medium: 1000, high: 2000, xhigh: 4000, max: 8000 };
/** ADR-0046: what one playbook adds to the prompt, rounded up (they measure about 375 to 470 tokens). */
export const TOKENS_PER_PLAYBOOK = 500;
/** For replies asked for again and work the guess misses. */
export const ESTIMATE_MARGIN = 1.25;
/** The runtime's own margin and overhead on a counted prompt, and its limit for a regrown reply (agents/runtime.ts). */
const COUNT_MARGIN = 1.1;
const REQUEST_OVERHEAD_TOKENS = 1000;
const MAX_GROWN_OUTPUT_TOKENS = 16_000;

/** One model call: tokens new to the prompt (written to the cache) and tokens of output, thinking included. */
export type Step = { grown: number; out: number };

/** Each turn reads the earlier prompt from cache, writes what is new, and pays for its output. */
export function runCost(model: string, steps: readonly Step[], prices: PriceTable): { usd: number; beforeLast: number; lastPrompt: number } {
  let prompt = 0, usd = 0, beforeLast = 0;
  for (const s of steps) {
    beforeLast = usd;
    usd += prices.cost(model, { inputTokens: 0, outputTokens: s.out, cacheReadTokens: prompt, cacheWriteTokens: s.grown });
    prompt += s.grown;
  }
  return { usd, beforeLast, lastPrompt: prompt };
}

/** A typical run of one agent: model calls, size of the first prompt, what each later turn adds, and visible output per turn. */
export type Profile = { turns: number; firstPrompt: number; growth: number; output: number };
const p = (turns: number, firstPrompt: number, growth: number, output: number): Profile => ({ turns, firstPrompt, growth, output });

/** Guesses, one per agent. First prompts follow the size of the instructions, schemas and tools; the rest is judgement. */
export const PROFILES: Readonly<Record<string, Profile>> = {
  planner: p(1, 5000, 0, 2000),
  worker: p(3, 5000, 3000, 1500),
  verifier: p(1, 8000, 0, 800),
  "diagnosis-analyst": p(5, 3500, 4000, 300),
  "diagnosis-consolidator": p(3, 3500, 4000, 800),
  "diagnosis-challenger": p(3, 2500, 3500, 500),
  "diagnosis-verifier": p(4, 2500, 3000, 500),
  "diagnosis-synthesiser": p(3, 3500, 7000, 1200),
  "company-reviewer": p(1, 9000, 0, 500),
  "company-briefing": p(7, 6000, 4000, 900),
  "company-advisor": p(7, 6000, 4000, 900),
  "inbound-responder": p(3, 2000, 700, 200),
  "sales-auditor": p(2, 800, 800, 100),
  "sales-scorer": p(2, 800, 500, 50),
  "sales-researcher": p(4, 1500, 2000, 250),
  "sales-drafter": p(3, 2000, 1000, 500),
  "sales-reviewer": p(2, 2000, 1500, 300),
  "sales-followup-planner": p(2, 1500, 800, 300),
  "bi-report-agent": p(6, 5000, 3000, 900),
  "bi-review-pack-agent": p(7, 6000, 3000, 900),
  "bi-test-report-agent": p(6, 5000, 3000, 900),
  "bi-alert-agent": p(4, 3000, 2000, 400),
  "bi-publish-agent": p(4, 3000, 1500, 300),
  "bi-quality-agent": p(2, 2000, 2000, 600),
};

export type AgentEstimate = {
  model: string;
  /** One run, with the margin. */
  typicalUsd: number;
  typicalOutputTokens: number;
  /** Spent before the last call, plus that call's worst case: a cap below this stops a normal run. */
  lastCallNeedUsd: number;
  /** The last reply is cut off and asked for again with double room: a cost cap below this refuses the retry. */
  retryNeedUsd: number;
  /** Output tokens the run total must hold for that. */
  retryNeedOutputTokens: number;
};

export function estimateAgent(def: Pick<AgentDefinition, "id" | "model" | "effort" | "playbooks">, profile: Profile, prices: PriceTable): AgentEstimate {
  const model = def.model.tiers[def.model.defaultTier]!;
  const thinking = THINKING_TOKENS_PER_TURN[def.effort ?? "medium"];
  const out = profile.output + thinking;
  const steps = Array.from({ length: profile.turns }, (_, i): Step => ({ grown: i ? profile.growth + thinking : profile.firstPrompt + Math.min(PLAYBOOK_TOKEN_CAP, (def.playbooks?.length ?? 0) * TOKENS_PER_PLAYBOOK), out }));
  const run = runCost(model, steps, prices);
  const per = def.model.maxOutputTokensPerCall;
  const regrown = Math.min(per * 2, MAX_GROWN_OUTPUT_TOKENS);
  const lastInput = Math.ceil(run.lastPrompt * COUNT_MARGIN) + REQUEST_OVERHEAD_TOKENS;
  const lastGrown = steps.at(-1)!.grown;
  const cutOff = prices.cost(model, { inputTokens: 0, outputTokens: per, cacheReadTokens: run.lastPrompt - lastGrown, cacheWriteTokens: lastGrown });
  return {
    model,
    typicalUsd: run.usd * ESTIMATE_MARGIN,
    typicalOutputTokens: out * profile.turns,
    lastCallNeedUsd: run.beforeLast + prices.worstCase(model, lastInput, per),
    retryNeedUsd: run.beforeLast + cutOff + prices.worstCase(model, lastInput, regrown),
    retryNeedOutputTokens: out * (profile.turns - 1) + per + regrown,
  };
}
