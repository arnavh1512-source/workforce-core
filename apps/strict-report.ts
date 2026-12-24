import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { buildDefinition, type AgentDefinition } from "../src/agents/loader.ts";
import { toolSpecs } from "../src/agents/runtime.ts";
import { planStrictTools, STRICT_LIMITS, type ToolPlan } from "../src/providers/strict-tools.ts";
import type { ToolSpec } from "../src/providers/types.ts";
import { ToolRegistry } from "../src/tools/registry.ts";
import type { ToolAdapter } from "../src/tools/types.ts";
import { WORKSPACE_TOOLS } from "../src/tools/workspace.ts";
import { readLibrary } from "../domains/diagnosis/src/advisor/tables.ts";
import { advisorState, advisorTools } from "../domains/diagnosis/src/advisor/tools.ts";
import { RunState, teamTools } from "../domains/diagnosis/src/team/run-state.ts";
import { InboundHost } from "../domains/inbound/src/host.ts";
import { inboundTools } from "../domains/inbound/src/tools.ts";
import { salesRegistry } from "../domains/sales/src/pipeline.ts";
import { BiHost } from "../domains/shopify-bi/src/host.ts";
import { biTools } from "../domains/shopify-bi/src/runtime.ts";

/**
 * pnpm strict:report [-- <model>]
 * Lists every tool and output schema (submit_result) of every agent
 * definition: strict or not, and why not (ADR-0039). It only reads schemas:
 * no tool runs and no model is called. Without a model, each agent is
 * checked against the limits of its own default model.
 */
const REPO = resolve(import.meta.dirname, "..");
export type AgentStrictReport = { file: string; id: string; model: string; /** As the agent defines them. */ specs: ToolSpec[]; tools: ToolPlan[] };

const registryOf = (tools: readonly ToolAdapter[]) => tools.reduce((r, t) => r.register(t), new ToolRegistry());
/** The tools each folder's agents may use. The hosts are empty: only names and schemas are read. A new domain must be added here (a test checks that every definition is covered). */
const REGISTRIES: Record<string, () => ToolRegistry> = {
  "definitions/agents": () => registryOf(WORKSPACE_TOOLS as unknown as ToolAdapter[]),
  "domains/diagnosis/agents": () => {
    const team = teamTools(new RunState({ project: "report", runId: "report", domain: null as never, records: [], computes: {} }), (id) => id);
    const files = readLibrary([]);
    return registryOf([...team, ...advisorTools(advisorState("report", files), files).filter((t) => !team.some((x) => x.name === t.name))]);
  },
  "domains/inbound/agents": () => registryOf(inboundTools(new InboundHost())),
  "domains/sales/agents": () => salesRegistry({ fetcher: null as never, directory: null as never, contacts: null as never }),
  "domains/shopify-bi/agents": () => registryOf([...biTools(new BiHost()), ...(WORKSPACE_TOOLS as unknown as ToolAdapter[])]),
};

export async function strictReport(model?: string): Promise<AgentStrictReport[]> {
  const out: AgentStrictReport[] = [];
  for (const [folder, registry] of Object.entries(REGISTRIES)) {
    const dir = join(REPO, folder);
    const tools = registry();
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".json")).sort()) {
      const def: AgentDefinition = await buildDefinition(JSON.parse(readFileSync(join(dir, f), "utf8")), f, dir, { registry: tools });
      const m = model ?? def.model.tiers[def.model.defaultTier]!;
      const specs = toolSpecs(def);
      out.push({ file: relative(REPO, join(dir, f)), id: def.id, model: m, specs, tools: planStrictTools(specs, m) });
    }
  }
  return out;
}

export function renderStrictReport(report: readonly AgentStrictReport[]): string {
  const all = report.flatMap((a) => a.tools);
  return [
    "| Agent | Tool | Sent as | Why not |",
    "| --- | --- | --- | --- |",
    ...report.flatMap((a) => a.tools.map((t) => `| ${a.id} | ${t.name} | ${t.strict ? "strict" : "not strict"} | ${t.strict ? "" : t.reason} |`)),
    "",
    `${report.length} agents, ${all.length} tools (submit_result included): ${all.filter((t) => t.strict).length} strict, ${all.filter((t) => !t.strict).length} not. Models: ${[...new Set(report.map((a) => a.model))].join(", ")}.`,
    "",
  ].join("\n");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const model = process.argv.slice(2).find((a) => a !== "--");
  if (model && !STRICT_LIMITS.some((l) => l.model === model)) throw new Error(`unknown model "${model}"; known: ${STRICT_LIMITS.map((l) => l.model).join(", ")}`);
  process.stdout.write(renderStrictReport(await strictReport(model)));
}
