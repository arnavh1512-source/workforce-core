import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { ToolError, type Reading, type Tool, type ToolData } from "../../src/connectors/types.ts";
import { readTools } from "../../src/connectors/sync.ts";
import { tokenHash } from "../../src/workspace/store.ts";
import { pgCode } from "./helpers.ts";
import { runnerWorld, type RunnerWorld } from "./runner-helpers.ts";

/** Connected tools (ADR-0069): the database's rules and the program that reads, with a made-up shop. */
const KEY = "made-up-shop-key-0001";
let w: RunnerWorld;
type Who = Awaited<ReturnType<RunnerWorld["company"]>>;
let give: (r: Reading) => Promise<ToolData>;
const shop: Tool = { id: "shopify", name: "Shopify", homes: ["sales"], gives: "", steps: [], fields: [], hosts: () => ["shop.test"], read: (r) => give(r) };
const drive: Tool = { ...shop, id: "google_drive", name: "Google Drive folder", homes: "any" };
const file = (name: string, text: string) => ({ name, data: Buffer.from(text) });
const data = (...files: Array<{ name: string; data: Buffer }>): ToolData => ({ files, about: ["Made up."], complete: true });
const lines: string[] = [];
const read = (o: Partial<Parameters<typeof readTools>[0]> = {}) => readTools({ pool: w.pool, masterKeyFile: w.masterKeyFile, tools: [shop, drive], log: (l) => lines.push(l), ...o });
const confirm = async (who: Who) => w.store.passwordConfirmed(who.token, await w.store.myPasswordHash(who.token), "tool_key", "", true);
async function connect(who: Who, department = "sales", tool = "shopify", settings: object = { shop: "a.test" }) {
  await confirm(who);
  const s = await w.files.sealToolKey(who.token, tool, JSON.stringify({ secret: KEY }));
  return w.store.toolSet(who.token, department, tool, settings as never, s.version, s.nonce, s.content);
}
const staff = async (boss: Who, name: string, department: string) => w.session(boss.company, (await w.api.person({ token: tokenHash(boss.token), company: boss.company }, name, [department])).email);
const names = async (who: Who, department = "sales") => (await w.files.list(who.token, department)).files.map((f) => f.name).sort();
const text = async (who: Who, name: string, department = "sales") => (await w.files.open(who.token, (await w.files.list(who.token, department)).files.find((f) => f.name === name)!.id)).data.toString();
const ABOUT = "Shopify - about this data.txt";

beforeAll(async () => void (w = await runnerWorld()));
afterAll(async () => w?.close());

describe("connecting", () => {
  it("is an admin's, freshly confirmed, and each tool only in its own department", async () => {
    const boss = await w.company("tool-a"), sam = await staff(boss, "sam", "sales");
    await w.files.add(boss.token, "sales", "a.txt", Buffer.from("a"));
    const s = await w.files.sealToolKey(boss.token, "shopify", "{}");
    const set = (who: Who, department: string, tool = "shopify") => pgCode(w.store.toolSet(who.token, department, tool, {}, s.version, s.nonce, s.content));
    expect(await set(boss, "sales")).toBe("WF245");
    await confirm(boss);
    expect(await set(sam, "sales")).toBe("WF152");
    expect(await set(boss, "hr")).toBe("WF300");
    expect(await set(boss, "outcome", "google_drive")).toBe("WF300");
    expect(await set(boss, "sales", "unknown")).toBe("WF300");
    expect(await set(boss, "sales")).toBe("no-error");
  });

  it("the key is stored sealed, opened only for a held reading, and gone when the tool is disconnected", async () => {
    const boss = await w.company("tool-b"), id = await connect(boss);
    expect(JSON.stringify(await w.rows(`SELECT encode(sealed, 'escape') AS s, settings FROM wf.ws_links WHERE id = $1`, [id]))).not.toContain(KEY);
    expect(JSON.stringify(await w.store.tools(boss.token, "sales"))).not.toMatch(/sealed|nonce/);
    expect(await pgCode(w.pool.query(`SELECT * FROM wf.wr_link_key($1, 1)`, [id]))).toBe("WF301");
    expect(await pgCode(w.pool.query(`SELECT * FROM wf.ws_links`))).toBe("42501");
    expect(await w.store.toolRemove(boss.token, id)).toBe("sales");
    expect(await w.rows(`SELECT sealed, nonce, key_version FROM wf.ws_links WHERE id = $1`, [id])).toEqual([{ sealed: null, nonce: null, key_version: null }]);
    expect(await w.store.tools(boss.token, "sales")).toEqual([]);
  });

  it("another company and another department do not find it", async () => {
    const boss = await w.company("tool-c"), other = await w.company("tool-d"), id = await connect(boss), hana = await staff(boss, "hana", "hr");
    for (const who of [other, hana]) {
      expect(await pgCode(w.store.toolRead(who.token, id))).toBe("WF151");
      expect(await pgCode(w.store.tools(who.token, "sales"))).toBe(who === hana ? "WF151" : "no-error");
    }
    expect(await pgCode(w.store.toolRemove(other.token, id))).toBe("WF151");
    await w.store.toolRemove(boss.token, id);
  });
});

