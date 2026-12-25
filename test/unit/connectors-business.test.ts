import { describe, expect, it } from "vitest";
import { toolHttp, type Fetch } from "../../src/connectors/http.ts";
import { keka, kekaTool } from "../../src/connectors/keka.ts";
import { razorpay } from "../../src/connectors/razorpay.ts";
import { shopify, shopifyTool } from "../../src/connectors/shopify.ts";
import { ToolError, type Tool, type ToolData } from "../../src/connectors/types.ts";

/** Everything here is made up. No network: a fake fetch answers, through the real guarded way out. */
type Seen = { url: URL; method: string; headers: Record<string, string>; body: string };
type Reply = { status?: number; body: unknown };
const NOW = new Date("2026-12-24T06:00:00Z");
const PRIVATE = ["Asha Private", "asha@example.test", "+910000000000", "asha@upi", "4111-made-up", "12 Secret Street", "SALARY-999999"];
const PERSON = { name: "Asha Private", email: "asha@example.test", phone: "+910000000000" };

function fake(answer: (s: Seen) => Reply) {
  const seen: Seen[] = [];
  const fetch: Fetch = async (input, init) => {
    const s: Seen = { url: new URL(String(input)), method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string>, body: String(init?.body ?? "") };
    seen.push(s);
    const r = answer(s);
    return new Response(typeof r.body === "string" ? r.body : JSON.stringify(r.body), { status: r.status ?? 200 });
  };
  return { seen, fetch };
}
function run(tool: Tool, settings: Record<string, string>, secret: Record<string, string>, answer: (s: Seen) => Reply) {
  const f = fake(answer);
  const http = toolHttp({ hosts: tool.hosts(settings), fetch: f.fetch, wait: async () => {} });
  return { seen: f.seen, data: tool.read({ settings, secret, http, now: NOW }) };
}
const lines = (d: ToolData, name: string) => d.files.find((f) => f.name === name)!.data.toString("utf8").trimEnd().split("\n");
const text = (d: ToolData) => d.files.map((f) => f.data.toString("utf8")).join("\n") + d.about.join("\n");
const noPrivate = (d: ToolData) => {
  for (const p of PRIVATE) expect(text(d)).not.toContain(p);
};
async function fails(p: Promise<unknown>, reason: string, keys: string[]) {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(ToolError);
  expect((e as ToolError).reason).toBe(reason);
  for (const k of keys) expect(`${(e as Error).message} ${(e as Error).stack} ${JSON.stringify(e)}`).not.toContain(k);
}

// ---- Shopify
const SHOP = { shop: "made-up.myshopify.com" };
const TOKEN = { secret: "shpat_madeuptoken123" };
const money = (amount: string) => ({ shopMoney: { amount, currencyCode: "INR" } });
const order = (n: number, more: Record<string, unknown> = {}) => ({
  name: `#${n}`, createdAt: "2026-12-20T20:00:00Z", cancelledAt: null, displayFinancialStatus: "PARTIALLY_REFUNDED", displayFulfillmentStatus: "FULFILLED",
  totalPriceSet: money("1234.55"), subtotalPriceSet: money("1200.0"), totalDiscountsSet: null, totalRefundedSet: money("0.1"), totalShippingPriceSet: money("34.55"),
  customer: PERSON, email: PERSON.email, shippingAddress: { address1: "12 Secret Street" },
  lineItems: { pageInfo: { hasNextPage: false }, nodes: [
    { title: "Blue mug", variantTitle: null, sku: "MUG-1", quantity: 2, currentQuantity: 1, discountedTotalSet: money("1000.0") },
    { title: "=Tea", variantTitle: "Small", sku: null, quantity: 1, currentQuantity: 1, discountedTotalSet: money("200.0") },
  ] },
  ...more,
});
const product = (title: string) => ({ title, status: "ACTIVE", variants: { pageInfo: { hasNextPage: false }, nodes: [
  { title: "Default Title", sku: "MUG-1", price: "500.00", inventoryQuantity: 7, inventoryItem: { unitCost: { amount: "210.5", currencyCode: "INR" } } },
  { title: "Big", sku: null, price: "700.00", inventoryQuantity: null, inventoryItem: { unitCost: null } },
] } });
const page = (nodes: unknown[], next: string | null = null) => ({ pageInfo: { hasNextPage: next !== null, endCursor: next }, nodes });
const gql = (s: Seen) => JSON.parse(s.body) as { query: string; variables: { first: number; after: string | null } };
const store = (s: Seen): Reply => {
  if (s.url.pathname.endsWith("access_token")) return { body: { access_token: "shpat_fresh", scope: "read_orders", expires_in: 86399 } };
  const q = gql(s);
  if (q.query.includes("orders(")) return { body: { data: { orders: q.variables.after ? page([order(1002)]) : page([order(1001)], "c1") } } };
  return { body: { data: { shop: { currencyCode: "INR" }, products: page([product("Blue mug")]) } } };
};

