import { ConfigError } from "../core/errors.ts";
import type { Usage } from "./types.ts";

/**
 * Prices per million tokens. Every entry names its source and the date it
 * was read; unknown models are refused (fail closed), because a spend cap
 * with a guessed price is not a cap.
 */
export type PriceTier = {
  /** Applies when the prompt (all input tokens, cached included) is at most this many tokens; null = no upper bound. */
  maxPromptTokens: number | null;
  input: number;
  output: number;
  cacheRead: number;
  /** 5-minute cache write, the only kind the adapter asks for (ADR-0037). */
  cacheWrite: number;
};
export type PriceEntry = { model: string; source: string; retrievedAt: string; tiers: PriceTier[] };

export class UnknownModelPriceError extends ConfigError {}

export class PriceTable {
  private readonly entries = new Map<string, PriceEntry>();
  constructor(entries: PriceEntry[]) {
    for (const e of entries) {
      if (!e.tiers.length || e.tiers.at(-1)!.maxPromptTokens !== null) throw new ConfigError(`price entry ${e.model} needs a final unbounded tier`);
      if (this.entries.has(e.model)) throw new ConfigError(`duplicate price entry ${e.model}`);
      let previous = 0;
      for (const [i, t] of e.tiers.entries()) {
        const limit = t.maxPromptTokens;
        if (limit === null ? i !== e.tiers.length - 1 : !Number.isSafeInteger(limit) || limit <= previous) throw new ConfigError(`invalid tier order for ${e.model}`);
        if ([t.input, t.output, t.cacheRead, t.cacheWrite].some((rate) => !Number.isFinite(rate) || rate < 0)) throw new ConfigError(`invalid price for ${e.model}`);
        previous = limit ?? previous;
      }
      this.entries.set(e.model, structuredClone(e));
    }
  }

  has(model: string): boolean {
    return this.entries.has(model);
  }

  private entry(model: string): PriceEntry {
    const e = this.entries.get(model);
    if (!e) throw new UnknownModelPriceError(`no verified price for model "${model}"; refusing to run without a cost cap`);
    return e;
  }

  private tier(model: string, promptTokens: number): PriceTier {
    return this.entry(model).tiers.find((t) => t.maxPromptTokens === null || promptTokens <= t.maxPromptTokens)!;
  }

  cost(model: string, u: Usage): number {
    const prompt = u.inputTokens + u.cacheReadTokens + u.cacheWriteTokens;
    const t = this.tier(model, prompt);
    return (u.inputTokens * t.input + u.outputTokens * t.output + u.cacheReadTokens * t.cacheRead + u.cacheWriteTokens * t.cacheWrite) / 1_000_000;
  }

  /** Upper bound on what one call can cost: the whole prompt may be written to the cache, which costs more than plain input. */
  worstCase(model: string, inputTokensUpperBound: number, maxOutputTokens: number): number {
    // The real prompt may be shorter than the bound and fall in a lower, dearer tier: price every tier it can reach.
    let bound = 0;
    for (const t of this.entry(model).tiers) {
      const tokens = Math.min(inputTokensUpperBound, t.maxPromptTokens ?? inputTokensUpperBound);
      bound = Math.max(bound, tokens * Math.max(t.input, t.cacheWrite, t.cacheRead) + maxOutputTokens * t.output);
      if (tokens === inputTokensUpperBound) break;
    }
    return bound / 1_000_000;
  }
}

/** Verified against platform.claude.com/docs/en/about-claude/pricing on the date in each entry (ADR-0019, ADR-0037). */
export const ANTHROPIC_PRICES: PriceEntry[] = [
  {
    model: "claude-haiku-5-5",
    source: "https://platform.claude.com/docs/en/about-claude/pricing",
    retrievedAt: "2026-12-22",
    tiers: [
      { maxPromptTokens: 100_000, input: 0.1, output: 0.5, cacheRead: 0.01, cacheWrite: 0.125 },
      { maxPromptTokens: null, input: 0.5, output: 2.5, cacheRead: 0.05, cacheWrite: 0.625 },
    ],
  },
  {
    model: "claude-sonnet-5-6",
    source: "https://platform.claude.com/docs/en/about-claude/pricing",
    retrievedAt: "2026-12-22",
    tiers: [{ maxPromptTokens: null, input: 2, output: 10, cacheRead: 0.1, cacheWrite: 2.5 }],
  },
  {
    model: "claude-opus-5-6",
    source: "https://platform.claude.com/docs/en/about-claude/pricing",
    retrievedAt: "2026-12-22",
    tiers: [{ maxPromptTokens: null, input: 4, output: 20, cacheRead: 0.2, cacheWrite: 5 }],
  },
];
