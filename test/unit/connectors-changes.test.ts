import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { toolHttp, type Fetch } from "../../src/connectors/http.ts";
import { metaAds } from "../../src/connectors/meta-ads.ts";
import { shopify, shopifyTool } from "../../src/connectors/shopify.ts";
import { ChangeError, ToolError, type ActionId, type Changing, type Tool } from "../../src/connectors/types.ts";

/** Made-up shops and ad accounts that keep their state. No network: a fake fetch answers, through the real guarded way out. */
type Seen = { url: URL; method: string; headers: Record<string, string>; body: string };
type Gql = { query: string; variables: Record<string, any> };

async function call(tool: Tool, settings: Record<string, string>, secret: Record<string, string>, fetch: Fetch, action: ActionId, target: Record<string, string>, from: string, to: string) {
  // One try for each request, as change.ts does it.
  const http = toolHttp({ hosts: tool.hosts(settings), fetch, tries: 1, wait: async () => {} });
  const change: Changing["change"] = { action, target, from, to };
  await tool.change!({ settings, secret, http, change, key: "change-0001" });
}
async function fails(p: Promise<unknown>, kind: typeof ToolError | typeof ChangeError, reason: string, hidden: string[] = []) {
  const e = await p.then(() => null, (x: unknown) => x);
  expect(e).toBeInstanceOf(kind);
  expect((e as ToolError).reason).toBe(reason);
  for (const k of hidden) expect(`${(e as Error).message} ${(e as Error).stack} ${JSON.stringify(e)}`).not.toContain(k);
}

// ---- Shopify
const SHOP = { shop: "made-up.myshopify.com" };
const TOKEN = { secret: "shpat_madeuptoken123" };
type Level = { location: string; available: number };
type Variant = { id: string; title: string; sku: string | null; price: string; tracked: boolean; levels: Level[] };
type Product = { id: string; title: string; status: string; variants: Variant[]; moreVariants?: boolean };
const variant = (n: number, more: Partial<Variant> = {}): Variant => ({ id: `gid://shopify/ProductVariant/${n}`, title: "Default Title", sku: null, price: "1499.0", tracked: true, levels: [{ location: "gid://shopify/Location/1", available: 7 }], ...more });
const product = (n: number, title: string, variants = [variant(n)], status = "ACTIVE"): Product => ({ id: `gid://shopify/Product/${n}`, title, status, variants });

