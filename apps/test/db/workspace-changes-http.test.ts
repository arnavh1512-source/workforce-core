import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Action, Tool } from "../../../src/connectors/types.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { newToken, tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { runnerWorld, type RunnerWorld } from "../../../test/db/runner-helpers.ts";
import { adminConfig, MIGRATIONS } from "../../../test/db/helpers.ts";

/** Changes in a connected tool over HTTP (ADR-0070). The tools are made up; the prepared rows are put in by hand. */
const PW = "a long test password";
const KEY = "made-up-SECRET-tool-key-0123456789";
const HOSTILE = `<script>alert("x")</script>`;
const ESCAPED = "&lt;script&gt;";
const never = async (): Promise<never> => { throw new Error("the site never reads or changes a tool"); };
const action = (id: Action["id"], does: string, shape: RegExp): Action => ({ id, does, file: "f.csv", target: [{ name: "product", column: "Product" }], value: "v", shape, as: "" });
const fake = (id: string, name: string, homes: Tool["homes"], more: Partial<Tool> = {}): Tool => ({
  id, name, homes, gives: "Made-up figures.", steps: ["Copy the key."], fields: [{ name: "token", label: "Access key", secret: true, shape: /^[\x21-\x7e]{20,100}$/ }], hosts: () => [], read: never, ...more,
});
const TOOLS = [
  fake("shopify", "Made-up Shop", ["sales"], { changeNote: "The key also needs the right to write products.", actions: [action("set_price", "Change a product's price", /^\d+(\.\d+)?$/), action("set_stock", "Change a product's stock", /^\d+$/), action("set_status", "Show or hide a product", /^(active|draft)$/)] }),
  fake("meta_ads", "Made-up Ads", ["marketing"], { actions: [action("set_campaign", "Pause or switch on a campaign", /^(active|paused)$/)] }),
  fake("razorpay", "Made-up Pay", ["finance"]),
];
const CONFIRM: Array<[string, string]> = [["fresh_action", "tool_key"], ["fresh_target", ""], ["fresh_password", PW]];

let w: RunnerWorld;
let memberPool: pg.Pool;
let server: WorkspaceServer;
let base: string;
beforeAll(async () => {
  w = await runnerWorld();
  memberPool = new pg.Pool({ ...adminConfig(), database: w.db.name, max: 4, options: "-c role=wf_member" });
  memberPool.on("error", () => {});
  server = new WorkspaceServer({ pool: memberPool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: w.masterKeyFile, tools: TOOLS, toolsOn: true });
  base = `http://127.0.0.1:${await server.listen(0, "127.0.0.1")}`;
});
afterAll(async () => {
  await server?.close();
  await memberPool?.end();
  await w?.close();
});

/** A browser with a cookie jar. */
class Browser {
  readonly jar = new Map<string, string>();
  private async send(method: string, path: string, body?: string) {
    const res = await fetch(base + path, {
      method, redirect: "manual", body: body ?? null,
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(body === undefined ? {} : { "content-type": "application/x-www-form-urlencoded" }) },
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) this.jar.set(k!, v);
      else this.jar.delete(k!);
    }
    return { status: res.status, text: await res.text(), location: res.headers.get("location") };
  }
  get(path: string) {
    return this.send("GET", path);
  }
  post(path: string, fields: Array<[string, string]>) {
    return this.send("POST", path, new URLSearchParams(fields).toString());
  }
  async act(path: string, fields: Array<[string, string]> = []) {
    const csrf = /name="_csrf" value="([^"]+)"/.exec((await this.get("/account")).text)![1]!;
    return this.post(path, [["_csrf", csrf], ...fields]);
  }
}

