import { z } from "zod";
import { csv, day, type Cell } from "./csv.ts";
import { ChangeError, ToolError, type Action, type Changing, type Http, type Reading, type Tool, type ToolData } from "./types.ts";

/** Reads a Shopify store's orders and products. Changes only a price, the stock or active/draft, each approved by a person (ADR-0070). */
const SHOP = /^[a-z0-9][a-z0-9-]{0,62}\.myshopify\.com$/;
const MAX = 20_000, PAGE = 50, SMALLEST = 5, RETRIES = 8;

const money = z.object({ shopMoney: z.object({ amount: z.string().regex(/^-?\d+(\.\d+)?$/), currencyCode: z.string() }) });
const more = z.object({ hasNextPage: z.boolean() });
const paged = <T extends z.ZodType>(node: T) => z.object({ pageInfo: z.object({ hasNextPage: z.boolean(), endCursor: z.string().nullable() }), nodes: z.array(node) });

// Only these fields are kept, so nothing about a customer can reach a file.
const Order = z.object({
  name: z.string(), createdAt: z.string(), cancelledAt: z.string().nullable(),
  displayFinancialStatus: z.string().nullable(), displayFulfillmentStatus: z.string().nullable(),
  totalPriceSet: money, subtotalPriceSet: money.nullable(), totalDiscountsSet: money.nullable(), totalRefundedSet: money, totalShippingPriceSet: money,
  lineItems: z.object({ pageInfo: more, nodes: z.array(z.object({ title: z.string(), variantTitle: z.string().nullable(), sku: z.string().nullable(), quantity: z.number().int(), currentQuantity: z.number().int(), discountedTotalSet: money })) }),
});
const Product = z.object({
  title: z.string(), status: z.string(),
  variants: z.object({ pageInfo: more, nodes: z.array(z.object({ title: z.string(), sku: z.string().nullable(), price: z.string(), inventoryQuantity: z.number().int().nullable(), inventoryItem: z.object({ unitCost: z.object({ amount: z.string() }).nullable() }) })) }),
});

const M = "{ shopMoney { amount currencyCode } }";
const ORDERS = `query($first: Int!, $after: String) { orders(first: $first, after: $after, sortKey: CREATED_AT, reverse: true) { pageInfo { hasNextPage endCursor } nodes { name createdAt cancelledAt displayFinancialStatus displayFulfillmentStatus totalPriceSet ${M} subtotalPriceSet ${M} totalDiscountsSet ${M} totalRefundedSet ${M} totalShippingPriceSet ${M} lineItems(first: 20) { pageInfo { hasNextPage } nodes { title variantTitle sku quantity currentQuantity discountedTotalSet ${M} } } } } }`;
// A variant's price comes without a currency, so the shop's own is asked for.
const PRODUCTS = `query($first: Int!, $after: String) { shop { currencyCode } products(first: $first, after: $after) { pageInfo { hasNextPage endCursor } nodes { title status variants(first: 50) { pageInfo { hasNextPage } nodes { title sku price inventoryQuantity inventoryItem { unitCost { amount currencyCode } } } } } } }`;

// What can be changed. The shapes say the same as wf._tc_ok.
const COLUMNS = [{ name: "product", column: "Product" }, { name: "variant", column: "Variant" }, { name: "sku", column: "SKU" }];
const FILE = "Shopify products.csv";
const ACTIONS: readonly Action[] = [
  { id: "set_price", does: "Change a product's price", file: FILE, target: COLUMNS, value: "Price", shape: /^(?!0+(\.0+)?$)\d{1,7}(\.\d{1,2})?$/, as: "an amount above zero such as 1299 or 1299.50" },
  { id: "set_stock", does: "Change how many of a product are in stock", file: FILE, target: COLUMNS, value: "In stock", shape: /^\d{1,6}$/, as: "a whole number such as 0 or 25" },
  { id: "set_status", does: "Show a product in the shop (active) or hide it (draft), with all its variants", file: FILE, target: COLUMNS.slice(0, 1), value: "Status", shape: /^(active|draft)$/, as: "active or draft" },
];

