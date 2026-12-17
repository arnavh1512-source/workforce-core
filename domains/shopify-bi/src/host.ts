import type { ExecutionIdentity } from "../../../src/tools/types.ts";
import type { ClientSources, SourceCall } from "./sources.ts";

/**
 * Per-client isolation (ADR-0024). Tools never take a client id as input: the
 * client is the project of the task that holds the lease, stamped by the
 * engine from the database (ExecutionIdentity.projectId). The host hands a
 * tool that client's sources and nothing else.
 */
export type ClientRuntime = {
  clientId: string;
  sources: ClientSources;
  /** Source calls made for this client (for the cost tracker). */
  calls: SourceCall[];
};

export class UnknownClientError extends Error {
  constructor(projectId: string) {
    super(`no client is registered for project "${projectId}"`);
    this.name = "UnknownClientError";
  }
}

export class BiHost {
  private readonly clients = new Map<string, ClientRuntime>();

  register(clientId: string, sources: ClientSources, calls: SourceCall[] = []): this {
    if (this.clients.has(clientId)) throw new Error(`client ${clientId} is already registered`);
    this.clients.set(clientId, { clientId, sources, calls });
    return this;
  }

  /** The only way a tool reaches data: by the identity of the task it runs for. */
  forIdentity(identity: Pick<ExecutionIdentity, "projectId">): ClientRuntime {
    const c = this.clients.get(identity.projectId);
    if (!c) throw new UnknownClientError(identity.projectId);
    return c;
  }

  has(clientId: string): boolean {
    return this.clients.has(clientId);
  }
}

/**
 * Run fn for a client and record the cost of the outside calls it made, as a
 * fenced tool-cost row of the task (when the run has cost services).
 */
export async function withCostRecording<T>(client: ClientRuntime, ctx: { services?: { costs?: { record(tool: string, usd: number, detail?: Record<string, unknown>): Promise<void> } } }, tool: string, fn: () => Promise<T>): Promise<T> {
  const before = client.calls.length;
  const out = await fn();
  const made = client.calls.slice(before);
  if (made.length && ctx.services?.costs) {
    const usd = made.reduce((s, c) => s + c.costUsd, 0);
    await ctx.services.costs.record(tool, Math.round(usd * 1e8) / 1e8, { calls: made.map((c) => `${c.source}.${c.endpoint}`) });
  }
  return out;
}
