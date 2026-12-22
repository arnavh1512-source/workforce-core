import { SUBMIT_RESULT } from "../tools/registry.ts";
import type { ToolSpec } from "./types.ts";

/**
 * Strict tool use for Anthropic (ADR-0039). Pure and deterministic: a resumed
 * run must send exactly the same tools (ADR-0037).
 *
 * The strict form is never narrower than the original: whatever the provider
 * does not accept is loosened and put into words. Our own validation keeps
 * using the original schema, so strict is a help, never a replacement.
 */
type Schema = Record<string, unknown>;
/** optional and unions are what this schema adds to the per-request limits. */
export type StrictResult = { ok: true; schema: Schema; optional: number; unions: number } | { ok: false; reason: string };

class NotStrict extends Error {}

/** Sent unchanged. Text lengths are accepted by the provider but not enforced. */
const KEPT = ["minLength", "maxLength"] as const;
/** Handled below, one by one. */
const HANDLED = new Set<string>([
  ...KEPT, "title", "type", "properties", "required", "additionalProperties", "items", "enum", "const", "anyOf", "oneOf", "description", "pattern", "format", "default",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "multipleOf", "minItems", "maxItems", "uniqueItems",
]);
const FREE_KEYS = "allows free keys, and a strict object can only have the keys it declares";

export function toStrictSchema(schema: unknown): StrictResult {
  const count = { optional: 0, unions: 0 };
  try {
    if ((schema as Schema | null)?.type !== "object") throw new NotStrict("(root): must be an object");
    return { ok: true, schema: convert(schema, "", count), ...count };
  } catch (err) {
    if (err instanceof NotStrict) return { ok: false, reason: err.message };
    throw err;
  }
}

function convert(schema: unknown, at: string, count: { optional: number; unions: number }): Schema {
  const no = (why: string) => new NotStrict(`${at || "(root)"}: ${why}`);
  if (schema === null || typeof schema !== "object") throw no("accepts any value or none");
  const s = schema as Schema;
  if (s.propertyNames !== undefined || s.patternProperties !== undefined) throw no(FREE_KEYS);
  for (const k of Object.keys(s)) if (!HANDLED.has(k)) throw no(`uses "${k}", which has no strict form here`);

  const out: Schema = {};
  const words: string[] = [];
  const forms = s.anyOf ?? s.oneOf;
  if (forms !== undefined) {
    const beside = Object.keys(s).find((k) => !["anyOf", "oneOf", "description", "title", "default"].includes(k)) ?? (s.anyOf && s.oneOf ? "oneOf" : undefined);
    if (beside) throw no(`"${s.anyOf ? "anyOf" : "oneOf"}" stands beside "${beside}"`);
    if (!Array.isArray(forms) || forms.length === 0) throw no("offers no forms to choose from");
    count.unions++;
    out.anyOf = forms.map((f) => convert(f, at, count));
    if (s.oneOf) words.push("Exactly one of the forms must fit.");
  } else if (s.enum !== undefined || s.const !== undefined) {
    // The values already fix the type, so it is left out (as the SDK's own helper does).
    const values = s.enum ?? [s.const];
    if (!Array.isArray(values) || values.length === 0 || values.some((v) => v !== null && typeof v === "object")) throw no("lists values that are not simple values");
    if (s.enum !== undefined) out.enum = s.enum;
    if (s.const !== undefined) out.const = s.const;
  } else if (s.type === undefined) {
    throw no("accepts any value");
  } else {
    out.type = s.type;
    if (Array.isArray(s.type)) {
      if (s.type.includes("object") || s.type.includes("array")) throw no("has a choice of types that includes a list or object");
      count.unions++;
    }
  }

  if (out.type === "object") {
    if (s.additionalProperties !== false) throw no(FREE_KEYS);
    const props = (s.properties ?? {}) as Schema;
    const required = (s.required ?? []) as string[];
    const missing = required.find((r) => !Object.hasOwn(props, r));
    if (missing !== undefined) throw no(`requires "${missing}", which it does not declare`);
    count.optional += Object.keys(props).filter((k) => !required.includes(k)).length;
    out.properties = Object.fromEntries(Object.entries(props).map(([k, v]) => [k, convert(v, at ? `${at}.${k}` : k, count)]));
    out.required = required;
    out.additionalProperties = false;
  }
  if (out.type === "array") {
    if (s.items === undefined) throw no("accepts any item");
    out.items = convert(s.items, `${at}[]`, count);
    // Only 0 and 1 are accepted; 1 is the closest that never refuses a good list.
    if (s.minItems !== undefined) out.minItems = Math.min(1, s.minItems as number);
  }

  if (s.title !== undefined) out.title = s.title;
  // Beside a fixed list of values a length says nothing new, and there is no type for it to belong to.
  if (out.type !== undefined) for (const k of KEPT) if (s[k] !== undefined) out[k] = s[k];
  const items = (n: unknown) => `${n} item${n === 1 ? "" : "s"}`;
  if (isLimit(s.minimum)) words.push(`At least ${s.minimum}.`);
  if (s.exclusiveMinimum !== undefined) words.push(`More than ${s.exclusiveMinimum}.`);
  if (isLimit(s.maximum)) words.push(`At most ${s.maximum}.`);
  if (s.exclusiveMaximum !== undefined) words.push(`Less than ${s.exclusiveMaximum}.`);
  if (s.multipleOf !== undefined) words.push(`A multiple of ${s.multipleOf}.`);
  if ((s.minItems as number) > 1) words.push(`At least ${items(s.minItems)}.`);
  if (s.maxItems !== undefined) words.push(`At most ${items(s.maxItems)}.`);
  if (s.uniqueItems === true) words.push("No repeated items.");
  if (s.format !== undefined) words.push(`Format: ${s.format}.`);
  if (s.default !== undefined) words.push(`Default: ${JSON.stringify(s.default)}.`);
  if (typeof s.pattern === "string") {
    if (out.type !== undefined && patternAccepted(s.pattern)) out.pattern = s.pattern;
    else words.push(`Must match the pattern ${s.pattern}`); // last, and without a full stop that could be read as part of it
  }
  const own = typeof s.description === "string" ? s.description.trim() : "";
  const text = [own && words.length && !/[.!?:]$/.test(own) ? `${own}.` : own, ...words].filter(Boolean).join(" ");
  if (text) out.description = text;
  return out;
}

