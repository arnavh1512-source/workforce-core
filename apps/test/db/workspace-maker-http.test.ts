import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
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

/** No custom agents any more (decision 56, ADR-0088): over real HTTP, on both sites, the Agent Maker is nowhere. */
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

const NONE = "00000000-0000-0000-0000-000000000000";
/** Words only the withdrawn feature used. */
const GONE = /agent maker|>our agents<|ask for a new agent|propose an agent|agent requests?\b|made for your company|\/maker\b/i;
/** Every page of this site that a page links to, from the desk on. */
async function everyPage(get: (path: string) => Promise<{ status: number; text: string }>, start: string[]): Promise<Map<string, string>> {
  const seen = new Map<string, string>(), queue = [...start];
  while (queue.length && seen.size < 250) {
    const path = queue.shift()!;
    if (seen.has(path)) continue;
    const r = await get(path);
    seen.set(path, r.text);
    for (const m of r.text.matchAll(/href="(\/[^"#]*)/g)) {
      const next = m[1]!.replaceAll("&amp;", "&").split("?")[0]!;
      if (!seen.has(next) && !/\.(css|js|svg|woff2|csv|json)$|^\/(static|town)\//.test(next)) queue.push(next);
    }
  }
  return seen;
}

describe("the Agent Maker is nowhere", () => {
  it("is in no page, menu or guide of a company, for an admin or for staff", async () => {
    for (const who of [boss, sam]) {
      const pages = await everyPage((p) => who.send(p), ["/", "/account", "/guide", "/news", "/help", "/changes", "/people", "/repeats"]);
      expect(pages.size).toBeGreaterThan(20);
      for (const [path, text] of pages) expect([path, GONE.exec(text)?.[0]]).toEqual([path, undefined]);
      for (const q of ["new agent", "make me an agent", "custom agent"]) expect((await who.send(`/guide?q=${encodeURIComponent(q)}`)).text).not.toMatch(GONE);
    }
  });

  it("answers 404 at every address it had, on the company site", async () => {
    const csrf = await boss.csrf();
    for (const path of ["/maker", "/maker/new", `/maker/r/${NONE}`]) expect([path, (await boss.send(path)).status]).toEqual([path, 404]);
    for (const path of ["/maker/create", "/maker/propose", `/maker/r/${NONE}/save`, `/maker/r/${NONE}/confirm`, `/maker/r/${NONE}/cancel`, `/maker/quote/${NONE}/accept`, `/maker/a/${NONE}/switch`, `/maker/a/${NONE}/pause`]) {
      expect([path, (await boss.send(path, { _csrf: csrf })).status]).toEqual([path, 404]);
    }
  });

  it("is in no page of the owner's console, and its addresses answer 404 there", async () => {
    const c = new ConsoleClient(consoleBase);
    expect(await c.login("owner", PW)).toBe(303);
    const pages = await everyPage((p) => c.get(p), ["/", "/simple", "/companies", "/companies/acme", "/owner", "/owner/payments", "/help", "/stop", "/costs"]);
    for (const [path, text] of pages) expect([path, GONE.exec(text)?.[0]]).toEqual([path, undefined]);
    for (const path of ["/maker", `/maker/r/${NONE}`]) expect([path, (await c.get(path)).status]).toEqual([path, 404]);
    for (const path of ["/maker/prices", `/maker/r/${NONE}/build`, `/maker/quotes/${NONE}/send`, `/maker/agents/${NONE}/approve`]) expect([path, (await c.post(path, {})).status]).toEqual([path, 404]);
    const feed = JSON.parse((await c.get("/owner/dashboard.json")).text);
    expect([feed.agentRequests, feed.agentFees, feed.events]).toEqual([[], [], []]);
  });

  it("does not bring back a stored notice that led there", async () => {
    await db.pool.query(`INSERT INTO wf.ws_notices (company, user_id, kind, body) SELECT company, id, 'agent_news', 'Ask for a new agent: a quote waits.' FROM wf.ws_users WHERE email = 'boss@acme.test'`);
    for (const path of ["/", "/news"]) expect((await boss.send(path)).text).not.toMatch(GONE);
  });
});
