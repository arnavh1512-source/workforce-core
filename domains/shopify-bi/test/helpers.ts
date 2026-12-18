import { compileSchema } from "../../../src/agents/schema.ts";
import { MemoryEventSink, ToolGateway, type ToolSession } from "../../../src/tools/gateway.ts";
import { ToolRegistry } from "../../../src/tools/registry.ts";
import type { TaskServices, ToolAdapter } from "../../../src/tools/types.ts";
import { FakeClientServices } from "../src/fakes/fake-sources.ts";
import { seedStore, type SeedOptions } from "../src/fakes/seed.ts";
import { BiHost } from "../src/host.ts";

export const START = "2026-10-01";
export const DAYS = 84; // 12 weeks

export function fakeClient(clientId: string, seed: number, extra: Partial<SeedOptions> = {}): FakeClientServices {
  return new FakeClientServices(seedStore({ clientId, seed, start: START, days: DAYS, ...extra }));
}

/** Two clients, so isolation can be checked everywhere. */
export function twoClients() {
  const acme = fakeClient("acme", 1);
  const beta = fakeClient("beta", 2);
  const host = new BiHost().register("acme", acme.sources(), acme.calls).register("beta", beta.sources(), beta.calls);
  return { host, acme, beta };
}

export function registryOf(tools: ToolAdapter[]): ToolRegistry {
  const r = new ToolRegistry();
  for (const t of tools) r.register(t);
  return r;
}

/** A gateway session for one task of one client (projectId = client id). */
export function sessionFor(
  registry: ToolRegistry,
  projectId: string,
  tools: string[],
  permissions: string[],
  opts: { services?: TaskServices; events?: MemoryEventSink; taskId?: string; objectiveId?: string; taintedBy?: string } = {},
): ToolSession {
  return new ToolGateway(registry, opts.events ?? new MemoryEventSink()).openSession(
    { agentId: "test-agent", projectId, objectiveId: opts.objectiveId ?? "obj-1", taskId: opts.taskId ?? "task-1", grantedPermissions: new Set(permissions), quarantined: false },
    tools,
    compileSchema({ type: "object", additionalProperties: false, properties: {} }, "test"),
    { ...(opts.services ? { services: opts.services } : {}), ...(opts.taintedBy ? { taintedBy: opts.taintedBy } : {}) },
  );
}

export const RANGE = { from: "2026-11-01", to: "2026-11-30" };
