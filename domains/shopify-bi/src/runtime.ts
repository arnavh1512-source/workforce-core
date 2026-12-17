import { join } from "node:path";
import { loadDefinitions, type AgentDefinition } from "../../../src/agents/loader.ts";
import { ToolRegistry } from "../../../src/tools/registry.ts";
import type { ToolAdapter } from "../../../src/tools/types.ts";
import { WORKSPACE_TOOLS } from "../../../src/tools/workspace.ts";
import type { CheckRegistry } from "../../../src/verification/checks.ts";
import type { BiHost } from "./host.ts";
import { assertPolicy } from "./policy.ts";
import { actionTools } from "./tools/actions.ts";
import { computeTools } from "./tools/compute.ts";
import { readTools } from "./tools/read.ts";
import { reportTools } from "./tools/reports.ts";
import { reportChecks } from "./verification/report-checks.ts";

export const AGENTS_DIR = join(import.meta.dirname, "../agents");

/** Every BI tool, policy-checked (ADR-0023). */
export function biTools(host: BiHost): ToolAdapter[] {
  const tools = [...readTools(host), ...computeTools(host), ...reportTools(), ...actionTools(host)];
  assertPolicy(tools);
  return tools;
}

/** The registry, agent definitions and checks the BI product runs with. */
export async function biRuntime(host: BiHost): Promise<{ registry: ToolRegistry; definitions: Map<string, AgentDefinition>; checks: CheckRegistry }> {
  const registry = new ToolRegistry();
  for (const t of [...biTools(host), ...(WORKSPACE_TOOLS as unknown as ToolAdapter[])]) registry.register(t);
  const definitions = await loadDefinitions(AGENTS_DIR, { registry });
  return { registry, definitions, checks: reportChecks(host) };
}
