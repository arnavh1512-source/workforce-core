import { isAllowedClass, pastedFrom, type Category, type ChangeClass } from "../../../../src/improve/policy.ts";
import { RULE_TEXT } from "./wording.ts";

/**
 * The proposer (batch 6; ADR-0026). It sees failure records of one client
 * (category and reason) and the current wording; nothing else. It cannot
 * reach the held-out set (no grant, and this module never imports the judge)
 * and never reads the verifier's code or thresholds (a test checks this
 * file's imports). It builds candidates only from the fixed wording library.
 */
export type Candidate = { cls: ChangeClass; key: string; projectId: string | null; scope: "client" | "global"; text: string; reason: string; category: Category; failures: number[] };

/** A candidate wording change for a client and agent, or null when there is nothing it may propose. */
export function proposeWording(opts: { projectId: string; agentKey: string; category: Category; failures: Array<{ id: number; reason: string }>; current: string | null; scope?: "client" | "global" }): Candidate | null {
  const rule = RULE_TEXT[opts.category];
  if (!rule) return null;
  const current = opts.current?.trim() ?? "";
  if (current.includes(rule)) return null;
  const text = current ? `${current}\n${rule}` : rule;
  // Never paste failing transcripts, answers or examples into a prompt.
  const pasted = pastedFrom(text, opts.failures.map((f) => f.reason));
  if (pasted) throw new Error(`refusing a candidate that repeats failure text ("${pasted}")`);
  return {
    cls: "prompt_wording",
    key: opts.agentKey,
    projectId: (opts.scope ?? "client") === "client" ? opts.projectId : null,
    scope: opts.scope ?? "client",
    text,
    reason: `${opts.failures.length} ${opts.category.replace("_", " ")} failures${(opts.scope ?? "client") === "client" ? ` for ${opts.projectId}` : " across clients"}: add the matching rule from the wording library`,
    category: opts.category,
    failures: opts.failures.map((f) => f.id),
  };
}

/**
 * A proposal in a class the loop may never apply (permissions, approval and
 * send rules, verifier checks and thresholds, spend caps, isolation, tool
 * definitions, its own rules, the evaluation sets, few-shot examples). It may
 * be drafted for a person; it is always queued, never applied.
 */
export function draftForPerson(cls: ChangeClass, opts: { key: string; projectId: string | null; text: string; reason: string; category: Category; failures: number[] }): Candidate {
  if (isAllowedClass(cls)) throw new Error(`${cls} is an allowed class; use proposeWording`);
  return { cls, key: opts.key, projectId: opts.projectId, scope: opts.projectId ? "client" : "global", text: opts.text, reason: opts.reason, category: opts.category, failures: opts.failures };
}
