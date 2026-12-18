import type { Category } from "../../../../src/improve/policy.ts";

/**
 * The fixed library of wording the proposer may use (batch 6). A candidate is
 * built only from these lines: never from a failing transcript, a draft, an
 * answer or an example (the policy's pastedFrom guard checks that as well).
 * No few-shot examples: they are not an allowed change type.
 */
export const RULE_TEXT: Record<Category, string> = {
  wrong_number: "Quote every number exactly as the computation returned it; never round, convert or retype a figure.",
  uncited_number: "Every number in the text must be a claim with its citation, like [n3]; leave out any number you cannot cite.",
  unsupported_cause: "Never state a cause unless it cites data; otherwise write that the cause is data unavailable.",
  missing_data: "When a figure is missing, say data unavailable and name what is missing; never skip it silently.",
  tone: "Write plainly and briefly for a busy store owner; no jargon.",
  other: "",
};