function shop(products: Product[], o: { userErrors?: unknown[]; lose?: boolean; moreProducts?: boolean; errors?: string; status?: number; staleAt?: number; wrong?: boolean } = {}) {
  const seen: Seen[] = [], mutations: Gql[] = [];
  let lose = o.lose ?? false, throttle = 0;
  const inventory = (v: Variant) => `gid://shopify/InventoryItem/${v.id.split("/").pop()}`;
  const answer = (q: Gql): unknown => {
    const mutation = /^\s*mutation/.test(q.query);
    if (mutation) mutations.push(q);
    const userErrors = o.userErrors ?? [];
    if (q.query.includes("productVariantsBulkUpdate(")) {
      const p = products.find((x) => x.id === q.variables.productId)!;
      const done = (q.variables.variants as { id: string; price: string }[]).map((w) => {
        const v = p.variants.find((x) => x.id === w.id)!;
        if (!userErrors.length && !o.wrong) v.price = w.price;
        return { id: v.id, price: v.price };
      });
      return { productVariantsBulkUpdate: { productVariants: userErrors.length ? null : done, userErrors } };
    }
    if (q.query.includes("productUpdate(")) {
      const p = products.find((x) => x.id === q.variables.product.id)!;
      if (!userErrors.length && !o.wrong) p.status = q.variables.product.status;
      return { productUpdate: { product: userErrors.length ? null : { id: p.id, status: p.status }, userErrors } };
    }
    if (q.query.includes("inventorySetQuantities(")) {
      const w = q.variables.input.quantities[0];
      const level = products.flatMap((p) => p.variants).find((v) => inventory(v) === w.inventoryItemId)!.levels.find((l) => l.location === w.locationId)!;
      if (o.staleAt !== undefined) level.available = o.staleAt;
      if (level.available !== w.changeFromQuantity) return { inventorySetQuantities: { inventoryAdjustmentGroup: null, userErrors: [{ field: null, message: "stale", code: "CHANGE_FROM_QUANTITY_STALE" }] } };
      if (!userErrors.length) level.available = w.quantity;
      return { inventorySetQuantities: { inventoryAdjustmentGroup: userErrors.length || o.wrong ? null : { reason: "correction" }, userErrors } };
    }
    if (q.query.includes("productVariant(")) {
      const v = products.flatMap((p) => p.variants).find((x) => x.id === q.variables.id)!;
      return { productVariant: { inventoryItem: { id: inventory(v), tracked: v.tracked, inventoryLevels: { nodes: v.levels.slice(0, 3).map((l) => ({ location: { id: l.location }, quantities: [{ name: "available", quantity: l.available }] })) } } } };
    }
    if (q.query.includes("product(id:")) {
      const p = products.find((x) => x.id === q.variables.id)!;
      return { product: { variants: { pageInfo: { hasNextPage: p.moreVariants ?? false }, nodes: p.variants.map(({ id, title, sku, price }) => ({ id, title, sku, price })) } } };
    }
    // The search is loose, like the real one: it gives back everything, and the code must pick.
    return { products: { pageInfo: { hasNextPage: o.moreProducts ?? false }, nodes: products.map(({ id, title, status }) => ({ id, title, status })) } };
  };
  const fetch: Fetch = async (input, init) => {
    const s: Seen = { url: new URL(String(input)), method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string>, body: String(init?.body ?? "") };
    seen.push(s);
    if (o.status) return new Response(TOKEN.secret, { status: o.status });
    if (s.url.pathname.endsWith("access_token")) return Response.json({ access_token: "shpat_fresh" });
    if (o.errors === "THROTTLED" && throttle++ === 0) return Response.json({ errors: [{ extensions: { code: "THROTTLED" } }] });
    if (o.errors && o.errors !== "THROTTLED") return Response.json({ errors: [{ message: TOKEN.secret, extensions: { code: o.errors } }] });
    const q = JSON.parse(s.body) as Gql;
    const data = answer(q);
    if (lose && /^\s*mutation/.test(q.query)) {
      lose = false;
      throw new TypeError("connection reset");
    }
    return Response.json({ data });
  };
  const run = (action: ActionId, target: Record<string, string>, from: string, to: string, tool: Tool = shopify, settings: Record<string, string> = SHOP) => call(tool, settings, TOKEN, fetch, action, target, from, to);
  return { products, seen, mutations, run };
}
const MUG = { product: "Blue mug", variant: "", sku: "" };
const mugs = () => [product(1, "Blue mug"), product(2, "Blue mug large")];

