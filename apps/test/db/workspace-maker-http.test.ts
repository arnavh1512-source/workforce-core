import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClientRegistry } from "../../../domains/shopify-bi/src/clients.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { consoleLoginProblems } from "../../../domains/shopify-bi/src/console/db.ts";
import { buildHost } from "../../../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer } from "../../../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../../../domains/shopify-bi/src/console/test-runs.ts";
import { ConsoleClient } from "../../../domains/shopify-bi/test/db/console-helpers.ts";
import { CONSOLE_ROLES, dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { adminConfig, freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";
import { domainPages } from "../../pages.ts";
import { FakePaymentReader, syncPayments } from "../../../src/feedback/payments.ts";

/** The Agent Maker over real HTTP: the company site on a wf_member login, the owner's pages in the real console (ADR-0052). */
const PW = "a long test password";
const suffix = randomBytes(3).toString("hex");
const logins = { member: `wsmk_m_${suffix}`, console: `wsmk_c_${suffix}` };
const pools: pg.Pool[] = [];
let db: TestDb, dir: string, site: WorkspaceServer, runner: TestRunner, console_: ConsoleServer, base: string, consoleBase: string;
let api: ReturnType<typeof calls>;

class Browser {
  readonly jar = new Map<string, string>();
  async send(path: string, fields?: Record<string, string> | URLSearchParams, headers: Record<string, string> = {}) {
    const res = await fetch(base + path, {
      redirect: "manual", method: fields ? "POST" : "GET", body: fields ? new URLSearchParams(fields) : null,
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...headers },
    });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) this.jar.set(k!, v);
      else this.jar.delete(k!);
    }
    return { status: res.status, text: await res.text(), location: res.headers.get("location") };
  }
  async csrf() {
    return /name="_csrf" value="([^"]+)"/.exec((await this.send("/account")).text)![1]!;
  }
  async act(path: string, fields: Record<string, string> = {}) {
    return this.send(path, { _csrf: await this.csrf(), ...fields });
  }
}
const unescape = (s: string) => s.replace(/&#(\d+);/g, (_m, n) => String.fromCharCode(Number(n))).replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
/** The hidden fields of the preview page: what pressing "Send" would post. */
const hidden = (page: string) => Object.fromEntries([...page.matchAll(/<input type="hidden" name="(\w+)" value="([^"]*)">/g)].map((m) => [m[1]!, unescape(m[2]!)]));

async function join_(company: string, email: string, token: string): Promise<Browser> {
  const b = new Browser();
  const form = async (path: string) => /name="form_token" value="([^"]+)"/.exec((await b.send(path)).text)![1]!;
  expect((await b.send(`/invite/${token}`, { form_token: await form(`/invite/${token}`), password: PW, again: PW })).status).toBe(303);
  expect((await b.send("/login", { form_token: await form("/login"), company, email, password: PW })).location).toBe("/");
  return b;
}
let boss: Browser, sam: Browser, betaBoss: Browser;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  const tcp = await tcpTarget();
  const poolFor = async (name: string, memberOf: "wf_member" | typeof CONSOLE_ROLES) => {
    const password = randomBytes(24).toString("base64url");
    await provisionLogin(db.pool, { name, memberOf, password });
    const p = new pg.Pool({ ...tcp, database: db.name, user: name, password, max: 5 });
    p.on("error", () => {});
    pools.push(p);
    return p;
  };
  const consolePool = await poolFor(logins.console, CONSOLE_ROLES);
  site = new WorkspaceServer({ pool: await poolFor(logins.member, "wf_member"), passwords: { hash: hashPassword, verify: verifyPassword } });
  base = `http://127.0.0.1:${await site.listen(0)}`;
  dir = await mkdtemp(join(tmpdir(), "wf-maker-http-"));
  const clients = new ClientRegistry();
  const host = await buildHost(consolePool, clients);
  runner = new TestRunner({ pool: consolePool, host, clients });
  console_ = new ConsoleServer({ pool: consolePool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, pages: domainPages(consolePool) });
  consoleBase = `http://127.0.0.1:${await console_.listen(0)}`;
  expect(await consoleLoginProblems(consolePool)).toEqual([]);

  for (const id of ["acme", "beta"]) {
    const token = randomBytes(32).toString("base64url");
    await api.owner("ws_owner_create_company", "owner", id, id === "acme" ? "Acme <b>Ltd</b>" : "Beta");
    await api.owner("ws_owner_invite_admin", "owner", id, `boss@${id}.test`, "Boss", tokenHash(token));
    const b = await join_(id, `boss@${id}.test`, token);
    if (id === "acme") boss = b;
    else betaBoss = b;
  }
  const invite = await boss.send("/people/invite", new URLSearchParams([["_csrf", await boss.csrf()], ["email", "sam@acme.test"], ["name", "Samsecretname"], ["department", "sales"]]));
  sam = await join_("acme", "sam@acme.test", /\/invite\/([A-Za-z0-9_-]{43})/.exec(invite.text)![1]!);
});
afterAll(async () => {
  await runner?.stop();
  await console_?.close();
  await site?.close();
  for (const p of pools) await p.end();
  await db?.drop();
  const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
  await admin.connect();
  for (const l of Object.values(logins)) await dropLogin(admin, l);
  await admin.end();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const count = async (sql: string) => Number((await db.pool.query(`SELECT count(*) AS n FROM ${sql}`)).rows[0].n);
const owner = async () => {
  const c = new ConsoleClient(consoleBase);
  expect(await c.login("owner", PW)).toBe(303);
  await c.get("/maker");
  return c;
};
const feed = async (c: ConsoleClient) => JSON.parse((await c.get("/owner/dashboard.json")).text);
const HOSTILE = `<script>alert(1)</script>`;
const form = (csrf: string, o: Record<string, string> = {}) => new URLSearchParams([
  ["_csrf", csrf], ["name", "Lead <i>tidier</i>"], ["purpose", `Keep leads in order ${HOSTILE}. Ring 98765 43210 or ravi@example.com`], ["type", "check"], ["trigger", "A new list"], ["steps", "Read it, then email the list"],
  ["never", "Contact anyone"], ["judged", "Fewer gaps"], ["howOften", "few_a_day"], ["department", "sales"], ["read", "sales"], ["may", "writeDrafts"],
  ["input1", "lead one"], ["wanted1", "a note"], ["input2", "lead two"], ["wanted2", "a note"], ["input3", "lead three"], ["wanted3", "a note"], ...Object.entries(o),
]);
const PRICE = { setup_simple: "5000", setup_connected: "9000", setup_complex: "20000", monthly_simple: "1000", monthly_connected: "2000", monthly_complex: "5000",
  delivery_simple: "a week", delivery_connected: "two weeks", delivery_complex: "we will agree", included: "One agent", notIncluded: "Outside work", extras: "Email link = 1500.50", validDays: "14" };
let id = "";

describe("from the request to a working agent, over HTTP", () => {
  it("every page needs a session, the form token and the same origin", async () => {
    for (const path of ["/", "/account"]) expect((await sam.send(path)).text).toContain(`<a href="/maker">Our agents</a>`);
    expect((await new Browser().send("/maker")).location).toBe("/login");
    for (const path of ["/maker/create", "/maker/propose", "/maker/r/00000000-0000-0000-0000-000000000000/confirm", "/maker/a/00000000-0000-0000-0000-000000000000/switch"]) {
      expect((await new Browser().send(path, { name: "x" })).status, path).toBe(401);
      expect((await boss.send(path, { name: "x" })).status, path).toBe(403);
      expect((await boss.send(path, { _csrf: await boss.csrf(), name: "x" }, { origin: "http://evil.example" })).status, path).toBe(403);
    }
    const c = new ConsoleClient(consoleBase);
    expect((await c.get("/maker")).status).toBe(303);
    expect((await c.post("/maker/prices", PRICE, { csrf: null })).status).toBe(401);
    const signed = await owner();
    expect((await signed.post("/maker/prices", PRICE, { csrf: null })).status).toBe(403);
    expect((await signed.post("/maker/prices", PRICE, { origin: "http://evil.example" })).status).toBe(403);
    expect(await count("wf.ws_price_lists")).toBe(0);
  });

  it("the form is masked and escaped; questions and what was understood are shown; a member can only propose", async () => {
    expect((await sam.send("/maker/create", form(await sam.csrf()))).status).toBe(403);
    const thin = await sam.send("/maker/propose", new URLSearchParams({ _csrf: await sam.csrf(), name: "Idea" }));
    expect(thin.status).toBe(303);
    const asked = (await sam.send(thin.location!)).text;
    // The person who proposed cannot answer, so is not asked.
    expect(asked).toContain("Your admin will answer the questions");
    expect(asked).not.toContain("The Agent Maker asks");
    expect(asked).not.toContain("ask for a quote");
    const admins = (await boss.send(thin.location!)).text;
    expect(/The Agent Maker asks:<\/strong><\/p><ol>(.*?)<\/ol>/s.exec(admins)![1]!.match(/<li>/g)).toHaveLength(5);

    const made = await boss.send("/maker/create", form(await boss.csrf()));
    expect(made.status).toBe(303);
    id = made.location!.split("/").at(-1)!;
    const page = (await boss.send(made.location!)).text;
    expect(page).toContain("This is what I understood");
    expect(page).toContain("You mention email");
    expect(page).toContain("Yes, that is right");
    expect(page).not.toContain(HOSTILE);
    expect(page).not.toContain("ravi@example.com");
    expect(page).not.toContain("98765 43210");
    const stored = JSON.stringify((await db.pool.query(`SELECT spec FROM wf.ws_agent_requests WHERE id = $1`, [id])).rows[0].spec);
    expect(stored).not.toMatch(/ravi@|98765 43210/);
    for (const who of [sam, betaBoss]) expect((await who.send(made.location!)).status).toBe(404);
    expect((await betaBoss.act(`/maker/r/${id}/confirm`)).status).toBe(404);
  });

  it("is quoted by rules, shown only when the owner sends it, and accepted", async () => {
    const c = await owner();
    expect((await c.post("/maker/prices", PRICE)).status).toBe(303);
    expect((await boss.act(`/maker/r/${id}/confirm`)).status).toBe(303);
    expect((await boss.send(`/maker/r/${id}`)).text).not.toContain("Quote (version");
    let page = (await c.get(`/maker/r/${id}`)).text;
    expect(page).not.toContain(HOSTILE);
    expect(page).toContain("Nothing is made until it is paid");
    expect((await c.get("/maker")).text).toContain("waiting for a quote");
    const q = /\/maker\/quotes\/([0-9a-f-]{36})\/send/.exec(page)![1]!;
    expect((await c.post(`/maker/quotes/${q}/edit`, { request: id, setup: "6000", monthly: "1200", extras: "Email link = 1500.50", included: "One agent", notIncluded: "Outside work", delivery: "a week", validDays: "14" })).status).toBe(303);
    expect((await c.get("/")).text).toContain('<a href="/maker">Agent requests to quote, build or approve: 1</a>');
    expect((await c.post(`/maker/quotes/${q}/send`, { request: id })).status).toBe(303);
    page = (await boss.send(`/maker/r/${id}`)).text;
    expect(page).toContain("Quote (version 1)");
    expect(page).toContain("₹7500.50");
    expect(page).toContain("ESTIMATE");
    expect((await boss.act(`/maker/quote/${q}/accept`, { request: id })).status).toBe(303);
    expect((await boss.send(`/maker/r/${id}`)).text).toMatch(/reference: <code>AQ-[0-9A-F]{32}<\/code>/);
  });

  it("is not made until a synced payment arrives; no button marks it paid", async () => {
    const c = await owner();
    const page = (await c.get(`/maker/r/${id}`)).text;
    expect(page).not.toContain("Make the agent");
    expect(page).not.toMatch(/mark[^<]{0,20}paid/i);
    const refused = await c.post(`/maker/r/${id}/build`, {});
    expect(refused.status).toBe(409);
    expect(refused.text).toContain("Not paid");
    expect(await count("wf.ws_agent_versions")).toBe(0);
    const reference = (await db.pool.query(`SELECT reference FROM wf.ws_quotes WHERE request_id = $1`, [id])).rows[0].reference;
    const paid = { id: "pay_maker_1", amount: 750_050, currency: "INR", status: "captured", amount_refunded: 0, created_at: 1_700_000_000, notes: { reference } };
    // Through the console's own login it is recorded, and opens nothing.
    await syncPayments(pools[0]!, new FakePaymentReader([{ ...paid, id: "pay_console" }]), "owner");
    expect((await c.post(`/maker/r/${id}/build`, {})).status).toBe(409);
    // The sync (here: the database owner's connection, which holds wf_paysync).
    await syncPayments(db.pool, new FakePaymentReader([paid]), "sync");
    const data = await feed(c);
    expect(data.payments.unmatched).toEqual([]);
    expect((await c.post(`/maker/r/${id}/build`, {})).status).toBe(303);
  });

  it("is checked, reviewed, approved, switched on, and walks into the dashboard's events", async () => {
    const c = await owner();
    let page = (await c.get(`/maker/r/${id}`)).text;
    expect(page).toContain("Version 1: checks passed");
    expect(page).toContain("Practice stand-in");
    expect(page).toContain("Quality was not measured");
    expect((await boss.send(`/maker/r/${id}`)).text).not.toContain("Switch it on");
    const agent = /\/maker\/agents\/([0-9a-f-]{36})\/approve/.exec(page)![1]!;
    expect((await c.post(`/maker/agents/${agent}/approve`, { request: id, version: "1" })).status).toBe(303);
    page = (await boss.send(`/maker/r/${id}`)).text;
    expect(page).toContain("It may see");
    expect(page).toContain("The files of Sales");
    expect(page).toContain("cannot send, pay, delete or change anything");
    expect((await sam.act(`/maker/a/${agent}/switch`, { request: id, department: "sales" })).status).toBe(403);
    expect((await betaBoss.act(`/maker/a/${agent}/switch`, { request: id, department: "sales" })).status).toBe(404);
    expect((await boss.act(`/maker/a/${agent}/switch`, { request: id, department: "hr" })).status).toBe(409);
    expect((await boss.act(`/maker/a/${agent}/switch`, { request: id, department: "sales" })).status).toBe(303);
    expect((await sam.send("/maker")).text).toContain("Suggestions only");
    expect((await betaBoss.send("/maker")).text).not.toContain("tidier");
    expect((await boss.send("/changes")).text).toContain("Switched an agent on");
    expect((await boss.send("/")).text).toContain("is switched on");
    for (const act of ["pause", "resume", "remove"]) expect((await boss.act(`/maker/a/${agent}/${act}`, { request: id })).status, act).toBe(303);
    const data = await feed(await owner());
    expect(data.events.map((e: { type: string }) => e.type).reverse()).toEqual(["agentRequested", "quoteSent", "quotePaid", "agentReady"]);
    expect(data.agentRequests).toEqual([expect.objectContaining({ company: "acme", stage: "removed" })]);
    expect(JSON.stringify(data.events)).not.toContain("tidier");
  });
});

describe("small faults found by use", () => {
  it("a proposal needs a name and may only name your own departments", async () => {
    const proposals = async () => count("wf.ws_agent_requests");
    const before = await proposals();
    expect((await sam.act("/maker/propose", { name: "x", department: "hr" })).status).toBe(403);
    expect((await sam.act("/maker/propose", { name: "x", department: "sales", read: "hr" })).status).toBe(403);
    expect((await sam.act("/maker/propose", { department: "sales" })).status).toBe(400);
    expect(await proposals()).toBe(before);
  });
  it("a refused page offers a way back, and an address that cannot be read is a bad request", async () => {
    expect((await sam.send("/people")).text).toContain(`<a href="/">Back to the start</a>`);
    const { port } = new URL(base);
    const status = await new Promise<string>((done, failed) => {
      const socket = connect(Number(port), "127.0.0.1", () => socket.write(`GET //[ HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`));
      let got = "";
      socket.on("data", (d) => (got += d));
      socket.on("end", () => done(got.split("\r\n")[0]!));
      socket.on("error", failed);
    });
    expect(status).toContain(" 400 ");
  });
});
