import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { fixtureSources, writeSynthesizedFixtures } from "../../src/fakes/fake-sources.ts";
import { BiHost } from "../../src/host.ts";
import { READ_TOOL_NAMES, readTools } from "../../src/tools/read.ts";
import { RANGE, registryOf, sessionFor, twoClients } from "../helpers.ts";

const ALL_READ_PERMS = ["shopify:read_orders", "shopify:read_products", "shopify:read_customers", "shopify:read_checkouts", "courier:read", "ads:read", "analytics:read", "payments:read"];
const inputFor = (name: string) => (name === "shopify_read_products_inventory" ? {} : RANGE);
const SOURCE_OF: Record<string, string> = {
  shopify_read_orders: "shopify", shopify_read_products_inventory: "shopify", shopify_read_customers: "shopify", shopify_read_abandoned_checkouts: "shopify",
  courier_read_shipments: "courier", meta_ads_read: "metaAds", google_ads_read: "googleAds", ga_read_traffic: "analytics", payments_read_settlements: "payments",
};

describe("read tools", () => {
  it("are registered with strict inputs, a permission each, no side effects and untrusted output", () => {
    const { host } = twoClients();
    const tools = readTools(host);
    expect(tools.map((t) => t.name)).toEqual([...READ_TOOL_NAMES]);
    for (const t of tools) {
      expect(t.sideEffects).toBe("none");
      expect(t.outputTrust).toBe("untrusted");
      expect(t.requiredPermissions.length).toBe(1);
      expect(t.timeoutMs).toBeGreaterThan(0);
    }
    expect(() => registryOf(tools)).not.toThrow(); // the registry rejects non-strict schemas
  });

  it.each(READ_TOOL_NAMES)("%s returns the client's records and taints the task", async (name) => {
    const { host } = twoClients();
    const s = sessionFor(registryOf(readTools(host)), "acme", [name], ALL_READ_PERMS);
    const out = await s.invoke(name, inputFor(name));
    expect(out).toMatchObject({ status: "ok", trust: "untrusted" });
    const data = (out as { data: { status: string; count: number; records: Array<Record<string, unknown>> } }).data;
    expect(data.status).toBe("ok");
    expect(data.count).toBeGreaterThan(0);
    expect(JSON.stringify(data.records)).not.toContain("beta");
    expect(s.tainted).toBe(true);
  });

  it.each(READ_TOOL_NAMES)("%s says data_unavailable when its source is down or not connected, never a guess", async (name) => {
    const { host, acme } = twoClients();
    acme.down.add(SOURCE_OF[name] as never);
    const s = sessionFor(registryOf(readTools(host)), "acme", [name], ALL_READ_PERMS);
    const out = (await s.invoke(name, inputFor(name))) as { data: Record<string, unknown> };
    expect(out.data).toMatchObject({ status: "data_unavailable" });
    expect(out.data).not.toHaveProperty("records");
    const bare = new BiHost().register("solo", {}); // nothing connected
    const s2 = sessionFor(registryOf(readTools(bare)), "solo", [name], ALL_READ_PERMS);
    expect(((await s2.invoke(name, inputFor(name))) as { data: Record<string, unknown> }).data).toMatchObject({ status: "data_unavailable", reason: expect.stringContaining("not connected") });
  });

  it("take no client id: a client field is rejected, and the client comes only from the task's identity", async () => {
    const { host } = twoClients();
    const reg = registryOf(readTools(host));
    const a = sessionFor(reg, "acme", ["shopify_read_orders"], ALL_READ_PERMS);
    expect(await a.invoke("shopify_read_orders", { ...RANGE, clientId: "beta" })).toMatchObject({ status: "refused", refusal: { code: "invalid_input" } });
    const b = sessionFor(reg, "beta", ["shopify_read_orders"], ALL_READ_PERMS);
    const ids = ((await b.invoke("shopify_read_orders", RANGE)) as { data: { records: Array<{ id: string }> } }).data.records.map((r) => r.id);
    expect(ids.every((id) => id.startsWith("ord_beta-"))).toBe(true);
    const nobody = sessionFor(reg, "gamma", ["shopify_read_orders"], ALL_READ_PERMS);
    expect(await nobody.invoke("shopify_read_orders", RANGE)).toMatchObject({ status: "error", message: expect.stringContaining('no client is registered for project "gamma"') });
  });

  it("limit ranges and need their permission", async () => {
    const { host } = twoClients();
    const reg = registryOf(readTools(host));
    const s = sessionFor(reg, "acme", ["shopify_read_orders"], ALL_READ_PERMS);
    expect(await s.invoke("shopify_read_orders", { from: "2026-01-01", to: "2026-12-31" })).toMatchObject({ status: "refused", refusal: { code: "invalid_input" } });
    expect(await s.invoke("shopify_read_orders", { from: "2026-11-30", to: "2026-11-01" })).toMatchObject({ status: "refused", refusal: { code: "invalid_input" } });
    const noPerm = sessionFor(reg, "acme", ["shopify_read_orders"], []);
    expect(await noPerm.invoke("shopify_read_orders", RANGE)).toMatchObject({ status: "refused" });
  });

  it("customers come as segments; contact details only with includeContact and customers:contact", async () => {
    const { host } = twoClients();
    const reg = registryOf(readTools(host));
    const s = sessionFor(reg, "acme", ["shopify_read_customers"], ["shopify:read_customers"]);
    const out = (await s.invoke("shopify_read_customers", RANGE)) as { data: { records: Array<Record<string, unknown>> } };
    const text = JSON.stringify(out.data.records);
    expect(text).not.toMatch(/@example\.invalid|\+9100000|Customer \d/);
    expect(out.data.records[0]).toEqual(expect.objectContaining({ customerId: expect.any(String), ordersInRange: expect.any(Number), spendInRange: expect.any(Number), optIn: expect.any(Object) }));
    expect(await s.invoke("shopify_read_customers", { ...RANGE, includeContact: true })).toMatchObject({ status: "refused", refusal: { code: "permission_denied" } });
    const withContact = sessionFor(reg, "acme", ["shopify_read_customers"], ["shopify:read_customers", "customers:contact"]);
    const out2 = (await withContact.invoke("shopify_read_customers", { ...RANGE, includeContact: true })) as { data: { records: Array<{ contact?: { email: string } }> } };
    expect(out2.data.records[0]!.contact?.email).toMatch(/@example\.invalid$/);
  });
});