describe("Shopify", () => {
  it("writes orders, lines and products with exact money, over pages, without private data", async () => {
    const { seen, data } = run(shopify, SHOP, TOKEN, store);
    const d = await data;
    expect(lines(d, "Shopify orders.csv")).toEqual([
      "Order,Date,Payment,Delivery,Cancelled on,Order total,Before shipping,Discount,Refunded,Shipping,Currency",
      "#1001,2026-12-21,partially refunded,fulfilled,,1234.55,1200.0,,0.1,34.55,INR",
      "#1002,2026-12-21,partially refunded,fulfilled,,1234.55,1200.0,,0.1,34.55,INR",
    ]);
    expect(lines(d, "Shopify order lines.csv").slice(0, 3)).toEqual([
      "Order,Date,Product,Variant,SKU,Quantity,Quantity after returns,Line total,Currency",
      "#1001,2026-12-21,Blue mug,,MUG-1,2,1,1000.0,INR",
      "#1001,2026-12-21,'=Tea,Small,,1,1,200.0,INR",
    ]);
    expect(lines(d, "Shopify products.csv")).toEqual([
      "Product,Variant,SKU,Price,Cost,In stock,Status,Currency",
      "Blue mug,,MUG-1,500.00,210.5,7,active,INR",
      "Blue mug,Big,,700.00,,,active,INR",
    ]);
    expect(d.complete).toBe(true);
    expect(d.about.join(" ")).toContain("60 days");
    noPrivate(d);
    expect(seen.every((s) => s.url.href === "https://made-up.myshopify.com/admin/api/2026-10/graphql.json" && s.method === "POST" && s.headers["X-Shopify-Access-Token"] === TOKEN.secret)).toBe(true);
    expect(seen.every((s) => !/mutation|customer|email|phone|address/i.test(gql(s).query))).toBe(true);
  });
  it("trades client id and secret for a token first", async () => {
    const { seen, data } = run(shopify, { ...SHOP, client_id: "madeupclient0001" }, { secret: "shpss_madeupsecret" }, store);
    await data;
    expect(seen[0]!.url.href).toBe("https://made-up.myshopify.com/admin/oauth/access_token");
    expect(seen[0]!.headers["content-type"]).toBe("application/x-www-form-urlencoded");
    expect(Object.fromEntries(new URLSearchParams(seen[0]!.body))).toEqual({ grant_type: "client_credentials", client_id: "madeupclient0001", client_secret: "shpss_madeupsecret" });
    expect(seen[1]!.headers["X-Shopify-Access-Token"]).toBe("shpat_fresh");
  });
  it("says refused for a wrong key and no_access for another organization's shop", async () => {
    await fails(run(shopify, SHOP, TOKEN, () => ({ status: 401, body: { errors: TOKEN.secret } })).data, "refused", [TOKEN.secret]);
    const app = { ...SHOP, client_id: "madeupclient0001" };
    await fails(run(shopify, app, TOKEN, () => ({ status: 400, body: { error: "invalid_request", e: TOKEN.secret } })).data, "refused", [TOKEN.secret]);
    await fails(run(shopify, app, TOKEN, () => ({ status: 400, body: { error: "shop_not_permitted" } })).data, "no_access", [TOKEN.secret]);
  });
  it("waits when throttled, then gives up after 8 more tries", async () => {
    const waits: number[] = [], tool = shopifyTool({ wait: async (ms) => void waits.push(ms) });
    const throttled = { body: { errors: [{ message: "Throttled", extensions: { code: "THROTTLED" } }] } };
    let n = 0;
    await run(tool, SHOP, TOKEN, (s) => (++n <= 2 ? throttled : store(s))).data;
    expect(waits.length).toBe(2);
    expect(waits[1]!).toBeGreaterThan(waits[0]!);
    const always = run(tool, SHOP, TOKEN, () => throttled);
    await fails(always.data, "unreachable", [TOKEN.secret]);
    expect(always.seen.length).toBe(9);
  });
  it("asks for smaller pages when a query costs too much, never under 5", async () => {
    const costly = { body: { errors: [{ extensions: { code: "MAX_COST_EXCEEDED" } }] } };
    const ok = run(shopify, SHOP, TOKEN, (s) => (gql(s).variables.first > 12 ? costly : store(s)));
    await ok.data;
    expect(ok.seen.slice(0, 4).map((s) => gql(s).variables.first)).toEqual([50, 25, 12, 12]);
    const never = run(shopify, SHOP, TOKEN, () => costly);
    await fails(never.data, "too_big", [TOKEN.secret]);
    expect(never.seen.map((s) => gql(s).variables.first)).toEqual([50, 25, 12, 6, 5]);
  });
  it("names other errors", async () => {
    const err = (code: string) => () => ({ body: { errors: [{ message: TOKEN.secret, extensions: { code } }] } });
    await fails(run(shopify, SHOP, TOKEN, err("ACCESS_DENIED")).data, "no_access", [TOKEN.secret]);
    await fails(run(shopify, SHOP, TOKEN, err("SOMETHING")).data, "changed", [TOKEN.secret]);
    await fails(run(shopify, SHOP, TOKEN, () => ({ body: { data: { orders: { nodes: "no" } } } })).data, "changed", [TOKEN.secret]);
    await fails(run(shopify, SHOP, TOKEN, () => ({ body: "<html>" })).data, "changed", [TOKEN.secret]);
  });
  it("says when lines, variants or orders were left out", async () => {
    const cut = await run(shopify, SHOP, TOKEN, (s) => {
      if (gql(s).query.includes("orders(")) {
        const o = order(1);
        return { body: { data: { orders: page([{ ...o, lineItems: { ...o.lineItems, pageInfo: { hasNextPage: true } } }]) } } };
      }
      const p = product("Many");
      return { body: { data: { shop: { currencyCode: "INR" }, products: page([{ ...p, variants: { ...p.variants, pageInfo: { hasNextPage: true } } }]) } } };
    }).data;
    expect(cut.complete).toBe(false);
    expect(cut.about.join(" ")).toContain("20 ");
    expect(cut.about.join(" ")).toContain("50 ");
    let n = 0;
    const many = run(shopify, SHOP, TOKEN, (s) => {
      if (!gql(s).query.includes("orders(")) return store(s);
      return { body: { data: { orders: page(Array.from({ length: gql(s).variables.first }, () => order(++n, { lineItems: { pageInfo: { hasNextPage: false }, nodes: [] } })), `after-${n}`) } } };
    });
    const d = await many.data;
    expect(lines(d, "Shopify orders.csv").length).toBe(20_001);
    expect(d.complete).toBe(false);
    expect(d.about.join(" ")).toContain("20,000");
  });
  it("talks only to the one shop", () => {
    expect(shopify.hosts(SHOP)).toEqual(["made-up.myshopify.com"]);
    expect(shopify.hosts({ shop: "evil.example.test" })).toEqual([]);
    expect(shopify.fields.find((f) => f.name === "shop")!.shape.test("My-Shop.myshopify.com")).toBe(false);
  });
});

