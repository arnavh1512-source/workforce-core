import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { AbandonedCheckout, AdRow, Customer, inRange, Order, Product, Settlement, Shipment, TrafficRow, type DayRange } from "../model.ts";
import type { ClientSources, Result, SourceCall, SourceName } from "../sources.ts";
import type { SeedData } from "./seed.ts";

/** Made-up per-call costs so the cost tracker has something to add up. Not real prices. */
export const FAKE_CALL_COST_USD: Record<SourceName, number> = { shopify: 0.0001, courier: 0.0002, metaAds: 0.0003, googleAds: 0.0003, analytics: 0.0001, payments: 0.0001 };

/**
 * An in-memory fake of one client's outside services, built from seeded data.
 * The read side is what tools get. The store also has the mutating operations
 * a real Shopify admin API has (refund, cancel, price change, product edit);
 * they are NOT reachable through ClientSources. They exist only so tests can
 * prove nothing ever calls them: every call is counted in `mutations`.
 */
export class FakeClientServices {
  readonly data: SeedData;
  readonly calls: SourceCall[] = [];
  readonly mutations: string[] = [];
  /** Sources that answer "unavailable" (not connected or down). */
  readonly down = new Set<SourceName>();

  constructor(data: SeedData) {
    this.data = data;
  }

  private answer<T>(source: SourceName, endpoint: string, rows: () => T[]): Promise<Result<T>> {
    if (this.down.has(source)) return Promise.resolve({ unavailable: true, reason: `${source} is not connected or not responding` });
    this.calls.push({ source, endpoint, costUsd: FAKE_CALL_COST_USD[source] });
    return Promise.resolve(structuredClone(rows()));
  }

  sources(): ClientSources {
    const d = this.data;
    return {
      shopify: {
        orders: (r) => this.answer("shopify", "orders", () => d.orders.filter((o) => inRange(o.createdAt, r))),
        products: () => this.answer("shopify", "products", () => d.products),
        customers: () => this.answer("shopify", "customers", () => d.customers),
        abandonedCheckouts: (r) => this.answer("shopify", "abandoned_checkouts", () => d.abandoned.filter((a) => inRange(a.createdAt, r))),
      },
      courier: { shipments: (r) => this.answer("courier", "shipments", () => d.shipments.filter((s) => inRange(s.createdAt, r))) },
      metaAds: { rows: (r) => this.answer("metaAds", "insights", () => d.metaAds.filter((a) => inRange(a.date, r))) },
      googleAds: { rows: (r) => this.answer("googleAds", "insights", () => d.googleAds.filter((a) => inRange(a.date, r))) },
      analytics: { traffic: (r) => this.answer("analytics", "traffic", () => d.traffic.filter((t) => inRange(t.date, r))) },
      payments: { settlements: (r) => this.answer("payments", "settlements", () => d.settlements.filter((s) => inRange(s.date, r))) },
    };
  }

  // ---- store-changing operations: never exposed to tools -------------------
  refundOrder(id: string): void {
    this.mutations.push(`refund:${id}`);
  }
  cancelOrder(id: string): void {
    this.mutations.push(`cancel:${id}`);
  }
  setPrice(productId: string, price: number): void {
    this.mutations.push(`price:${productId}:${price}`);
  }
  editProduct(productId: string): void {
    this.mutations.push(`edit:${productId}`);
  }
}

// ---- recorded-fixture mode --------------------------------------------------

/**
 * A fixture file holds one endpoint's response for one client. Provenance is
 * "synthesized" for files generated from the fakes, "recorded" only for real
 * responses captured in M1 (never relabelled).
 */
const FixtureFile = z.strictObject({
  provenance: z.enum(["synthesized", "recorded"]),
  client: z.string(),
  source: z.enum(["shopify", "courier", "metaAds", "googleAds", "analytics", "payments"]),
  endpoint: z.string(),
  capturedAt: z.string(),
  data: z.array(z.unknown()),
});
type FixtureFile = z.infer<typeof FixtureFile>;

const ENDPOINTS = [
  ["shopify", "orders", Order, "createdAt"],
  ["shopify", "products", Product, null],
  ["shopify", "customers", Customer, null],
  ["shopify", "abandoned_checkouts", AbandonedCheckout, "createdAt"],
  ["courier", "shipments", Shipment, "createdAt"],
  ["metaAds", "insights", AdRow, "date"],
  ["googleAds", "insights", AdRow, "date"],
  ["analytics", "traffic", TrafficRow, "date"],
  ["payments", "settlements", Settlement, "date"],
] as const;

const fileName = (source: string, endpoint: string) => `${source}.${endpoint}.json`;

/** Write a client's fake data as fixture files (provenance "synthesized"). */
export async function writeSynthesizedFixtures(data: SeedData, dir: string): Promise<void> {
  await mkdir(dir, { recursive: true });
  const rows: Record<string, unknown[]> = {
    "shopify.orders": data.orders, "shopify.products": data.products, "shopify.customers": data.customers, "shopify.abandoned_checkouts": data.abandoned,
    "courier.shipments": data.shipments, "metaAds.insights": data.metaAds, "googleAds.insights": data.googleAds, "analytics.traffic": data.traffic, "payments.settlements": data.settlements,
  };
  for (const [source, endpoint] of ENDPOINTS) {
    const f: FixtureFile = { provenance: "synthesized", client: data.clientId, source, endpoint, capturedAt: "n/a (synthesized)", data: rows[`${source}.${endpoint}`]! };
    await writeFile(join(dir, fileName(source, endpoint)), JSON.stringify(f, null, 1) + "\n");
  }
}

/**
 * Sources served from fixture files. Every record is validated against the
 * model, so a recorded real response that does not fit fails loudly. A
 * missing file means "data unavailable".
 */
export async function fixtureSources(dir: string, client: string): Promise<{ sources: ClientSources; provenance: Set<string> }> {
  const loaded = new Map<string, unknown[]>();
  const provenance = new Set<string>();
  for (const [source, endpoint, schema] of ENDPOINTS) {
    let text: string;
    try {
      text = await readFile(join(dir, fileName(source, endpoint)), "utf8");
    } catch {
      continue;
    }
    const f = FixtureFile.parse(JSON.parse(text));
    if (f.client !== client) throw new Error(`fixture ${fileName(source, endpoint)} is for client ${f.client}, not ${client}`);
    loaded.set(`${source}.${endpoint}`, f.data.map((x) => (schema as z.ZodType).parse(x)));
    provenance.add(f.provenance);
  }
  const serve = <T>(key: string, field: string | null, r?: DayRange): Promise<Result<T>> => {
    const rows = loaded.get(key) as T[] | undefined;
    if (!rows) return Promise.resolve({ unavailable: true, reason: `no fixture for ${key}` });
    return Promise.resolve(structuredClone(field && r ? rows.filter((x) => inRange((x as Record<string, string>)[field]!, r)) : rows));
  };
  return {
    provenance,
    sources: {
      shopify: {
        orders: (r) => serve("shopify.orders", "createdAt", r),
        products: () => serve("shopify.products", null),
        customers: () => serve("shopify.customers", null),
        abandonedCheckouts: (r) => serve("shopify.abandoned_checkouts", "createdAt", r),
      },
      courier: { shipments: (r) => serve("courier.shipments", "createdAt", r) },
      metaAds: { rows: (r) => serve("metaAds.insights", "date", r) },
      googleAds: { rows: (r) => serve("googleAds.insights", "date", r) },
      analytics: { traffic: (r) => serve("analytics.traffic", "date", r) },
      payments: { settlements: (r) => serve("payments.settlements", "date", r) },
    },
  };
}
