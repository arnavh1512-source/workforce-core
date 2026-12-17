import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { loadDefinitions, type AgentDefinition } from "../../src/agents/loader.ts";
import { selectModel } from "../../src/agents/model-selector.ts";
import { runAgent, type RuntimeState } from "../../src/agents/runtime.ts";
import { AnthropicProvider } from "../../src/providers/anthropic.ts";
import { ANTHROPIC_PRICES, PriceTable } from "../../src/providers/pricing.ts";
import { FakeAnthropicServer, type ScriptedReply } from "../../src/testing/fake-anthropic-server.ts";
import { MemoryEventSink, ToolGateway } from "../../src/tools/gateway.ts";
import { ToolRegistry } from "../../src/tools/registry.ts";
import type { ToolAdapter } from "../../src/tools/types.ts";

/**
 * Thinking blocks through the whole stack, with no real model calls: the
 * runtime drives the real Anthropic adapter and SDK against a fake Messages
 * API that, like the real one, rejects a request that drops or alters a
 * thinking block it issued earlier.
 */
let lookups = 0;
const lookup: ToolAdapter<{ id: string }> = {
  name: "lookup", description: "Look up a record.", intent: "read", inputSchema: z.strictObject({ id: z.string() }),
  requiredPermissions: [], sideEffects: "none", idempotency: "not_applicable", outputTrust: "trusted", interruptible: true, timeoutMs: 1000,
  execute: async ({ id }) => ({ id, value: `value of ${id}`, n: ++lookups }),
};
const registry = new ToolRegistry().register(lookup);
const server = new FakeAnthropicServer();
let def: AgentDefinition;

beforeAll(async () => {
  await server.start();
  const defs = await loadDefinitions(join(import.meta.dirname, "../../definitions/agents"), { registry });
  const w = defs.get("worker")!;
  def = Object.freeze({ ...w, tools: ["lookup"], resolvedTools: [lookup] as never });
});
afterAll(async () => server.stop());

const thinking = (sig: string) => ({ type: "thinking" as const, thinking: "", signature: sig });
const toolUse = (id: string, name: string, input: unknown) => ({ type: "tool_use" as const, id, name, input, caller: { type: "direct" as const } });
const input = { objective: "o", hardConstraints: ["c"], task: "find r1 and r2", acceptanceCriteria: [{ id: "c1", text: "x" }], inputs: [] };

/** The reply depends only on how many assistant turns the request already holds. */
function scriptByTurn(tag: string): (body: { messages: Array<{ role: string }> }) => ScriptedReply {
  return (body) => {
    const turn = body.messages.filter((m) => m.role === "assistant").length;
    if (turn === 0) return { content: [thinking(`${tag}-sig-0`), toolUse(`${tag}-tu-0`, "lookup", { id: "r1" })], stop_reason: "tool_use" };
    if (turn === 1) return { content: [thinking(`${tag}-sig-1`), { type: "redacted_thinking", data: `${tag}-redacted` }, toolUse(`${tag}-tu-1`, "lookup", { id: "r2" })], stop_reason: "tool_use" };
    return { content: [thinking(`${tag}-sig-2`), toolUse(`${tag}-tu-2`, "submit_result", { status: "completed", result: "r1 and r2 found" })], stop_reason: "tool_use" };
  };
}

function run(opts: { resume?: RuntimeState | null; onCheckpoint?: (s: RuntimeState) => Promise<void>; signal?: AbortSignal } = {}) {
  const session = new ToolGateway(registry, new MemoryEventSink()).openSession(
    { agentId: def.id, projectId: "p", objectiveId: "o", taskId: "t", grantedPermissions: new Set(), quarantined: false }, def.tools, def.outputSchema);
  return runAgent({
    definition: def, input, session, model: selectModel(def), prices: new PriceTable(ANTHROPIC_PRICES),
    provider: new AnthropicProvider({ apiKey: "test-placeholder-not-a-key", baseURL: server.url, timeoutMs: 5000 }),
    resume: opts.resume ?? null, ...(opts.onCheckpoint ? { onCheckpoint: (s) => opts.onCheckpoint!(s) } : {}), ...(opts.signal ? { signal: opts.signal } : {}),
  });
}

describe("thinking blocks across a multi-turn tool run (fake Messages API, no real calls)", () => {
  it("every thinking and redacted_thinking block is sent back unchanged on every later turn", async () => {
    server.script = scriptByTurn("a");
    const before = { requests: server.requests, violations: server.thinkingViolations, bodies: server.bodies.length };
    const cps: RuntimeState[] = [];
    const r = await run({ onCheckpoint: async (s) => void cps.push(s) });
    expect(r).toMatchObject({ status: "submitted", output: { status: "completed", result: "r1 and r2 found" } });
    expect(server.requests - before.requests).toBe(3);
    expect(server.thinkingViolations).toBe(before.violations);
    // The third request carries both earlier assistant turns with their thinking blocks, byte for byte.
    const third = server.bodies[before.bodies + 2]!;
    const assistant = third.messages.filter((m) => m.role === "assistant").map((m) => m.content);
    expect(assistant[0]).toEqual([thinking("a-sig-0"), { type: "tool_use", id: "a-tu-0", name: "lookup", input: { id: "r1" } }]);
    expect(assistant[1]).toEqual([thinking("a-sig-1"), { type: "redacted_thinking", data: "a-redacted" }, { type: "tool_use", id: "a-tu-1", name: "lookup", input: { id: "r2" } }]);
    // Tool results went back between the turns.
    expect(JSON.stringify(third.messages)).toContain("value of r1");
    // Checkpoints hold the thinking blocks as opaque parts, so a resume can send them back.
    expect(cps[0]!.messages[1]!.content[0]).toEqual({ type: "opaque", provider: "anthropic", data: thinking("a-sig-0") });
  });

  it("after a crash, a run resumed from its checkpoint still sends the earlier thinking block back unchanged", async () => {
    server.script = scriptByTurn("b");
    const before = { violations: server.thinkingViolations, lookups };
    const ac = new AbortController();
    let checkpoint: RuntimeState | null = null;
    const first = await run({
      signal: ac.signal,
      onCheckpoint: async (s) => {
        checkpoint = s;
        ac.abort("cancelled"); // "crash" right after the first checkpoint, before the tool runs
      },
    });
    expect(first.status).toBe("cancelled");
    expect(lookups).toBe(before.lookups); // the tool had not run
    const resumed = await run({ resume: checkpoint });
    expect(resumed).toMatchObject({ status: "submitted" });
    expect(server.thinkingViolations).toBe(before.violations);
    expect(lookups).toBe(before.lookups + 2); // r1 (re-issued from the checkpoint) and r2
  });

  it("negative control: the fake API really rejects a request that drops an issued thinking block", async () => {
    server.script = scriptByTurn("c");
    const provider = new AnthropicProvider({ apiKey: "test-placeholder-not-a-key", baseURL: server.url, timeoutMs: 5000 });
    const req = { model: "claude-haiku-5-5", maxOutputTokens: 100, messages: [{ role: "user" as const, content: [{ type: "text" as const, text: "go" }] }] };
    const first = await provider.generate(req);
    const withoutThinking = first.content.filter((p) => p.type !== "opaque");
    const before = server.thinkingViolations;
    await expect(
      provider.generate({ ...req, messages: [...req.messages, { role: "assistant", content: withoutThinking }, { role: "user", content: [{ type: "tool_result", callId: "c-tu-0", content: "{}", isError: false }] }] }),
    ).rejects.toMatchObject({ kind: "invalid_request", status: 400 });
    expect(server.thinkingViolations).toBe(before + 1);
  });
});
