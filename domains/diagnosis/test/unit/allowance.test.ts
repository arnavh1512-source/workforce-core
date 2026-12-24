import { readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * First real Finance run (docs/first-runs.md, step 4): every turn sends the whole
 * conversation again and all of it counts, so 150,000 input tokens lasted about
 * 7 of the 12 turns. One analyst ran out and the whole check-up was lost.
 * The largest request in that run was 28,561 tokens. The money cap stays the guard on cost.
 */
const LARGEST_REQUEST = 28_561;
const dir = new URL("../../agents/", import.meta.url);
const defs = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(new URL(f, dir), "utf8")));

describe("the Finance team's reading allowance", () => {
  it("covers the five team roles the advisor, its briefing and the reviewer", () => expect(defs).toHaveLength(8));
  it.each(defs.map((d) => [d.id, d.limits]))("%s can read its conversation on every turn it is given", (_id, limits) => {
    expect(limits.maxInputTokens).toBeGreaterThanOrEqual(limits.maxTurns * LARGEST_REQUEST);
  });
  it.each(defs.map((d) => [d.id, d.limits.maxCostUsd]))("%s keeps its money cap", (id, cap) => {
    expect(cap).toBeLessThanOrEqual(/analyst|consolidator/.test(id) ? 0.6 : /company-(?:advisor|briefing)/.test(id) ? 1.5 : 1);
  });
});