describe("Shopify changes", () => {
  it("says what can be changed, and that more rights are needed", () => {
    const columns = [{ name: "product", column: "Product" }, { name: "variant", column: "Variant" }, { name: "sku", column: "SKU" }];
    expect(shopify.actions!.map((a) => [a.id, a.file, a.value, a.target])).toEqual([
      ["set_price", "Shopify products.csv", "Price", columns],
      ["set_stock", "Shopify products.csv", "In stock", columns],
      ["set_status", "Shopify products.csv", "Status", columns.slice(0, 1)],
    ]);
    for (const w of ["write_products", "write_inventory", "yes"]) expect(shopify.changeNote).toContain(w);
  });

  it("sets a price with exactly this request, and only once when asked twice", async () => {
    const s = shop(mugs());
    await s.run("set_price", MUG, "1499.00", "1299.50");
    await s.run("set_price", MUG, "1499.00", "1299.50");
    expect(s.mutations).toHaveLength(1);
    expect(s.mutations[0]).toEqual({
      query: "mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $productId, variants: $variants) { productVariants { id price } userErrors { field message code } } }",
      variables: { productId: "gid://shopify/Product/1", variants: [{ id: "gid://shopify/ProductVariant/1", price: "1299.50" }] },
    });
    expect(s.products.map((p) => p.variants[0]!.price)).toEqual(["1299.50", "1499.0"]);
    for (const r of s.seen) expect([r.url.href, r.method, r.headers["X-Shopify-Access-Token"]]).toEqual(["https://made-up.myshopify.com/admin/api/2026-10/graphql.json", "POST", TOKEN.secret]);
  });

  it("hides or shows a product with exactly this request, once", async () => {
    const s = shop(mugs());
    await s.run("set_status", { product: "Blue mug" }, "active", "draft");
    await s.run("set_status", { product: "Blue mug" }, "active", "draft");
    expect(s.mutations).toEqual([{
      query: "mutation($product: ProductUpdateInput!) { productUpdate(product: $product) { product { id status } userErrors { field message } } }",
      variables: { product: { id: "gid://shopify/Product/1", status: "DRAFT" } },
    }]);
    expect(s.products.map((p) => p.status)).toEqual(["DRAFT", "ACTIVE"]);
  });

  it("sets stock with exactly this request, once", async () => {
    const s = shop(mugs());
    await s.run("set_stock", MUG, "7", "12");
    await s.run("set_stock", MUG, "7", "12");
    expect(s.mutations).toEqual([{
      query: "mutation($input: InventorySetQuantitiesInput!, $key: String!) { inventorySetQuantities(input: $input) @idempotent(key: $key) { inventoryAdjustmentGroup { reason } userErrors { field message code } } }",
      variables: {
        input: { name: "available", reason: "correction", quantities: [{ inventoryItemId: "gid://shopify/InventoryItem/1", locationId: "gid://shopify/Location/1", quantity: 12, changeFromQuantity: 7 }] },
        key: "change-0001",
      },
    }]);
    expect(s.products[0]!.variants[0]!.levels[0]!.available).toBe(12);
  });

  it("does not change again when the answer was lost after the change arrived", async () => {
    for (const [action, target, from, to] of [["set_price", MUG, "1499.0", "10"], ["set_stock", MUG, "7", "0"], ["set_status", { product: "Blue mug" }, "active", "draft"]] as const) {
      const s = shop(mugs(), { lose: true });
      await fails(s.run(action, target, from, to), ToolError, "unreachable");
      await s.run(action, target, from, to);
      expect(s.mutations).toHaveLength(1);
    }
  });

  it("changes nothing when the value is no longer what the person saw", async () => {
    const s = shop(mugs());
    await fails(s.run("set_price", MUG, "1499.01", "10"), ChangeError, "moved");
    await fails(s.run("set_stock", MUG, "8", "10"), ChangeError, "moved");
    await fails(s.run("set_status", { product: "Blue mug" }, "archived", "draft"), ChangeError, "moved");
    expect(s.mutations).toEqual([]);
  });

  it("compares prices as exact decimals", async () => {
    const s = shop([product(1, "Blue mug", [variant(1, { price: "1234567.10" })])]);
    await fails(s.run("set_price", MUG, "1234567.11", "5"), ChangeError, "moved");
    await s.run("set_price", MUG, "1234567.1", "0005.50");
    await s.run("set_price", MUG, "1234567.1", "5.5");
    expect(s.mutations).toHaveLength(1);
  });

  it("finds one row by exact title, variant and SKU, or changes nothing", async () => {
    const sizes = () => [product(1, "Shirt", [variant(11, { title: "Small", sku: "S-1" }), variant(12, { title: "Big", sku: "B-1" })])];
    const s = shop(sizes());
    await s.run("set_price", { product: "Shirt", variant: "Big", sku: "B-1" }, "1499", "2");
    expect(s.products[0]!.variants.map((v) => v.price)).toEqual(["1499.0", "2"]);
    // The code was hidden from the agent (a long barcode): product and variant are enough, if they fit one alone.
    const hidden = shop(sizes());
    await hidden.run("set_price", { product: "Shirt", variant: "Big" }, "1499", "2");
    await expect(shop([product(1, "Shirt", [variant(11, { title: "Big", sku: "1" }), variant(12, { title: "Big", sku: "2" })])]).run("set_price", { product: "Shirt", variant: "Big" }, "1499", "2")).rejects.toMatchObject({ reason: "not_one" });
    for (const target of [{ product: "shirt", variant: "Big", sku: "B-1" }, { product: "Shirt", variant: "big", sku: "B-1" }, { product: "Shirt", variant: "Big", sku: "" }, { product: "Shirt", variant: "", sku: "" }]) {
      await fails(s.run("set_price", target, "1499", "3"), ChangeError, "not_one");
    }
    const same = shop([product(1, "Blue mug"), product(2, "Blue mug")]);
    await fails(same.run("set_price", MUG, "1499", "3"), ChangeError, "not_one");
    await fails(same.run("set_status", { product: "Blue mug" }, "active", "draft"), ChangeError, "not_one");
    const twins = shop([product(1, "Blue mug", [variant(1), variant(2)])]);
    await fails(twins.run("set_price", MUG, "1499", "3"), ChangeError, "not_one");
    const unread = shop(mugs(), { moreProducts: true });
    await fails(unread.run("set_price", MUG, "1499", "3"), ChangeError, "not_one");
    const wide = shop([{ ...product(1, "Blue mug"), moreVariants: true }]);
    await fails(wide.run("set_price", MUG, "1499", "3"), ChangeError, "not_one");
    for (const x of [s, same, twins, unread, wide]) expect(x.mutations.length).toBe(x === s ? 1 : 0);
  });

  it("finds a name that the file writes with a quote in front", async () => {
    const s = shop([product(1, "=Tea", [variant(1, { title: "-Small", sku: "@t" })])]);
    await s.run("set_price", { product: "'=Tea", variant: "'-Small", sku: "'@t" }, "1499", "2");
    expect(s.mutations).toHaveLength(1);
    expect(JSON.parse(s.seen[0]!.body).variables.q).toBe('title:"=Tea"');
  });

  it("puts a hostile title only into a variable, quoted", async () => {
    const title = 'Mug" OR status:active \\" ) title:*';
    const s = shop([product(1, "Other"), product(2, title)]);
    await s.run("set_price", { product: title, variant: "", sku: "" }, "1499", "2");
    const search = JSON.parse(s.seen[0]!.body) as Gql;
    expect(search.variables).toEqual({ q: 'title:"Mug\\" OR status:active \\\\\\" ) title:*"' });
    expect(search.query).toContain("products(first: 20, query: $q)");
    for (const r of s.seen) expect((JSON.parse(r.body) as Gql).query).not.toContain("Mug");
    expect(s.mutations[0]!.variables.productId).toBe("gid://shopify/Product/2");
  });

  it("sets stock only where it lies in one place", async () => {
    for (const levels of [[], [{ location: "a", available: 7 }, { location: "b", available: 0 }]]) {
      const s = shop([product(1, "Blue mug", [variant(1, { levels })])]);
      await fails(s.run("set_stock", MUG, "7", "9"), ChangeError, "many_places");
      expect(s.mutations).toEqual([]);
    }
    const untracked = shop([product(1, "Blue mug", [variant(1, { tracked: false })])]);
    await fails(untracked.run("set_stock", MUG, "7", "9"), ChangeError, "rejected");
    expect(untracked.mutations).toEqual([]);
  });

  it("says moved when the stock changed between looking and setting", async () => {
    const s = shop(mugs(), { staleAt: 6 });
    await fails(s.run("set_stock", MUG, "7", "9"), ChangeError, "moved");
    expect(s.products[0]!.variants[0]!.levels[0]!.available).toBe(6);
  });

  it("says rejected for other refusals and keeps their words to itself", async () => {
    for (const [action, target, from, to] of [["set_price", MUG, "1499", "10"], ["set_stock", MUG, "7", "0"], ["set_status", { product: "Blue mug" }, "active", "draft"]] as const) {
      const s = shop(mugs(), { userErrors: [{ field: ["x"], message: `no ${TOKEN.secret}`, code: "INVALID" }] });
      await fails(s.run(action, target, from, to), ChangeError, "rejected", [TOKEN.secret]);
      const odd = shop(mugs(), { wrong: true });
      await fails(odd.run(action, target, from, to), ToolError, "changed");
    }
  });

  it("names a wrong key, a missing right and busy answers", async () => {
    await fails(shop(mugs(), { status: 401 }).run("set_price", MUG, "1499", "1"), ToolError, "refused", [TOKEN.secret]);
    await fails(shop(mugs(), { errors: "ACCESS_DENIED" }).run("set_price", MUG, "1499", "1"), ToolError, "no_access", [TOKEN.secret]);
    await fails(shop(mugs(), { errors: "MAX_COST_EXCEEDED" }).run("set_price", MUG, "1499", "1"), ToolError, "too_big", [TOKEN.secret]);
    const busy = shop(mugs(), { errors: "THROTTLED" });
    await busy.run("set_price", MUG, "1499", "1", shopifyTool({ wait: async () => {} }));
    expect(busy.mutations).toHaveLength(1);
  });

  it("signs in with client id and secret first", async () => {
    const s = shop(mugs());
    await s.run("set_price", MUG, "1499", "1", shopify, { ...SHOP, client_id: "madeupclient0001" });
    expect(s.seen[0]!.url.pathname).toBe("/admin/oauth/access_token");
    expect(s.seen[1]!.headers["X-Shopify-Access-Token"]).toBe("shpat_fresh");
  });

  it("refuses what it does not know, before asking anything", async () => {
    const s = shop(mugs());
    await fails(s.run("set_campaign", MUG, "a", "active"), ToolError, "settings");
    await fails(s.run("set_price", MUG, "1499", "0"), ToolError, "settings");
    await fails(s.run("set_price", MUG, "1499", "1", shopify, { shop: "evil.example.test" }), ToolError, "settings");
    expect(s.seen).toEqual([]);
  });
});

