import { z } from "zod";

/**
 * Executable acceptance checks (M2 "basic acceptance checks"). Deliberately
 * small and safe: no regular expressions (planner-supplied patterns could
 * backtrack catastrophically) and no code execution.
 */
export const Check = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("non_empty") }),
  z.strictObject({ type: z.literal("contains"), value: z.string().min(1).max(500) }),
  z.strictObject({ type: z.literal("not_contains"), value: z.string().min(1).max(500) }),
  z.strictObject({ type: z.literal("equals"), value: z.string().max(2000) }),
  z.strictObject({ type: z.literal("one_of"), values: z.array(z.string().max(500)).min(1).max(50) }),
  z.strictObject({ type: z.literal("min_length"), value: z.number().int().min(0).max(100000) }),
  z.strictObject({ type: z.literal("max_length"), value: z.number().int().min(0).max(100000) }),
  /** A deterministic check supplied by a domain (CheckRegistry). Not offered to planners. */
  z.strictObject({ type: z.literal("registered"), name: z.string().regex(/^[a-z][a-z0-9_.]{1,63}$/) }),
]);
export type Check = z.infer<typeof Check>;

export const Criterion = z.strictObject({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/),
  text: z.string().min(1).max(1000),
  check: Check.optional(),
  /** Run the check on this shared artifact (as bound into the deliverable) instead of the result text. */
  artifact: z.string().regex(/^[a-z0-9][a-z0-9._/-]{0,127}$/).optional(),
  /** "style": never fails a task and is not sent back (improvement pass, batch 1). Default "required". */
  kind: z.enum(["required", "style"]).optional(),
});
export type Criterion = z.infer<typeof Criterion>;

/** JSON Schema for a check, in the subset the agent loader accepts. */
export const CHECK_JSON_SCHEMA = {
  anyOf: [
    { type: "object", additionalProperties: false, required: ["type"], properties: { type: { const: "non_empty" } } },
    { type: "object", additionalProperties: false, required: ["type", "value"], properties: { type: { const: "contains" }, value: { type: "string", minLength: 1, maxLength: 500 } } },
    { type: "object", additionalProperties: false, required: ["type", "value"], properties: { type: { const: "not_contains" }, value: { type: "string", minLength: 1, maxLength: 500 } } },
    { type: "object", additionalProperties: false, required: ["type", "value"], properties: { type: { const: "equals" }, value: { type: "string", maxLength: 2000 } } },
    { type: "object", additionalProperties: false, required: ["type", "values"], properties: { type: { const: "one_of" }, values: { type: "array", minItems: 1, maxItems: 50, items: { type: "string", maxLength: 500 } } } },
    { type: "object", additionalProperties: false, required: ["type", "value"], properties: { type: { const: "min_length" }, value: { type: "integer", minimum: 0, maximum: 100000 } } },
    { type: "object", additionalProperties: false, required: ["type", "value"], properties: { type: { const: "max_length" }, value: { type: "integer", minimum: 0, maximum: 100000 } } },
  ],
} as const;

export type CheckResult = { criterionId: string; passed: boolean; reason: string };

export function runCheck(criterion: Criterion, text: string): CheckResult | null {
  const c = criterion.check;
  if (!c) return null;
  const id = criterion.id;
  const ok = (passed: boolean, reason: string): CheckResult => ({ criterionId: id, passed, reason });
  switch (c.type) {
    case "non_empty":
      return ok(text.trim().length > 0, text.trim().length > 0 ? "result is not empty" : "result is empty");
    case "contains":
      return ok(text.includes(c.value), text.includes(c.value) ? `contains "${c.value}"` : `does not contain "${c.value}"`);
    case "not_contains":
      return ok(!text.includes(c.value), text.includes(c.value) ? `contains forbidden text "${c.value}"` : `does not contain "${c.value}"`);
    case "equals":
      return ok(text.trim() === c.value.trim(), text.trim() === c.value.trim() ? "matches the expected value" : `expected exactly "${c.value}"`);
    case "one_of":
      return ok(c.values.includes(text.trim()), c.values.includes(text.trim()) ? "is one of the allowed values" : `must be one of: ${c.values.join(", ")}`);
    case "min_length":
      return ok(text.length >= c.value, `length ${text.length}, minimum ${c.value}`);
    case "max_length":
      return ok(text.length <= c.value, `length ${text.length}, maximum ${c.value}`);
    case "registered":
      // Needs the orchestrator's CheckRegistry; evaluated without one it fails closed.
      return ok(false, `registered check ${c.name} needs a check registry`);
  }
}

/**
 * Domain checks: deterministic code, run by the orchestrator with the
 * deliverable, the criterion's target text, and the task's project. They must
 * not call models. An unknown name fails (fail closed).
 */
export type RegisteredCheck = (a: { text: string; content: unknown; projectId: string; objectiveId: string; taskId: string }) => Promise<{ passed: boolean; reason: string }>;
export type CheckRegistry = ReadonlyMap<string, RegisteredCheck>;
