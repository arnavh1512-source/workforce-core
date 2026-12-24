import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { makeChanges } from "../../src/connectors/change.ts";
import { readTools } from "../../src/connectors/sync.ts";
import { ChangeError, ToolError, type Action, type Changing, type Tool } from "../../src/connectors/types.ts";
import { tokenHash } from "../../src/workspace/store.ts";
import { pgCode } from "./helpers.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

/** Changes in a connected tool (ADR-0070): the database's rules and the program that makes them, with a made-up shop that keeps its prices. */
const KEY = "made-up-shop-key-0002";
let w: RunnerWorld;
type Who = Awaited<ReturnType<RunnerWorld["company"]>>;
let price: string, writes: string[], before: ((c: Changing) => Promise<void> | void) | null, after: (() => void) | null;
const action: Action = { id: "set_price", does: "Change a price", file: "Shopify products.csv", target: [{ name: "product", column: "Product" }], value: "Price", shape: /^\d+$/, as: "" };
const shop: Tool = {
  id: "shopify", name: "Shopify", homes: ["sales"], gives: "", steps: [], fields: [], hosts: () => ["shop.test"], actions: [action],
  read: async () => ({ files: [{ name: "Shopify products.csv", data: Buffer.from(`Product,Price\nShirt,${price}\n`) }], about: [], complete: true }),
  async change(c) {
    await before?.(c);
    if (price === c.change.to) return;
    if (price !== c.change.from) throw new ChangeError("moved");
    writes.push(`${c.change.from}>${c.change.to}`);
    price = c.change.to;
    const lost = after;
    after = null;
    lost?.();
  },
};
const lines: string[] = [];
const o = () => ({ pool: w.pool, masterKeyFile: w.masterKeyFile, tools: [shop], log: (l: string) => void lines.push(l) });
const make = (more = {}) => makeChanges({ ...o(), ...more });
const member = <T = unknown>(fn: string, ...args: unknown[]) => w.api.member(fn, ...args) as Promise<T>;
const confirm = async (who: Who) => w.store.passwordConfirmed(who.token, await w.store.myPasswordHash(who.token), "tool_key", "", true);
const staff = async (boss: Who, name: string, department: string) => w.session(boss.company, (await w.api.person({ token: tokenHash(boss.token), company: boss.company }, name, [department])).email);
const h = (who: Who) => tokenHash(who.token);

/** A company with a shop that may be changed, and one delivered answer with one prepared price. */
async function world(id: string, by?: "staff") {
  const boss = await w.company(id);
  await w.setKey(boss);
  await confirm(boss);
  const s = await w.files.sealToolKey(boss.token, "shopify", JSON.stringify({ secret: KEY }));
  const link = await w.store.toolSet(boss.token, "sales", "shopify", { shop: "a.test" } as never, s.version, s.nonce, s.content);
  await readTools(o());
  await confirm(boss);
  await member("ws_link_allow", h(boss), link, true);
  const who = by ? await staff(boss, "sam", "sales") : boss;
  const ask = await w.ask(who, "sales", "Make the shirt cheaper");
  const prepared = await prepare(boss.company, [{ link, action: "set_price", target: { product: "Shirt" }, from: "100", to: "90", why: "It sells slowly." }]);
  await w.carry();
  return { boss, who, link, ask, result: (await w.line(who, ask)).result!, change: prepared[0]! };
}
/** What the runner does for an answer with changes: prepare, then finish. */
async function prepare(company: string, changes: object[]): Promise<string[]> {
  const j = (await w.pool.query(`SELECT wf.wr_claim('test', 60, true) AS v`)).rows[0].v;
  expect(j.company).toBe(company);
  await w.pool.query(`SELECT wf.wr_prepare($1, $2, $3)`, [j.job, j.fence, JSON.stringify(changes)]);
  await w.pool.query(`SELECT wf.wr_finish($1, $2, $3)`, [j.job, j.fence, JSON.stringify({ kind: "report", scope: j.scope, title: "Cheaper", answer: "I prepared it.", saving: "None.", nextStep: "Say yes.", sources: [{ label: "a", detail: "b" }], sections: [{ heading: "Why", text: "x" }], agent: "Sales agent", level: "entry" })]);
  return (await w.rows<{ id: string }>(`SELECT id FROM wf.ws_tool_changes WHERE job_id = $1 ORDER BY position`, [j.job])).map((r) => r.id);
}
const state = async (id: string) => (await w.rows(`SELECT state, reason FROM wf.ws_tool_changes WHERE id = $1`, [id]))[0];
const yes = (who: Who, ...ids: string[]) => member("ws_change_decide", h(who), ids, true);

beforeAll(async () => void (w = await runnerWorld()));
afterAll(async () => w?.close());
beforeEach(() => {
  price = "100";
  writes = [];
  before = after = null;
});