// ---- Meta Ads
const TOKENM = "made-up-meta-token-0000000000";
type Campaign = { id: string; name: string; status: string };
function ads(campaigns: Campaign[], o: { lose?: boolean; answer?: unknown; status?: number; endless?: boolean } = {}) {
  const posts: Seen[] = [], seen: Seen[] = [];
  let lose = o.lose ?? false;
  const fetch: Fetch = async (input, init) => {
    const s: Seen = { url: new URL(String(input)), method: init?.method ?? "GET", headers: (init?.headers ?? {}) as Record<string, string>, body: String(init?.body ?? "") };
    seen.push(s);
    if (s.method === "GET") {
      const paging = o.endless ? { paging: { cursors: { after: "a" }, next: "x" } } : {};
      return Response.json({ data: s.url.pathname.endsWith("/campaigns") ? campaigns.map((c) => ({ ...c, effective_status: c.status })) : [], ...paging });
    }
    posts.push(s);
    if (o.status) return Response.json({ error: { code: o.status, message: `no ${TOKENM}` } }, { status: 400 });
    if (o.answer !== undefined) return Response.json(o.answer);
    campaigns.find((c) => s.url.pathname === `/v27.0/${c.id}`)!.status = new URLSearchParams(s.body).get("status")!;
    if (lose) {
      lose = false;
      throw new TypeError("connection reset");
    }
    return Response.json({ success: true });
  };
  const run = (from: string, to: string, campaign = "Diwali", action: ActionId = "set_campaign", account = "act_1234567890") =>
    call(metaAds, { account }, { token: TOKENM }, fetch, action, { campaign }, from, to);
  return { campaigns, posts, seen, run, fetch };
}
const two = () => [{ id: "111", name: "Diwali", status: "ACTIVE" }, { id: "222", name: "Diwali 2", status: "PAUSED" }];

