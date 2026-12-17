import { z } from "zod";
import type { DayRange } from "../model.ts";
import { addDays, Day } from "../model.ts";
import { isUnavailable, type ClientSources, type Result } from "../sources.ts";
import * as F from "./functions.ts";

/**
 * The computations behind the compute tools, by name. Each declares its input
 * and which records it fetches; runComputation fetches host-side and computes
 * in code. The report verifier calls the same function to recompute every
 * number a report quotes (batch 6).
 */

const span = (r: DayRange) => r;
const Range = z.strictObject({ from: Day, to: Day }).refine((r) => r.from <= r.to, "from must not be after to");
const AsOf = z.strictObject({ asOf: Day });

async function get<T>(fn: (() => Promise<Result<T>>) | undefined, what: string): Promise<F.U<T>> {
  if (!fn) return { unavailable: `${what} is not connected for this client` };
  const r = await fn();
  return isUnavailable(r) ? { unavailable: r.reason } : r;
}

export const COMPUTATIONS = {
  compute_weekly_metrics: {
    input: z.strictObject({ weekStart: Day }),
    description: "Weekly KPIs for the 7 days from weekStart: orders, gross and net sales, discounts, refunds, AOV, COD share, new and returning customers, and change against the previous week.",
    run: async (p: { weekStart: string }, s: ClientSources) =>
      F.weeklyMetrics(p, {
        orders: await get(s.shopify && (() => s.shopify!.orders(span({ from: addDays(p.weekStart, -7), to: addDays(p.weekStart, 6) }))), "shopify"),
        customers: await get(s.shopify && (() => s.shopify!.customers()), "shopify"),
      }),
  },
  compute_cod_rto_analysis: {
    input: z.strictObject({ from: Day, to: Day, top: z.number().int().min(1).max(50).optional() }).refine((r) => r.from <= r.to, "from must not be after to"),
    description: "COD and RTO (return to origin) analysis for orders in the range: RTO rates for COD and prepaid, RTO shipping cost, and breakdowns by pincode, product and courier.",
    run: async (p: { from: string; to: string; top?: number }, s: ClientSources) =>
      F.codRtoAnalysis(p, {
        orders: await get(s.shopify && (() => s.shopify!.orders(p)), "shopify"),
        shipments: await get(s.courier && (() => s.courier!.shipments({ from: p.from, to: addDays(p.to, 30) })), "courier"),
      }),
  },
  compute_cart_recovery_potential: {
    input: z.strictObject({ from: Day, to: Day, assumedRecoveryPct: z.number().min(0).max(100).optional() }).refine((r) => r.from <= r.to, "from must not be after to"),
    description: "Abandoned checkouts in the range: count, value, recovered share, unrecovered value, the part whose customers opted in to contact, and the potential at a stated assumed recovery rate.",
    run: async (p: { from: string; to: string; assumedRecoveryPct?: number }, s: ClientSources) =>
      F.cartRecoveryPotential(p, {
        abandoned: await get(s.shopify && (() => s.shopify!.abandonedCheckouts(p)), "shopify"),
        customers: await get(s.shopify && (() => s.shopify!.customers()), "shopify"),
      }),
  },
  compute_customer_segments: {
    input: z.strictObject({ asOf: Day, lookbackDays: z.number().int().min(28).max(400).optional(), lapsedDays: z.number().int().min(14).max(365).optional() }),
    description: "Customer segments as of a day: repeat customers and rate, lapsed customers, top spenders and their share, and 30-day cohort retention by first-order month.",
    run: async (p: { asOf: string; lookbackDays?: number; lapsedDays?: number }, s: ClientSources) =>
      F.customerSegments(p, { orders: await get(s.shopify && (() => s.shopify!.orders({ from: addDays(p.asOf, -(p.lookbackDays ?? 365) + 1), to: p.asOf })), "shopify") }),
  },
  compute_inventory_risk: {
    input: z.strictObject({ asOf: Day, lookbackDays: z.number().int().min(7).max(90).optional(), leadTimeDays: z.number().int().min(1).max(120).optional(), slowCoverDays: z.number().int().min(30).max(730).optional() }),
    description: "Inventory risk as of a day: products stocked out or with too little cover (stock-out risk), and slow-moving products, with velocity and days of cover.",
    run: async (p: { asOf: string; lookbackDays?: number; leadTimeDays?: number; slowCoverDays?: number }, s: ClientSources) =>
      F.inventoryRisk(p, {
        orders: await get(s.shopify && (() => s.shopify!.orders({ from: addDays(p.asOf, -(p.lookbackDays ?? 28) + 1), to: p.asOf })), "shopify"),
        products: await get(s.shopify && (() => s.shopify!.products()), "shopify"),
      }),
  },
  compute_ad_efficiency: {
    input: Range,
    description: "Ad efficiency per platform and campaign: spend, attributed orders and revenue, ROAS, cost per order, and wasted spend (campaigns with no attributed orders).",
    run: async (p: { from: string; to: string }, s: ClientSources) =>
      F.adEfficiency(p, {
        orders: await get(s.shopify && (() => s.shopify!.orders(p)), "shopify"),
        metaAds: await get(s.metaAds && (() => s.metaAds!.rows(p)), "meta ads"),
        googleAds: await get(s.googleAds && (() => s.googleAds!.rows(p)), "google ads"),
      }),
  },
  compute_profit_leaks: {
    input: Range,
    description: "Profit leaks in the range: refunds, discounts, shipping subsidy, RTO shipping, ad waste, payment fees and paid prepaid orders missing from settlements, with a total over the available parts.",
    run: async (p: { from: string; to: string }, s: ClientSources) =>
      F.profitLeaks(p, {
        orders: await get(s.shopify && (() => s.shopify!.orders(p)), "shopify"),
        shipments: await get(s.courier && (() => s.courier!.shipments({ from: p.from, to: addDays(p.to, 30) })), "courier"),
        metaAds: await get(s.metaAds && (() => s.metaAds!.rows(p)), "meta ads"),
        googleAds: await get(s.googleAds && (() => s.googleAds!.rows(p)), "google ads"),
        settlements: await get(s.payments && (() => s.payments!.settlements({ from: p.from, to: addDays(p.to, 7) })), "payments"),
        products: await get(s.shopify && (() => s.shopify!.products()), "shopify"),
      }),
  },
  compute_anomalies: {
    input: AsOf.extend({
      thresholds: z.strictObject({ salesDropPct: z.number().min(1).max(100).optional(), rtoSpikePoints: z.number().min(1).max(100).optional(), refundSpikePct: z.number().min(1).max(1000).optional() }).optional(),
    }),
    description: "Anomaly checks for the 7 days to asOf against the previous 28 days: sales drop, COD RTO spike and refund spike, each with its stated threshold and whether it tripped.",
    run: async (p: { asOf: string; thresholds?: Partial<F.AnomalyThresholds> }, s: ClientSources) =>
      F.anomalies(p, {
        orders: await get(s.shopify && (() => s.shopify!.orders({ from: addDays(p.asOf, -34), to: p.asOf })), "shopify"),
        shipments: await get(s.courier && (() => s.courier!.shipments({ from: addDays(p.asOf, -34), to: addDays(p.asOf, 30) })), "courier"),
      }),
  },
  compute_forecast: {
    input: z.strictObject({ asOf: Day, horizonDays: z.number().int().min(7).max(90).optional() }),
    description: "A simple sales ESTIMATE: the 28-day moving average of net sales extended over the horizon, with a low/high band from the last four weeks. Labelled as an estimate.",
    run: async (p: { asOf: string; horizonDays?: number }, s: ClientSources) => F.forecast(p, { orders: await get(s.shopify && (() => s.shopify!.orders({ from: addDays(p.asOf, -27), to: p.asOf })), "shopify") }),
  },
} as const;

export type ComputationName = keyof typeof COMPUTATIONS;
export const COMPUTATION_NAMES = Object.keys(COMPUTATIONS) as ComputationName[];

export async function runComputation(name: ComputationName, params: unknown, sources: ClientSources): Promise<unknown> {
  const c = COMPUTATIONS[name];
  const p = c.input.parse(params);
  return (c.run as (p: unknown, s: ClientSources) => Promise<unknown>)(p, sources);
}
