import { z } from "zod";
import { ConfigError } from "../core/errors.ts";

/**
 * Agent input/output schemas are JSON Schema stored as data. We accept a
 * deliberately small subset and fail closed on anything else, so a schema we
 * do not fully enforce can never look as if it were enforced.
 */
export const ALLOWED_KEYWORDS: ReadonlySet<string> = new Set([
  "type",
  "properties",
  "required",
  "additionalProperties",
  "items",
  "enum",
  "const",
  "description",
  "title",
  "minLength",
  "maxLength",
  "pattern",
  "minimum",
  "maximum",
  "minItems",
  "maxItems",
  "anyOf",
]);

const ALLOWED_TYPES = new Set(["object", "array", "string", "number", "integer", "boolean", "null"]);

export function schemaProblems(schema: unknown, path = "#"): string[] {
  if (schema === null || typeof schema !== "object" || Array.isArray(schema)) {
    return [`${path}: schema must be an object`];
  }
  const s = schema as Record<string, unknown>;
  const problems: string[] = [];
  for (const key of Object.keys(s)) {
    if (!ALLOWED_KEYWORDS.has(key)) problems.push(`${path}: keyword "${key}" is not supported`);
  }
  const types = s.type === undefined ? [] : Array.isArray(s.type) ? s.type : [s.type];
  for (const t of types) {
    if (typeof t !== "string" || !ALLOWED_TYPES.has(t)) problems.push(`${path}: unsupported type ${JSON.stringify(t)}`);
  }
  if (s.type === undefined && s.enum === undefined && s.const === undefined && s.anyOf === undefined) {
    problems.push(`${path}: needs "type", "enum", "const" or "anyOf"`);
  }
  if (types.includes("object")) {
    if (s.additionalProperties !== false) {
      problems.push(`${path}: objects must set "additionalProperties": false`);
    }
    const props = (s.properties ?? {}) as Record<string, unknown>;
    if (typeof props !== "object" || props === null || Array.isArray(props)) {
      problems.push(`${path}/properties: must be an object`);
    } else {
      for (const [k, v] of Object.entries(props)) problems.push(...schemaProblems(v, `${path}/properties/${k}`));
      for (const r of (s.required as unknown[] | undefined) ?? []) {
        if (typeof r !== "string" || !(r in props)) problems.push(`${path}/required: "${String(r)}" is not a declared property`);
      }
    }
  } else if (s.additionalProperties !== undefined || s.properties !== undefined) {
    problems.push(`${path}: "properties"/"additionalProperties" only apply to objects`);
  }
  if (s.items !== undefined) problems.push(...schemaProblems(s.items, `${path}/items`));
  if (types.includes("array") && s.items === undefined) problems.push(`${path}: arrays must declare "items"`);
  if (s.anyOf !== undefined) {
    if (!Array.isArray(s.anyOf) || s.anyOf.length === 0) problems.push(`${path}/anyOf: must be a non-empty array`);
    else s.anyOf.forEach((sub, i) => problems.push(...schemaProblems(sub, `${path}/anyOf/${i}`)));
  }
  return problems;
}

export type CompiledSchema = { readonly json: Record<string, unknown>; readonly zod: z.ZodType };

export function compileSchema(schema: unknown, label: string): CompiledSchema {
  const problems = schemaProblems(schema);
  if (problems.length) throw new ConfigError(`${label}: unsupported schema\n  ${problems.join("\n  ")}`);
  try {
    return { json: schema as Record<string, unknown>, zod: z.fromJSONSchema(schema as never) as z.ZodType };
  } catch (err) {
    throw new ConfigError(`${label}: schema could not be compiled: ${(err as Error).message}`, { cause: err });
  }
}

export type ValidationResult<T = unknown> = { ok: true; value: T } | { ok: false; issues: string[] };

/** Validation issues are phrased so they can be returned to a model verbatim. */
export function validateAgainst(schema: CompiledSchema, value: unknown): ValidationResult {
  const parsed = schema.zod.safeParse(value);
  if (parsed.success) return { ok: true, value: parsed.data };
  return {
    ok: false,
    issues: parsed.error.issues.map((i) => `at ${i.path.length ? "/" + i.path.join("/") : "(root)"}: ${i.message}`),
  };
}