// ---- Razorpay
const RZ = { key_id: "rzp_live_MadeUp00000001" };
const RZS = { key_secret: "madeupsecret000000" };
const at = Date.parse("2026-12-01T20:00:00Z") / 1000;
const payment = (i: number, more: Record<string, unknown> = {}) => ({
  id: `pay_${i}`, amount: 100005, currency: "INR", status: "captured", method: "upi", captured: true, refund_status: null, amount_refunded: 0, fee: 2361, tax: 360,
  created_at: at, order_id: "order_1", error_description: "Asha Private declined asha@upi", email: PERSON.email, contact: PERSON.phone, vpa: "asha@upi", card: { number: "4111-made-up" }, notes: { name: PERSON.name }, ...more,
});
const collection = (items: unknown[]) => ({ entity: "collection", count: items.length, items });
const bank = (total: number) => (s: Seen): Reply => {
  const skip = Number(s.url.searchParams.get("skip")), count = Number(s.url.searchParams.get("count"));
  if (s.url.pathname === "/v1/payments") return { body: collection(Array.from({ length: Math.max(0, Math.min(count, total - skip)) }, (_, i) => payment(skip + i))) };
  if (s.url.pathname === "/v1/refunds") return { body: collection([{ id: "rfnd_1", payment_id: "pay_0", amount: 5, currency: "INR", status: "processed", created_at: at, notes: PERSON }]) };
  return { body: collection([{ id: "setl_1", amount: 97644, status: "processed", fees: 0, tax: 0, utr: "UTR0001", created_at: at }]) };
};

