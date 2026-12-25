import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { Orchestrator, REVIEW_TIMEOUT_MS } from "../../src/orchestrator/orchestrator.ts";
import { requestTimeoutMs } from "../../src/providers/anthropic.ts";

/**
 * ADR-0045: a run's time limit covers one full reply at the pace the provider
 * adapter allows for (25 ms per token) and the retry of a cut-off reply with
 * doubled room.
 */
const root = join(import.meta.dirname, "../..");
const dirs = ["definitions/agents", ...["diagnosis", "shopify-bi"].map((d) => `domains/${d}/agents`)];
type Def = { id: string; timeoutMs: number; model: { maxOutputTokensPerCall: number }; limits: { maxOutputTokens: number } };
const defs = dirs.flatMap((dir) => readdirSync(join(root, dir)).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(root, dir, f), "utf8")) as Def));

describe("time limits", () => {
  it("cover a long reply and its doubled retry", () => {
    expect(defs.length).toBeGreaterThanOrEqual(12);
    for (const d of defs) {
      const first = Math.min(d.model.maxOutputTokensPerCall, d.limits.maxOutputTokens);
      const grown = Math.min(first * 2, 16_000, d.limits.maxOutputTokens - first);
      const needed = (first + (grown > first ? grown : 0)) * 25;
      expect([d.id, d.timeoutMs >= needed, needed]).toEqual([d.id, true, needed]);
    }
  });
  it("uses the same pace as the adapter", () => {
    expect(requestTimeoutMs(16_000)).toBe(16_000 * 25);
  });
});

const byId = (id: string) => defs.find((d) => d.id === id)!;

describe("the review time limit", () => {
  const limit = (verifierTimeoutMs: number) => {
    const definitions = new Map([["verifier", { id: "verifier", timeoutMs: verifierTimeoutMs }]]);
    const o = new Orchestrator({ definitions, queue: {}, honeytokens: {} } as never);
    return (o as unknown as { o: { reviewTimeoutMs: number } }).o.reviewTimeoutMs;
  };
  it("is never shorter than the verifier's own run", () => {
    expect(limit(600_000)).toBeGreaterThan(600_000);
    expect(limit(byId("verifier").timeoutMs)).toBeGreaterThan(byId("verifier").timeoutMs);
    expect(limit(1000)).toBe(REVIEW_TIMEOUT_MS);
  });
});