async function signedIn(company: string, email: string, invite: string) {
  const b = new Browser();
  const form = async (path: string) => /name="form_token" value="([^"]+)"/.exec((await b.get(path)).text)![1]!;
  await b.post(`/invite/${invite}`, [["form_token", await form(`/invite/${invite}`)], ["password", PW], ["again", PW]]);
  await b.post("/login", [["form_token", await form("/login")], ["company", company], ["email", email], ["password", PW]]);
  return b;
}
type Row = { action?: string; target?: object; from?: string; to?: string; why?: string };
/** A company with a connected shop that may be changed, staff in Sales and HR, and a way to make a delivered answer with prepared changes. */
async function world(company: string) {
  await w.api.owner("ws_owner_create_company", "owner", company, "Made-up Company");
  const token = newToken();
  await w.api.owner("ws_owner_invite_admin", "owner", company, `boss@${company}.test`, "Boss", tokenHash(token));
  const boss = await signedIn(company, `boss@${company}.test`, token);
  const join = async (name: string, department: string) => {
    const page = await boss.act("/people/invite", [["email", `${name}@${company}.test`], ["name", name], ["department", department]]);
    return signedIn(company, `${name}@${company}.test`, /\/invite\/([A-Za-z0-9_-]{43})/.exec(page.text)![1]!);
  };
  const sam = await join("sam", "sales");
  const hana = await join("hana", "hr");
  await boss.act("/d/sales/tools/shopify/open", CONFIRM);
  expect((await boss.act("/d/sales/tools/shopify/set", [["secret_token", KEY]])).status).toBe(303);
  const [{ id: link }] = await w.rows(`SELECT id FROM wf.ws_links WHERE company = $1`, [company]);
  // Nothing reads the made-up tool: an answer does not wait for it.
  await w.rows(`UPDATE wf.ws_links SET status = 'working', wanted_at = NULL, synced_at = clock_timestamp() WHERE id = $1`, [link]);
  const admin = await w.session(company, `boss@${company}.test`);
  await w.setKey(admin);
  /** An answer to what `by` asked, delivered, with these changes prepared for it. */
  const answer = async (by: "boss" | "sam", changes: Row[]) => {
    const who = by === "boss" ? admin : await w.session(company, `sam@${company}.test`);
    const ask = await w.ask(who, "sales", "Make the shirt cheaper");
    const j = (await w.pool.query(`SELECT wf.wr_claim('test', 60, true) AS v`)).rows[0].v;
    await w.pool.query(`SELECT wf.wr_finish($1, $2, $3)`, [j.job, j.fence, JSON.stringify({ kind: "report", scope: j.scope, title: "Cheaper", answer: "I prepared it.", saving: "None.", nextStep: "Say yes.", sources: [{ label: "a", detail: "b" }], sections: [{ heading: "Why", text: "x" }], agent: "Sales agent", level: "entry" })]);
    await w.carry();
    const ids: string[] = [];
    for (const [i, c] of changes.entries()) {
      ids.push((await w.rows(
        `INSERT INTO wf.ws_tool_changes (company, link_id, department, job_id, position, tool, action, target, from_value, to_value, why, admins_only)
         VALUES ($1, $2, 'sales', $3, $4, 'shopify', $5, $6, $7, $8, $9, $10) RETURNING id`,
        [company, link, j.job, i + 1, c.action ?? "set_price", JSON.stringify(c.target ?? { product: "Shirt" }), c.from ?? "100", c.to ?? "90", c.why ?? "It sells slowly.", by === "boss"]))[0].id);
    }
    const result = (await w.line(who, ask)).result!;
    return { result, ids, page: `/outcome/results/${result}` };
  };
  return { boss, sam, hana, link: link as string, answer };
}
const allow = (b: Browser, link: string) => b.act(`/tools/${link}/allow`, CONFIRM);
const states = async (...ids: string[]) => Promise.all(ids.map(async (id) => (await w.rows(`SELECT state FROM wf.ws_tool_changes WHERE id = $1`, [id]))[0].state));
const decide = (b: Browser, page: string, answer: "yes" | "no", ...ids: string[]) => b.act(`${page}/changes`, [["answer", answer], ...ids.map((id) => ["change", id] as [string, string])]);
const set = (id: string, sql: string) => w.rows(`UPDATE wf.ws_tool_changes SET ${sql} WHERE id = $1`, [id]);
const made = (id: string) => set(id, "state = 'done', done_at = clock_timestamp()");