describe("Razorpay", () => {
  it("writes the three files with exact money, over pages, without private data", async () => {
    const { seen, data } = run(razorpay, RZ, RZS, bank(150));
    const d = await data;
    const p = lines(d, "Razorpay payments.csv");
    expect(p[0]).toBe("Payment,Date,Status,Method,Amount,Currency,Captured,Refund,Refunded amount,Fee with tax,Tax in the fee,Order");
    expect(p[1]).toBe("pay_0,2026-12-02,captured,upi,1000.05,INR,yes,,0.00,23.61,3.60,order_1");
    expect(p.length).toBe(151);
    expect(lines(d, "Razorpay refunds.csv")).toEqual(["Refund,Payment,Date,Status,Amount,Currency", "rfnd_1,pay_0,2026-12-02,processed,0.05,INR"]);
    expect(lines(d, "Razorpay settlements.csv")).toEqual(["Settlement,Date,Status,Amount,Fees,Tax,Bank reference (UTR)", "setl_1,2026-12-02,processed,976.44,0.00,0.00,UTR0001"]);
    expect(d.complete).toBe(true);
    const about = d.about.join(" ");
    for (const w of ["captured", "failed", "bank", "currency"]) expect(about).toContain(w);
    expect(about).not.toContain("test key");
    noPrivate(d);
    const pays = seen.filter((s) => s.url.pathname === "/v1/payments");
    expect(pays.map((s) => s.url.searchParams.get("skip"))).toEqual(["0", "100"]);
    const to = NOW.getTime() / 1000;
    for (const s of seen) {
      expect(s.url.host).toBe("api.razorpay.com");
      expect(s.method).toBe("GET");
      expect(s.url.searchParams.get("to")).toBe(String(to));
      expect(s.url.searchParams.get("from")).toBe(String(to - 180 * 86400));
      expect(s.headers.authorization).toBe(`Basic ${Buffer.from(`${RZ.key_id}:${RZS.key_secret}`).toString("base64")}`);
    }
    expect(seen.some((s) => s.url.pathname === "/v1/settlements/")).toBe(true);
  });
  it("says from when it is whole after 20,000 payments", async () => {
    const d = await run(razorpay, RZ, RZS, bank(20_001)).data;
    expect(lines(d, "Razorpay payments.csv").length).toBe(20_001);
    expect(d.complete).toBe(false);
    expect(d.about.join(" ")).toContain("after 2026-12-02");
    expect((await run(razorpay, RZ, RZS, bank(20_000)).data).complete).toBe(true);
  }, 30_000); // it makes 20,001 payments, which takes a while on a busy machine

  it("marks a test key and warns about the key", async () => {
    expect((await run(razorpay, { key_id: "rzp_test_MadeUp00000001" }, RZS, bank(1)).data).about.join(" ")).toContain("test key");
    expect(razorpay.warn).toContain("only read");
  });
  it("refuses a wrong key and a strange answer without telling the key", async () => {
    await fails(run(razorpay, RZ, RZS, () => ({ status: 401, body: { error: RZS.key_secret } })).data, "refused", [RZS.key_secret]);
    await fails(run(razorpay, RZ, RZS, () => ({ body: collection([payment(1, { amount: "ten" })]) })).data, "changed", [RZS.key_secret]);
    await fails(run(razorpay, RZ, RZS, () => ({ body: { error: RZS.key_secret } })).data, "changed", [RZS.key_secret]);
    expect(razorpay.hosts(RZ)).toEqual(["api.razorpay.com"]);
  });
});

// ---- Keka
const KS = { company: "madeupco", client_id: "made-up-client-id" };
const KK = { client_secret: "madeup-client-secret", api_key: "madeup-api-key" };
const env = (data: unknown[], pageNumber = 1, totalPages = 1) => ({ succeeded: true, data, pageNumber, totalPages });
const staff = (n: string, firstName: string) => ({ employeeNumber: n, firstName, lastName: "Sample", joiningDate: "2025-04-01T00:00:00", employmentStatus: 0, exitDate: null, email: PERSON.email, mobilePhone: PERSON.phone, dateOfBirth: "1990-01-01", currentAddress: "12 Secret Street", salary: "SALARY-999999" });
const hr = (s: Seen): Reply => {
  if (s.url.hostname === "login.keka.com") return { body: { access_token: "madeup-token" } };
  const n = Number(s.url.searchParams.get("pageNumber"));
  if (s.url.pathname === "/api/v1/hris/employees") return { body: env([staff(`E${n}`, `Person${n}`)], n, 2) };
  if (s.url.pathname === "/api/v1/time/attendance") return { body: env([{ employeeNumber: "E1", attendanceDate: "2026-12-23T00:00:00", dayType: 0, totalGrossHours: 8.5, totalEffectiveHours: 8, firstInOfTheDay: { timestamp: "2026-12-23T03:30:00Z", address: "12 Secret Street" }, lastOutOfTheDay: "2026-12-23T18:00:00" }]) };
  return { body: env([{ employeeNumber: "E2", fromDate: "2026-12-10T00:00:00", toDate: "2026-12-11T00:00:00", status: 2, note: PERSON.name, selection: [{ leaveTypeName: "Sick leave", count: 1.5 }] }]) };
};

