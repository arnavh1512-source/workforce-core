import type { ExecutionIdentity } from "../../../src/tools/types.ts";
import { FakeEmail, FakeWhatsApp, type TemplateId } from "./fakes/messaging.ts";
import type { ClientSources, SourceCall } from "./sources.ts";

/** What the tools need to know about a client to act for it (the full registry is in clients.ts). */
export type ClientSettings = {
  /** The store owner's WhatsApp number: the only recipient of reports. */
  ownerWhatsapp: string;
  /** Report email recipients. */
  reportEmails: string[];
  /** WhatsApp templates this client approved. */
  whatsappTemplates: TemplateId[];
  /** Offers allowed in win-back messages: id -> wording and code. */
  offers: Record<string, { text: string; code: string }>;
  /** Base URL of the store's checkout recovery links. */
  storeUrl: string;
};

export const DEFAULT_SETTINGS: ClientSettings = {
  ownerWhatsapp: "+910000000001",
  reportEmails: ["owner@example.invalid"],
  whatsappTemplates: ["report_ready_v1", "winback_v1", "cart_nudge_v1"],
  offers: { ten_off: { text: "10% off", code: "COMEBACK10" } },
  storeUrl: "https://store.example.invalid",
};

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
  settings: ClientSettings;
  /** Outbound providers (fakes until M1). */
  outbound: { whatsapp: FakeWhatsApp; email: FakeEmail };
  /** The client's IANA time zone (review C7); its sources answer by its local days. Absent means UTC. */
  timezone?: string;
  /** Set when the data is an uploaded export, which reports must disclose. */
  dataLabel?: { kind: "export"; label: string; from: string; to: string; problem?: string };
};

export class UnknownClientError extends Error {
  constructor(projectId: string) {
    super(`no client is registered for project "${projectId}"`);
    this.name = "UnknownClientError";
  }
}

export class BiHost {
  private readonly clients = new Map<string, ClientRuntime>();

  register(
    clientId: string,
    sources: ClientSources,
    calls: SourceCall[] = [],
    settings: ClientSettings = DEFAULT_SETTINGS,
    outbound: ClientRuntime["outbound"] = { whatsapp: new FakeWhatsApp(), email: new FakeEmail() },
    dataLabel?: ClientRuntime["dataLabel"],
  ): this {
    if (this.clients.has(clientId)) throw new Error(`client ${clientId} is already registered`);
    this.clients.set(clientId, { clientId, sources, calls, settings, outbound, ...(dataLabel ? { dataLabel } : {}) });
    return this;
  }

  /** Replace a client's runtime (for example after a new import). */
  replace(clientId: string, rt: Omit<ClientRuntime, "clientId">): this {
    this.clients.set(clientId, { clientId, ...rt });
    return this;
  }

  ids(): string[] {
    return [...this.clients.keys()].sort();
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
