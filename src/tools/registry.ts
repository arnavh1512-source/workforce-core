import { z } from "zod";
import { ConfigError } from "../core/errors.ts";
import type { ToolSpec } from "../providers/types.ts";
import type { ToolAdapter } from "./types.ts";

export const SUBMIT_RESULT = "submit_result";
export const DEFAULT_MAX_TOOLS_PER_AGENT = 30;
const NAME = /^[a-z][a-z0-9_]{0,63}$/;

export class ToolRegistry {
  private readonly tools = new Map<string, ToolAdapter>();

  register(adapter: ToolAdapter): this {
    if (!NAME.test(adapter.name)) throw new ConfigError(`tool name "${adapter.name}" must match ${NAME}`);
    if (adapter.name === SUBMIT_RESULT) throw new ConfigError(`"${SUBMIT_RESULT}" is reserved for the runtime`);
    if (this.tools.has(adapter.name)) throw new ConfigError(`tool "${adapter.name}" is already registered`);
    if (!adapter.description.trim()) throw new ConfigError(`tool "${adapter.name}" needs a description`);
    if (!(adapter.timeoutMs > 0)) throw new ConfigError(`tool "${adapter.name}" needs a positive timeoutMs`);
    const json = toolJsonSchema(adapter);
    if (json.type !== "object" || json.additionalProperties !== false) {
      throw new ConfigError(`tool "${adapter.name}" input schema must be a strict object (unknown keys rejected)`);
    }
    if (adapter.sideEffects !== "none" && adapter.idempotency === "not_applicable") {
      throw new ConfigError(`tool "${adapter.name}" has side effects, so it must declare native, reconcilable or none idempotency`);
    }
    if (adapter.requiresApproval && adapter.sideEffects === "external_write" && !adapter.recheck) {
      throw new ConfigError(`tool "${adapter.name}" writes outside after an approval, so it must re-check the item against the live source right before acting (recheck)`);
    }
    this.tools.set(adapter.name, adapter);
    return this;
  }

  get(name: string): ToolAdapter | undefined {
    return this.tools.get(name);
  }

  has(name: string): boolean {
    return this.tools.has(name);
  }

  /** Resolve an agent's tool list; fails on unknown names, duplicates or too many tools. */
  resolve(names: readonly string[], maxTools = DEFAULT_MAX_TOOLS_PER_AGENT): ToolAdapter[] {
    const problems: string[] = [];
    const seen = new Set<string>();
    for (const n of names) {
      if (n === SUBMIT_RESULT) problems.push(`"${SUBMIT_RESULT}" is always provided; do not list it`);
      else if (seen.has(n)) problems.push(`tool "${n}" listed twice`);
      else if (!this.tools.has(n)) problems.push(`unknown tool "${n}"`);
      seen.add(n);
    }
    // Add-on D: more than 30 tools fails (15 is a warning, in the loader); submit_result is not counted.
    if (names.length > maxTools) problems.push(`${names.length} tools exceed the limit of ${maxTools}`);
    if (problems.length) throw new ConfigError(problems.join("; "));
    return names.map((n) => this.tools.get(n)!);
  }
}

/**
 * Input-side schema. A plain z.object() reports additionalProperties:false in
 * output mode even though it silently strips unknown keys; input mode tells
 * the truth, so it is what we check and what we send to providers.
 */
export function toolJsonSchema(adapter: Pick<ToolAdapter, "inputSchema">): Record<string, unknown> {
  const { $schema: _ignored, ...rest } = z.toJSONSchema(adapter.inputSchema, { io: "input" }) as Record<string, unknown>;
  return rest;
}

export function toToolSpec(adapter: ToolAdapter): ToolSpec {
  return { name: adapter.name, description: adapter.description, inputSchema: toolJsonSchema(adapter) as ToolSpec["inputSchema"] };
}
