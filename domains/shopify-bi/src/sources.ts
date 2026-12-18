import type { AbandonedCheckout, AdRow, Customer, DayRange, Order, OrderDataField, Product, Settlement, Shipment, TrafficRow } from "./model.ts";

/**
 * Read-only source interfaces, one per outside service. There are no write
 * methods: nothing reachable from a tool can change a store (ADR-0023).
 * Every call may answer "unavailable" (not connected, outage, missing
 * permission); callers must report that, never guess.
 */
export type Unavailable = { unavailable: true; reason: string };
export type Result<T> = T[] | Unavailable;
export const isUnavailable = (x: unknown): x is Unavailable => typeof x === "object" && x !== null && (x as Unavailable).unavailable === true;

export interface ShopifyRead {
  orders(r: DayRange): Promise<Result<Order>>;
  /** Order data this source does not have (an uploaded export without those columns). Absent means it has everything. */
  absentOrderFields?(): OrderDataField[];
  products(): Promise<Result<Product>>;
  customers(): Promise<Result<Customer>>;
  abandonedCheckouts(r: DayRange): Promise<Result<AbandonedCheckout>>;
}
export interface CourierRead {
  shipments(r: DayRange): Promise<Result<Shipment>>;
}
export interface AdsRead {
  rows(r: DayRange): Promise<Result<AdRow>>;
}
export interface AnalyticsRead {
  traffic(r: DayRange): Promise<Result<TrafficRow>>;
}
export interface PaymentsRead {
  settlements(r: DayRange): Promise<Result<Settlement>>;
}

/** What one client has connected. A missing source answers "data unavailable". */
export type ClientSources = {
  shopify?: ShopifyRead;
  courier?: CourierRead;
  metaAds?: AdsRead;
  googleAds?: AdsRead;
  analytics?: AnalyticsRead;
  payments?: PaymentsRead;
};
export type SourceName = keyof ClientSources;

/** Cost of one source call, for the cost tracker (fakes report fixed made-up units). */
export type SourceCall = { source: SourceName; endpoint: string; costUsd: number };
