import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { renderStrictReport, strictReport } from "../../apps/strict-report.ts";
import { loadDefinitions } from "../../src/agents/loader.ts";
import { runAgent } from "../../src/agents/runtime.ts";
import { compileSchema, validateAgainst } from "../../src/agents/schema.ts";
import { AnthropicProvider, toAnthropicParams } from "../../src/providers/anthropic.ts";
import { PriceTable, ANTHROPIC_PRICES } from "../../src/providers/pricing.ts";
import { planStrictTools, STRICT_LIMITS, toStrictSchema } from "../../src/providers/strict-tools.ts";
import type { GenerateRequest, JsonSchemaObject, ToolSpec } from "../../src/providers/types.ts";
import { MemoryEventSink, ToolGateway } from "../../src/tools/gateway.ts";
import { SUBMIT_RESULT, ToolRegistry } from "../../src/tools/registry.ts";

/** ADR-0039: optional strict tool use. No real API has checked any of these schemas. */
const HAIKU = "claude-haiku-5-5";
const OPUS = "claude-opus-5-6";
const obj = (properties: Record<string, unknown>, required = Object.keys(properties), rest: Record<string, unknown> = {}): JsonSchemaObject => ({ type: "object", properties, required, additionalProperties: false, ...rest });
/** The strict form of one field. */
const field = (schema: unknown): any => {
  const r = toStrictSchema(obj({ x: schema }));
  if (!r.ok) throw new Error(r.reason);
  return (r.schema.properties as any).x;
};
const reason = (schema: unknown): string => {
  const r = toStrictSchema(schema);
  return r.ok ? "(converted)" : r.reason;
};

/**
 * What the provider refuses, written here separately from the code under test:
 * only these keywords may appear, and only in these combinations.
 */