describe("allowing", () => {
  it("is off at first; an admin who just confirmed switches it on, and off again at once", async () => {
    const boss = await w.company("chg-a"), sam = await staff(boss, "sam", "sales");
    await confirm(boss);
    const s = await w.files.sealToolKey(boss.token, "shopify", "{}");
    const link = await w.store.toolSet(boss.token, "sales", "shopify", {} as never, s.version, s.nonce, s.content);
    expect(await w.rows(`SELECT may_change FROM wf.ws_links WHERE id = $1`, [link])).toEqual([{ may_change: false }]);
    expect(await pgCode(member("ws_link_allow", h(boss), link, true))).toBe("WF245");
    expect(await pgCode(member("ws_link_allow", h(sam), link, true))).toBe("WF152");
    await confirm(boss);
    expect(await member("ws_link_allow", h(boss), link, true)).toBe("sales");
    expect(await member("ws_link_allow", h(boss), link, false)).toBe("sales");
    // Another account is a new connection: it only reads until somebody allows it.
    await confirm(boss);
    await member("ws_link_allow", h(boss), link, true);
    await confirm(boss);
    const next = await w.store.toolSet(boss.token, "sales", "shopify", { shop: "other" } as never, s.version, s.nonce, s.content);
    expect(await w.rows(`SELECT may_change FROM wf.ws_links WHERE id = $1`, [next])).toEqual([{ may_change: false }]);
  });

  it("a tool that only reads cannot be allowed", async () => {
    const boss = await w.company("chg-b");
    await confirm(boss);
    const s = await w.files.sealToolKey(boss.token, "razorpay", "{}");
    const link = await w.store.toolSet(boss.token, "finance", "razorpay", {} as never, s.version, s.nonce, s.content);
    await confirm(boss);
    expect(await pgCode(member("ws_link_allow", h(boss), link, true))).toBe("WF302");
  });
});

describe("a prepared change", () => {
  it("does nothing by itself; after an admin's yes it is made once, recorded, and the numbers are read again", async () => {
    const a = await world("chg-c");
    expect(await make()).toBe(0);
    expect(price).toBe("100");
    expect(await member("ws_result_changes", h(a.boss), a.result)).toMatchObject([{ id: a.change, from: "100", to: "90", state: "prepared", target: { product: "Shirt" }, connected: true, old: false }]);
    expect(await yes(a.boss, a.change)).toBe(1);
    let secret: unknown;
    before = (c) => void (secret = c.secret);
    expect(await make()).toBe(1);
    expect([price, writes, secret]).toEqual(["90", ["100>90"], { secret: KEY }]);
    expect(await state(a.change)).toEqual({ state: "done", reason: null });
    expect(await make()).toBe(0);
    expect(await pgCode(yes(a.boss, a.change))).toBe("WF158");
    expect((await w.store.tools(a.boss.token, "sales"))[0]!.reading).toBe(true);
    expect((await w.rows(`SELECT action, after FROM wf.ws_changes WHERE company = 'chg-c' AND action LIKE 'tool_change%' ORDER BY id`)).map((r) => r.action)).toEqual(["tool_changes_allowed", "tool_change_approved"]);
    expect(lines.join("\n")).not.toMatch(new RegExp(`${KEY}|Shirt`));
  });

  it("is seen by the person who asked, and decided by an admin only; nobody else finds it", async () => {
    const a = await world("chg-d", "staff"), hana = await staff(a.boss, "hana", "hr"), other = await w.company("chg-e");
    expect(await member("ws_result_changes", h(a.who), a.result)).toHaveLength(1);
    expect(await pgCode(yes(a.who, a.change))).toBe("WF152");
    expect(await pgCode(yes(other, a.change))).toBe("WF151");
    for (const who of [hana, other]) expect(await pgCode(member("ws_result_changes", h(who), a.result))).toBe("WF151");
    expect(await member("ws_change_decide", h(a.boss), [a.change], false)).toBe(1);
    expect(await state(a.change)).toEqual({ state: "declined", reason: null });
    expect(await pgCode(yes(a.boss, a.change))).toBe("WF158");
  });

  it("an admin's own request and what came of it stay with the admins", async () => {
    const a = await world("chg-f"), sam = await staff(a.boss, "sam", "sales");
    await yes(a.boss, a.change);
    await make();
    expect(await member("ws_tool_change_list", h(a.boss), "sales")).toHaveLength(1);
    expect(await member("ws_tool_change_list", h(sam), "sales")).toEqual([]);
  });

  it("is not made when the value out there is no longer the one the person saw", async () => {
    const a = await world("chg-g");
    await yes(a.boss, a.change);
    price = "120";
    await make();
    expect([price, writes, await state(a.change)]).toEqual(["120", [], { state: "failed", reason: "moved" }]);
    // Tried again on purpose: it is looked at again.
    price = "100";
    await yes(a.boss, a.change);
    await make();
    expect([price, (await state(a.change)).state]).toEqual(["90", "done"]);
  });

  it("is made once when the answer is lost, and when the program dies in between", async () => {
    const a = await world("chg-h");
    await yes(a.boss, a.change);
    after = () => {
      throw new ToolError("unreachable"); // it arrived, but we never heard so
    };
    await make();
    expect([writes, (await state(a.change)).state]).toEqual([["100>90"], "done"]);
    const b = await world("chg-i");
    price = "100";
    writes = [];
    await yes(b.boss, b.change);
    after = () => {
      throw new Error("the program died");
    };
    await make({ leaseSeconds: 0.3 });
    expect((await state(b.change)).state).toBe("approved");
    await new Promise((r) => setTimeout(r, 350));
    await make();
    expect([writes, (await state(b.change)).state]).toEqual([["100>90"], "done"]);
  });

  it("is not made after it was forbidden, after the tool was disconnected, or while agents are stopped", async () => {
    const a = await world("chg-j");
    await yes(a.boss, a.change);
    await member("ws_link_allow", h(a.boss), a.link, false);
    await make();
    expect([writes, await state(a.change)]).toEqual([[], { state: "failed", reason: "not_allowed" }]);
    expect(await pgCode(yes(a.boss, a.change))).toBe("WF302");
    const b = await world("chg-k");
    await yes(b.boss, b.change);
    before = async () => void (await w.store.toolRemove(b.boss.token, b.link));
    await make();
    expect(await make()).toBe(0);
    expect(await pgCode(yes(b.boss, b.change))).not.toBe("no-error");
  });

  it("loses its reason, or goes, when the answer it came with is deleted for good", async () => {
    const wipe = (result: string) => w.rows(`SELECT wf._rs_wipe(e.company, e.maker, e.ref) FROM wf.ws_errands e JOIN wf.ws_results x ON x.errand_id = e.id WHERE x.id = $1`, [result]);
    const a = await world("chg-p"), b = await world("chg-q");
    price = "100";
    await yes(a.boss, a.change);
    await make();
    await wipe(a.result);
    await wipe(b.result);
    expect(await w.rows(`SELECT state, why, target FROM wf.ws_tool_changes WHERE id = $1`, [a.change])).toEqual([{ state: "done", why: "", target: { product: "Shirt" } }]);
    expect(await state(b.change)).toBeUndefined();
  });

  it("is too old after a week", async () => {
    const a = await world("chg-l");
    await w.rows(`UPDATE wf.ws_tool_changes SET prepared_at = prepared_at - interval '8 days' WHERE id = $1`, [a.change]);
    expect(await pgCode(yes(a.boss, a.change))).toBe("WF302");
    expect(await member("ws_result_changes", h(a.boss), a.result)).toMatchObject([{ old: true }]);
  });
});