// A title is looked for first, its variants after: all at once would cost more than Shopify allows for one query.
const FIND = `query($q: String!) { products(first: 20, query: $q) { pageInfo { hasNextPage } nodes { id title status } } }`;
const VARIANTS = `query($id: ID!) { product(id: $id) { variants(first: 100) { pageInfo { hasNextPage } nodes { id title sku price } } } }`;
const STOCK = `query($id: ID!) { productVariant(id: $id) { inventoryItem { id tracked inventoryLevels(first: 3) { nodes { location { id } quantities(names: ["available"]) { name quantity } } } } } }`;
const SET_PRICE = `mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $productId, variants: $variants) { productVariants { id price } userErrors { field message code } } }`;
const SET_STATUS = `mutation($product: ProductUpdateInput!) { productUpdate(product: $product) { product { id status } userErrors { field message } } }`;
const SET_STOCK = `mutation($input: InventorySetQuantitiesInput!, $key: String!) { inventorySetQuantities(input: $input) @idempotent(key: $key) { inventoryAdjustmentGroup { reason } userErrors { field message code } } }`;

const Found = z.object({ products: z.object({ pageInfo: more, nodes: z.array(z.object({ id: z.string(), title: z.string(), status: z.string() })) }) });
const Variants = z.object({ product: z.object({ variants: z.object({ pageInfo: more, nodes: z.array(z.object({ id: z.string(), title: z.string(), sku: z.string().nullable(), price: z.string() })) }) }).nullable() });
const Stock = z.object({ productVariant: z.object({ inventoryItem: z.object({ id: z.string(), tracked: z.boolean(), inventoryLevels: z.object({ nodes: z.array(z.object({ location: z.object({ id: z.string() }), quantities: z.array(z.object({ name: z.string(), quantity: z.number().int() })) })) }) }) }).nullable() });
// Of a refusal only the code is kept: its words come from outside.
const refusals = z.array(z.object({ code: z.string().nullish() }));

/** A name as csv.ts writes it: one that starts like a formula has a quote in front. */
const written = (s: string) => (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s) ? `'${s}` : s);
/** One spelling for each decimal number, in text: "01499.00" and "1499" are the same. */
const exact = (s: string) => (/^-?\d+(\.\d+)?$/.test(s) ? s.replace(/^(-?)0+(?=\d)/, "$1").replace(/(\.\d*?)0+$/, "$1").replace(/\.$/, "") : s);
const variantName = (s: string) => (s === "Default Title" ? "" : s);

/** True: there is something to change. False: it is already so. Neither the old nor the new value: moved. */
function due(now: string, from: string, to: string): boolean {
  if (exact(now) === exact(to)) return false;
  if (exact(now) !== exact(from)) throw new ChangeError("moved");
  return true;
}

function refused(errors: z.infer<typeof refusals>): void {
  if (!errors.length) return;
  throw new ChangeError(errors.some((e) => e.code === "CHANGE_FROM_QUANTITY_STALE") ? "moved" : "rejected");
}

const Answer = z.object({ data: z.unknown().optional(), errors: z.array(z.object({ extensions: z.object({ code: z.string().optional() }).optional() })).optional() });

function fit<T>(shape: z.ZodType<T>, value: unknown): T {
  const r = shape.safeParse(value);
  if (!r.success) throw new ToolError("changed");
  return r.data;
}

