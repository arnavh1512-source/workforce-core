import { expect, it } from "vitest";
import { PriceTable } from "../../src/providers/pricing.ts";

const tier = { maxPromptTokens: null, input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25 };
const entry = { model: "fake", source: "fixture", retrievedAt: "n/a", tiers: [tier] };

it("rejects duplicate models and invalid rates", () => {
  expect(() => new PriceTable([entry, entry])).toThrow(/duplicate/);
  for (const rate of [-1, Infinity, NaN]) {
    expect(() => new PriceTable([{ ...entry, tiers: [{ ...tier, cacheWrite: rate }] }])).toThrow(/invalid price/);
  }
});

it("requires increasing tier limits with a single unbounded last tier", () => {
  for (const limits of [[10, 9], [10, 10], [null, 10], [1.5], [NaN]]) {
    const tiers = [...limits.map((maxPromptTokens) => ({ ...tier, maxPromptTokens })), tier];
    expect(() => new PriceTable([{ ...entry, tiers }])).toThrow(/tier/);
  }
});

it("bounds cache writes even when a shorter prompt costs more", () => {
  const first = { ...tier, maxPromptTokens: 100, cacheWrite: 3 };
  const prices = new PriceTable([{ ...entry, tiers: [first, tier] }]);
  first.cacheWrite = 0;
  const actual = prices.cost("fake", { inputTokens: 0, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 100 });
  expect(actual).toBeCloseTo(310 / 1_000_000, 12);
  expect(prices.worstCase("fake", 100, 5)).toBe(actual);
  expect(prices.worstCase("fake", 101, 5)).toBe(actual);
  expect(prices.worstCase("fake", 1000, 5)).toBeCloseTo(1260 / 1_000_000, 12);
  expect(() => prices.worstCase("unknown", 1, 1)).toThrow(/no verified price/);
});
