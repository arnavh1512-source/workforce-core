/**
 * What to do when a model returns output that fails its schema (ADR-0012).
 *
 * Each re-ask is a provider-level retry and is charged to provider_attempt.
 * Re-asks are bounded (default 2). Once the re-ask budget or the
 * provider_attempt budget is spent, the execution fails and is charged to
 * task_attempt. There is no third path, so this can never loop.
 */
export type InvalidOutputState = {
  schemaReasksUsed: number;
  maxSchemaReasks: number;
  providerAttempt: number;
  maxProviderAttempts: number;
};

export type InvalidOutputDecision =
  | { action: "reask"; next: { schemaReasksUsed: number; providerAttempt: number } }
  | { action: "fail_execution"; chargeTo: "task_attempt"; reason: "schema_reasks_exhausted" | "provider_attempts_exhausted" };

export const DEFAULT_MAX_SCHEMA_REASKS = 2;

export function decideOnInvalidOutput(s: InvalidOutputState): InvalidOutputDecision {
  for (const [k, v] of Object.entries(s)) {
    if (!Number.isInteger(v) || v < 0) throw new RangeError(`${k} must be a non-negative integer, got ${v}`);
  }
  if (s.schemaReasksUsed >= s.maxSchemaReasks) {
    return { action: "fail_execution", chargeTo: "task_attempt", reason: "schema_reasks_exhausted" };
  }
  if (s.providerAttempt + 1 > s.maxProviderAttempts) {
    return { action: "fail_execution", chargeTo: "task_attempt", reason: "provider_attempts_exhausted" };
  }
  return { action: "reask", next: { schemaReasksUsed: s.schemaReasksUsed + 1, providerAttempt: s.providerAttempt + 1 } };
}

export function reaskMessage(issues: string[]): string {
  return [
    "Your last result did not match the required output schema, so it was not accepted.",
    "Problems found:",
    ...issues.map((i) => `- ${i}`),
    "Submit the result again, corrected to match the schema.",
  ].join("\n");
}
