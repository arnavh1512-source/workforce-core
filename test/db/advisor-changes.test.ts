import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { ModelProvider } from "../../src/providers/types.ts";
import { FakeAgentProvider, type FakeBehavior } from "../../src/testing/fake-agents.ts";
import { tokenHash } from "../../src/workspace/store.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

/** A department's agent prepares a change in a connected tool; it waits for a company admin (ADR-0070). */
let w: RunnerWorld;
beforeAll(async () => { w = await runnerWorld(); await w.rows(`SELECT wf.set_gate_mode('spend_caps', 'enforce', 'test')`); });
afterAll(async () => w?.close());

type Who = Awaited<ReturnType<RunnerWorld["company"]>>;
const PRODUCTS = "Product,Variant,SKU,Price,Cost,In stock,Status,Currency\nKurta,S,K-S,1499.00,600,4,active,INR\nKurta,M,K-M,1499.00,600,2,active,INR\n";
const staff = async (boss: Who, name: string, department: string) => w.session(boss.company, (await w.api.person({ token: tokenHash(boss.token), company: boss.company }, name, [department])).email);

/** A company with a shop in Sales that may be changed, and the file the shop gave. */
async function shop(id: string, fromTool = true) {
  const boss = await w.company(id);
  await w.setKey(boss);
  await w.files.add(boss.token, "sales", "Shopify products.csv", Buffer.from(PRODUCTS));
  await w.files.add(boss.token, "hr", "leave.txt", Buffer.from("Nobody is on leave."));
  await w.store.passwordConfirmed(boss.token, await w.store.myPasswordHash(boss.token), "tool_key", "", true);
  const key = await w.files.sealToolKey(boss.token, "shopify", JSON.stringify({ secret: "made-up-shop-key-0003" }));
  const link = await w.store.toolSet(boss.token, "sales", "shopify", { shop: "a.test" } as never, key.version, key.nonce, key.content);
  await w.rows(`UPDATE wf.ws_links SET may_change = true, status = 'working' WHERE id = $1`, [link]);
  // The file is the one the shop's tool gave: a name alone does not make it so.
  if (fromTool) await w.rows(`INSERT INTO wf.ws_link_files (link_id, company, name, file_id, mac) SELECT $1, f.company, f.name, f.id, repeat('0', 64) FROM wf.ws_files f WHERE f.company = $2 AND f.name = 'Shopify products.csv'`, [link, boss.company]);
  return { boss, link };
}

/** Asks, and marks the shop as read: a new request has the tool read first, which another program does. */
async function ask(who: Who, department: string) {
  const id = await w.ask(who, department, "Make the small kurta 1299.");
  await w.rows(`UPDATE wf.ws_links SET wanted_at = NULL WHERE company = $1`, [who.company]);
  return id;
}

/** A scripted model that prepares one price wherever it is given the tool. */
function agent(offered: string[][], beforeAnswer: () => Promise<unknown> = async () => {}): () => ModelProvider {
  const act: FakeBehavior = (t) => {
    if ("files" in t.input) return { submit: { size: "normal", why: "made up" } };
    if (!("request" in t.input)) return { submit: { rules: [], alerts: [], cash: [] } };
    if ("answer" in t.input) return { submit: { mistakes: [] } };
    const has = offered.at(-1)!.includes("prepare_change");
    if (t.turn === 0 && has) return { call: [{ name: "prepare_change", input: { tool: "shopify", action: "set_price", target: [{ name: "product", value: "Kurta" }, { name: "variant", value: "S" }], to: "1299", because: "It sells slowly." } }] };
    return { submit: { kind: "delivered", title: "The kurta", short: { answer: { text: has ? "A lower price is prepared; a company admin must say yes. Nothing has been changed." : "I cannot change that from here.", cites: [], suggestion: false }, actions: [] }, sections: [], question: null, missing: [] } };
  };
  return () => ({
    id: "scripted", live: false,
    generate: async (r, o) => {
      const names = (r.tools ?? []).map((x) => x.name);
      if (names.includes("list_files") && names.includes("know_how")) {
        offered.push(names);
        if (r.messages.length > 1 || !names.includes("prepare_change")) await beforeAnswer();
      }
      return new FakeAgentProvider(act).generate(r, o);
    },
  });
}
const changes = (company: string) => w.rows(`SELECT department, tool, action, target, from_value, to_value, why, state FROM wf.ws_tool_changes WHERE company = $1`, [company]);

describe("an agent prepares, and only prepares", () => {
  it("the price it names waits for a company admin, with the value now read from the file", async () => {
    const { boss } = await shop("adv-a"), offered: string[][] = [];
    const sent = await ask(boss, "sales");
    await w.runner({ realAi: true, providerWithKey: agent(offered) }).runOnce();
    await w.carry();
    expect(offered[0]).toContain("prepare_change");
    expect(await w.line(boss, sent)).toMatchObject({ state: "arrived" });
    expect(await changes("adv-a")).toEqual([{ department: "sales", tool: "shopify", action: "set_price", target: { product: "Kurta", variant: "S", sku: "K-S" }, from_value: "1499.00", to_value: "1299", why: "It sells slowly.", state: "prepared" }]);
  });

  it("someone whose job does not reach that department is offered nothing", async () => {
    const { boss } = await shop("adv-b"), offered: string[][] = [];
    const hana = await staff(boss, "hana", "hr");
    const sent = await ask(hana, "hr");
    await w.runner({ realAi: true, providerWithKey: agent(offered) }).runOnce();
    await w.carry();
    expect(offered.flat()).toContain("list_files");
    expect(offered.flat()).not.toContain("prepare_change");
    expect(await w.line(hana, sent)).toMatchObject({ state: "arrived" });
    expect(await changes("adv-b")).toEqual([]);
  });

  it("without real AI nothing is prepared", async () => {
    const { boss } = await shop("adv-c");
    const sent = await ask(boss, "sales");
    await w.runner().runOnce();
    await w.carry();
    expect(await w.line(boss, sent)).toMatchObject({ state: "arrived" });
    expect(await changes("adv-c")).toEqual([]);
  });

  it("a file somebody uploaded under the tool's name prepares nothing", async () => {
    const { boss } = await shop("adv-e", false), offered: string[][] = [];
    const sent = await ask(boss, "sales");
    await w.runner({ realAi: true, providerWithKey: agent(offered) }).runOnce();
    await w.carry();
    expect(offered[0]).toContain("prepare_change");
    expect(await w.line(boss, sent)).toMatchObject({ state: "arrived" });
    expect(await changes("adv-e")).toEqual([]);
  });

  it("forbidden while the job ran: the answer arrives, without the change", async () => {
    const { boss, link } = await shop("adv-d"), offered: string[][] = [];
    const sent = await ask(boss, "sales");
    await w.runner({ realAi: true, providerWithKey: agent(offered, () => w.rows(`UPDATE wf.ws_links SET may_change = false WHERE id = $1`, [link])) }).runOnce();
    await w.carry();
    expect(offered[0]).toContain("prepare_change");
    expect(await w.line(boss, sent)).toMatchObject({ state: "arrived" });
    expect(await changes("adv-d")).toEqual([]);
    expect(w.lines.join()).toContain("changes are no longer allowed");
  });
});
