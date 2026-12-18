import { describe, expect, it } from "vitest";
import type { Order } from "../../src/model.ts";
import { localDayOf, localizeSources, toZonedIso } from "../../src/timezone.ts";
import { inRange, type DayRange } from "../../src/model.ts";

/** Review C7: a client's day is its local day. */
const order = (id: string, createdAt: string): Order =>
  ({ id, createdAt, customerId: null, total: 100, subtotal: 100, discount: 0, shipping: 0, refundedAmount: 0, financialStatus: "paid", paymentMethod: "prepaid", pincode: "110001", lineItems: [], cancelled: false, note: "" }) as unknown as Order;

describe("client time zone", () => {
  it("writes the same instant in the client's offset; the first ten characters are the local day", () => {
    expect(toZonedIso("2026-11-15T21:30:00.000Z", "Asia/Kolkata")).toBe("2026-11-16T03:00:00.000+05:30");
    expect(toZonedIso("2026-11-16T03:00:00+05:30", "Asia/Kolkata")).toBe("2026-11-16T03:00:00.000+05:30");
    expect(Date.parse(toZonedIso("2026-11-15T21:30:00.123Z", "Asia/Kolkata"))).toBe(Date.parse("2026-11-15T21:30:00.123Z"));
    expect(toZonedIso("2026-07-01T02:00:00Z", "America/New_York")).toBe("2026-06-30T22:00:00.000-04:00");
    expect(localDayOf("2026-11-22T20:00:00Z", "Asia/Kolkata")).toBe("2026-11-23");
    expect(() => toZonedIso("yesterday", "Asia/Kolkata")).toThrow(/not a timestamp/);
  });

  it("keeps orders by the client's local day, fetching one more UTC day each side", async () => {
    const all = [
      order("a", "2026-11-15T21:30:00.000Z"), // 16 Nov 03:00 IST: inside
      order("b", "2026-11-15T18:00:00.000Z"), // 15 Nov 23:30 IST: outside
      order("c", "2026-11-22T18:29:00.000Z"), // 22 Nov 23:59 IST: inside
      order("d", "2026-11-22T20:00:00.000Z"), // 23 Nov 01:30 IST: outside
    ];
    const asked: DayRange[] = [];
    const sources = { shopify: { orders: async (r: DayRange) => (asked.push(r), all.filter((o) => inRange(o.createdAt, r))), products: async () => [], customers: async () => [], abandonedCheckouts: async () => [] } };
    const local = localizeSources(sources, "Asia/Kolkata");
    const got = (await local.shopify!.orders({ from: "2026-11-16", to: "2026-11-22" })) as Order[];
    expect(got.map((o) => o.id)).toEqual(["a", "c"]);
    expect(asked).toEqual([{ from: "2026-11-15", to: "2026-11-23" }]);
    expect(got[0]!.createdAt).toBe("2026-11-16T03:00:00.000+05:30");
    // A UTC client is untouched.
    expect(localizeSources(sources, "UTC")).toBe(sources);
    expect(((await sources.shopify.orders({ from: "2026-11-16", to: "2026-11-22" })) as Order[]).map((o) => o.id)).toEqual(["c", "d"]); // by UTC day: a is on 15 Nov, d on 22 Nov
  });

  it("passes 'data unavailable' through unchanged", async () => {
    const off = async () => ({ unavailable: true as const, reason: "data unavailable: x" });
    const local = localizeSources({ shopify: { orders: off, products: off, customers: off, abandonedCheckouts: off } }, "Asia/Kolkata");
    expect(await local.shopify!.orders({ from: "2026-11-16", to: "2026-11-22" })).toEqual({ unavailable: true, reason: "data unavailable: x" });
  });
});
