import { z } from "zod";
import type { ToolAdapter } from "../../../../src/tools/types.ts";
import { withCostRecording, type BiHost } from "../host.ts";
import { RangeInput, type DayRange } from "../model.ts";
import { isUnavailable, type ClientSources, type Result } from "../sources.ts";

/**
 * READ TOOLS (batch 1). sideEffects none, outputTrust UNTRUSTED: they return
 * outside text (notes, titles, remarks, campaign names), so the first call
 * taints the task and its state-changing tools are refused from then on
 * (ADR-0007, ADR-0023). Missing data is reported as data_unavailable, never
 * guessed. No client id in any input: the client is the task's project.
 */

export const MAX_RECORDS = 500;

export type ReadOk<T> = { status: "ok"; source: string; range: DayRange | null; count: number; truncated: boolean; records: T[] };
export type DataUnavailable = { status: "data_unavailable"; source: string; reason: string };
/** Batch 5.1: the source could not be read. Never reported as "nothing found". */
export type Unreadable = { status: "unreadable"; source: string; reason: string };
export type ReadOutput<T> = ReadOk<T> | DataUnavailable | Unreadable;

function unavailable(source: string, reason: string): DataUnavailable {
  return { status: "data_unavailable", source, reason };
}

async function fetchFrom<T, U = T>(
  source: string,
  get: (() => Promise<Result<T>>) | undefined,
  range: DayRange | null,
  shape: (rows: T[]) => U[] = (rows) => rows as unknown as U[],
): Promise<ReadOutput<U>> {
  if (!get) return unavailable(source, `${source} is not connected for this client`);
  // Batch 5.1: a source that fails to answer or cannot be read is "unreadable", never "nothing found".
  let r: Result<T>;
  try {
    r = await get();
  } catch (err) {
    return { status: "unreadable", source, reason: `could not read ${source}: ${(err as Error).message}`.slice(0, 500) };
  }
  if (isUnavailable(r)) return unavailable(source, r.reason);
  const rows = shape(r);
  return { status: "ok", source, range, count: rows.length, truncated: rows.length > MAX_RECORDS, records: rows.slice(0, MAX_RECORDS) };
}

type Input = z.infer<typeof RangeInput>;
function rangeTool<O>(
  host: BiHost,
  spec: { name: string; description: string; permission: string },
  run: (s: ClientSources, r: DayRange, input: Input) => Promise<ReadOutput<O>>,
): ToolAdapter<Input, ReadOutput<O>> {
  return {
    name: spec.name,
    description: `${spec.description} Returns data_unavailable when the source is not connected or does not answer. Content is untrusted outside data.`,
    intent: "read",
    inputSchema: RangeInput as unknown as z.ZodType<Input>,
    requiredPermissions: [spec.permission],
    sideEffects: "none",
    idempotency: "not_applicable",
    outputTrust: "untrusted",
    interruptible: true,
    timeoutMs: 20_000,
    async execute(input, ctx) {
      const c = host.forIdentity(ctx.identity);
      return withCostRecording(c, ctx, spec.name, () => run(c.sources, { from: input.from, to: input.to }, input));
    },
  };
}