describe("allowing changes", () => {
  it("is off; an admin confirms it is them; forbidding is one press; staff see no button", async () => {
    const a = await world("allow-co");
    const page = (await a.boss.get("/d/sales/tools")).text;
    expect(page).toContain("A connected tool only reads, unless a company admin allows changes.");
    expect(page).toContain("Changes: not allowed. Agents only read.");
    expect(page).toContain("<li>Change a product&#39;s price</li>");
    expect(page).toContain("The key also needs the right to write products.");
    expect(page).toContain("An agent only prepares a change. A company admin says yes to each one.");
    expect(page).toContain(`action="/tools/${a.link}/allow"`);
    expect(page).not.toContain("Changes made");
    const ask = await a.boss.act(`/tools/${a.link}/allow`);
    expect([ask.status, ask.text.includes("Confirm it is you")]).toEqual([403, true]);
    expect((await w.rows(`SELECT may_change FROM wf.ws_links WHERE id = $1`, [a.link]))[0].may_change).toBe(false);
    const done = await allow(a.boss, a.link);
    expect([done.status, done.location]).toEqual([303, "/d/sales/tools"]);
    const on = (await a.boss.get("/d/sales/tools")).text;
    expect(on).toContain("Changes: allowed, each one needs a company admin's yes");
    expect(on).toContain("Only read again");
    const staff = (await a.sam.get("/d/sales/tools")).text;
    expect(staff).toContain("Changes: allowed");
    expect(staff).not.toMatch(/Only read again|\/allow"|\/forbid"/);
    for (const act of ["allow", "forbid"]) expect((await a.sam.act(`/tools/${a.link}/${act}`, CONFIRM)).status, act).toBe(403);
    const off = await a.boss.act(`/tools/${a.link}/forbid`);
    expect([off.status, off.location]).toEqual([303, "/d/sales/tools"]);
    expect((await a.sam.get("/d/sales/tools")).text).toContain("Changes: not allowed. Agents only read.");
    expect((await a.sam.get("/d/sales/tools")).text).not.toContain("Allow changes");
    const history = (await a.boss.get("/changes")).text;
    expect(history).toContain("Allowed changes in a tool");
    expect(history).toContain("Set a tool back to only reading");
  });
});

