import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { MODEL_ROLES, SalesPipeline, salesDefinitions, salesRegistry } from "../../domains/sales/src/pipeline.ts";
import { MAX_ANALYSTS, RUN_TTL_SECONDS } from "../../domains/diagnosis/src/pipeline.ts";
import { PRESETS } from "../../domains/diagnosis/src/presets.ts";
import { fakeResponder } from "../../domains/inbound/src/runtime.ts";
import { Orchestrator, REVIEW_TIMEOUT_MS } from "../../src/orchestrator/orchestrator.ts";
import { requestTimeoutMs } from "../../src/providers/anthropic.ts";

/**
 * ADR-0045: a run's time limit covers one full reply at the pace the provider
 * adapter allows for (25 ms per token) and the retry of a cut-off reply with
 * doubled room.
 */
const root = join(import.meta.dirname, "../..");
const dirs = ["definitions/agents", ...["diagnosis", "inbound", "sales", "shopify-bi"].map((d) => `domains/${d}/agents`)];
type Def = { id: string; timeoutMs: number; model: { maxOutputTokensPerCall: number }; limits: { maxOutputTokens: number } };
const defs = dirs.flatMap((dir) => readdirSync(join(root, dir)).filter((f) => f.endsWith(".json")).map((f) => JSON.parse(readFileSync(join(root, dir, f), "utf8")) as Def));

describe("time limits", () => {
  it("cover a long reply and its doubled retry", () => {
    expect(defs.length).toBeGreaterThan(20);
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

/** What a worker holds must outlast the runs it holds it for. */
describe("ownership lasts as long as the work", () => {
  const sales = async () => {
    const definitions = await salesDefinitions(salesRegistry({} as never));
    const claims: number[] = [];
    const ownership = { ownClaim: async (...a: unknown[]) => (claims.push(a[4] as number), null), ownRelease: async () => true };
    const p = new SalesPipeline({ definitions, ownership, services: {}, project: "p", owner: "w", honeytokens: {}, audit: {}, spend: {} } as never);
    return { p, claims };
  };
  const seconds = (id: string) => byId(id).timeoutMs / 1000;

  it("a lead: research and every draft and review attempt", async () => {
    const { p, claims } = await sales();
    expect(await p.run(["l1"])).toEqual([{ leadId: "l1", outcome: "busy" }]);
    expect(MODEL_ROLES).toContain("drafter");
    expect(claims[0]).toBeGreaterThanOrEqual(seconds("sales-researcher") + 2 * (seconds("sales-drafter") + seconds("sales-reviewer")));
    expect(claims[0]).toBeLessThanOrEqual(3600);
  });
  it("a follow-up: its planner run", async () => {
    const { p, claims } = await sales();
    await p.planFollowUps(["l1"], "2027-01-01");
    expect(claims[0]).toBeGreaterThan(seconds("sales-followup-planner"));
  });
  it("a diagnosis run: one step, with analysts one at a time, or two synthesiser attempts", () => {
    const areas = Math.max(...Object.values(PRESETS).map((x) => x.areas.length));
    expect(areas).toBeLessThanOrEqual(MAX_ANALYSTS);
    expect(RUN_TTL_SECONDS).toBeGreaterThan(Math.max(areas * seconds("diagnosis-analyst"), 2 * seconds("diagnosis-synthesiser")));
    expect(RUN_TTL_SECONDS).toBeLessThanOrEqual(3600);
  });
  it("a conversation: the responder's run", async () => {
    const { responder } = await fakeResponder({ behaviour: (() => { throw new Error("no model call"); }) as never, now: () => new Date("2027-01-01T10:00:00Z") });
    const d = (responder as unknown as { d: { ownership: { ownClaim: (...a: unknown[]) => Promise<string | null> } } }).d;
    const claim = vi.spyOn(d.ownership, "ownClaim").mockResolvedValue(null);
    await responder.handle({ clientId: "smile-dental", channel: "web_chat", customer: "visitor-1", text: "hello" });
    expect(claim.mock.calls[0]![4]).toBeGreaterThan(seconds("inbound-responder"));
  });
});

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