describe("recorded-fixture mode", () => {
  it("serves the same answers from fixture files as the fake, labelled synthesized, validated against the model", async () => {
    const { acme } = twoClients();
    const dir = await mkdtemp(join(tmpdir(), "bi-fix-"));
    try {
      await writeSynthesizedFixtures(acme.data, dir);
      const fx = await fixtureSources(dir, "acme");
      expect([...fx.provenance]).toEqual(["synthesized"]);
      const fromFake = new BiHost().register("acme", acme.sources());
      const fromFix = new BiHost().register("acme", fx.sources);
      for (const name of READ_TOOL_NAMES) {
        const a = await sessionFor(registryOf(readTools(fromFake)), "acme", [name], ALL_READ_PERMS).invoke(name, inputFor(name));
        const b = await sessionFor(registryOf(readTools(fromFix)), "acme", [name], ALL_READ_PERMS).invoke(name, inputFor(name));
        expect(b).toEqual(a);
      }
      await expect(fixtureSources(dir, "beta")).rejects.toThrow(/is for client acme/);
      const f = join(dir, "shopify.orders.json");
      const bad = JSON.parse(await readFile(f, "utf8"));
      bad.data[0].total = "a lot";
      await writeFile(f, JSON.stringify(bad));
      await expect(fixtureSources(dir, "acme")).rejects.toThrow();
      await rm(join(dir, "courier.shipments.json"));
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("committed fixtures", () => {
  it("load for the demo client, are all labelled synthesized, and answer every read tool", async () => {
    const fx = await fixtureSources(join(import.meta.dirname, "../../fixtures/synthesized/demo"), "demo");
    expect([...fx.provenance]).toEqual(["synthesized"]);
    const host = new BiHost().register("demo", fx.sources);
    for (const name of READ_TOOL_NAMES) {
      const out = (await sessionFor(registryOf(readTools(host)), "demo", [name], ALL_READ_PERMS).invoke(name, name === "shopify_read_products_inventory" ? {} : { from: "2026-11-01", to: "2026-11-14" })) as { data: { status: string } };
      expect(out.data.status).toBe("ok");
    }
  });
});

describe("reading failures (batch 5.1)", () => {
  it("a source that fails to answer is reported as unreadable, never as nothing found; computations say unreadable too", async () => {
    const host = new BiHost();
    const boom = async () => { throw new Error("export file is corrupt at line 12"); };
    host.register("ux", { shopify: { orders: boom, products: boom, customers: boom, abandonedCheckouts: boom } });
    const s = sessionFor(registryOf(readTools(host)), "ux", ["shopify_read_orders"], ["shopify:read_orders"]);
    const out = (await s.invoke("shopify_read_orders", RANGE)) as { status: string; data: { status: string; reason: string; count?: number } };
    expect(out.status).toBe("ok");
    expect(out.data).toEqual({ status: "unreadable", source: "shopify.orders", reason: "could not read shopify.orders: export file is corrupt at line 12" });
    expect(out.data).not.toHaveProperty("count");
    const { runComputation } = await import("../../src/compute/registry.ts");
    const r = (await runComputation("compute_weekly_metrics", { weekStart: "2026-11-16" }, host.forIdentity({ projectId: "ux" }).sources)) as { unavailable?: string };
    expect(r.unavailable).toMatch(/^orders: unreadable: could not read shopify: export file is corrupt at line 12/);
  });
});