describe("yes or no on the answer's page", () => {
  it("shows each change big, between the next step and the decision, with nothing ticked", async () => {
    const a = await world("show-co");
    await allow(a.boss, a.link);
    expect((await a.boss.get((await a.answer("sam", [])).page)).text).not.toContain('id="changes"');
    const x = await a.answer("sam", [{ from: "100", to: "90" }, { action: "set_stock", from: "10", to: "20" }, { action: "set_status", from: "draft", to: "active", why: "" }]);
    const text = (await a.boss.get(x.page)).text;
    expect(text).toContain("Changes ready for your yes");
    expect(text.indexOf("Next step")).toBeLessThan(text.indexOf("Changes ready for your yes"));
    expect(text.indexOf("Changes ready for your yes")).toBeLessThan(text.indexOf('<div class="decide">'));
    expect(text).toContain("Change a product&#39;s price");
    expect(text).toContain("Product: <strong><bdi>Shirt</bdi></strong>");
    expect(text).toMatch(/<bdi>100<\/bdi> <span aria-hidden="true">&#8594;<\/span><span class="sr"> becomes <\/span> <bdi>90<\/bdi>/);
    expect(text).toContain("10 percent less");
    expect(text).toContain("100 percent more");
    expect(text.match(/Big change: check it twice/g)).toHaveLength(1);
    expect(text).toContain("The agent's reason, in its own words: <bdi>It sells slowly.</bdi>");
    expect(text.match(/type="checkbox" name="change"/g)).toHaveLength(3);
    expect(text).not.toMatch(/name="change" value="[^"]+" checked/);
    expect(text).toContain("Do the ticked ones");
    expect(text).toContain("Not these");
    expect(text).toContain("Nothing has been changed yet. Just before a change is made, the value is looked at again. If it is no longer the one shown here, nothing is changed.");
    expect(text).toContain("It never sends anything");
    expect(text).toContain("It does not make or refuse any change above.");
    const staff = (await a.sam.get(x.page)).text;
    expect(staff).toContain("A company admin can say yes to these.");
    expect(staff).toContain("<bdi>90</bdi>");
    expect(staff).not.toMatch(/name="change"|Do the ticked ones|Not these/);
  });

  it("yes, no, nothing ticked and twice; only an admin, only this result's", async () => {
    const a = await world("yes-co");
    const other = await world("yes-other");
    await allow(a.boss, a.link);
    const x = await a.answer("sam", [{ to: "91" }, { to: "92" }, { to: "93" }]);
    const y = await a.answer("sam", [{ to: "94" }]);
    const [one, two, three] = x.ids as [string, string, string];
    expect((await decide(a.sam, x.page, "yes", one)).status).toBe(403);
    expect((await decide(a.hana, x.page, "yes", one)).status).toBe(404);
    expect((await decide(other.boss, x.page, "yes", one)).status).toBe(404);
    expect((await a.hana.get(x.page)).status).toBe(404);
    expect((await other.boss.get(x.page)).status).toBe(404);
    expect((await decide(a.boss, x.page, "yes", y.ids[0]!)).status).toBe(404);
    expect((await decide(a.boss, x.page, "yes", one, y.ids[0]!)).status).toBe(404);
    expect((await decide(a.boss, x.page, "yes", "nonsense")).status).toBe(404);
    const none = await decide(a.boss, x.page, "yes");
    expect([none.status, none.text.includes("Tick at least one.")]).toEqual([400, true]);
    expect((await a.boss.act(`${x.page}/changes`, [["answer", "maybe"], ["change", one]])).status).toBe(400);
    expect(await states(one, two, three, y.ids[0]!)).toEqual(["prepared", "prepared", "prepared", "prepared"]);

    const yes = await decide(a.boss, x.page, "yes", one, two);
    expect([yes.status, yes.location]).toEqual([303, `${x.page}#changes`]);
    expect((await decide(a.boss, x.page, "no", three)).status).toBe(303);
    expect(await states(one, two, three)).toEqual(["approved", "approved", "declined"]);
    const after = (await a.boss.get(x.page)).text;
    expect(after).toContain("Being made now");
    expect(after).toContain("Not wanted");
    expect(after).not.toMatch(/name="change"|Nothing has been changed yet/);
    const twice = await decide(a.boss, x.page, "yes", one);
    expect([twice.status, twice.text.includes("Nothing done")]).toEqual([409, true]);
    await made(one);
    expect((await a.boss.get(x.page)).text).toContain('<p class="ok">Made</p>');
    expect((await a.boss.get("/changes")).text).toContain("Said yes to a change in a tool");
    expect((await a.boss.get("/changes")).text).toContain("Said no to a change in a tool");
  });

  it("an admin's own answer: its changes are not for staff, not on the tools page either", async () => {
    const a = await world("admins-co");
    await allow(a.boss, a.link);
    const x = await a.answer("boss", [{ target: { product: "Secret scarf" } }]);
    expect((await a.sam.get(x.page)).status).toBe(404);
    expect((await decide(a.sam, x.page, "yes", x.ids[0]!)).status).toBe(404);
    await decide(a.boss, x.page, "yes", x.ids[0]!);
    await made(x.ids[0]!);
    expect((await a.boss.get("/d/sales/tools")).text).toContain("Secret scarf");
    const staff = (await a.sam.get("/d/sales/tools")).text;
    expect(staff).not.toContain("Secret scarf");
    expect(staff).not.toContain("Changes made");
  });

  it("an old one cannot be said yes to, nor one for a tool that may not be changed", async () => {
    const a = await world("old-co");
    await allow(a.boss, a.link);
    const x = await a.answer("sam", [{}]);
    await set(x.ids[0]!, "prepared_at = prepared_at - interval '8 days'");
    const text = (await a.boss.get(x.page)).text;
    expect(text).toContain("Too old: ask again for fresh numbers");
    expect(text).not.toMatch(/name="change"|Do the ticked ones/);
    const late = await decide(a.boss, x.page, "yes", x.ids[0]!);
    expect([late.status, late.text.includes("Changes are not allowed for that tool, or the numbers are too old. Nothing was changed.")]).toEqual([409, true]);
    const y = await a.answer("sam", [{}]);
    await a.boss.act(`/tools/${a.link}/forbid`);
    expect((await a.boss.get(y.page)).text).not.toContain('name="change"');
    expect((await decide(a.boss, y.page, "yes", y.ids[0]!)).status).toBe(409);
    expect(await states(x.ids[0]!, y.ids[0]!)).toEqual(["prepared", "prepared"]);
  });

  it("every reason of the database has words; trying again only where it makes sense", async () => {
    const a = await world("why-co");
    await allow(a.boss, a.link);
    const x = await a.answer("sam", [{}]);
    const sql = readFileSync(resolve(MIGRATIONS, "0057_tool_changes.up.sql"), "utf8");
    const reasons = [...(/reason\s+text CHECK \(reason IN \(([^)]*)\)/.exec(sql)![1]!).matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
    expect(reasons.length).toBeGreaterThan(10);
    await decide(a.boss, x.page, "yes", x.ids[0]!);
    const retry: string[] = [];
    const seen = new Set<string>();
    for (const reason of reasons) {
      await set(x.ids[0]!, `state = 'failed', reason = '${reason}'`);
      const text = (await a.boss.get(x.page)).text;
      const said = /<strong>Not made\.<\/strong> ([^<]+)<\/p>/.exec(text)![1]!;
      expect(said, reason).toContain(" ");
      seen.add(said);
      if (text.includes('name="change"')) retry.push(reason);
      expect(text, reason).not.toContain("Not these");
    }
    expect(seen.size).toBe(reasons.length);
    expect(retry.sort()).toEqual(["changed", "crashed", "no_access", "not_allowed", "refused", "unreachable"]);
    await set(x.ids[0]!, "reason = 'unreachable'");
    expect((await decide(a.boss, x.page, "yes", x.ids[0]!)).status).toBe(303);
    expect(await states(x.ids[0]!)).toEqual(["approved"]);
  });

  it("what comes from outside is escaped, and an unknown action is shown by its id", async () => {
    const a = await world("evil-co");
    await allow(a.boss, a.link);
    const x = await a.answer("sam", [{ target: { product: HOSTILE }, from: "<b>1</b>", to: "<i>2</i>", why: HOSTILE }, { action: "set_weight" }]);
    const text = (await a.boss.get(x.page)).text;
    expect(text).not.toContain("<script>alert");
    expect(text).not.toMatch(/<b>1<\/b>|<i>2<\/i>/);
    expect(text).toContain(ESCAPED);
    expect(text).toContain("&lt;b&gt;1&lt;/b&gt;");
    expect(text).toContain("<strong>set_weight</strong>");
    await decide(a.boss, x.page, "yes", x.ids[0]!);
    await made(x.ids[0]!);
    const tools = (await a.boss.get("/d/sales/tools")).text;
    expect(tools).not.toContain("<script>alert");
    expect(tools).toContain(ESCAPED);
  });
});

describe("changes made, and undoing them", () => {
  it("lists what was said yes to; an admin undoes it once; staff cannot", async () => {
    const a = await world("undo-co");
    const other = await world("undo-other");
    await allow(a.boss, a.link);
    const x = await a.answer("sam", [{}, { to: "80" }]);
    const [one, two] = x.ids as [string, string];
    await decide(a.boss, x.page, "yes", one);
    await decide(a.boss, x.page, "no", two);
    const button = `action="/tools/changes/${one}/undo"`;
    let page = (await a.boss.get("/d/sales/tools")).text;
    expect(page).toContain("Changes made");
    expect(page).toContain("Being made now");
    expect(page).toContain("Yes from Boss, ");
    expect(page).not.toContain("<bdi>80</bdi>");
    expect(page).not.toContain(button);
    await made(one);
    page = (await a.boss.get("/d/sales/tools")).text;
    expect(page).toContain(button);
    const staff = (await a.sam.get("/d/sales/tools")).text;
    expect(staff).toContain("Changes made");
    expect(staff).not.toContain(button);
    expect((await a.hana.get("/d/sales/tools")).status).toBe(404);
    expect((await a.sam.act(`/tools/changes/${one}/undo`, [["department", "sales"]])).status).toBe(403);
    expect((await other.boss.act(`/tools/changes/${one}/undo`, [["department", "sales"]])).status).toBe(404);
    expect((await other.boss.act(`/tools/${a.link}/forbid`)).status).toBe(404);

    const undone = await a.boss.act(`/tools/changes/${one}/undo`, [["department", "sales"]]);
    expect([undone.status, undone.location]).toEqual([303, "/d/sales/tools"]);
    page = (await a.boss.get("/d/sales/tools")).text;
    expect(page).toContain("Undo: Change a product&#39;s price");
    expect(page).toContain("It is being undone now");
    expect(page).not.toContain(button);
    expect((await a.boss.act(`/tools/changes/${one}/undo`)).status).toBe(409);
    const [{ id: back }] = await w.rows(`SELECT id FROM wf.ws_tool_changes WHERE undoes = $1`, [one]);
    await made(back);
    page = (await a.boss.get("/d/sales/tools")).text;
    expect(page).toContain("Made, then undone");
    expect(page).not.toContain(`/tools/changes/${back}/undo`);
    expect((await a.boss.get(x.page)).text).toContain("Made, then undone");
    expect((await a.boss.get("/changes")).text).toContain("Asked to undo a change in a tool");
  });

  it("there is no Undo once the tool may not be changed", async () => {
    const a = await world("noundo-co");
    await allow(a.boss, a.link);
    const x = await a.answer("sam", [{}]);
    await decide(a.boss, x.page, "yes", x.ids[0]!);
    await made(x.ids[0]!);
    await a.boss.act(`/tools/${a.link}/forbid`);
    expect((await a.boss.get("/d/sales/tools")).text).not.toContain("/undo");
    expect((await a.boss.act(`/tools/changes/${x.ids[0]}/undo`)).status).toBe(409);
  });
});
