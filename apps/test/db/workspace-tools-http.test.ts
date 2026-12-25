import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Tool } from "../../../src/connectors/types.ts";
import { openToolKey, readKeyRing, unwrapDataKey } from "../../../src/workspace/file-crypto.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { newToken, tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { runnerWorld, type RunnerWorld } from "../../../test/db/runner-helpers.ts";
import { adminConfig } from "../../../test/db/helpers.ts";

/** Connected tools over HTTP (ADR-0069). The tools are made up: nothing here talks to anybody. */
const PW = "a long test password";
const KEY = "made-up-SECRET-tool-key-0123456789";
const FILE = "made-up-SECRET-line-one\nmade-up-SECRET-line-two";
const never = async (): Promise<never> => { throw new Error("the site never reads a tool"); };
const fake = (id: string, name: string, homes: Tool["homes"]): Tool => ({
  id, name, homes, gives: `Made-up figures from ${name}.`, steps: ["Open your account.", "Copy the key."], warn: "This key can also change things.",
  fields: [
    { name: "account", label: "Account number", secret: false, shape: /^acc_[0-9]{3,10}$/, help: "It starts with acc_." },
    { name: "token", label: "Access key", secret: true, shape: /^[\x21-\x7e]{20,100}$/ },
    { name: "keyfile", label: "Key file", secret: true, optional: true, long: true, shape: /^[\s\S]{1,4000}$/ },
  ],
  hosts: () => [], read: never,
});
const TOOLS = [fake("razorpay", "Made-up Pay", ["finance"]), fake("shopify", "Made-up Shop", ["sales"])];
const CONFIRM: Array<[string, string]> = [["fresh_action", "tool_key"], ["fresh_target", ""], ["fresh_password", PW]];
const GOOD: Array<[string, string]> = [["set_account", " acc_1234 "], ["secret_token", ` ${KEY} `], ["secret_keyfile", FILE.replace("\n", "\r\n")]];

let w: RunnerWorld;
let memberPool: pg.Pool;
let server: WorkspaceServer, off: WorkspaceServer;
let base: string, offBase: string;
const logged: string[] = [];
beforeAll(async () => {
  w = await runnerWorld();
  memberPool = new pg.Pool({ ...adminConfig(), database: w.db.name, max: 4, options: "-c role=wf_member" });
  memberPool.on("error", () => {});
  const o = { pool: memberPool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: w.masterKeyFile, tools: TOOLS };
  server = new WorkspaceServer({ ...o, toolsOn: true });
  off = new WorkspaceServer(o);
  base = `http://127.0.0.1:${await server.listen(0, "127.0.0.1")}`;
  offBase = `http://127.0.0.1:${await off.listen(0, "127.0.0.1")}`;
  for (const m of ["log", "error", "warn", "info"] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => void logged.push(a.join(" ")));
});
afterAll(async () => {
  vi.restoreAllMocks();
  await server?.close();
  await off?.close();
  await memberPool?.end();
  await w?.close();
});

