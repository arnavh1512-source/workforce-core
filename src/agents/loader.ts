import { toolCountWarnings } from "../quality/routing.ts";
import { untrustedWithWrites } from "../tools/gateway.ts";
import { readdir, readFile, realpath } from "node:fs/promises";
import { join, relative, resolve, sep, isAbsolute } from "node:path";
import { ConfigError } from "../core/errors.ts";
import type { ToolRegistry } from "../tools/registry.ts";
import type { ToolAdapter } from "../tools/types.ts";
import { AgentDefinitionFile } from "./definition.ts";
import { playbooksFor, type PlaybookOptions, type PlaybookVersion } from "./playbooks.ts";
import { compileSchema, type CompiledSchema } from "./schema.ts";

export type AgentDefinition = Readonly<
  Omit<AgentDefinitionFile, "inputSchema" | "outputSchema"> & {
    instructions: string;
    /** The know-how block and the exact versions in it (ADR-0046); absent when there is none. */
    playbookText?: string;
    playbookVersions?: readonly PlaybookVersion[];
    inputSchema: CompiledSchema;
    outputSchema: CompiledSchema;
    resolvedTools: readonly ToolAdapter[];
    sourceFile: string;
  }
>;

export type LoadOptions = Omit<PlaybookOptions, "onWarning"> & {
  registry: ToolRegistry;
  maxToolsPerAgent?: number;
  /** Batch 4: where warnings go (more than TOOL_WARNING_LIMIT tools). Default console.warn. */
  onWarning?: (message: string) => void;
};

/** Parse and check one definition object. Every problem is a ConfigError naming the file. */
export async function buildDefinition(raw: unknown, sourceFile: string, baseDir: string, opts: LoadOptions): Promise<AgentDefinition> {
  const parsed = AgentDefinitionFile.safeParse(raw);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`);
    throw new ConfigError(`${sourceFile}: invalid agent definition\n  ${issues.join("\n  ")}`);
  }
  const def = parsed.data;
  const instructions = await readInside(baseDir, def.instructionsFile, sourceFile);
  const inputSchema = compileSchema(def.inputSchema, `${sourceFile}: inputSchema`);
  const outputSchema = compileSchema(def.outputSchema, `${sourceFile}: outputSchema`);

  let resolvedTools: ToolAdapter[];
  try {
    resolvedTools = opts.registry.resolve(def.tools, opts.maxToolsPerAgent);
  } catch (err) {
    throw new ConfigError(`${sourceFile}: ${(err as Error).message}`, { cause: err });
  }
  const problems: string[] = [];
  for (const tool of resolvedTools) {
    const missing = tool.requiredPermissions.filter((p) => !def.permissions.includes(p));
    if (missing.length) problems.push(`tool "${tool.name}" needs permissions the definition does not hold: ${missing.join(", ")}`);
    if (def.quarantined && tool.sideEffects !== "none") problems.push(`quarantined agent cannot bind state-changing tool "${tool.name}"`);
  }
  // Batch 5.4 (a rule in code): an agent that reads untrusted text holds no
  // other tool that writes or sends. Its summary goes to a separate agent.
  // (At run time the gateway's taint also disables state changes after an untrusted read.)
  const mix = untrustedWithWrites(resolvedTools);
  if (mix) problems.push(mix);
  if (problems.length) throw new ConfigError(`${sourceFile}:\n  ${problems.join("\n  ")}`);

  // Batch 4: keep each agent's tool list small.
  for (const w of toolCountWarnings([{ id: def.id, tools: def.tools }])) (opts.onWarning ?? console.warn)(`${sourceFile}: ${w}`);
  const books = def.playbooks?.length
    ? playbooksFor({ id: def.id, role: def.role, playbooks: def.playbooks, smallModel: def.model.defaultTier === "small" }, sourceFile, opts)
    : null;
  const { inputSchema: _i, outputSchema: _o, ...rest } = def;
  return Object.freeze({ ...rest, ...(books?.text ? { playbookText: books.text, playbookVersions: books.versions } : {}), instructions, inputSchema, outputSchema, resolvedTools, sourceFile });
}

/** Load every *.json definition in a directory. Ids must be unique. */
export async function loadDefinitions(dir: string, opts: LoadOptions): Promise<Map<string, AgentDefinition>> {
  const baseDir = resolve(dir);
  const files = (await readdir(baseDir)).filter((f) => f.endsWith(".json")).sort();
  const out = new Map<string, AgentDefinition>();
  for (const f of files) {
    const path = join(baseDir, f);
    let raw: unknown;
    try {
      raw = JSON.parse(await readFile(path, "utf8"));
    } catch (err) {
      throw new ConfigError(`${path}: not valid JSON: ${(err as Error).message}`, { cause: err });
    }
    const def = await buildDefinition(raw, path, baseDir, opts);
    if (out.has(def.id)) throw new ConfigError(`${path}: duplicate agent id "${def.id}" (also in ${out.get(def.id)!.sourceFile})`);
    out.set(def.id, def);
  }
  return out;
}

async function readInside(baseDir: string, file: string, sourceFile: string): Promise<string> {
  if (isAbsolute(file)) throw new ConfigError(`${sourceFile}: instructionsFile must be relative`);
  const base = await realpath(baseDir);
  let target: string;
  try {
    target = await realpath(resolve(base, file));
  } catch {
    throw new ConfigError(`${sourceFile}: instructionsFile "${file}" not found`);
  }
  const rel = relative(base, target);
  if (rel.startsWith("..") || isAbsolute(rel) || rel.split(sep).includes("..")) {
    throw new ConfigError(`${sourceFile}: instructionsFile "${file}" is outside the definitions directory`);
  }
  const text = await readFile(target, "utf8");
  if (!text.trim()) throw new ConfigError(`${sourceFile}: instructionsFile "${file}" is empty`);
  return text;
}
