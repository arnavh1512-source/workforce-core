import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { buildDefinition } from "../../../../src/agents/loader.ts";
import { selectModel, type ModelOverride } from "../../../../src/agents/model-selector.ts";
import { runAgent } from "../../../../src/agents/runtime.ts";
import { spendMeter } from "../../../../src/quality/spend.ts";
import { ToolGateway } from "../../../../src/tools/gateway.ts";
import { ToolRegistry } from "../../../../src/tools/registry.ts";
import type { TaskServices } from "../../../../src/tools/types.ts";
import type { AdvisorDeps } from "./run.ts";

/**
 * The model that fits the work (ADR-0067). A small model reads the request once
 * and says how hard it is; code decides which model that means. It picks nothing
 * else: rights, files, tools and checks are the same whatever the size.
 */
export const SizeInput = z.strictObject({ request: z.string().max(4000), role: z.string().max(400), files: z.number().int().min(0) });
export const Size = z.strictObject({ size: z.enum(["quick", "normal", "hard"]), why: z.string().min(3).max(200) });
export type Size = z.infer<typeof Size>["size"];

/** "normal" is the agent's own model. The level is what a person reads on the result. */
export const MODEL_FOR: Readonly<Record<Size, Omit<ModelOverride, "justification"> | null>> = {
  quick: { model: "claude-haiku-5-5", tier: "small" },
  normal: null,
  // Dearer, and needs room: a cap sized for the medium model would stop it half way.
  hard: { model: "claude-opus-5-6", tier: "large", maxCostUsd: 3 },
};
export const LEVEL_FOR = { quick: "entry", normal: "mid", hard: "senior" } as const satisfies Record<Size, string>;

const DIR = join(import.meta.dirname, "../../agents");

/** How hard the request is. When that cannot be told, it is normal: the choice never stops the work. */
export async function sizeOf(d: AdvisorDeps, q: z.infer<typeof SizeInput>): Promise<{ size: Size; why: string }> {
  const def = await buildDefinition(JSON.parse(readFileSync(join(DIR, "sizer.json"), "utf8")), "sizer.json", DIR, { registry: new ToolRegistry() });
  const stopped = d.stopped ?? (async () => false);
  const session = new ToolGateway(new ToolRegistry(), d.audit).openSession(
    { agentId: def.id, projectId: d.project, objectiveId: `advisor:${d.project}`, taskId: "advisor:size", grantedPermissions: new Set(def.permissions), quarantined: false },
    def.tools, def.outputSchema, { services: { stopped } as TaskServices, honeytokens: d.honeytokens },
  );
  const run = await runAgent({
    definition: def, input: { ...q, request: q.request.slice(0, 4000) }, provider: d.provider(def.id), session, stopped,
    model: selectModel(def), prices: d.prices, honeytokens: d.honeytokens, meter: spendMeter(d.spend, { projectId: d.project, agent: def.id, correlation: `advisor:${randomUUID()}` }),
  });
  return run.status === "submitted" ? Size.parse(run.output) : { size: "normal", why: "its size could not be told" };
}
