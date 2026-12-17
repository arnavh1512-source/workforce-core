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