describe("reading", () => {
  // What the tests above left waiting is read first, so that each test sees its own company.
  beforeEach(async () => {
    give = async () => data();
    await read();
  });

  it("puts what it read into the department's files, replaces it next time, and keeps other people's hands free", async () => {
    const boss = await w.company("tool-e"), id = await connect(boss);
    let seen: Reading | undefined;
    give = async (r) => ((seen = r), data(file("orders.csv", "Order,Total\n#1,100\n"), file("stock.csv", "SKU\nA\n")));
    expect(await read()).toBe(1);
    expect(seen).toMatchObject({ settings: { shop: "a.test" }, secret: { secret: KEY } });
    expect(await names(boss)).toEqual([ABOUT, "orders.csv", "stock.csv"].sort());
    expect((await w.store.tools(boss.token, "sales"))[0]).toMatchObject({ status: "working", reason: null, reading: false });
    expect(await read()).toBe(0); // nothing runs by itself
    const blobs = async () => Number((await w.rows(`SELECT count(*) AS n FROM wf.ws_blobs WHERE company = 'tool-e'`))[0].n);
    const before = await blobs();
    await w.store.toolRead(boss.token, id);
    await read();
    expect(await blobs()).toBe(before); // the same data is not stored twice
    // A person puts one in the bin: it stays there. The other one is replaced.
    await w.files.remove(boss.token, (await w.files.list(boss.token, "sales")).files.find((f) => f.name === "stock.csv")!.id);
    give = async () => data(file("orders.csv", "Order,Total\n#1,100\n#2,50\n"), file("stock.csv", "SKU\nB\n"));
    await w.store.toolRead(boss.token, id);
    await read();
    expect(await names(boss)).toEqual([ABOUT, "orders.csv"].sort());
    expect(await text(boss, "orders.csv")).toContain("#2,50");
    // What the tool no longer has goes to the bin, but only when all of it was read.
    give = async () => ({ ...data(file("new.csv", "x\n1\n")), complete: false });
    await w.store.toolRead(boss.token, id);
    await read();
    expect(await names(boss)).toContain("orders.csv");
    give = async () => data(file("new.csv", "x\n1\n"));
    await w.store.toolRead(boss.token, id);
    await read();
    expect(await names(boss)).toEqual([ABOUT, "new.csv"].sort());
    expect((await w.files.bin(boss.token, "sales")).files.map((f) => f.name)).toContain("orders.csv");
  });

  it("a file that was moved to another department is left alone; the tool's data never follows it", async () => {
    const boss = await w.company("tool-f"), id = await connect(boss);
    give = async () => data(file("orders.csv", "a\n1\n"));
    await read();
    await w.files.move(boss.token, (await w.files.list(boss.token, "sales")).files.find((f) => f.name === "orders.csv")!.id, "hr");
    give = async () => data(file("orders.csv", "a\n2\n"));
    await w.store.toolRead(boss.token, id);
    await read();
    expect(await text(boss, "orders.csv", "hr")).toBe("a\n1\n");
    expect(await text(boss, "orders.csv")).toBe("a\n2\n");
  });

  it("says why it failed, keeps the old files, and a moment without connection does not break a tool", async () => {
    const boss = await w.company("tool-g"), id = await connect(boss);
    give = async () => data(file("orders.csv", "a\n1\n"));
    await read();
    const after = async (reason: "unreachable" | "refused") => {
      give = async () => Promise.reject(new ToolError(reason));
      await w.store.toolRead(boss.token, id);
      await read();
      return (await w.store.tools(boss.token, "sales"))[0];
    };
    expect(await after("unreachable")).toMatchObject({ status: "working", reason: "unreachable" });
    expect(await after("refused")).toMatchObject({ status: "not_working", reason: "refused" });
    expect(await names(boss)).toContain("orders.csv");
    // An error that quotes the key goes nowhere.
    give = async () => Promise.reject(new Error(`bad key ${KEY}`));
    await w.store.toolRead(boss.token, id);
    await read();
    expect(lines.join("\n")).not.toContain(KEY);
  });

  it("a tool disconnected or replaced during a reading gets nothing stored", async () => {
    const boss = await w.company("tool-h"), id = await connect(boss);
    give = async () => (await w.store.toolRemove(boss.token, id), data(file("orders.csv", "a\n1\n")));
    await read();
    expect(await names(boss)).toEqual([]);
  });

  it("a stopped company's tools are not read, and a lost program's reading is given up after three tries", async () => {
    const boss = await w.company("tool-i"), id = await connect(boss);
    const claim = async () => (await w.pool.query(`SELECT wf.wr_link_claim('dead', 0.05) AS v`)).rows[0].v as { link: string } | null;
    for (let i = 0; i < 3; i++) {
      expect((await claim())!.link).toBe(id);
      expect(await claim()).toBeNull();
      await new Promise((r) => setTimeout(r, 80));
    }
    expect(await claim()).toBeNull();
    expect((await w.store.tools(boss.token, "sales"))[0]).toMatchObject({ status: "not_working", reason: "crashed" });
  });
});

