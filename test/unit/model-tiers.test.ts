import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { selectModel, type Tier } from "../../src/agents/model-selector.ts";
import type { AgentDefinition } from "../../src/agents/loader.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../src/providers/pricing.ts";
import { STRICT_LIMITS } from "../../src/providers/strict-tools.ts";
import { ESTIMATE_MARGIN, estimateAgent, PROFILES } from "../../src/quality/cost-estimate.ts";
import { capFromNormal, routeModel } from "../../src/quality/routing.ts";
import { MIXES } from "../../domains/diagnosis/src/evals/mixes.ts";

/**
 * The owner's model choice (2026-12-22, docs/costs.md). Every agent in the repo
 * is named here; a new one fails until the owner's choice for it is added.
 */
const MAPPING: Record<Tier, { model: string; agents: string[] }> = {
  small: { model: "claude-haiku-5-5", agents: ["sales-auditor", "sales-scorer", "sales-researcher", "inbound-responder", "bi-alert-agent", "bi-quality-agent", "bi-publish-agent", "bi-test-report-agent"] },
  medium: { model: "claude-sonnet-5-6", agents: ["worker", "diagnosis-analyst", "diagnosis-consolidator", "company-advisor", "company-briefing", "company-reviewer", "sales-drafter", "sales-reviewer", "sales-followup-planner", "bi-report-agent", "bi-review-pack-agent"] },
  large: { model: "claude-opus-5-6", agents: ["planner", "diagnosis-challenger", "diagnosis-verifier", "diagnosis-synthesiser", "verifier"] },
};
const WANTED = new Map(Object.entries(MAPPING).flatMap(([tier, t]) => t.agents.map((id) => [id, { tier: tier as Tier, model: t.model }] as const)));

/**
 * definitions/agents/verifier.json is owner-protected, so only the owner may move
 * it to Opus. Until then it must be exactly what it was; afterwards it is held to
 * the mapping and the caps like every other agent. Nothing in between passes.
 */
const OWNER_PENDING = { id: "verifier", tiers: { small: "claude-haiku-5-5" }, defaultTier: "small", version: 2 };

const root = join(import.meta.dirname, "../..");
/** Every *.json in a directory called "agents", wherever it is, so a new domain cannot be missed. */
function definitionFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (["node_modules", ".git", "dist", "fixtures", "test"].includes(e.name)) return [];
    const path = join(dir, e.name);
    if (e.isDirectory()) return definitionFiles(path);
    return e.name.endsWith(".json") && /(^|\/)agents$/.test(relative(root, dir)) ? [path] : [];
  });
}
type Raw = Pick<AgentDefinition, "id" | "version" | "model" | "effort" | "limits" | "normalRunUsd" | "stepType" | "playbooks">;
const definitions = definitionFiles(root).map((f) => JSON.parse(readFileSync(f, "utf8")) as Raw);
const pending = (d: Raw) => d.id === OWNER_PENDING.id && d.model.defaultTier === OWNER_PENDING.defaultTier;
const prices = new PriceTable(ANTHROPIC_PRICES);
const outputPrice = (model: string) => prices.cost(model, { inputTokens: 0, outputTokens: 1_000_000, cacheReadTokens: 0, cacheWriteTokens: 0 });

describe("which model each agent uses", () => {
  it("is stated for every definition in the repo, and for no agent that does not exist", () => {
    expect(definitions.map((d) => d.id).sort()).toEqual([...WANTED.keys()].sort());
  });

  it("no agent can reach a dearer model than the mapping, by any tier or route", () => {
    for (const d of definitions) {
      const want = WANTED.get(d.id);
      expect(want, `${d.id} has no stated tier`).toBeDefined();
      for (const model of Object.values(d.model.tiers)) expect(outputPrice(model!), `${d.id} names ${model}`).toBeLessThanOrEqual(outputPrice(want!.model));
    }
  });

  it("each names exactly its one model, under its tier, and code routes it there", () => {
    for (const d of definitions) {
      if (pending(d)) {
        expect({ id: d.id, tiers: d.model.tiers, defaultTier: d.model.defaultTier, version: d.version }).toEqual(OWNER_PENDING);
        continue;
      }
      const want = WANTED.get(d.id)!;
      expect([d.id, d.model.tiers, d.model.defaultTier]).toEqual([d.id, { [want.tier]: want.model }, want.tier]);
      const def = d as unknown as AgentDefinition;
      expect([selectModel(def).model, routeModel(def).model]).toEqual([want.model, want.model]);
      if (want.tier !== "small") expect([d.id, d.effort]).toEqual([d.id, "medium"]);
    }
  });

  it("every model in use has a price, strict-tool limits and a stated provider retention", () => {
    const retention = new Map<string, number>();
    for (const f of readdirSync(join(root, "migrations")).filter((x) => x.endsWith(".up.sql"))) {
      for (const insert of readFileSync(join(root, "migrations", f), "utf8").matchAll(/INSERT INTO wf\.diag_model_retention[^;]*;/g)) {
        for (const row of insert[0].matchAll(/\('([a-z0-9-]+)', (\d+),/g)) retention.set(row[1]!, Number(row[2]));
      }
    }
    const used = new Set([...definitions.flatMap((d) => Object.values(d.model.tiers)), ...Object.values(MAPPING).map((t) => t.model), ...Object.values(MIXES).flatMap((m) => Object.values(m.roles).map((r) => r.model))]);
    for (const model of used) expect([model, prices.has(model!), STRICT_LIMITS.some((l) => l.model === model), retention.has(model!)]).toEqual([model, true, true, true]);
    // Opus needs the client's consent to 30 days at the provider (ADR-0041).
    expect([retention.get("claude-opus-5-6"), retention.get("claude-sonnet-5-6"), retention.get("claude-haiku-5-5")]).toEqual([30, 0, 0]);
  });
});

describe("caps leave room for a normal run and one retry (estimates)", () => {
  const dearer = () => definitions.filter((d) => !pending(d) && WANTED.get(d.id)!.tier !== "small");

  it("every agent has an estimate", () => {
    expect(Object.keys(PROFILES).sort()).toEqual([...WANTED.keys()].sort());
  });

  it("for every Sonnet and Opus agent", () => {
    for (const d of dearer()) {
      const e = estimateAgent(d, PROFILES[d.id]!, prices);
      const normal = d.normalRunUsd!, per = d.model.maxOutputTokensPerCall;
      expect(normal, `${d.id}: a normal run costs more than normalRunUsd`).toBeGreaterThanOrEqual(e.typicalUsd);
      expect(capFromNormal(normal), `${d.id}: an enforced spend cap would stop a normal run`).toBeGreaterThanOrEqual(e.lastCallNeedUsd);
      expect(d.limits.maxCostUsd, `${d.id}: no money left to retry a cut-off reply`).toBeGreaterThanOrEqual(e.retryNeedUsd);
      expect(d.limits.maxOutputTokens, `${d.id}: no output left to retry a cut-off reply`).toBeGreaterThanOrEqual(e.retryNeedOutputTokens);
      expect(per).toBeGreaterThanOrEqual(4000);
      // A runaway is still stopped: a few times a normal run, never open-ended.
      expect(d.limits.maxCostUsd, `${d.id}: the cost cap is too loose`).toBeLessThanOrEqual(normal * 10);
      expect(d.limits.maxOutputTokens).toBeLessThanOrEqual(48_000);
    }
    expect(ESTIMATE_MARGIN).toBeGreaterThan(1);
  });
});