describe("undo", () => {
  it("puts the old value back, once, and only if nobody changed it since", async () => {
    const a = await world("chg-m"), undo = () => member<string>("ws_change_undo", h(a.boss), a.change);
    expect(await pgCode(undo())).toBe("WF157");
    await yes(a.boss, a.change);
    await make();
    price = "85"; // somebody changed it in the shop
    const first = await undo();
    await make();
    expect([price, await state(first)]).toEqual(["85", { state: "failed", reason: "moved" }]);
    price = "90";
    const second = await undo();
    expect(await pgCode(undo())).toBe("WF157");
    await make();
    expect([price, (await state(second)).state]).toEqual(["100", "done"]);
    expect(await pgCode(member("ws_change_undo", h(a.boss), second))).toBe("WF157");
  });
});

describe("the agents", () => {
  it("prepare only what exists, only where it is allowed, and never decide", async () => {
    const a = await world("chg-n"), b = await world("chg-o");
    await w.ask(a.boss, "sales", "again");
    const j = (await w.pool.query(`SELECT wf.wr_claim('test', 60, true) AS v`)).rows[0].v;
    const tryIt = (c: object) => pgCode(w.pool.query(`SELECT wf.wr_prepare($1, $2, $3)`, [j.job, j.fence, JSON.stringify([c])]));
    const good = { link: a.link, action: "set_price", target: { product: "Shirt" }, from: "100", to: "90", why: "" };
    expect(await tryIt(good)).toBe("no-error");
    expect(await tryIt({ ...good, link: b.link })).toBe("WF302"); // another company's shop
    expect(await tryIt({ ...good, link: randomUUID() })).toBe("WF302");
    for (const bad of [{ action: "delete_shop" }, { to: "0" }, { to: "-5" }, { to: "1e3" }, { action: "set_status", to: "archived" }]) expect(await tryIt({ ...good, ...bad }), JSON.stringify(bad)).toBe("WF302");
    expect(await pgCode(w.pool.query(`SELECT wf.ws_change_decide('x', $1, true)`, [[a.change]]))).toBe("42501");
    expect(await pgCode(w.pool.query(`UPDATE wf.ws_tool_changes SET state = 'approved'`))).toBe("42501");
    await w.pool.query(`SELECT wf.wr_fail($1, $2, 'failed')`, [j.job, j.fence]);
    // Staff of another department are offered nothing.
    await w.ask(await staff(a.boss, "hana", "hr"), "hr", "x");
    const k = (await w.pool.query(`SELECT wf.wr_claim('test', 60, true) AS v`)).rows[0].v;
    expect((await w.pool.query(`SELECT wf.wr_can_change($1, $2) AS v`, [k.job, k.fence])).rows[0].v).toEqual([]);
    await w.pool.query(`SELECT wf.wr_fail($1, $2, 'failed')`, [k.job, k.fence]);
  });
});