/** A browser with a cookie jar. It keeps every page it was given. */
class Browser {
  readonly jar = new Map<string, string>();
  readonly seen: string[] = [];
  base: string = base;
  private async send(method: string, path: string, body?: string) {
    const res = await fetch(this.base + path, {
      method, redirect: "manual", body: body ?? null,
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(body === undefined ? {} : { "content-type": "application/x-www-form-urlencoded" }) },
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) this.jar.set(k!, v);
      else this.jar.delete(k!);
    }
    const out = { status: res.status, text: await res.text(), location: res.headers.get("location") };
    this.seen.push(out.text, out.location ?? "");
    return out;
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
async function world(company: string) {
  await w.api.owner("ws_owner_create_company", "owner", company, "Made-up Company");
  const token = newToken();
  await w.api.owner("ws_owner_invite_admin", "owner", company, `boss@${company}.test`, "Boss", tokenHash(token));
  const boss = await signedIn(company, `boss@${company}.test`, token);
  const page = await boss.act("/people/invite", [["email", `sam@${company}.test`], ["name", "Sam"], ["department", "finance"], ["department", "front_desk"]]);
  const sam = await signedIn(company, `sam@${company}.test`, /\/invite\/([A-Za-z0-9_-]{43})/.exec(page.text)![1]!);
  return { boss, sam };
}
const links = (company: string) => w.rows(`SELECT * FROM wf.ws_links WHERE company = $1 ORDER BY set_at`, [company]);
async function connect(boss: Browser, fields = GOOD) {
  await boss.act("/d/finance/tools/razorpay/open", CONFIRM);
  return boss.act("/d/finance/tools/razorpay/set", fields);
}

describe("connected tools", () => {
  it("an admin confirms, types the key and connects; the key is in no page, no log and not in clear in the database", async () => {
    const { boss, sam } = await world("tool-co");
    const page = await boss.get("/d/finance/tools");
    expect(page.status).toBe(200);
    expect(page.text).toContain("Made-up figures from Made-up Pay.");
    expect(page.text).not.toContain("Made-up Shop"); // it belongs to Sales
    expect(page.text).toContain('action="/d/finance/tools/razorpay/open"');
    expect(page.text).toContain("Any other tool works too");
    expect((await boss.get("/d/finance")).text).toContain('href="/d/finance/tools"');

    const ask = await boss.act("/d/finance/tools/razorpay/open");
    expect([ask.status, ask.text.includes("Confirm it is you")]).toEqual([403, true]);
    expect(ask.text).toContain("connect a tool, or allow changes in it");
    // A key sent without a fresh check is neither stored nor put into the page that asks for one.
    const early = await boss.act("/d/finance/tools/razorpay/set", GOOD);
    expect([early.status, early.text.includes("Confirm it is you")]).toEqual([403, true]);
    expect(early.text).not.toContain("secret_");
    expect(early.text).toContain('name="set_account"');
    expect(await links("tool-co")).toHaveLength(0);
    // The confirm page sends the form again, without the key.
    const again = await boss.act("/d/finance/tools/razorpay/set", [["set_account", "acc_1234"], ...CONFIRM]);
    expect([again.status, again.text.includes("Type the key again.")]).toEqual([200, true]);
    expect(again.text).toContain('value="acc_1234"');

    const form = await boss.act("/d/finance/tools/razorpay/open", CONFIRM);
    expect(form.status).toBe(200);
    expect(form.text).toContain("<li>Open your account.</li>");
    expect(form.text).toContain("This key can also change things.");
    expect(form.text).toMatch(/<input type="password" name="secret_token" autocomplete="off"/);
    expect(form.text).toContain('<textarea name="secret_keyfile"');
    expect(form.text).toContain("It starts with acc_.");

    const done = await boss.act("/d/finance/tools/razorpay/set", GOOD);
    expect([done.status, done.location]).toEqual([303, "/d/finance/tools"]);
    const [link] = await links("tool-co");
    expect([link.tool, link.department, link.settings]).toEqual(["razorpay", "finance", { account: "acc_1234" }]);
    // Sealed for this company and this tool, and it opens to the secret fields.
    const [k] = await w.rows(`SELECT wrapped, master_version FROM wf.ws_file_keys WHERE company = 'tool-co' AND version = $1`, [link.key_version]);
    const data = unwrapDataKey(readKeyRing(w.masterKeyFile), "tool-co", k.wrapped, k.master_version);
    expect(JSON.parse(openToolKey(data, "tool-co", "razorpay", link.key_version, link.nonce, link.sealed).toString())).toEqual({ token: KEY, keyfile: FILE });
    expect(() => openToolKey(data, "tool-co", "shopify", link.key_version, link.nonce, link.sealed)).toThrow();

    const after = await boss.get("/d/finance/tools");
    expect(after.text).toContain("Being read now");
    expect(after.text).toContain("acc_1234");
    expect(after.text).toContain("Boss");
    expect(after.text).toContain("Replace the key");
    expect((await boss.get("/changes")).text).toContain("Connected a tool");
    // Replacing shows the settings again, never a key.
    expect((await boss.act("/d/finance/tools/razorpay/open", CONFIRM)).text).toContain('value="acc_1234"');

    const everywhere = [...boss.seen, ...sam.seen, ...logged].join("\n");
    expect(everywhere).not.toContain("made-up-SECRET");
    for (const t of ["ws_links", "ws_changes", "audit_log", "ws_fresh"]) expect(JSON.stringify(await w.rows(`SELECT t::text FROM wf.${t} t`)), t).not.toContain("made-up-SECRET");
  });

  it("a wrong shape or a missing field says which field, never what was typed", async () => {
    const { boss } = await world("shape-co");
    await boss.act("/d/finance/tools/razorpay/open", CONFIRM);
    const bad = await boss.act("/d/finance/tools/razorpay/set", [["set_account", "acc_1234"], ["secret_token", "made-up-SECRET short"]]);
    expect(bad.status).toBe(400);
    expect(bad.text).toContain("Access key");
    expect(bad.text).not.toContain("made-up-SECRET");
    const missing = await boss.act("/d/finance/tools/razorpay/set", [["set_account", "  "], ["secret_token", KEY]]);
    expect([missing.status, /Account number[^<]*needed/.test(missing.text)]).toEqual([400, true]);
    expect(missing.text).not.toContain("made-up-SECRET");
    const wrong = await boss.act("/d/finance/tools/razorpay/set", [["set_account", "nonsense-9"], ["secret_token", KEY]]);
    expect([wrong.status, wrong.text.includes("Account number")]).toEqual([400, true]);
    expect(wrong.text).not.toContain("made-up-SECRET");
    expect(await links("shape-co")).toHaveLength(0);
  });

  it("staff see the tools and ask for fresh data, but cannot connect or disconnect", async () => {
    const { boss, sam } = await world("staff-co");
    expect((await sam.get("/d/finance/tools")).text).toContain("A company admin connects tools.");
    await connect(boss);
    const [link] = await links("staff-co");
    await w.db.pool.query(`UPDATE wf.ws_links SET status = 'not_working', reason = 'refused', wanted_at = NULL WHERE id = $1`, [link.id]);
    const page = await sam.get("/d/finance/tools");
    expect(page.text).toContain("Not working");
    expect(page.text).toContain("The key was not accepted.");
    expect(page.text).toContain("Get fresh data");
    expect(page.text).not.toMatch(/Disconnect|Replace the key|\/open"/);
    for (const path of ["/d/finance/tools/razorpay/open", "/d/finance/tools/razorpay/set", `/tools/${link.id}/remove`]) expect((await sam.act(path, path.endsWith("set") ? GOOD : [])).status, path).toBe(403);
    expect(sam.seen.join()).not.toContain("made-up-SECRET");
    const read = await sam.act(`/tools/${link.id}/read`);
    expect([read.status, read.location]).toEqual([303, "/d/finance/tools"]);
    expect((await sam.get("/d/finance/tools")).text).toContain("Being read now");
    await w.db.pool.query(`UPDATE wf.ws_links SET status = 'working', reason = NULL, wanted_at = NULL, synced_at = clock_timestamp() WHERE id = $1`, [link.id]);
    expect((await sam.get("/d/finance/tools")).text).toMatch(/Working[\s\S]*today/);
  });

  it("another department, another company and the wrong building are not found", async () => {
    const one = await world("one-co");
    const two = await world("two-co");
    await connect(one.boss);
    const [link] = await links("one-co");
    expect((await one.sam.get("/d/sales/tools")).status).toBe(404);
    await w.db.pool.query(`UPDATE wf.ws_links SET wanted_at = NULL WHERE id = $1`, [link.id]);
    for (const act of ["read", "remove"]) expect((await two.boss.act(`/tools/${link.id}/${act}`)).status, act).toBe(404);
    expect((await two.boss.get("/d/finance/tools")).text).not.toContain("acc_1234");
    expect((await links("one-co"))[0]).toMatchObject({ removed_at: null, wanted_at: null });
    await one.boss.act("/people/invite", [["email", "hari@one-co.test"], ["name", "Hari"], ["department", "hr"]]);
    for (const at of ["open", "set"]) {
      const res = await one.boss.act(`/d/finance/tools/shopify/${at}`, GOOD);
      expect([res.status, res.text.includes("That tool does not belong to that department.")], at).toEqual([404, true]);
      expect((await one.boss.act(`/d/finance/tools/nothing/${at}`, GOOD)).status, at).toBe(404);
      expect((await one.boss.act(`/d/secret_lab/tools/razorpay/${at}`, GOOD)).status, at).toBe(404);
    }
    expect((await one.boss.get("/d/hr/tools")).text).toContain("No tool can be connected here yet.");
    expect(one.boss.seen.join()).not.toContain("made-up-SECRET");
  });

  it("disconnecting deletes the key at once", async () => {
    const { boss } = await world("gone-co");
    await connect(boss);
    const [link] = await links("gone-co");
    expect((await boss.get("/d/finance/tools")).text).toContain("The key is deleted at once. The files stay.");
    const gone = await boss.act(`/tools/${link.id}/remove`);
    expect([gone.status, gone.location]).toEqual([303, "/d/finance/tools"]);
    expect((await links("gone-co"))[0]).toMatchObject({ sealed: null, nonce: null, key_version: null });
    expect((await boss.get("/d/finance/tools")).text).not.toContain("acc_1234");
    expect((await boss.act(`/tools/${link.id}/remove`)).status).toBe(404);
    expect((await boss.get("/changes")).text).toContain("Disconnected a tool");
  });

  it("says plainly when this installation may not reach outside tools", async () => {
    const { boss } = await world("off-co");
    expect((await boss.get("/d/finance/tools")).text).not.toContain("not allowed to reach outside tools");
    boss.base = offBase;
    expect((await boss.get("/d/finance/tools")).text).toContain("This installation is not allowed to reach outside tools yet, so nothing is read.");
    await connect(boss);
    const page = await boss.get("/d/finance/tools");
    expect(page.text).toContain("Not read yet");
    expect(page.text).not.toContain("Being read now");
  });

  it("an admin sets work for every day", async () => {
    const { boss } = await world("daily-co");
    expect((await boss.get("/d/finance/ask")).text).toContain('<option value="day:1">Every day, in the morning</option>');
    expect((await boss.act("/d/finance/regular", [["question", "made-up daily figures"], ["when", "day:1"]])).status).toBe(303);
    expect((await boss.get("/d/finance/ask")).text).toMatch(/made-up daily figures<\/bdi><\/td><td data-label="When">Every day, in the morning<\/td>/);
  });
});
