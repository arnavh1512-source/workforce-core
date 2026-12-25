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
import { DEPARTMENTS } from "../../../../src/workspace/guide-words.ts";
import type { AdvisorDeps } from "./run.ts";
import { maskLines } from "./tables.ts";

/**
 * An admin's goal, split into a part for each department (ADR-0073). The agent
 * proposes and holds no tool; nothing is given out until the admin says so.
 */
export const SplitInput = z.strictObject({
  goal: z.string().max(2000), day: z.string().max(10).nullable(), today: z.string().max(10),
  departments: z.array(z.strictObject({ slug: z.string().max(60), name: z.string().max(100), does: z.string().max(300) })).max(30),
});
export type SplitInput = z.infer<typeof SplitInput>;
export const Split = z.strictObject({
  parts: z.array(z.strictObject({ department: z.string().max(60), task: z.string().min(3).max(400) })).max(13),
  left: z.string().min(3).max(500),
});
export type Split = z.infer<typeof Split>;

/** What is read from the database, as the agent gets it: one line for each department, the numbers hidden. */
export function splitInput(goal: { words: string; due: string | null; departments: Array<{ slug: string; name: string }> }, today: string): SplitInput {
  return {
    goal: maskLines(goal.words).slice(0, 2000), day: goal.due, today,
    departments: goal.departments.slice(0, 30).map((d) => ({ slug: d.slug, name: d.name, does: Object.hasOwn(DEPARTMENTS, d.slug) ? DEPARTMENTS[d.slug]!.does : "" })),
  };
}

/** Only the company's departments, two parts of one at most, thirteen in all. What is dropped is said. */
export function tidy(s: Split, q: SplitInput): Split {
  const count = new Map<string, number>();
  const parts = s.parts.filter((p) => {
    if (p.department === "outcome" || !q.departments.some((d) => d.slug === p.department)) return false;
    count.set(p.department, (count.get(p.department) ?? 0) + 1);
    return count.get(p.department)! <= 2;
  }).slice(0, 13);
  const dropped = s.parts.length - parts.length;
  return { parts, left: dropped ? `${s.left.slice(0, 400)} ${dropped === 1 ? "One part was" : `${dropped} parts were`} left out: no such department, or more than two for one.` : s.left };
}

/** The words that point to a department, for the stand-in. */
const WORDS: Readonly<Record<string, RegExp>> = {
  finance: /\b(money|profit|costs?|cash|budget|loss(es)?|expenses?)\b/,
  sales: /\b(sell(s|ing)?|sold|sales?|leads?|revenue|buyers?)\b/,
  marketing: /\b(advert(s|ising)?|ads?|campaigns?|posts?|offers?|promot\w*|brand)\b/,
  invoices: /\b(invoices?|bills?|payments?|unpaid|overdue|collect(ion)?)\b/,
  inventory: /\b(stock(s|ed)?|reorder|warehouse)\b/,
  reports: /\b(reports?|numbers)\b/,
  customer_support: /\b(complaints?|complain\w*|refunds?|reviews?|unhappy)\b/,
  front_desk: /\b(bookings?|enquir\w*|inquir\w*|calls)\b/,
  hr: /\b(hir(e|es|ed|ing)|recruit\w*|staff|employees?|leave|training)\b/,
  procurement: /\b(suppliers?|vendors?|quotes?|buy(ing)?|purchas\w*)\b/,
  operations: /\b(process(es)?|deliver(y|ies)|checklists?|workflow|orders)\b/,
  it: /\b(backups?|passwords?|computers?|software|website|security)\b/,
  legal: /\b(contracts?|legal|licen[cs]es?|compliance|agreements?)\b/,
};
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** While real AI is off: departments the goal names, or whose words it uses. No judgement, and it says so. */
export function standInSplit(q: SplitInput): Split {
  const goal = q.goal.toLowerCase();
  // "IT" is also a word: that department is named only in capitals.
  const named = (d: { slug: string; name: string }) => (d.slug === "it" ? /\bIT\b/.test(q.goal) : new RegExp(`(?<![\\p{L}])${escape(d.name.toLowerCase())}(?![\\p{L}])`, "u").test(goal));
  const parts = q.departments.filter((d) => d.slug !== "outcome" && (named(d) || (Object.hasOwn(WORDS, d.slug) && WORDS[d.slug]!.test(goal)))).slice(0, 13)
    .map((d) => ({ department: d.slug, task: `Work out what ${d.name} should do for this goal, and write the plan.` }));
  return {
    parts,
    left: parts.length
      ? "Made without real AI, by plain rules: only departments your words point to. Check each one, and add or change what you need."
      : "Made without real AI: your words pointed to no department. Write the tasks yourself.",
  };
}

const DIR = join(import.meta.dirname, "../../agents");

export async function splitGoal(d: AdvisorDeps, q: SplitInput): Promise<{ status: "split"; split: Split } | { status: "failed"; reason: string }> {
  const def = await buildDefinition(JSON.parse(readFileSync(join(DIR, "goal-splitter.json"), "utf8")), "goal-splitter.json", DIR, { registry: new ToolRegistry() });
  const stopped = d.stopped ?? (async () => false);
  const session = new ToolGateway(new ToolRegistry(), d.audit).openSession(
    { agentId: def.id, projectId: d.project, objectiveId: `advisor:${d.project}`, taskId: "advisor:goal", grantedPermissions: new Set(def.permissions), quarantined: false },
    def.tools, def.outputSchema, { services: { stopped } as TaskServices, honeytokens: d.honeytokens },
  );
  const run = await runAgent({
    definition: def, input: q, provider: d.provider(def.id), session, stopped,
    model: selectModel(def), prices: d.prices, honeytokens: d.honeytokens, meter: spendMeter(d.spend, { projectId: d.project, agent: def.id, correlation: `advisor:${randomUUID()}` }),
  });
  if (run.status !== "submitted") return { status: "failed", reason: `${run.status}${"detail" in run ? `: ${run.detail}` : ""}` };
  const s = tidy(Split.parse(run.output), q);
  return { status: "split", split: { ...s, parts: s.parts.map((p) => ({ department: p.department, task: maskLines(p.task) })), left: maskLines(s.left).slice(0, 500) } };
}