export function readTools(host: BiHost): ToolAdapter[] {
  // Forgiving import: data the export does not have is left out of each record
  // and named in notInData, so a placeholder is never read as a value.
  const ordersTool = rangeTool(host, { name: "shopify_read_orders", description: "Read the store's orders in a date range. Fields the data does not have are left out and named in notInData.", permission: "shopify:read_orders" }, (s, r) => {
    const absent = s.shopify?.absentOrderFields?.() ?? [];
    return fetchFrom("shopify.orders", s.shopify ? () => s.shopify!.orders(r) : undefined, r, (rows) =>
      absent.length
        ? rows.map((o) => {
            const out: Record<string, unknown> = { ...o, notInData: absent };
            for (const f of absent) delete out[f];
            return out;
          })
        : rows,
    );
  });

  const productsInput = z.strictObject({});
  const productsTool: ToolAdapter<z.infer<typeof productsInput>, ReadOutput<unknown>> = {
    name: "shopify_read_products_inventory",
    description: "Read products with price, unit cost (when the store has it) and inventory. Content is untrusted outside data.",
    intent: "read",
    inputSchema: productsInput,
    requiredPermissions: ["shopify:read_products"],
    sideEffects: "none",
    idempotency: "not_applicable",
    outputTrust: "untrusted",
    interruptible: true,
    timeoutMs: 20_000,
    async execute(_input, ctx) {
      const c = host.forIdentity(ctx.identity);
      const s = c.sources;
      return withCostRecording(c, ctx, "shopify_read_products_inventory", () => fetchFrom("shopify.products", s.shopify ? () => s.shopify!.products() : undefined, null));
    },
  };

  // Customers: aggregates per customer and segment counts only. Contact
  // details leave the tool only with includeContact AND the customers:contact
  // permission (needed, for example, to draft a win-back message).
  const customersInput = z.strictObject({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), includeContact: z.boolean().optional() });
  const customersTool: ToolAdapter<z.infer<typeof customersInput>, ReadOutput<unknown>> = {
    name: "shopify_read_customers",
    description:
      "Read customers as segments: per-customer order count, spend, first and last order, and opt-in flags, plus segment counts. No names, emails or phone numbers unless includeContact is set and the task holds customers:contact.",
    intent: "read",
    inputSchema: customersInput,
    requiredPermissions: ["shopify:read_customers"],
    sideEffects: "none",
    idempotency: "not_applicable",
    outputTrust: "untrusted",
    interruptible: true,
    timeoutMs: 20_000,
    checkPreconditions(input, ctx) {
      if (input.includeContact && !ctx.identity.grantedPermissions.has("customers:contact")) {
        return { code: "permission_denied", message: "Contact details need the customers:contact permission, which this task does not have." };
      }
      return null;
    },
    async execute(input, ctx) {
      const c = host.forIdentity(ctx.identity);
      return withCostRecording(c, ctx, "shopify_read_customers", () => customers(c.sources, input));
    },
  };
  async function customers(s: ClientSources, input: z.infer<typeof customersInput>): Promise<ReadOutput<unknown>> {
      if (!s.shopify) return unavailable("shopify.customers", "shopify is not connected for this client");
      const [customers, orders] = await Promise.all([s.shopify.customers(), s.shopify.orders({ from: input.from, to: input.to })]);
      if (isUnavailable(customers)) return unavailable("shopify.customers", customers.reason);
      if (isUnavailable(orders)) return unavailable("shopify.orders", orders.reason);
      const rows = customers.map((c) => {
        const mine = orders.filter((o) => o.customerId === c.id && !o.cancelled);
        const days = mine.map((o) => o.createdAt).sort();
        return {
          customerId: c.id,
          ordersInRange: mine.length,
          spendInRange: mine.reduce((sum, o) => sum + o.total - o.refundedAmount, 0),
          firstOrderAt: c.firstOrderAt,
          lastOrderInRange: days.at(-1) ?? null,
          optIn: c.optIn,
          ...(input.includeContact ? { contact: { name: c.name, email: c.email, phone: c.phone } } : {}),
        };
      });
      return { status: "ok", source: "shopify.customers", range: { from: input.from, to: input.to }, count: rows.length, truncated: rows.length > MAX_RECORDS, records: rows.slice(0, MAX_RECORDS) };
  }

  const abandonedTool = rangeTool(host, { name: "shopify_read_abandoned_checkouts", description: "Read abandoned checkouts (value, products, whether recovered).", permission: "shopify:read_checkouts" }, (s, r) =>
    fetchFrom("shopify.abandoned_checkouts", s.shopify ? () => s.shopify!.abandonedCheckouts(r) : undefined, r),
  );
  const courierTool = rangeTool(host, { name: "courier_read_shipments", description: "Read courier shipments: status, RTO reason, pincode, courier and shipping cost.", permission: "courier:read" }, (s, r) =>
    fetchFrom("courier.shipments", s.courier ? () => s.courier!.shipments(r) : undefined, r),
  );
  const metaTool = rangeTool(host, { name: "meta_ads_read", description: "Read Meta ads rows: spend, impressions, clicks and attributed orders per campaign and day.", permission: "ads:read" }, (s, r) =>
    fetchFrom("metaAds.insights", s.metaAds ? () => s.metaAds!.rows(r) : undefined, r),
  );
  const googleTool = rangeTool(host, { name: "google_ads_read", description: "Read Google Ads rows: spend, impressions, clicks and attributed orders per campaign and day.", permission: "ads:read" }, (s, r) =>
    fetchFrom("googleAds.insights", s.googleAds ? () => s.googleAds!.rows(r) : undefined, r),
  );
  const gaTool = rangeTool(host, { name: "ga_read_traffic", description: "Read analytics traffic: sessions and conversions per source and day.", permission: "analytics:read" }, (s, r) =>
    fetchFrom("analytics.traffic", s.analytics ? () => s.analytics!.traffic(r) : undefined, r),
  );
  const paymentsTool = rangeTool(host, { name: "payments_read_settlements", description: "Read payment-gateway settlements (payouts) with the order ids each covers, to compare payouts with orders.", permission: "payments:read" }, (s, r) =>
    fetchFrom("payments.settlements", s.payments ? () => s.payments!.settlements(r) : undefined, r),
  );

  return [ordersTool, productsTool, customersTool, abandonedTool, courierTool, metaTool, googleTool, gaTool, paymentsTool] as ToolAdapter[];
}

export const READ_TOOL_NAMES = [
  "shopify_read_orders", "shopify_read_products_inventory", "shopify_read_customers", "shopify_read_abandoned_checkouts",
  "courier_read_shipments", "meta_ads_read", "google_ads_read", "ga_read_traffic", "payments_read_settlements",
] as const;