describe("Keka", () => {
  it("writes staff, attendance and leave without private data", async () => {
    const { seen, data } = run(keka, KS, KK, hr);
    const d = await data;
    expect(lines(d, "Keka staff.csv")).toEqual([
      "Employee number,Name,Joined on,Status in Keka,Left on",
      "E1,Person1 Sample,2025-04-01,0,",
      "E2,Person2 Sample,2025-04-01,0,",
    ]);
    expect(lines(d, "Keka attendance.csv")).toEqual(["Employee number,Name,Date,Day type in Keka,Gross hours,Effective hours,First in,Last out", "E1,Person1 Sample,2026-12-23,0,8.5,8,09:00,18:00"]);
    expect(lines(d, "Keka leave.csv")).toEqual(["Employee number,Name,From,To,Leave type,Count in Keka,Status number in Keka", "E2,Person2 Sample,2026-12-10,2026-12-11,Sick leave,1.5,2"]);
    expect(d.about.join(" ")).toContain("Status number in Keka");
    expect(d.complete).toBe(true);
    noPrivate(d);
    const [login, ...rest] = seen;
    expect(login!.url.href).toBe("https://login.keka.com/connect/token");
    expect(login!.headers["user-agent"]).toBe("Mozilla");
    expect(Object.fromEntries(new URLSearchParams(login!.body))).toEqual({ grant_type: "kekaapi", scope: "kekaapi", client_id: KS.client_id, ...KK });
    for (const s of rest) {
      expect(s.url.host).toBe("madeupco.keka.com");
      expect(s.method).toBe("GET");
      expect(s.headers.authorization).toBe("Bearer madeup-token");
      expect(s.url.searchParams.get("pageSize")).toBe("200");
      const from = s.url.searchParams.get("from");
      if (from) expect(Date.parse(s.url.searchParams.get("to")!) - Date.parse(from)).toBeLessThanOrEqual(90 * 86_400_000);
    }
  });
  it("waits and goes on when Keka says too many requests", async () => {
    let n = 0;
    const waits: number[] = [], tool = kekaTool({ wait: async (ms) => void waits.push(ms) });
    await run(tool, KS, KK, (s) => (s.url.hostname !== "login.keka.com" && ++n === 1 ? { status: 429, body: {} } : hr(s))).data;
    expect(waits.length).toBe(1);
    await fails(run(tool, KS, KK, (s) => (s.url.hostname === "login.keka.com" ? hr(s) : { status: 429, body: {} })).data, "unreachable", Object.values(KK));
  });
  it("refuses a wrong key and a strange answer without telling the keys", async () => {
    const keys = [...Object.values(KK), "madeup-token"];
    await fails(run(keka, KS, KK, () => ({ status: 400, body: { error: "invalid_client", d: KK.client_secret } })).data, "refused", keys);
    await fails(run(keka, KS, KK, (s) => (s.url.hostname === "login.keka.com" ? hr(s) : { status: 403, body: {} })).data, "no_access", keys);
    await fails(run(keka, KS, KK, (s) => (s.url.hostname === "login.keka.com" ? hr(s) : { body: { succeeded: false, data: null, errors: [KK.api_key] } })).data, "changed", keys);
  });
  it("talks only to the login host and the one company", () => {
    expect(keka.hosts(KS)).toEqual(["login.keka.com", "madeupco.keka.com"]);
    expect(keka.hosts({ company: "evil.example.test/x" })).toEqual(["login.keka.com"]);
  });
});

describe("all three", () => {
  it("have plain steps and hidden secrets", () => {
    for (const t of [shopify, razorpay, keka]) {
      expect(t.steps.length).toBeGreaterThanOrEqual(3);
      expect(t.steps.length).toBeLessThanOrEqual(6);
      expect(t.fields.some((f) => f.secret)).toBe(true);
    }
    expect([shopify.homes, razorpay.homes, keka.homes]).toEqual([["sales"], ["finance"], ["hr"]]);
    expect(shopify.fields.filter((f) => f.secret).map((f) => f.name)).toEqual(["secret"]);
    expect(razorpay.fields.filter((f) => f.secret).map((f) => f.name)).toEqual(["key_secret"]);
    expect(keka.fields.filter((f) => f.secret).map((f) => f.name)).toEqual(["client_secret", "api_key"]);
  });
});
