import { mkdtemp, mkdir, writeFile, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import { buildDefinition, loadDefinitions } from "../../src/agents/loader.ts";
import { ConfigError } from "../../src/core/errors.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import type { ToolAdapter } from "../../src/tools/types.ts";

const DEFS = join(import.meta.dirname, "../../definitions/agents");

const tool = (over: Partial<ToolAdapter> = {}): ToolAdapter => ({
  name: "read_doc",
  description: "Read a document.",
  intent: "read",
  inputSchema: z.strictObject({ id: z.string() }),
  requiredPermissions: ["docs:read"],
  sideEffects: "none",
  idempotency: "not_applicable",
  outputTrust: "untrusted",
  interruptible: true,
  timeoutMs: 1000,
  execute: async () => "x",
  ...over,
});

async function tmpDefs(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "defs-"));
  await writeFile(join(dir, "i.md"), "Do the work.");
  return dir;
}

const base = () => ({
  id: "sample",
  version: 1,
  role: "worker",
  description: "d",
  instructionsFile: "i.md",
  model: { provider: "anthropic", tiers: { small: "m" }, defaultTier: "small", maxOutputTokensPerCall: 100 },
  tools: [] as string[],
  permissions: [] as string[],
  inputSchema: { type: "object", additionalProperties: false, properties: {} },
  outputSchema: { type: "object", additionalProperties: false, required: ["a"], properties: { a: { type: "string" } } },
  limits: { maxTurns: 1, maxToolCalls: 0, maxInputTokens: 10, maxOutputTokens: 10, maxCostUsd: 0.01 },
  timeoutMs: 1000,
  evaluationCriteria: [{ id: "schema-valid", description: "x", method: "schema" }],
});

describe("agent definition loader", () => {
  it("loads the shipped planner, worker and verifier definitions through one generic loader", async () => {
    const defs = await loadDefinitions(DEFS, { registry: new ToolRegistry() });
    expect([...defs.keys()].sort()).toEqual(["planner", "verifier", "worker"]);
    const v = defs.get("verifier")!;
    expect(v.quarantined).toBe(true);
    expect(v.retryPolicy).toMatchObject({ maxTaskAttempts: 3, maxProviderAttempts: 5, maxCorrectionRounds: 3, maxSchemaReasks: 2 });
    expect(v.instructions).toMatch(/Verifier/);
    expect(Object.isFrozen(v)).toBe(true);
  });

  it("swapping definitions needs no code: a new JSON file is a new agent", async () => {
    const dir = await tmpDefs();
    await writeFile(join(dir, "a.json"), JSON.stringify({ ...base(), id: "summariser", role: "summariser" }));
    const defs = await loadDefinitions(dir, { registry: new ToolRegistry() });
    expect(defs.get("summariser")?.role).toBe("summariser");
  });

  it("rejects unknown keys, bad ids and a default tier with no model", async () => {
    const dir = await tmpDefs();
    const reg = new ToolRegistry();
    await expect(buildDefinition({ ...base(), surprise: true }, "f", dir, { registry: reg })).rejects.toThrow(/surprise|Unrecognized/);
    await expect(buildDefinition({ ...base(), id: "Bad Id" }, "f", dir, { registry: reg })).rejects.toThrow(ConfigError);
    await expect(
      buildDefinition({ ...base(), model: { ...base().model, defaultTier: "large" } }, "f", dir, { registry: reg }),
    ).rejects.toThrow(/defaultTier/);
  });

  it("requires at least one evaluation criterion", async () => {
    const dir = await tmpDefs();
    await expect(buildDefinition({ ...base(), evaluationCriteria: [] }, "f", dir, { registry: new ToolRegistry() })).rejects.toThrow(
      /evaluationCriteria/,
    );
  });

  it("rejects unsupported or non-strict schemas instead of silently under-enforcing", async () => {
    const dir = await tmpDefs();
    const reg = new ToolRegistry();
    await expect(
      buildDefinition({ ...base(), outputSchema: { type: "object", properties: {} } }, "f", dir, { registry: reg }),
    ).rejects.toThrow(/additionalProperties/);
    await expect(
      buildDefinition({ ...base(), outputSchema: { type: "string", format: "email" } }, "f", dir, { registry: reg }),
    ).rejects.toThrow(/format/);
  });

  it("rejects unknown tools, missing permissions and write tools on quarantined agents", async () => {
    const dir = await tmpDefs();
    const reg = new ToolRegistry()
      .register(tool())
      .register(tool({ name: "save_note", sideEffects: "internal_write", idempotency: "native", requiredPermissions: ["notes:write"], outputTrust: "trusted" }));
    await expect(buildDefinition({ ...base(), tools: ["nope"] }, "f", dir, { registry: reg })).rejects.toThrow(/unknown tool/);
    await expect(buildDefinition({ ...base(), tools: ["read_doc"] }, "f", dir, { registry: reg })).rejects.toThrow(/docs:read/);
    await expect(
      buildDefinition({ ...base(), tools: ["save_note"], permissions: ["notes:write"], quarantined: true }, "f", dir, { registry: reg }),
    ).rejects.toThrow(/quarantined/);
    const ok = await buildDefinition({ ...base(), tools: ["read_doc"], permissions: ["docs:read"] }, "f", dir, { registry: reg });
    expect(ok.resolvedTools.map((t) => t.name)).toEqual(["read_doc"]);
  });

  it("add-on D: fails above 30 tools per agent (submit_result not counted)", async () => {
    const dir = await tmpDefs();
    const reg = new ToolRegistry();
    const names = Array.from({ length: 31 }, (_, i) => `tool_${i}`);
    for (const n of names) reg.register(tool({ name: n, requiredPermissions: [] }));
    await expect(buildDefinition({ ...base(), tools: names }, "f", dir, { registry: reg })).rejects.toThrow(/31 tools exceed the limit of 30/);
    await expect(buildDefinition({ ...base(), tools: names.slice(0, 30) }, "f", dir, { registry: reg, onWarning: () => {} })).resolves.toBeTruthy();
  });

  it("refuses instruction files outside the definitions directory, including via symlink", async () => {
    const dir = await tmpDefs();
    const outside = await mkdtemp(join(tmpdir(), "outside-"));
    await writeFile(join(outside, "secret.md"), "outside");
    await mkdir(join(dir, "sub"));
    await symlink(join(outside, "secret.md"), join(dir, "sub", "link.md"));
    const reg = new ToolRegistry();
    await expect(buildDefinition({ ...base(), instructionsFile: "../x.md" }, "f", dir, { registry: reg })).rejects.toThrow(ConfigError);
    await expect(buildDefinition({ ...base(), instructionsFile: "sub/link.md" }, "f", dir, { registry: reg })).rejects.toThrow(/outside/);
  });

  it("rejects duplicate agent ids across files", async () => {
    const dir = await tmpDefs();
    await writeFile(join(dir, "a.json"), JSON.stringify(base()));
    await writeFile(join(dir, "b.json"), JSON.stringify(base()));
    await expect(loadDefinitions(dir, { registry: new ToolRegistry() })).rejects.toThrow(/duplicate agent id/);
  });
});
