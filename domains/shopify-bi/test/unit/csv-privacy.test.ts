import { describe, expect, it } from "vitest";
import { customerKeyFromEnv, importOrders, importReturns, NeedsConfirmation } from "../../src/console/csv-import.ts";
import { ImportError } from "../../../../src/ingest/csv.ts";
import { quick } from "../../../../src/testing/quick.ts";
import { keyedSecret } from "../../../../src/core/keyed-hash.ts";
import { createHash } from "node:crypto";

/** Security review M6: what an uploaded export's free text and customer ids become before they are stored. Synthetic numbers only. */
const HEAD = "Name,Created at,Total,Payment Method,Customer ID,Notes,Tags";
const row = (o: { name?: string; pay?: string; customer?: string; note?: string; tags?: string } = {}) =>
  [o.name ?? "#1001", "2026-11-16 10:15:00 +0530", "500", o.pay ?? "cod", o.customer ?? "", `"${o.note ?? ""}"`, `"${o.tags ?? ""}"`].join(",");
const one = (o: Parameters<typeof row>[0], client = "demo") => importOrders(client, `${HEAD}\n${row(o)}\n`, "UTC", undefined, KEY).orders[0]!;
const keyOf = (s: string) => keyedSecret(createHash("sha256").update(s).digest("hex"), "test key", "tests only");
const KEY = keyOf("bi customer key, tests only");
const RAW = /50100123456789|ABCPE1234F|98765|43210|4111/;

describe("personal data in BI imports", () => {
  it("account, card, ID and phone numbers in notes, tags and return reasons are masked", () => {
    const o = one({ note: "Refund to a/c 50100123456789, PAN ABCPE1234F, call 98765 43210", tags: "vip, 9876543210, card 4111 1111 1111 1111" });
    expect(JSON.stringify(o)).not.toMatch(RAW);
    expect(o.note).toMatch(/^Refund to a\/c X+6789, PAN X+234F, call X+3210$/);
    expect(o.tags).toEqual(["vip", "XXXXXX3210", "card XXXXXXXXXXXX1111"]);
    const r = importReturns("demo", "Order,Return date,Refund amount,Reason\n1001,2026-11-20,100,\"pay 9876543210 or a/c 50100123456789\"\n");
    expect(JSON.stringify(r)).not.toMatch(RAW);
    expect(one({ note: "Leave at gate 4, ring twice", tags: "vip,repeat" })).toMatchObject({ note: "Leave at gate 4, ring twice", tags: ["vip", "repeat"] });
  });
  it("a number cut by the length limit is left out, not left half bare", () => {
    for (let pad = 3_975; pad <= 4_000; pad++) {
      const { note } = one({ note: `${"ab ".repeat(2_000).slice(0, pad)} 98765 43210 and more text after` });
      expect(note).not.toMatch(/98765|\b4321?0?\b/);
      expect(note.length).toBeLessThanOrEqual(4_000);
    }
  });
  it("a customer id becomes a reference: the same for the same customer, different for another customer or client", () => {
    const a = one({ customer: "9876543210" }).customerId;
    expect(a).toMatch(/^cust_demo-k[0-9a-f]{16}$/);
    expect(one({ customer: " 9876543210 ", name: "#1002" }).customerId).toBe(a);
    expect(one({ customer: "9876543211" }).customerId).not.toBe(a);
    expect(one({ customer: "9876543210" }, "other").customerId!.split("-")[1]).not.toBe(a!.split("-")[1]);
    expect(one({}).customerId).toBeNull();
  });
  it("the reference cannot be reproduced without the key", () => {
    const text = `${HEAD}\n${row({ customer: "9876543210" })}\n`;
    const ref = (key: typeof KEY) => importOrders("demo", text, "UTC", undefined, key).orders[0]!.customerId!;
    expect(ref(keyOf("another key"))).not.toBe(ref(KEY));
    const guess = createHash("sha256").update("demo\n9876543210").digest("hex").slice(0, 16);
    expect(ref(KEY)).not.toContain(guess);
  });
  it("without a key, an export with customer ids is refused and nothing of it is kept; one without them still imports", () => {
    expect(() => importOrders("demo", `${HEAD}\n${row({ customer: "9876543210" })}\n`)).toThrow(/WF_BI_CUSTOMER_KEY/);
    expect(importOrders("demo", `${HEAD}\n${row()}\n`).orders[0]!.customerId).toBeNull();
    expect(customerKeyFromEnv({})).toBeNull();
    expect(() => customerKeyFromEnv({ WF_BI_CUSTOMER_KEY: "short" })).toThrow(/32 random bytes/);
    expect(String(customerKeyFromEnv({ WF_BI_CUSTOMER_KEY: createHash("sha256").update("k").digest("hex") }))).toBe("[contact secret]");
  });
  it("payment values, headers and unused columns are masked where they are stored, and an answer still applies", () => {
    const text = `${HEAD},Contact 9876543210\n${row({ pay: "UPI 9876543210@okaxis" })},x\n`;
    let asked: string[] = [];
    try {
      importOrders("demo", text);
    } catch (err) {
      expect(err).toBeInstanceOf(NeedsConfirmation);
      asked = (err as NeedsConfirmation).unknownPayments;
    }
    expect(asked).toHaveLength(1);
    expect(asked[0]).not.toMatch(RAW);
    const fields = ["orderId", "createdAt", "total", "paymentMethod", "customerId", "note", "tags", "ignore"] as const;
    const done = importOrders("demo", text, "UTC", { fields: [...fields], payment: { [asked[0]!.toLowerCase()]: "prepaid" } }, KEY);
    expect(done.orders[0]!.paymentMethod).toBe("prepaid");
    expect(JSON.stringify(done)).not.toMatch(RAW);
    expect(done.ignoredColumns).toEqual(["Contact XXXXXX3210"]);
  });
  it("a file of bad rows, or of one long run, is answered quickly (H1)", { timeout: 120_000 }, () => {
    quick("bad rows", () => expect(() => importOrders("demo", `${HEAD}\n${"a\n".repeat(150_000)}`)).toThrow(ImportError));
    // Good rows after many bad ones: each must not search every problem found so far.
    const good = Array.from({ length: 10_000 }, (_, i) => row({ name: `#${i}` })).join("\n");
    quick("good rows after bad", () => expect(() => importOrders("demo", `${HEAD}\n${"a\n".repeat(60_000)}${good}\n`)).toThrow(ImportError));
    quick("dotted notes", () => { importOrders("demo", `${HEAD}\n${Array.from({ length: 500 }, (_, i) => row({ name: `#${i}`, note: "a.".repeat(1_950) })).join("\n")}\n`); });
  });
});