async function token(shop: string, clientId: string | undefined, secret: string, http: Http): Promise<string> {
  if (!clientId) return secret;
  const a = await http(`https://${shop}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: clientId, client_secret: secret }).toString(),
    see: [400],
  });
  // Shopify says a wrong key with 400, which would otherwise look like a changed answer.
  if (a.status === 400) throw new ToolError(a.bytes.includes("shop_not_permitted") ? "no_access" : "refused");
  return fit(z.object({ access_token: z.string().min(1) }), a.json()).access_token;
}

export function shopifyTool(o: { wait?: (ms: number) => Promise<void> } = {}): Tool {
  const wait = o.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));

  /** Signs in, for reading and for changing, and gives back the way to ask the shop. */
  async function signIn(settings: Reading["settings"], secret: Reading["secret"], http: Http) {
    const shop = settings.shop ?? "", key = secret.secret ?? "";
    if (!SHOP.test(shop) || !key) throw new ToolError("settings");
    const access = await token(shop, settings.client_id, key, http);

    /** `smaller` makes the next try cheaper, or throws. */
    return async function ask(query: string, variables: () => object, smaller: () => void = () => { throw new ToolError("too_big"); }): Promise<unknown> {
      for (let throttled = 0; ; ) {
        const a = fit(Answer, (await http(`https://${shop}/admin/api/2026-10/graphql.json`, {
          method: "POST",
          headers: { "content-type": "application/json", "X-Shopify-Access-Token": access },
          body: JSON.stringify({ query, variables: variables() }),
        })).json());
        if (!a.errors?.length) return a.data;
        const codes = a.errors.map((e) => e.extensions?.code);
        if (codes.includes("THROTTLED")) {
          if (++throttled > RETRIES) throw new ToolError("unreachable");
          await wait(1000 * throttled);
        } else if (codes.includes("MAX_COST_EXCEEDED")) smaller();
        else throw new ToolError(codes.includes("ACCESS_DENIED") ? "no_access" : "changed");
      }
    };
  }

  async function read({ settings, secret, http }: Reading): Promise<ToolData> {
    const ask = await signIn(settings, secret, http);
    let first = PAGE;
    const page = (query: string, after: string | null) => ask(query, () => ({ first, after }), () => {
      if (first <= SMALLEST) throw new ToolError("too_big");
      first = Math.max(SMALLEST, Math.floor(first / 2));
    });

    /** Page after page until the end or the most we take. */
    async function all<T>(one: (after: string | null) => Promise<{ pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: T[] }>): Promise<{ rows: T[]; cut: boolean }> {
      const rows: T[] = [];
      for (let after: string | null = null; ; ) {
        const p = await one(after);
        rows.push(...p.nodes);
        const next = p.pageInfo.hasNextPage;
        if (rows.length >= MAX) return { rows: rows.slice(0, MAX), cut: next || rows.length > MAX };
        if (!next) return { rows, cut: false };
        // Without a new place to go on from we would ask for ever.
        if (!p.pageInfo.endCursor || p.pageInfo.endCursor === after || !p.nodes.length) throw new ToolError("changed");
        after = p.pageInfo.endCursor;
      }
    }

    const orders = await all(async (after) => fit(z.object({ orders: paged(Order) }), await page(ORDERS, after)).orders);
    let currency = "";
    first = PAGE;
    const products = await all(async (after) => {
      const d = fit(z.object({ shop: z.object({ currencyCode: z.string() }), products: paged(Product) }), await page(PRODUCTS, after));
      currency = d.shop.currencyCode;
      return d.products;
    });

    const amount = (m: z.infer<typeof money> | null) => m?.shopMoney.amount;
    const words = (s: string | null) => s?.toLowerCase().replaceAll("_", " ");
    const variant = (s: string | null) => (s === "Default Title" ? "" : s);
    const orderRows: Cell[][] = [], lineRows: Cell[][] = [], productRows: Cell[][] = [];
    for (const r of orders.rows) {
      orderRows.push([r.name, day(r.createdAt), words(r.displayFinancialStatus), words(r.displayFulfillmentStatus), day(r.cancelledAt), amount(r.totalPriceSet),
        amount(r.subtotalPriceSet), amount(r.totalDiscountsSet), amount(r.totalRefundedSet), amount(r.totalShippingPriceSet), r.totalPriceSet.shopMoney.currencyCode]);
      for (const l of r.lineItems.nodes) lineRows.push([r.name, day(r.createdAt), l.title, variant(l.variantTitle), l.sku, l.quantity, l.currentQuantity, l.discountedTotalSet.shopMoney.amount, l.discountedTotalSet.shopMoney.currencyCode]);
    }
    for (const p of products.rows) for (const v of p.variants.nodes) productRows.push([p.title, variant(v.title), v.sku, v.price, v.inventoryItem.unitCost?.amount, v.inventoryQuantity, words(p.status), currency]);

    const longOrders = orders.rows.filter((r) => r.lineItems.pageInfo.hasNextPage).length;
    const wideProducts = products.rows.filter((p) => p.variants.pageInfo.hasNextPage).length;
    const newest = orders.rows[0], oldest = orders.rows.at(-1);
    const about = [
      newest && oldest ? `Orders from ${day(oldest.createdAt)} to ${day(newest.createdAt)}, and the products as they are now.` : "No orders were found. The products are as they are now.",
      "Shopify gives only the last 60 days of orders, unless the app was allowed to see older ones.",
      "Cancelled orders are in the list too: see the column Cancelled on.",
      "Shopify orders.csv has one row for each order. Shopify order lines.csv has one row for each product in an order, so do not add order totals from the lines.",
      "A line total is for the quantity first ordered. A discount on the whole order may not be taken off it.",
      ...(orders.cut ? [`There were more than 20,000 orders. Only the newest 20,000 are here.`] : []),
      ...(longOrders ? [`${longOrders} order(s) have more than 20 lines. Only the first 20 lines of each are here.`] : []),
      ...(wideProducts ? [`${wideProducts} product(s) have more than 50 variants. Only the first 50 of each are here.`] : []),
      ...(products.cut ? ["There were more than 20,000 products. Only the first 20,000 are here."] : []),
    ];
    return {
      files: [
        { name: "Shopify orders.csv", data: csv(["Order", "Date", "Payment", "Delivery", "Cancelled on", "Order total", "Before shipping", "Discount", "Refunded", "Shipping", "Currency"], orderRows) },
        { name: "Shopify order lines.csv", data: csv(["Order", "Date", "Product", "Variant", "SKU", "Quantity", "Quantity after returns", "Line total", "Currency"], lineRows) },
        { name: "Shopify products.csv", data: csv(["Product", "Variant", "SKU", "Price", "Cost", "In stock", "Status", "Currency"], productRows) },
      ],
      about,
      complete: !orders.cut && !products.cut && !longOrders && !wideProducts,
    };
  }

  async function change({ settings, secret, http, change: { action, target, from, to }, key }: Changing): Promise<void> {
    if (!ACTIONS.find((a) => a.id === action)?.shape.test(to)) throw new ToolError("settings");
    const ask = await signIn(settings, secret, http);
    const query = <T>(shape: z.ZodType<T>, q: string, variables: object) => ask(q, () => variables).then((d) => fit(shape, d));

    // The title is text from outside: quoted for the search, and sent only as a variable. The search is loose, so the exact one is picked here.
    const title = target.product ?? "";
    const words = written(title.slice(1)) === title ? title.slice(1) : title;
    const found = (await query(Found, FIND, { q: `title:"${words.replace(/[\\"]/g, "\\$&")}"` })).products;
    const [product, second] = found.nodes.filter((p) => written(p.title) === title);
    if (!product || second || found.pageInfo.hasNextPage) throw new ChangeError("not_one");

    if (action === "set_status") {
      if (!due(product.status.toLowerCase(), from, to)) return;
      const status = to.toUpperCase();
      const r = (await query(z.object({ productUpdate: z.object({ product: z.object({ status: z.string() }).nullable(), userErrors: refusals }) }), SET_STATUS, { product: { id: product.id, status } })).productUpdate;
      refused(r.userErrors);
      if (r.product?.status !== status) throw new ToolError("changed");
      return;
    }

    const variants = (await query(Variants, VARIANTS, { id: product.id })).product?.variants;
    const [variant, other] = variants?.nodes.filter((v) => written(variantName(v.title)) === (target.variant ?? "") && (target.sku === undefined || written(v.sku ?? "") === target.sku)) ?? [];
    if (!variant || other || variants?.pageInfo.hasNextPage) throw new ChangeError("not_one");

    if (action === "set_price") {
      if (!due(variant.price, from, to)) return;
      const r = (await query(z.object({ productVariantsBulkUpdate: z.object({ productVariants: z.array(z.object({ id: z.string(), price: z.string() })).nullable(), userErrors: refusals }) }),
        SET_PRICE, { productId: product.id, variants: [{ id: variant.id, price: to }] })).productVariantsBulkUpdate;
      refused(r.userErrors);
      if (!r.productVariants?.some((v) => v.id === variant.id && exact(v.price) === exact(to))) throw new ToolError("changed");
      return;
    }

    const item = (await query(Stock, STOCK, { id: variant.id })).productVariant?.inventoryItem;
    if (!item) throw new ChangeError("not_one");
    // Stock that Shopify does not count cannot be set.
    if (!item.tracked) throw new ChangeError("rejected");
    const [level, another] = item.inventoryLevels.nodes;
    if (!level || another) throw new ChangeError("many_places");
    const now = level.quantities.find((q) => q.name === "available")?.quantity;
    if (now === undefined) throw new ToolError("changed");
    if (!due(String(now), from, to)) return;
    const r = (await query(z.object({ inventorySetQuantities: z.object({ inventoryAdjustmentGroup: z.object({}).nullable(), userErrors: refusals }) }), SET_STOCK, {
      input: { name: "available", reason: "correction", quantities: [{ inventoryItemId: item.id, locationId: level.location.id, quantity: Number(to), changeFromQuantity: now }] },
      key,
    })).inventorySetQuantities;
    refused(r.userErrors);
    // This answer does not say the new number; that Shopify recorded an adjustment is what it gives.
    if (!r.inventoryAdjustmentGroup) throw new ToolError("changed");
  }

  return {
    id: "shopify",
    name: "Shopify",
    homes: ["sales"],
    gives: "Your orders, what was sold in them, and your products with price, cost and stock.",
    steps: [
      "Sign in to your Shopify store as the owner. Note the shop address that ends in .myshopify.com.",
      "Make an app of your own for this store, in the part of Shopify where apps are developed. Use the same Shopify organization as the store.",
      "Let the app read: orders (read_orders), products (read_products) and stock (read_inventory). That is enough, unless you want to allow changes.",
      "Install the app on your store.",
      "Copy the app's client ID and client secret here. If you have an older app with an Admin API access token, leave the client ID empty and paste the token as the secret.",
    ],
    fields: [
      { name: "shop", label: "Shop address", secret: false, shape: SHOP, help: "Like my-shop.myshopify.com, in small letters." },
      { name: "client_id", label: "Client ID", secret: false, optional: true, shape: /^[A-Za-z0-9_-]{8,128}$/, help: "Leave empty if you have an Admin API access token." },
      { name: "secret", label: "Client secret or access token", secret: true, shape: /^[A-Za-z0-9_-]{10,200}$/ },
    ],
    hosts: (s) => (s.shop && SHOP.test(s.shop) ? [s.shop] : []),
    read,
    actions: ACTIONS,
    changeNote: "To allow changes, the app also needs write_products (to change prices and to show or hide products) and write_inventory (to change stock). A person says yes to each change before it is made.",
    change,
  };
}

export const shopify: Tool = shopifyTool();
