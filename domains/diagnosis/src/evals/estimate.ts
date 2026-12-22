import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PriceTable } from "../../../../src/providers/pricing.ts";
import type { Effort, GenerateRequest, ModelProvider } from "../../../../src/providers/types.ts";
import { FakeAgentProvider } from "../../../../src/testing/fake-agents.ts";
import { carefulTeam } from "../fakes/agents.ts";
import { PRESETS } from "../presets.ts";
import { ROLES, type Role } from "../team/outputs.ts";
import { runExample, type Example } from "./golden.ts";
import type { Mix } from "./mixes.ts";

/**
 * What a real comparison would cost, worked out before any real call.
 * Prompt sizes are real: they are measured on the prompts the fake team sends.
 * Everything a fake cannot tell us is a guess, listed here and printed with
 * every estimate. Replace the guesses with measurements after the first real runs.
 */
export const ASSUMPTIONS = {
  /** JSON with ids is dense, so fewer bytes per token than prose. */
  bytesPerToken: 3,
  /** Tokens the provider adds for tool use (ADR-0019). */
  toolOverheadTokens: 286,
  /** A real agent looks around more than the scripted one. */
  extraTurns: 2,
  extraTurnTokens: 1500,
  /** Thinking is billed as output, and is sent back on later turns. */
  thinkingTokensPerTurn: { low: 300, medium: 1000, high: 2000, xhigh: 4000, max: 8000 } as Record<Effort, number>,
  /** For replies asked for again, and for findings the fake team does not make. */
  margin: 1.25,
} as const;

/** The most agent runs of each role in one business; it follows the steps in pipeline.ts. */
export const maxAgentRuns = (role: Role, areas: number): number => ({ analyst: areas, consolidator: 1, challenger: 1, verifier: 2, synthesiser: 2 })[role];

export type Turn = { promptBytes: number; outputBytes: number };
export type AgentTrace = { role: Role; turns: Turn[] };
export type RoleLimits = Record<Role, { maxCostUsd: number; maxOutputTokensPerCall: number }>;

/** `agentCapUsd` replaces every definition's cost cap, for the comparison only. */
export function roleLimits(agentCapUsd: number | null = null): RoleLimits {
  return Object.fromEntries(ROLES.map((r) => {
    const d = JSON.parse(readFileSync(join(import.meta.dirname, `../../agents/${r}.json`), "utf8")) as { limits: { maxCostUsd: number }; model: { maxOutputTokensPerCall: number } };
    return [r, { maxCostUsd: agentCapUsd ?? d.limits.maxCostUsd, maxOutputTokensPerCall: d.model.maxOutputTokensPerCall }];
  })) as RoleLimits;
}

/** The fake team's prompts for every business, once. Always fakes. */
export async function traceFakes(cases: readonly Example[]): Promise<AgentTrace[]> {
  const out: AgentTrace[] = [];
  for (const c of cases) {
    await runExample(c, carefulTeam, {
      providerFor: (role): ModelProvider => {
        const t: AgentTrace = { role, turns: [] };
        out.push(t);
        const inner = new FakeAgentProvider(carefulTeam[role]());
        return {
          id: inner.id, live: false,
          generate: async (q: GenerateRequest, o) => {
            const r = await inner.generate(q, o);
            t.turns.push({ promptBytes: Buffer.byteLength(JSON.stringify([q.system, q.tools, q.messages])), outputBytes: Buffer.byteLength(JSON.stringify(r.content)) });
            return r;
          },
        };
      },
    });
  }
  return out;
}

export type Estimate = {
  mix: string;
  businessRuns: number;
  expectedUsd: number;
  worstUsd: number;
  perBusinessUsd: number;
  perRole: Array<{ role: Role; expectedUsd: number }>;
  /** Roles whose own cost cap (in their definition) may refuse a normal last call on this model, the share of their runs, and the cap they need. */
  tightCaps: Array<{ role: Role; share: number; needUsd: number }>;
};

/** One agent run: each turn reads the earlier prompt from cache, writes what is new, and pays for its output. */
export function agentCost(t: AgentTrace, model: string, effort: Effort, prices: PriceTable): { usd: number; beforeLast: number; lastPrompt: number } {
  const A = ASSUMPTIONS;
  const tok = (bytes: number) => Math.ceil(bytes / A.bytesPerToken);
  const thinking = A.thinkingTokensPerTurn[effort];
  const steps = t.turns.map((x, i) => ({ grown: tok(x.promptBytes - (t.turns[i - 1]?.promptBytes ?? 0)) + (i ? thinking : A.toolOverheadTokens), out: tok(x.outputBytes) + thinking }));
  for (let i = 0; i < A.extraTurns; i++) steps.splice(-1, 0, { grown: A.extraTurnTokens + thinking, out: 150 + thinking });
  let prompt = 0, usd = 0, beforeLast = 0;
  for (const s of steps) {
    beforeLast = usd;
    usd += prices.cost(model, { inputTokens: 0, outputTokens: s.out, cacheReadTokens: prompt, cacheWriteTokens: s.grown });
    prompt += s.grown;
  }
  return { usd, beforeLast, lastPrompt: prompt };
}

export function estimateMix(mix: Mix, o: { cases: readonly Example[]; runs: number; traces: readonly AgentTrace[]; limits: RoleLimits; prices: PriceTable }): Estimate {
  const businessRuns = o.cases.length * o.runs;
  const perRole: Estimate["perRole"] = [];
  const tightCaps: Estimate["tightCaps"] = [];
  let worstUsd = 0;
  for (const role of ROLES) {
    const { model, effort } = mix.roles[role];
    const cap = o.limits[role];
    const runs = o.traces.filter((t) => t.role === role && t.turns.length).map((t) => agentCost(t, model, effort ?? "medium", o.prices));
    perRole.push({ role, expectedUsd: runs.reduce((n, r) => n + Math.min(cap.maxCostUsd, r.usd * ASSUMPTIONS.margin), 0) * o.runs });
    // The same check the runtime makes before the last call, using the provider's own token count.
    const need = runs.map((r) => r.beforeLast + o.prices.worstCase(model, Math.ceil(r.lastPrompt * 1.1) + 1000, cap.maxOutputTokensPerCall));
    const tight = need.filter((n) => n > cap.maxCostUsd).length;
    if (tight) tightCaps.push({ role, share: tight / runs.length, needUsd: Math.max(...need) });
    worstUsd += o.cases.reduce((n, c) => n + maxAgentRuns(role, PRESETS[c.sector].areas.length), 0) * cap.maxCostUsd * o.runs;
  }
  const expectedUsd = perRole.reduce((n, r) => n + r.expectedUsd, 0);
  return { mix: mix.id, businessRuns, expectedUsd, worstUsd, perBusinessUsd: expectedUsd / businessRuns, perRole, tightCaps };
}