describe("Meta Ads changes", () => {
  it("says what can be changed, and that more rights are needed", () => {
    expect(metaAds.actions!.map((a) => [a.id, a.file, a.value, a.target])).toEqual([["set_campaign", "Meta Ads campaigns.csv", "Status", [{ name: "campaign", column: "Campaign" }]]]);
    for (const w of ["ads_management", "ads_read", "spends money", "yes"]) expect(metaAds.changeNote).toContain(w);
    expect(metaAds.warn).toContain("ads_read");
  });

  it("writes the status in the file so that it can be compared", async () => {
    const a = ads(two());
    const d = await metaAds.read({ settings: { account: "1234567890" }, secret: { token: TOKENM }, http: toolHttp({ hosts: metaAds.hosts({}), fetch: a.fetch }), now: new Date("2026-12-24T06:00:00Z") });
    expect(d.files[1]!.data.toString()).toContain("\nDiwali,active,ACTIVE,,\nDiwali 2,paused,PAUSED,,\n");
  });

  it("pauses with exactly this request, once", async () => {
    const a = ads(two());
    await a.run("active", "paused");
    await a.run("active", "paused");
    expect(a.posts).toHaveLength(1);
    const p = a.posts[0]!;
    expect([p.url.href, p.method, p.headers["content-type"]]).toEqual(["https://graph.facebook.com/v27.0/111", "POST", "application/x-www-form-urlencoded"]);
    expect([...new URLSearchParams(p.body)]).toEqual([["access_token", TOKENM], ["status", "PAUSED"]]);
    expect(a.campaigns.map((c) => c.status)).toEqual(["PAUSED", "PAUSED"]);
  });

  it("switches on once, even when the answer was lost", async () => {
    const a = ads(two(), { lose: true });
    await fails(a.run("paused", "active", "Diwali 2"), ToolError, "unreachable", [TOKENM]);
    await a.run("paused", "active", "Diwali 2");
    expect(a.posts).toHaveLength(1);
    expect(a.campaigns[1]!.status).toBe("ACTIVE");
  });

  it("changes nothing when moved or not exactly one campaign fits", async () => {
    const a = ads(two());
    await fails(a.run("archived", "paused"), ChangeError, "moved");
    await fails(a.run("active", "paused", "diwali"), ChangeError, "not_one");
    const same = ads([...two(), { id: "333", name: "Diwali", status: "ACTIVE" }]);
    await fails(same.run("active", "paused"), ChangeError, "not_one");
    const endless = ads(two(), { endless: true });
    await fails(endless.run("active", "paused"), ChangeError, "not_one");
    expect([a.posts, same.posts, endless.posts]).toEqual([[], [], []]);
  });

  it("says why Meta did not do it, without its words", async () => {
    for (const [code, reason] of [[190, "refused"], [200, "no_access"], [17, "unreachable"]] as const) {
      await fails(ads(two(), { status: code }).run("active", "paused"), ToolError, reason, [TOKENM]);
    }
    await fails(ads(two(), { status: 100 }).run("active", "paused"), ChangeError, "rejected", [TOKENM]);
    for (const answer of [{ success: false }, {}, { id: TOKENM }]) await fails(ads(two(), { answer }).run("active", "paused"), ToolError, "changed", [TOKENM]);
    await fails(ads([{ id: "../me", name: "Diwali", status: "ACTIVE" }]).run("active", "paused"), ToolError, "changed");
  });

  it("refuses what it does not know, before asking anything", async () => {
    const a = ads(two());
    await fails(a.run("active", "paused", "Diwali", "set_price"), ToolError, "settings");
    await fails(a.run("active", "deleted"), ToolError, "settings");
    await fails(a.run("active", "paused", "Diwali", "set_campaign", "me/../x"), ToolError, "settings");
    expect(a.seen).toEqual([]);
  });
});

