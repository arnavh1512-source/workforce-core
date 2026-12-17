import { describe, expect, it } from "vitest";
import { ALLOWED_KEYWORDS, compileSchema, schemaProblems, validateAgainst } from "../../src/agents/schema.ts";

/**
 * T2: every keyword form the loader accepts must be enforced, so a schema can
 * never look stricter than it is. Each row has a value that must pass and a
 * value that must fail.
 */
const CASES: Array<[name: string, schema: Record<string, unknown>, good: unknown, bad: unknown]> = [
  ["type string", { type: "string" }, "a", 1],
  ["type number", { type: "number" }, 1.5, "1"],
  ["type integer", { type: "integer" }, 2, 1.5],
  ["type boolean", { type: "boolean" }, true, "true"],
  ["type null", { type: "null" }, null, 0],
  ["type array (nullable)", { type: ["string", "null"] }, null, 3],
  ["pattern", { type: "string", pattern: "^a+$" }, "aaa", "b"],
  ["minLength", { type: "string", minLength: 3 }, "abc", "ab"],
  ["maxLength", { type: "string", maxLength: 1 }, "a", "ab"],
  ["minimum", { type: "number", minimum: 5 }, 5, 4],
  ["maximum", { type: "number", maximum: 5 }, 5, 6],
  ["items", { type: "array", items: { type: "string" } }, ["a"], [1]],
  ["minItems", { type: "array", items: { type: "string" }, minItems: 2 }, ["a", "b"], ["a"]],
  ["maxItems", { type: "array", items: { type: "string" }, maxItems: 1 }, ["a"], ["a", "b"]],
  ["enum", { enum: ["x", "y"] }, "x", "z"],
  ["const", { const: "x" }, "x", "y"],
  ["required", { type: "object", additionalProperties: false, required: ["a"], properties: { a: { type: "string" } } }, { a: "x" }, {}],
  ["additionalProperties false", { type: "object", additionalProperties: false, properties: {} }, {}, { b: 1 }],
  ["anyOf", { anyOf: [{ type: "string" }, { type: "number" }] }, 1, true],
  [
    "anyOf with strict object branch",
    { anyOf: [{ type: "object", additionalProperties: false, properties: { a: { type: "string" } } }] },
    { a: "x" },
    { a: "x", extra: 1 },
  ],
  [
    "nested strict object",
    { type: "object", additionalProperties: false, properties: { o: { type: "object", additionalProperties: false, properties: {} } } },
    { o: {} },
    { o: { x: 1 } },
  ],
  ["description/title are annotations only", { type: "string", description: "d", title: "t" }, "a", 1],
];


describe("JSON Schema subset enforcement (T2)", () => {
  it.each(CASES)("%s: accepts the good value and rejects the bad one", (name, schema, good, bad) => {
    const compiled = compileSchema(schema, name);
    expect(validateAgainst(compiled, good).ok).toBe(true);
    expect(validateAgainst(compiled, bad).ok).toBe(false);
  });

  it("every keyword the subset accepts appears in at least one enforcement case", () => {
    const used = new Set<string>();
    const walk = (s: unknown): void => {
      if (s && typeof s === "object" && !Array.isArray(s)) {
        for (const [k, v] of Object.entries(s)) {
          used.add(k);
          if (k === "properties") Object.values(v as object).forEach(walk);
          else if (k === "items") walk(v);
          else if (k === "anyOf") (v as unknown[]).forEach(walk);
        }
      }
    };
    CASES.forEach(([, schema]) => walk(schema));
    expect([...ALLOWED_KEYWORDS].filter((k) => !used.has(k))).toEqual([]);
  });

  it("anything outside the subset is refused at load time", () => {
    for (const bad of [
      { type: "string", format: "email" },
      { type: "object", additionalProperties: false, properties: {}, patternProperties: {} },
      { $ref: "#/x" },
      { type: "object", properties: {} },
      { type: "array" },
      { type: "string", oneOf: [] },
    ]) {
      expect(schemaProblems(bad).length, JSON.stringify(bad)).toBeGreaterThan(0);
    }
  });
});
