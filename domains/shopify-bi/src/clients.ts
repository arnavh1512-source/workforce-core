import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { WHATSAPP_TEMPLATES } from "./fakes/messaging.ts";
import type { ClientSettings } from "./host.ts";

/**
 * Client registry (batch 5): one JSON file per client, validated here. A
 * client is a project: its id is the project id of every objective and task
 * done for it (ADR-0024). The registry sets what the client's tasks may do
 * (permissions), when they run (schedule), alert thresholds and report
 * settings (recipients, approved templates, offers).
 */

export const ALL_BI_PERMISSIONS = [
  "shopify:read_orders", "shopify:read_products", "shopify:read_customers", "shopify:read_checkouts", "courier:read", "ads:read", "analytics:read", "payments:read",
  "customers:contact", "bi:compute", "reports:write", "reports:read", "costs:read", "quality:read", "drafts:write", "messages:send_whatsapp", "messages:send_email",
  "artifacts:read", "artifacts:write", "messages:send",
] as const;

const Weekday = z.enum(["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"]);
const Template = z.enum(Object.keys(WHATSAPP_TEMPLATES) as [keyof typeof WHATSAPP_TEMPLATES, ...Array<keyof typeof WHATSAPP_TEMPLATES>]);

export const ClientConfig = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9-]{1,40}$/),
  name: z.string().min(1).max(200),
  timezone: z.string().refine((tz) => {
    try {
      new Intl.DateTimeFormat("en-CA", { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  }, "unknown time zone"),
  currency: z.literal("INR"),
  permissions: z.array(z.enum(ALL_BI_PERMISSIONS)).min(1),
  schedule: z.strictObject({
    weeklyReport: z.strictObject({ enabled: z.boolean(), weekday: Weekday }),
    dailyAlerts: z.strictObject({ enabled: z.boolean() }),
    monthlyReview: z.strictObject({ enabled: z.boolean(), dayOfMonth: z.number().int().min(1).max(28) }),
  }),
  alerts: z.strictObject({ salesDropPct: z.number().min(1).max(100), rtoSpikePoints: z.number().min(1).max(100), refundSpikePct: z.number().min(1).max(1000) }),
  report: z.strictObject({
    ownerWhatsapp: z.string().regex(/^\+\d{8,15}$/),
    reportEmails: z.array(z.string().regex(/^[^@\s]+@[^@\s]+$/)).min(1).max(10),
    whatsappTemplates: z.array(Template).max(10),
    offers: z.record(z.string().regex(/^[a-z0-9_]{1,40}$/), z.strictObject({ text: z.string().regex(/^[A-Za-z0-9 %₹.,-]{1,40}$/), code: z.string().regex(/^[A-Z0-9]{3,20}$/) })),
    storeUrl: z.string().regex(/^https:\/\/[a-z0-9.-]+(\/.*)?$/),
  }),
  limits: z.strictObject({ maxCostUsdPerObjective: z.number().positive().max(100) }),
  /** Add-on D: agents running at once for this client, across its objectives. Default low (2); hard cap 10, also in the database. */
  concurrency: z.number().int().min(1).max(10).default(2),
  /**
   * Where the client's data comes from. "fake": seeded synthetic data;
   * "fixtures": recorded fixture files under the domain's fixtures folder;
   * "export": the latest uploaded CSV export; "live": real APIs, which are
   * not built, so a live client gets "data unavailable" everywhere.
   */
  dataSource: z
    .discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("fake"), seed: z.number().int().min(0).max(1e9).optional() }),
      z.strictObject({ kind: z.literal("fixtures"), dir: z.string().regex(/^[a-z0-9_-]+(\/[a-z0-9_-]+)*$/) }),
      z.strictObject({ kind: z.literal("export") }),
      z.strictObject({ kind: z.literal("live") }),
    ])
    .default({ kind: "fake" }),
  /** The monthly fee the operator charges this client, in USD (for margins). */
  billing: z.strictObject({ monthlyFeeUsd: z.number().min(0).max(1_000_000) }).optional(),
});
export type ClientConfig = z.infer<typeof ClientConfig>;

export class ClientRegistry {
  private readonly clients = new Map<string, ClientConfig>();

  add(raw: unknown): ClientConfig {
    const c = ClientConfig.parse(raw);
    if (this.clients.has(c.id)) throw new Error(`client ${c.id} is defined twice`);
    this.clients.set(c.id, c);
    return c;
  }

  /** Add or replace one client (the console's validated form). */
  upsert(raw: unknown): ClientConfig {
    const c = ClientConfig.parse(raw);
    this.clients.set(c.id, c);
    return c;
  }

  get(id: string): ClientConfig | undefined {
    return this.clients.get(id);
  }

  all(): ClientConfig[] {
    return [...this.clients.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  /** The permission policy for the engine (projectPermissions). Unknown projects get nothing. */
  permissionsFor = (projectId: string): ReadonlySet<string> => new Set(this.clients.get(projectId)?.permissions ?? []);

  settingsFor(id: string): ClientSettings {
    const c = this.clients.get(id);
    if (!c) throw new Error(`unknown client ${id}`);
    return { ...c.report };
  }

  static async load(dir: string): Promise<ClientRegistry> {
    const r = new ClientRegistry();
    for (const f of (await readdir(dir)).filter((x) => x.endsWith(".json")).sort()) {
      try {
        r.add(JSON.parse(await readFile(join(dir, f), "utf8")));
      } catch (err) {
        throw new Error(`${f}: ${(err as Error).message}`);
      }
    }
    return r;
  }
}