/** The widest integers JavaScript can hold are zod's default bounds, not a rule worth telling the model. */
const isLimit = (n: unknown) => n !== undefined && n !== Number.MAX_SAFE_INTEGER && n !== Number.MIN_SAFE_INTEGER;

/** No lookaround, back-references or word boundaries. Escaped backslashes are removed first, so "\\b" is not taken for "\b". */
function patternAccepted(pattern: string): boolean {
  return !/\(\?<?[=!]|\\[1-9bBk]/.test(pattern.replaceAll("\\\\", ""));
}

/** What one request may hold, all strict tools together. null: no limit documented. */
export type StrictLimits = { model: string; maxTools: number; maxOptional: number | null; maxUnions: number | null; source: string; retrievedAt: string };
const SOURCE = { source: "https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules", retrievedAt: "2026-12-22" };
export const STRICT_LIMITS: readonly StrictLimits[] = [
  { model: "claude-haiku-5-5", maxTools: 20, maxOptional: 24, maxUnions: 16, ...SOURCE },
  { model: "claude-sonnet-5-6", maxTools: 256, maxOptional: null, maxUnions: null, ...SOURCE },
  { model: "claude-opus-5-6", maxTools: 256, maxOptional: null, maxUnions: null, ...SOURCE },
];

export type ToolPlan = { name: string; strict: true; schema: Schema } | { name: string; strict: false; reason: string };

/**
 * Decide for each tool of one request, in the order given. Room under the
 * limits goes to submit_result first, then in listed order; a tool that does
 * not fit is skipped and the next one tried.
 */
export function planStrictTools(tools: readonly ToolSpec[], model: string): ToolPlan[] {
  const limits = STRICT_LIMITS.find((l) => model === l.model || model.startsWith(`${l.model}-`));
  if (!limits) return tools.map((t) => ({ name: t.name, strict: false, reason: `no strict-tool limits on file for model "${model}"` }));
  const used = { tools: 0, optional: 0, unions: 0 };
  const plan = new Map<ToolSpec, ToolPlan>();
  for (const t of [...tools.filter((x) => x.name === SUBMIT_RESULT), ...tools.filter((x) => x.name !== SUBMIT_RESULT)]) {
    const r = toStrictSchema(t.inputSchema);
    const over = !r.ok ? null
      : used.tools + 1 > limits.maxTools ? `${limits.maxTools} strict tools`
      : used.optional + r.optional > (limits.maxOptional ?? Infinity) ? `${limits.maxOptional} optional fields`
      : used.unions + r.unions > (limits.maxUnions ?? Infinity) ? `${limits.maxUnions} union-typed fields`
      : null;
    if (!r.ok || over) {
      plan.set(t, { name: t.name, strict: false, reason: r.ok ? `over this model's limit of ${over} in one request` : r.reason });
      continue;
    }
    used.tools++;
    used.optional += r.optional;
    used.unions += r.unions;
    plan.set(t, { name: t.name, strict: true, schema: r.schema });
  }
  return tools.map((t) => plan.get(t)!);
}