// ---- the database says the same
it("the shapes of new values agree with wf._tc_ok", () => {
  const sql = readFileSync(resolve(import.meta.dirname, "../../migrations/0057_tool_changes.up.sql"), "utf8");
  for (const line of [
    String.raw`WHEN 'shopify.set_price' THEN p_to ~ '^\d{1,7}(\.\d{1,2})?$' AND p_to !~ '^0+(\.0+)?$'`,
    String.raw`WHEN 'shopify.set_stock' THEN p_to ~ '^\d{1,6}$'`,
    "WHEN 'shopify.set_status' THEN p_to IN ('active', 'draft')",
    "WHEN 'meta_ads.set_campaign' THEN p_to IN ('active', 'paused') END",
  ]) expect(sql).toContain(line);
  const database: Record<string, (v: string) => boolean> = {
    "shopify.set_price": (v) => /^\d{1,7}(\.\d{1,2})?$/.test(v) && !/^0+(\.0+)?$/.test(v),
    "shopify.set_stock": (v) => /^\d{1,6}$/.test(v),
    "shopify.set_status": (v) => ["active", "draft"].includes(v),
    "meta_ads.set_campaign": (v) => ["active", "paused"].includes(v),
  };
  const samples = ["", "0", "00", "0.0", "0.00", "000.00", "0.01", "1", "01", "12.5", "12.50", "12.505", "12.", ".5", "-1", "+1", "1,000", "1e3", " 1", "1 ", "1\n", "999999", "1000000", "9999999", "10000000",
    "active", "draft", "paused", "archived", "ACTIVE", "Draft", "active ", "activedraft"];
  const declared = [shopify, metaAds].flatMap((t) => t.actions!.map((a) => [`${t.id}.${a.id}`, a.shape] as const));
  expect(declared.map(([k]) => k).sort()).toEqual(Object.keys(database).sort());
  for (const [k, shape] of declared) for (const v of samples) expect(shape.test(v), `${k} ${JSON.stringify(v)}`).toBe(database[k]!(v));
});