const SENT = new Set(["type", "properties", "required", "additionalProperties", "items", "enum", "const", "anyOf", "description", "title", "minLength", "maxLength", "pattern", "minItems"]);
function refusedIn(s: any, at = "#"): string[] {
  const out: string[] = [];
  for (const k of Object.keys(s)) if (!SENT.has(k)) out.push(`${at}: ${k}`);
  if (s.anyOf && Object.keys(s).some((k) => !["anyOf", "description", "title"].includes(k))) out.push(`${at}: anyOf beside something else`);
  if (!s.type && (s.minLength ?? s.maxLength ?? s.pattern) !== undefined) out.push(`${at}: a text limit without a type`);
  if (s.minItems !== undefined && s.minItems !== 0 && s.minItems !== 1) out.push(`${at}: minItems ${s.minItems}`);
  if (s.pattern !== undefined && /\(\?(?:[=!]|<[=!])|\\[1-9]|\\k<|\\[bB]/.test(s.pattern.replaceAll("\\\\", ""))) out.push(`${at}: pattern ${s.pattern}`);
  if (s.type === "object" && s.additionalProperties !== false) out.push(`${at}: open object`);
  if (s.type === "array" && !s.items) out.push(`${at}: array without items`);
  if (!s.type && !s.enum && s.const === undefined && !s.anyOf) out.push(`${at}: anything goes`);
  for (const [k, v] of Object.entries(s.properties ?? {})) out.push(...refusedIn(v, `${at}/${k}`));
  if (s.items) out.push(...refusedIn(s.items, `${at}[]`));
  for (const [i, v] of (s.anyOf ?? []).entries()) out.push(...refusedIn(v, `${at}|${i}`));
  return out;
}

describe("converting one schema", () => {
  it("moves number limits into the description, in plain words", () => {
    expect(field({ type: "integer", minimum: 1, maximum: 50 })).toEqual({ type: "integer", description: "At least 1. At most 50." });
    expect(field({ type: "number", exclusiveMinimum: 0, exclusiveMaximum: 9, multipleOf: 0.5, description: "The size" })).toEqual({ type: "number", description: "The size. More than 0. Less than 9. A multiple of 0.5." });
  });

  it("does not describe the bounds every JavaScript integer has", () => {
    expect(field({ type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER })).toEqual({ type: "integer", description: "At least 1." });
    expect(field({ type: "integer", minimum: Number.MIN_SAFE_INTEGER, maximum: Number.MAX_SAFE_INTEGER })).toEqual({ type: "integer" });
  });

  it("keeps minItems 0 and 1, weakens a larger one to 1, and describes the other list limits", () => {
    const items = { type: "string" };
    expect(field({ type: "array", items, minItems: 0 })).toEqual({ type: "array", items, minItems: 0 });
    expect(field({ type: "array", items, minItems: 1, maxItems: 1 })).toEqual({ type: "array", items, minItems: 1, description: "At most 1 item." });
    expect(field({ type: "array", items, minItems: 2, maxItems: 5, uniqueItems: true })).toEqual({ type: "array", items, minItems: 1, description: "At least 2 items. At most 5 items. No repeated items." });
  });

  it("keeps text lengths and simple patterns", () => {
    const s = { type: "string", minLength: 2, maxLength: 9, pattern: "^\\d{4}-(?:a|b)\\\\b$" };
    expect(field(s)).toEqual(s);
  });

  it.each(["^(?=a)", "(?!a)", "(?<=a)b", "(?<!a)b", "(a)\\1", "(?<n>a)\\k<n>", "\\bword", "a\\B"])("moves the pattern %s into the description", (pattern) => {
    expect(field({ type: "string", pattern })).toEqual({ type: "string", description: `Must match the pattern ${pattern}` });
  });

  it("describes a format and a default instead of sending them", () => {
    expect(field({ type: "string", format: "uuid", default: "a" })).toEqual({ type: "string", description: 'Format: uuid. Default: "a".' });
  });

  it("sends oneOf as the looser anyOf, and says so", () => {
    expect(field({ oneOf: [{ const: "a" }, { type: "null" }], description: "Pick." })).toEqual({ anyOf: [{ const: "a" }, { type: "null" }], description: "Pick. Exactly one of the forms must fit." });
  });

  it("drops a type that stands beside a fixed list of values", () => {
    expect(field({ type: ["string", "null"], enum: ["a", null] })).toEqual({ enum: ["a", null] });
    expect(field({ type: "string", const: "a", title: "T", minLength: 1, pattern: "a" })).toEqual({ const: "a", title: "T", description: "Must match the pattern a" });
    expect(field({ type: "array", enum: [null] })).toEqual({ enum: [null] });
  });

  it("leaves names, field order and required fields alone, and never changes its input", () => {
    const s = obj({ minimum: { type: "integer", minimum: 3 }, a: { type: "string" } }, ["a"], { title: "T", description: "D" });
    const before = structuredClone(s);
    const r = toStrictSchema(s);
    expect(r).toEqual({ ok: true, schema: { type: "object", title: "T", description: "D", properties: { minimum: { type: "integer", description: "At least 3." }, a: { type: "string" } }, required: ["a"], additionalProperties: false }, optional: 1, unions: 0 });
    expect(r.ok && Object.keys(r.schema.properties as object)).toEqual(["minimum", "a"]);
    expect(s).toEqual(before);
  });

  it("counts optional and union-typed fields at every depth", () => {
    const r = toStrictSchema(obj({ a: { type: ["integer", "null"] }, b: { type: "array", items: obj({ c: { anyOf: [{ type: "string" }, { type: "null" }] }, d: { type: "string" } }, ["c"]) } }, ["a"]));
    expect(r).toMatchObject({ ok: true, optional: 2, unions: 2 });
  });

  it.each<[string, unknown, RegExp]>([
    ["free keys", { type: "object", propertyNames: { type: "string" }, additionalProperties: {} }, /^x: .*free keys/],
    ["an object that does not forbid extra keys", { type: "object", properties: {} }, /^x: .*free keys/],
    ["pattern keys", { type: "object", additionalProperties: false, patternProperties: {} }, /^x: .*free keys/],
    ["any value", {}, /^x: .*any value/],
    ["a boolean schema", true, /^x: .*any value/],
    ["a list of anything", { type: "array" }, /^x: .*any item/],
    ["anyOf beside type", { type: "string", anyOf: [{ minLength: 1 }] }, /^x: .*"anyOf" stands beside "type"/],
    ["anyOf beside properties", { anyOf: [{ type: "null" }], properties: {} }, /^x: .*"anyOf" stands beside "properties"/],
    ["an empty anyOf", { anyOf: [] }, /^x: .*no forms/],
    ["allOf", { allOf: [{ type: "string" }] }, /^x: .*"allOf"/],
    ["not", { type: "string", not: { const: "a" } }, /^x: .*"not"/],
    ["a reference", { $ref: "#/$defs/a" }, /^x: .*"\$ref"/],
    ["a tuple", { type: "array", items: { type: "string" }, prefixItems: [] }, /^x: .*"prefixItems"/],
    ["a word that is not JSON Schema", { type: "string", nullable: true }, /^x: .*"nullable"/],
    ["a choice of types that includes a list", { type: ["array", "null"], items: { type: "string" } }, /^x: .*list or object/],
    ["values that are not simple", { enum: [{ a: 1 }] }, /^x: .*simple values/],
    ["a problem deep inside", { type: "array", items: { anyOf: [{ type: "null" }, obj({ y: {} })] } }, /^x\[\]\.y: /],
  ])("refuses %s, and says where and why", (_name, schema, why) => {
    expect(reason(obj({ x: schema }))).toMatch(why);
  });

  it("refuses a root that is not an object, shared definitions, and an undeclared required field", () => {
    expect(reason({ type: "string" })).toMatch(/^\(root\): .*must be an object/);
    expect(reason(obj({}, [], { $defs: {} }))).toMatch(/^\(root\): .*"\$defs"/);
    expect(reason(obj({}, ["ghost"]))).toMatch(/^\(root\): .*"ghost"/);
  });
});

// --- properties: random schemas, each with values that fit it ---
type Node = { schema: any; value: fc.Arbitrary<unknown> };
const desc = fc.option(fc.constantFrom("A field", "Done.", ""), { nil: undefined });
const withDesc = (n: fc.Arbitrary<Node>) => fc.tuple(n, desc).map(([x, d]) => (d === undefined ? x : { ...x, schema: { ...x.schema, description: d } }));
const range = fc.tuple(fc.integer({ min: -20, max: 20 }), fc.integer({ min: 0, max: 20 })).map(([a, n]) => [a, a + n] as const);
const PATTERNS: Array<[string, fc.Arbitrary<string>]> = [
  ["^[a-z]{2,4}$", fc.stringMatching(/^[a-z]{2,4}$/)],
  ["^(?=.*a)[ab]+$", fc.stringMatching(/^[ab]*a[ab]*$/)],
  ["\\bcat\\b", fc.constantFrom("cat", "a cat sat")],
  ["^(a|b)\\1$", fc.constantFrom("aa", "bb")],
];
const leaf: fc.Arbitrary<Node> = fc.oneof(
  range.map(([lo, hi]) => ({ schema: { type: "integer", minimum: lo, maximum: hi }, value: fc.integer({ min: lo, max: hi }) })),
  range.map(([lo, hi]) => ({ schema: { type: "number", exclusiveMinimum: lo, exclusiveMaximum: hi + 2, multipleOf: 0.5 }, value: fc.integer({ min: lo * 2 + 1, max: hi * 2 + 3 }).map((n) => n / 2) })),
  fc.tuple(fc.nat(3), fc.nat(5)).map(([lo, n]) => ({ schema: { type: "string", minLength: lo, maxLength: lo + n }, value: fc.stringMatching(new RegExp(`^[a-z]{${lo},${lo + n}}$`)) })),
  fc.constantFrom(...PATTERNS).map(([pattern, value]) => ({ schema: { type: "string", pattern }, value })),
  fc.constant({ schema: { type: "string", format: "uuid" }, value: fc.uuid() }),
  fc.constant({ schema: { type: ["integer", "null"] }, value: fc.option(fc.integer()) }),
  fc.constant({ schema: { type: "string", enum: ["a", "b"] }, value: fc.constantFrom("a", "b") }),
  fc.constant({ schema: { const: 7 }, value: fc.constant(7) }),
);
const { node } = fc.letrec<{ node: Node }>((tie) => ({
  node: withDesc(fc.oneof(
    { maxDepth: 3, withCrossShrink: true },
    leaf,
    fc.tuple(tie("node"), fc.nat(3), fc.nat(3)).map(([n, lo, extra]) => ({ schema: { type: "array", items: n.schema, minItems: lo, maxItems: lo + extra }, value: fc.array(n.value, { minLength: lo, maxLength: lo + extra }) })),
    fc.dictionary(fc.constantFrom<string>("a", "b", "minimum", "not", "type"), fc.tuple(tie("node"), fc.boolean()), { maxKeys: 4 }).map((props) => {
      const required = Object.keys(props).filter((k) => props[k]![1]);
      return {
        schema: obj(Object.fromEntries(Object.entries(props).map(([k, [n]]) => [k, n.schema])), required),
        value: fc.record(Object.fromEntries(Object.entries(props).map(([k, [n]]) => [k, n.value])), { requiredKeys: required }) as fc.Arbitrary<unknown>,
      };
    }),
    fc.array(tie("node"), { minLength: 1, maxLength: 3 }).map((ns) => ({ schema: { anyOf: ns.map((n) => n.schema) }, value: fc.oneof(...ns.map((n) => n.value)) })),
    fc.array(tie("node"), { minLength: 1, maxLength: 3 }).map((ns) => ({ schema: { oneOf: ns.map((n) => n.schema) }, value: fc.oneof(...ns.map((n) => n.value)) })),
  )),
}));
const root = node.map((n): Node => ({ schema: obj({ x: n.schema }), value: n.value.map((x) => ({ x })) }));
const zodOf = (s: unknown) => {
  // compileSchema accepts only the repo's own subset; the random schemas use more of JSON Schema.
  try { return compileSchema(s, "t").zod; } catch { return z.fromJSONSchema(s as never) as z.ZodType; }
};

/** Hundreds of generated schemas each: seconds of pure work, more on a busy machine. */
const SLOW = 60_000;
describe("properties of the conversion", () => {
  it("every random schema converts, and the result holds nothing the provider refuses", () => {
    fc.assert(fc.property(root, ({ schema }) => {
      const r = toStrictSchema(schema);
      expect(r.ok ? refusedIn(r.schema) : r.reason).toEqual([]);
    }), { numRuns: 500 });
  }, SLOW);

  it("a value that fits the original also fits the strict form", () => {
    let fitting = 0;
    fc.assert(fc.property(root.chain((n) => fc.tuple(fc.constant(n.schema), n.value)), ([schema, value]) => {
      const r = toStrictSchema(schema);
      if (!r.ok) throw new Error(r.reason);
      if (!zodOf(schema).safeParse(value).success) return; // e.g. two oneOf forms fit at once
      fitting++;
      expect(zodOf(r.schema).safeParse(value).success).toBe(true);
    }), { numRuns: 1000 });
    expect(fitting).toBeGreaterThan(700);
  }, SLOW);

  it("is deterministic, does not depend on the order of keywords, and can be applied twice", () => {
    const reversed = (s: any): any => Array.isArray(s) ? s.map(reversed) : s && typeof s === "object"
      ? Object.fromEntries(Object.entries(s).reverse().map(([k, v]) => [k, k === "properties" ? Object.fromEntries(Object.entries(v as object).map(([p, q]) => [p, reversed(q)])) : reversed(v)]))
      : s;
    fc.assert(fc.property(root, ({ schema }) => {
      const a = toStrictSchema(schema);
      expect(JSON.stringify(toStrictSchema(structuredClone(schema)))).toBe(JSON.stringify(a));
      expect(JSON.stringify(toStrictSchema(reversed(schema)))).toBe(JSON.stringify(a));
      expect(a.ok && toStrictSchema(a.schema)).toEqual(a);
    }), { numRuns: 300 });
  }, SLOW);
});

// --- per-request limits ---
const tool = (name: string, inputSchema: JsonSchemaObject = obj({})): ToolSpec => ({ name, description: `${name}.`, inputSchema });
const optional = (n: number) => obj(Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}`, { type: "string" }])), []);
const unions = (n: number) => obj(Object.fromEntries(Array.from({ length: n }, (_, i) => [`f${i}`, { type: ["string", "null"] }])));
const strictNames = (tools: ToolSpec[], model: string) => planStrictTools(tools, model).filter((t) => t.strict).map((t) => t.name);
const many = (n: number) => Array.from({ length: n }, (_, i) => tool(`t${i}`));

describe("choosing the strict tools of one request", () => {
  it("holds the documented limits as data", () => {
    expect(STRICT_LIMITS.map(({ model, maxTools, maxOptional, maxUnions }) => [model, maxTools, maxOptional, maxUnions])).toEqual([
      [HAIKU, 20, 24, 16],
      ["claude-sonnet-5-6", 256, null, null],
      [OPUS, 256, null, null],
    ]);
  });

  it("puts submit_result first although it is listed last, then keeps the listed order", () => {
    const tools = [...many(25), tool(SUBMIT_RESULT)];
    expect(strictNames(tools, HAIKU)).toEqual([...many(19).map((t) => t.name), SUBMIT_RESULT]);
    expect(planStrictTools(tools, HAIKU)[19]).toEqual({ name: "t19", strict: false, reason: "over this model's limit of 20 strict tools in one request" });
    expect(strictNames(tools, OPUS)).toHaveLength(26);
    expect(strictNames(many(257), OPUS)).toHaveLength(256);
  });

  it("counts optional and union-typed fields over the whole request; a smaller later tool may still fit", () => {
    expect(strictNames([tool("a", optional(20)), tool("b", optional(5)), tool("c", optional(4))], HAIKU)).toEqual(["a", "c"]);
    expect(strictNames([tool("a", unions(10)), tool("b", unions(7)), tool("c", unions(6))], HAIKU)).toEqual(["a", "c"]);
    expect(planStrictTools([tool("a", optional(25))], HAIKU)[0]).toMatchObject({ reason: "over this model's limit of 24 optional fields in one request" });
    expect(planStrictTools([tool("a", unions(17))], HAIKU)[0]).toMatchObject({ reason: "over this model's limit of 16 union-typed fields in one request" });
    expect(strictNames([tool("a", optional(40)), tool("b", unions(40))], OPUS)).toEqual(["a", "b"]);
  });

  it("a tool that cannot be converted uses up no room", () => {
    const open = tool("open", obj({ ...optional(24).properties, z: {} }, []));
    expect(strictNames([open, tool("a", optional(24))], HAIKU)).toEqual(["a"]);
  });

  it("a dated name of a known model counts as that model; an unknown model gets no strict tools", () => {
    expect(strictNames(many(1), `${HAIKU}-20261001`)).toEqual(["t0"]);
    expect(planStrictTools(many(1), "claude-haiku-5-50")).toEqual([{ name: "t0", strict: false, reason: 'no strict-tool limits on file for model "claude-haiku-5-50"' }]);
  });
});

// --- adapter and runtime ---
const limited = tool("limited", obj({ n: { type: "integer", minimum: 1 } }));
const open = tool("open", obj({ payload: { type: "object", additionalProperties: {} } }));
const base: GenerateRequest = { model: HAIKU, maxOutputTokens: 100, messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }], tools: [open, limited] };

describe("adapter", () => {
  it("is off by default: the wire format is what it was", () => {
    const plain = [open, limited].map((t) => ({ name: t.name, description: t.description, input_schema: t.inputSchema }));
    expect(toAnthropicParams(base).tools).toEqual(plain);
    expect(toAnthropicParams(base, { strictTools: false }).tools).toEqual(plain);
  });

  it("sends a converted tool as strict, and any other exactly as before, in the same order", () => {
    expect(toAnthropicParams(base, { strictTools: true }).tools).toEqual([
      { name: "open", description: "open.", input_schema: open.inputSchema },
      { name: "limited", description: "limited.", input_schema: obj({ n: { type: "integer", description: "At least 1." } }), strict: true },
    ]);
  });

  const reply = (content: unknown[], stop_reason: string) => ({ id: "m", type: "message", role: "assistant", model: HAIKU, content, stop_reason, usage: { input_tokens: 10, output_tokens: 5 } });
  function http(bodies: unknown[]) {
    const seen: any[] = [];
    const fetch = (async (i: RequestInfo | URL, init?: RequestInit) => {
      seen.push(JSON.parse(await new Request(i, init).text()));
      return new Response(JSON.stringify(bodies.shift()), { status: 200, headers: { "content-type": "application/json" } });
    }) as typeof globalThis.fetch;
    return { seen, provider: (strictTools?: boolean) => new AnthropicProvider({ apiKey: "synthetic-placeholder-not-a-key", fetch, strictTools }) };
  }

  it("the option reaches both the call and the token count", async () => {
    const on = http([reply([], "end_turn"), { input_tokens: 3 }]);
    await on.provider(true).generate(base);
    await on.provider(true).countTokens(base);
    expect(on.seen.map((b) => b.tools[1].strict)).toEqual([true, true]);
    expect(on.seen[1].tools).toEqual(on.seen[0].tools);
    const off = http([reply([], "end_turn")]);
    await off.provider().generate(base);
    expect(JSON.stringify(off.seen[0])).not.toContain("strict");
  });

  it("our own check still uses the original schema, and every turn and a resumed run send the same tools", async () => {
    const registry = new ToolRegistry();
    const worker = (await loadDefinitions(join(import.meta.dirname, "../../definitions/agents"), { registry })).get("worker")!;
    const outputSchema = compileSchema(obj({ score: { type: "integer", minimum: 1 } }), "t");
    const def = { ...worker, outputSchema };
    const submit = (id: string, score: number) => reply([{ type: "tool_use", id, name: SUBMIT_RESULT, input: { score } }], "tool_use");
    const { seen, provider } = http([submit("a", 0), submit("b", 1), submit("c", 2)]);
    const input = { objective: "o", hardConstraints: [], task: "t", acceptanceCriteria: [{ id: "a", text: "a" }], inputs: [] };
    const run = (resume?: any) => runAgent({
      definition: def, input, provider: provider(true), prices: new PriceTable(ANTHROPIC_PRICES), resume,
      model: { model: HAIKU, tier: "small" } as never,
      session: new ToolGateway(registry, new MemoryEventSink()).openSession({ agentId: "worker", projectId: "p", objectiveId: "o", taskId: "t", grantedPermissions: new Set(), quarantined: false }, [], outputSchema),
    });
    const first = await run();
    // 0 fits the strict form (the limit is only described there) but not the original, so it was sent back.
    expect(first).toMatchObject({ status: "submitted", output: { score: 1 } });
    expect(validateAgainst(outputSchema, { score: 0 }).ok).toBe(false);
    expect(seen).toHaveLength(2);
    const saved = JSON.parse(JSON.stringify(first.state));
    saved.messages.pop();
    await run(saved);
    expect(seen[0].tools).toEqual([expect.objectContaining({ name: SUBMIT_RESULT, strict: true })]);
    expect(new Set(seen.map((b) => JSON.stringify(b.tools))).size).toBe(1);
    expect(seen).toHaveLength(3);
  });
});

// --- every definition in the repo ---
const REPO = resolve(import.meta.dirname, "../..");
const report = await strictReport();

describe("the repo's own agents", () => {
  it("the report covers every definition file and every tool it lists", () => {
    const dirs = ["definitions/agents", ...readdirSync(join(REPO, "domains")).map((d) => `domains/${d}/agents`).filter((d) => existsSync(join(REPO, d)))];
    const want = dirs.flatMap((d) => readdirSync(join(REPO, d)).filter((f) => f.endsWith(".json")).map((f) => {
      const raw = JSON.parse(readFileSync(join(REPO, d, f), "utf8")) as { id: string; tools: string[] };
      return [`${d}/${f}`, raw.id, ...raw.tools, SUBMIT_RESULT].join(" ");
    }));
    expect(report.map((a) => [a.file, a.id, ...a.tools.map((t) => t.name)].join(" ")).sort()).toEqual(want.sort());
  });

  it("every schema that is sent as strict holds nothing the provider refuses", () => {
    const strict = report.flatMap((a) => a.tools.filter((t) => t.strict).map((t) => ({ at: `${a.id}/${t.name}`, bad: refusedIn(t.schema) })));
    expect(strict.length).toBeGreaterThan(50);
    expect(strict.filter((s) => s.bad.length)).toEqual([]);
  });

  it("only the tools with free keys stay non-strict", () => {
    const not = new Map(report.flatMap((a) => a.tools.filter((t) => !t.strict).map((t) => [t.name, t.reason] as const)));
    expect(Object.fromEntries(not)).toEqual({ artifact_write: expect.stringMatching(/^content: .*free keys/) });
    expect(report.flatMap((a) => a.tools).filter((t) => t.name === SUBMIT_RESULT && !t.strict)).toEqual([]);
  });

  it("strict mode adds fewer bytes than the runtime's fixed allowance, so the spend guard's bound still holds", () => {
    // The guard counts the bytes of the request before the adapter converts it, plus 1,000.
    const bytes = (x: unknown) => Buffer.byteLength(JSON.stringify(x), "utf8");
    for (const a of report) {
      const req = { ...base, tools: a.specs };
      expect(bytes(toAnthropicParams(req, { strictTools: true })) - bytes(toAnthropicParams(req)), a.id).toBeLessThan(1000);
    }
  });

  it("the printed report names each agent, each tool and each reason", () => {
    const md = renderStrictReport(report);
    for (const a of report) for (const t of a.tools) expect(md).toContain(`| ${a.id} | ${t.name} | ${t.strict ? "strict" : "not strict"} |`);
    expect(md).toContain("free keys");
  });
});
