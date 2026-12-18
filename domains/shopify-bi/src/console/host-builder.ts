import { createHash } from "node:crypto";
import { join } from "node:path";
import type { Pool } from "pg";
import type { ClientConfig, ClientRegistry } from "../clients.ts";
import { FakeClientServices, fixtureSources } from "../fakes/fake-sources.ts";
import { FakeEmail, FakeWhatsApp } from "../fakes/messaging.ts";
import { seedStore } from "../fakes/seed.ts";
import { BiHost } from "../host.ts";
import type { ClientSources, SourceCall } from "../sources.ts";
import { localizeSources } from "../timezone.ts";
import { exportSources } from "./imports.ts";

/**
 * Each client's data source, from its registry entry. No real source exists:
 * "live" gets no sources at all, so every tool says "data unavailable".
 */
export const FAKE_START = "2026-10-01";
export const FAKE_DAYS = 84;
export const FIXTURES_ROOT = join(import.meta.dirname, "../../fixtures");

async function sourcesFor(pool: Pool, c: ClientConfig): Promise<{ sources: ClientSources; calls: SourceCall[]; label?: { kind: "export"; label: string; from: string; to: string; problem?: string } }> {
  switch (c.dataSource.kind) {
    case "fake": {
      const seed = c.dataSource.seed ?? createHash("sha256").update(c.id).digest().readUInt32BE(0);
      const f = new FakeClientServices(seedStore({ clientId: c.id, seed, start: FAKE_START, days: FAKE_DAYS }));
      return { sources: f.sources(), calls: f.calls };
    }
    case "fixtures":
      return { sources: (await fixtureSources(join(FIXTURES_ROOT, c.dataSource.dir), c.id)).sources, calls: [] };
    case "export": {
      const e = await exportSources(pool, c.id);
      return { sources: e.sources, calls: [], ...(e.label ? { label: { kind: "export" as const, label: e.label.label, from: e.label.from, to: e.label.to, ...(e.label.problem ? { problem: e.label.problem } : {}) } } : {}) };
    }
    case "live":
      return { sources: {}, calls: [] };
  }
}

export async function refreshClient(host: BiHost, pool: Pool, clients: ClientRegistry, id: string): Promise<void> {
  const c = clients.get(id);
  if (!c) throw new Error(`unknown client ${id}`);
  let s: Awaited<ReturnType<typeof sourcesFor>>;
  try {
    s = await sourcesFor(pool, c);
  } catch (err) {
    // Review C2: one client's broken data source never stops the console or
    // another client. Its tools say "data unavailable" with the reason.
    const reason = `data unavailable: the ${c.dataSource.kind} data source could not be loaded: ${(err as Error).message}`.slice(0, 500);
    const off = async () => ({ unavailable: true as const, reason });
    s = { sources: { shopify: { orders: off, products: off, customers: off, abandonedCheckouts: off } }, calls: [] };
  }
  // Keep the existing outbound fakes: their delivery records are what a retry
  // reconciles against, so replacing them on a refresh could allow a resend.
  const outbound = host.ids().includes(id) ? host.forIdentity({ projectId: id }).outbound : { whatsapp: new FakeWhatsApp(), email: new FakeEmail() };
  // Review C7: every tool, the verifier and the scheduler see this client's local days.
  host.replace(id, { sources: localizeSources(s.sources, c.timezone), calls: s.calls, settings: clients.settingsFor(id), outbound, timezone: c.timezone, ...(s.label ? { dataLabel: s.label } : {}) });
}

export async function buildHost(pool: Pool, clients: ClientRegistry): Promise<BiHost> {
  const host = new BiHost();
  for (const c of clients.all()) await refreshClient(host, pool, clients, c.id);
  return host;
}