describe("asking", () => {
  it("reads the tools the answer may use first, then answers; never more than once an hour", async () => {
    const boss = await w.company("tool-j"), id = await connect(boss);
    await w.setKey(boss);
    give = async () => data(file("orders.csv", "a\n1\n"));
    await read();
    const reading = async () => (await w.store.tools(boss.token, "sales"))[0]!.reading;
    await w.ask(boss, "sales", "How are we doing?");
    expect(await reading()).toBe(false); // read a moment ago
    await w.runner().runOnce();
    await w.rows(`UPDATE wf.ws_links SET synced_at = synced_at - interval '2 hours' WHERE id = $1`, [id]);
    const ask = await w.store.askAdvisor(boss.token, "And now?");
    expect(await reading()).toBe(true);
    expect(await w.runner().runOnce()).toBe(0); // it waits for the fresh data
    give = async () => data(file("orders.csv", "a\n2\n"));
    await read();
    expect(await w.runner().runOnce()).toBe(1);
    await w.carry();
    expect((await w.line(boss, ask)).state).toBe("arrived");
    // Somebody of another department does not make this tool be read, and does not wait for it.
    await w.rows(`UPDATE wf.ws_links SET synced_at = synced_at - interval '2 hours' WHERE id = $1`, [id]);
    await w.ask(await staff(boss, "hana", "hr"), "hr", "Who is on leave?");
    expect(await reading()).toBe(false);
  });

  it("does not wait for a tool for more than three minutes", async () => {
    const boss = await w.company("tool-k"), id = await connect(boss);
    await w.setKey(boss);
    const ask = await w.ask(boss, "sales");
    await w.runner().runOnce();
    expect((await w.line(boss, ask)).state).toBe("asked");
    await w.rows(`UPDATE wf.ws_links SET wanted_at = wanted_at - interval '4 minutes' WHERE id = $1`, [id]);
    expect(await w.runner().runOnce()).toBe(1);
    await w.carry();
    expect((await w.line(boss, ask)).state).toBe("arrived");
  });
});

it("daily work, where an admin sets it, comes once a day and in the morning", async () => {
  const boss = await w.company("tool-l");
  await w.store.scheduleSet(boss.token, "sales", "Yesterday's sales", "day", 1);
  const make = async (at: string) => (await w.rows(`SELECT wf.wc_schedules($1::timestamptz) AS n`, [at]))[0].n;
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  expect(await make(`${tomorrow}T05:30:00+05:30`)).toBe(0);
  expect(await make(`${tomorrow}T06:01:00+05:30`)).toBe(1);
  expect(await make(`${tomorrow}T22:00:00+05:30`)).toBe(0);
});
