import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { buildDefinition } from "../../../../src/agents/loader.ts";
import { selectModel } from "../../../../src/agents/model-selector.ts";
import { runAgent } from "../../../../src/agents/runtime.ts";
import { spendMeter } from "../../../../src/quality/spend.ts";
import { ToolGateway } from "../../../../src/tools/gateway.ts";
import { ToolRegistry } from "../../../../src/tools/registry.ts";
import type { TaskServices } from "../../../../src/tools/types.ts";
import { quiet } from "./memory.ts";
import type { AdvisorDeps } from "./run.ts";
import { readLibrary, type Upload } from "./tables.ts";
import { advisorState, advisorTools } from "./tools.ts";

/**
 * A first draft of "How we do it" for one department, from that department's files (ADR-0077).
 * An admin reads it, changes it and says yes; until then nothing uses it.
 */
export const DraftInput = z.strictObject({ department: z.string().max(100), does: z.string().max(300), today: z.string().max(10) });
export type DraftInput = z.infer<typeof DraftInput>;
const Point = z.string().min(3).max(300);
export const Draft = z.strictObject({
  good: z.string().min(3).max(800),
  steps: z.array(z.strictObject({ text: Point, file: z.string().max(200).nullable() })).max(12),
  checks: z.array(Point).max(8),
  mistakes: z.array(Point).max(8),
  ask: z.array(Point).max(8),
});
export type Draft = z.infer<typeof Draft>;
export const MOST_NOTE = 6000;

/** Five short parts. Code says whether the file a step names is one the agent could open. */
export function renderDraft(d: Draft, files: readonly string[]): string {
  const named = (file: string | null) => files.find((f) => f.toLowerCase() === file?.trim().toLowerCase());
  const one = (s: string) => s.replace(/\s+/g, " ").trim();
  const step = (s: Draft["steps"][number], i: number) => `${i + 1}. ${one(s.text)} (${named(s.file) ? `from ${named(s.file)}` : "not from a file"})`;
  const parts: Array<[heading: string, lines: string[]]> = [
    ["What good looks like", [one(d.good)]],
    ["Steps", d.steps.map(step)],
    ["Checks", d.checks.map((x) => `- ${one(x)}`)],
    ["Mistakes to avoid", d.mistakes.map((x) => `- ${one(x)}`)],
    ["Ask a person when", d.ask.map((x) => `- ${one(x)}`)],
  ];
  const text = () => quiet(parts.map(([h, lines]) => [h, ...lines].join("\n")).join("\n\n"));
  // Too long: the longest part loses its last line, so that all five parts stay.
  while (text().length > MOST_NOTE) {
    parts.reduce((a, b) => (b[1].join("").length > a[1].join("").length ? b : a))[1].pop();
  }
  return text();
}

export const SAMPLE_MARK = "SAMPLE made without real AI";
/** While real AI is off: the shape of a note, plainly marked, and nothing about the company. */
export const standInDraft = (): Draft => ({
  good: `${SAMPLE_MARK}. This is not your company's way of working: rewrite it before you use it.`,
  steps: [{ text: "Write the first thing your team does, and who does it.", file: null }, { text: "Write what happens next.", file: null }],
  checks: ["Write what is checked before the work is handed over."],
  mistakes: ["Write what went wrong before."],
  ask: ["Write when a person must decide."],
});

const DIR = join(import.meta.dirname, "../../agents");

export async function draftNote(d: AdvisorDeps, q: DraftInput, files: readonly Upload[]): Promise<{ status: "drafted"; body: string } | { status: "failed"; reason: string }> {
  const lib = readLibrary(files);
  if (!lib.tables.length && !lib.docs.length) return { status: "failed", reason: "no file could be read" };
  const registry = new ToolRegistry();
  for (const t of advisorTools(advisorState(d.project, lib), lib)) if (["list_files", "read_document", "read_rows"].includes(t.name)) registry.register(t);
  const def = await buildDefinition(JSON.parse(readFileSync(join(DIR, "playbook-drafter.json"), "utf8")), "playbook-drafter.json", DIR, { registry });
  const stopped = d.stopped ?? (async () => false);
  const session = new ToolGateway(registry, d.audit).openSession(
    { agentId: def.id, projectId: d.project, objectiveId: `advisor:${d.project}`, taskId: "advisor:playbook", grantedPermissions: new Set(def.permissions), quarantined: false },
    def.tools, def.outputSchema, { services: { stopped } as TaskServices, honeytokens: d.honeytokens },
  );
  const run = await runAgent({
    definition: def, input: q, provider: d.provider(def.id), session, stopped,
    model: selectModel(def), prices: d.prices, honeytokens: d.honeytokens, meter: spendMeter(d.spend, { projectId: d.project, agent: def.id, correlation: `advisor:${randomUUID()}` }),
  });
  if (run.status !== "submitted") return { status: "failed", reason: `${run.status}${"detail" in run ? `: ${run.detail}` : ""}` };
  return { status: "drafted", body: renderDraft(Draft.parse(run.output), [...lib.tables.map((t) => t.file), ...lib.docs.map((x) => x.file)]) };
}
