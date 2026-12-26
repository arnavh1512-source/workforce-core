import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClientRegistry } from "../../../domains/shopify-bi/src/clients.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { buildHost } from "../../../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer } from "../../../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../../../domains/shopify-bi/src/console/test-runs.ts";
import { ConsoleClient } from "../../../domains/shopify-bi/test/db/console-helpers.ts";
import { CONSOLE_ROLES, dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { adminConfig, freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";
import { domainPages } from "../../pages.ts";
import { townFiles } from "../../town-files.ts";

/** Asking for access, the owner's "Wants access" and mail, and staying signed in, over HTTP and in a browser. Made-up data. */
const PW = "a long test password";
const where = process.env.WF_PLAYWRIGHT ?? join(dirname(process.execPath), "../lib/node_modules/playwright");
const playwright = existsSync(where) ? (createRequire(import.meta.url)(where) as { chromium: { launch(): Promise<any> } }) : null;
const login = `acop_${randomBytes(3).toString("hex")}`;
let db: TestDb, dir: string, pool: pg.Pool, ownerPool: pg.Pool, site: WorkspaceServer, console_: ConsoleServer, runner: TestRunner, base: string, consoleBase: string;
let api: ReturnType<typeof calls>;
let clock = Date.now();

async function start(o: Partial<ConstructorParameters<typeof WorkspaceServer>[0]> = {}) {
  const s = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: join(dir, "master.key"), ...o });
  return { server: s, base: `http://127.0.0.1:${await s.listen(0, "127.0.0.1")}` };
}

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  pool = new pg.Pool({ ...adminConfig(), database: db.name, max: 4, options: "-c role=wf_member" });
  pool.on("error", () => {});
  dir = await mkdtemp(join(tmpdir(), "wf-access-"));
  createKeyFile(join(dir, "master.key"));
  ({ server: site, base } = await start({ town: townFiles() }));
  const hash = await hashPassword(PW);
  for (const id of ["acme", "beta"]) {
    await api.owner("ws_owner_create_company", "owner", id, `Company ${id}`);
    await api.owner("ws_owner_invite_admin", "owner", id, `boss@${id}.test`, "Boss", tokenHash(`boss-${id}`));
    await api.member("ws_invite_accept", tokenHash(`boss-${id}`), hash);
  }
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(db.pool, { name: login, memberOf: CONSOLE_ROLES as never, password });
  ownerPool = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: login, password, max: 6 });
  ownerPool.on("error", () => {});
  const clients = new ClientRegistry();
  const host = await buildHost(ownerPool, clients);
  runner = new TestRunner({ pool: ownerPool, host, clients });
  console_ = new ConsoleServer({ pool: ownerPool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, pages: domainPages(ownerPool, { workspaceUrl: base }) });
  consoleBase = `http://127.0.0.1:${await console_.listen(0)}`;
});
afterAll(async () => {
  await runner?.stop();
  await console_?.close();
  await site?.close();
  await pool?.end();
  await ownerPool?.end();
  await db?.drop();
  const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
  await admin.connect();
  await dropLogin(admin, login);
  await admin.end();
  if (dir) await rm(dir, { recursive: true, force: true });
});

/** A browser with a cookie jar. */
class Browser {
  readonly jar = new Map<string, string>();
  cookies: string[] = [];
  at: string;
  constructor(at = base) {
    this.at = at;
  }
  private async send(method: string, path: string, body?: string, headers: Record<string, string> = {}) {
    const res = await fetch(this.at + path, {
      method, redirect: "manual", body: body ?? null,
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(body === undefined ? {} : { "content-type": "application/x-www-form-urlencoded" }), ...headers },
    });
    this.cookies = res.headers.getSetCookie();
    for (const c of this.cookies) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) this.jar.set(k!, v);
      else this.jar.delete(k!);
    }
    return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
  }
  get(path: string, headers: Record<string, string> = {}) {
    return this.send("GET", path, undefined, headers);
  }
  post(path: string, fields: Array<[string, string]> | Record<string, string> = {}, headers: Record<string, string> = {}) {
    return this.send("POST", path, new URLSearchParams(fields as Record<string, string>).toString(), headers);
  }
  /** Gets the form, then sends it with its token. */
  async form(path: string, fields: Array<[string, string]>, headers: Record<string, string> = {}) {
    const page = await this.get(path);
    const token = /name="form_token" value="([^"]+)"/.exec(page.text)![1]!;
    return this.post(path, [["form_token", token], ...fields], headers);
  }
  signIn(company: string, extra: Array<[string, string]> = [], email = `boss@${company}.test`, headers: Record<string, string> = {}) {
    return this.form("/login", [["company", company], ["email", email], ["password", PW], ...extra], headers);
  }
  async csrf(path = "/account") {
    return /name="_csrf" value="([^"]+)"/.exec((await this.get(path)).text)![1]!;
  }
}

const wanted = (o: Record<string, string> = {}): Array<[string, string]> => Object.entries({ company: "Visitor Traders", name: "Vera Visitor", email: "vera@visitor.test", message: "Hello", website: "", ...o });
const count = async () => Number((await db.pool.query(`SELECT count(*) AS n FROM wf.ws_access_requests`)).rows[0].n);
/** Each call is another visitor's address, as a proxy on this computer would say. */
let visitors = 0;
const visitor = () => ({ "x-forwarded-for": `203.0.113.${++visitors}` });

describe("asking for access", () => {
  let proxied: Awaited<ReturnType<typeof start>>;
  beforeAll(async () => {
    proxied = await start({ trustProxy: true });
  });
  afterAll(async () => {
    await proxied.server.close();
    await db.pool.query(`DELETE FROM wf.ws_access_requests`);
  });

  it("needs its token and the same origin", async () => {
    const b = new Browser(proxied.base);
    expect((await b.post("/ask-for-access", wanted(), visitor())).status).toBe(403);
    await b.get("/ask-for-access");
    expect((await b.post("/ask-for-access", [["form_token", "x".repeat(43)], ...wanted()], visitor())).status).toBe(403);
    expect((await b.form("/ask-for-access", wanted(), { ...visitor(), origin: "http://evil.example" })).status).toBe(403);
    expect(await count()).toBe(0);
  });

  it("answers the same whether the company and the person exist or not, and makes no account", async () => {
    const answers = [];
    for (const [company, email] of [["Company acme", "boss@acme.test"], ["Nobody At All", "nobody@nowhere.test"], ["Company acme", "boss@acme.test"]] as const) {
      const res = await new Browser(proxied.base).form("/ask-for-access", wanted({ company, email }), visitor());
      answers.push([res.status, res.location, res.text]);
    }
    expect(answers[0]).toEqual([303, "/ask-for-access?sent=1", ""]);
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    expect(await count()).toBe(3);
    expect((await new Browser(proxied.base).get("/ask-for-access?sent=1")).text).toContain("Your request has been received");
    expect(Number((await db.pool.query(`SELECT count(*) AS n FROM wf.ws_users`)).rows[0].n)).toBe(2);
  });

  it("drops a robot that fills the hidden field, with the same answer", async () => {
    const before = await count();
    const res = await new Browser(proxied.base).form("/ask-for-access", wanted({ website: "http://spam.example" }), visitor());
    expect([res.status, res.location]).toEqual([303, "/ask-for-access?sent=1"]);
    expect(await count()).toBe(before);
  });

  it("says what is wrong with the form, keeping markup as text", async () => {
    const res = await new Browser(proxied.base).form("/ask-for-access", wanted({ company: "<script>x</script>", email: "no" }), visitor());
    expect(res.status).toBe(400);
    expect(res.text).toContain("Check the email address.");
    expect(res.text).toContain("&lt;script&gt;x&lt;/script&gt;");
    expect(res.text).not.toContain("<script>");
  });

  it("takes three in a quarter of an hour from one address, and 40 a day in all", async () => {
    const same = visitor();
    for (let i = 0; i < 3; i++) expect((await new Browser(proxied.base).form("/ask-for-access", wanted(), same)).status).toBe(303);
    const fourth = await new Browser(proxied.base).form("/ask-for-access", wanted(), same);
    expect(fourth.status).toBe(429);
    expect(fourth.text).toContain("Too many requests");
    await db.pool.query(`INSERT INTO wf.ws_access_requests (company_name, person_name, email, departments, message) SELECT 'x', 'x', 'x@y.zz', '{}', '' FROM generate_series(1, 40)`);
    const full = await new Browser(proxied.base).form("/ask-for-access", wanted(), visitor());
    expect([full.status, full.text.includes("Too many requests")]).toEqual([429, true]);
  });
});

describe("the owner's Wants access", () => {
  const signIn = async () => {
    const c = new ConsoleClient(consoleBase);
    expect(await c.login("owner", PW)).toBe(303);
    return c;
  };
  const stranger = "<img src=x onerror=alert(1)>";

  beforeAll(async () => {
    await db.pool.query(`DELETE FROM wf.ws_access_requests`);
    await api.member("ws_access_ask", `${stranger} Ltd`, `${stranger} Vera`, "vera@visitor.test", ["sales", "finance"], `${stranger}\nsecond line`);
    await api.member("ws_access_ask", "Second Co", "Sia", "sia@second.test", [], "");
  });

  it("stands in Needs you and on Companies with a count, and shows a stranger's words as text", async () => {
    const c = await signIn();
    const home = (await c.get("/simple")).text;
    expect(home).toContain('<a href="/access">Wants access: 2</a>');
    expect((await c.get("/companies")).text).toContain('<a href="/access">Wants access: 2</a>');
    const page = (await c.get("/access")).text;
    expect(page).toContain("Written by a visitor");
    expect(page).toContain("&lt;img src&#61;x onerror&#61;alert(1)&gt; Ltd");
    expect(page).not.toContain("<img src=x");
    expect(page).toContain("Finance, Sales");
    expect(page).toContain("Add this company");
  });

  it("needs the owner's sign-in and form token", async () => {
    const id = (await api.owner("ws_owner_access_list") as any[])[0].id;
    for (const [method, path] of [["GET", "/access"], ["POST", `/access/${id}/delete`], ["POST", `/access/${id}/not-now`]] as const) {
      const res = await fetch(consoleBase + path, { method, redirect: "manual", ...(method === "POST" ? { body: new URLSearchParams(), headers: { "content-type": "application/x-www-form-urlencoded" } } : {}) });
      expect([path, res.status === 303 || res.status === 401 || res.status === 403], String(res.status)).toEqual([path, true]);
    }
    const c = await signIn();
    expect((await c.post(`/access/${id}/delete`, {}, { csrf: "wrong" })).status).toBe(403);
    expect(await count()).toBe(2);
  });

  it("Not now sets it aside and Delete removes it", async () => {
    const c = await signIn();
    await c.get("/access");
    const [second] = (await api.owner("ws_owner_access_list") as any[]);
    expect(second.name).toBe("Sia");
    expect((await c.post(`/access/${second.id}/not-now`, {})).status).toBe(303);
    expect((await c.get("/access")).text).toContain("Answered (1)");
    expect((await c.get("/companies")).text).toContain("Wants access: 1");
    expect((await c.post(`/access/${second.id}/delete`, {})).status).toBe(303);
    expect((await c.post(`/access/${second.id}/delete`, {})).status).toBe(404);
    expect(await count()).toBe(1);
  });

  it("Add this company fills the form and makes nothing; adding it answers the request and offers the owner's mail", async () => {
    const c = await signIn();
    const [r] = (await api.owner("ws_owner_access_list") as any[]);
    const companies = async () => Number((await db.pool.query(`SELECT count(*) AS n FROM wf.ws_companies`)).rows[0].n);
    const form = (await c.get(`/companies?request=${r.id}`)).text;
    expect(form).toContain('value="vera@visitor.test"');
    expect(form).toContain(`name="request" value="${r.id}"`);
    expect(form).toContain("Filled in from a request written by a visitor");
    expect(form).not.toContain("<img src=x");
    expect(await companies()).toBe(2);
    const fields = { name: "Visitor Traders", id: "visitor", kind: "", department: ["sales"], admin_name: "Vera", admin_email: "vera@visitor.test", request: r.id };
    let res = await c.post("/companies", fields);
    if (/fresh_password/.test(res.text)) res = await c.post("/companies", { ...fields, fresh_action: "company_create", fresh_target: "", fresh_password: PW });
    expect(res.text).toContain("Open in my mail");
    expect(res.text).toContain('href="mailto:vera@visitor.test?subject');
    expect(res.text).toContain("Whoever has the link can use it, once, for 7 days.");
    expect((await api.owner("ws_owner_access_list") as any[])[0].state).toBe("added");
    expect((await c.get("/companies")).text).not.toContain("Wants access:");
  });
});

describe("signing in", () => {
  it("says the same to someone with no place as to a wrong password, and offers to ask for access", async () => {
    const tries = [["acme", "boss@acme.test"], ["acme", "stranger@visitor.test"], ["no-such-company", "stranger@visitor.test"]] as const;
    const pages = [];
    for (const [company, email] of tries) {
      const res = await new Browser().form("/login", [["company", company], ["email", email], ["password", "a wrong password here"]]);
      pages.push([res.status, res.text.replace(/value="[A-Za-z0-9_-]{43}"/g, "")]);
    }
    expect(pages[1]).toEqual(pages[0]);
    expect(pages[2]).toEqual(pages[0]);
    expect(pages[0]![1]).toContain('No link yet? <a href="/ask-for-access">Ask for access</a>');
  });

  it("keeps a device signed in only when asked: 30 days for the cookie, 8 hours and no name otherwise", async () => {
    const cookie = (b: Browser) => b.cookies.find((c) => c.startsWith("wfw_session="))!;
    const plain = new Browser();
    await plain.signIn("acme");
    expect(cookie(plain)).toContain("Max-Age=28800");
    const shared = new Browser();
    await shared.signIn("acme", [["shared", "yes"], ["keep", "yes"]]);
    expect(cookie(shared)).not.toContain("Max-Age");
    const kept = new Browser();
    await kept.signIn("acme", [["keep", "yes"]], undefined, { "user-agent": "Mozilla/5.0 (X11; Linux x86_64) Gecko Firefox/131.0" });
    expect(cookie(kept)).toContain("Max-Age=2592000");
    expect(cookie(kept)).toContain("HttpOnly; SameSite=Strict");
    const page = (await kept.get("/account")).text;
    expect(page).toContain("Firefox on Linux");
    expect(page).toContain("this one");
    expect((await plain.get("/account")).text).toContain("Firefox on Linux");
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.ws_sessions WHERE kept`)).rows[0].n).toBe(1);
  });

  it("ends a device from My account, never another person's", async () => {
    const kept = new Browser();
    await kept.signIn("acme", [["keep", "yes"]]);
    const id = /\/account\/kept\/([0-9a-f-]{36})\/end/.exec((await kept.get("/account")).text)![1]!;
    const other = new Browser();
    await other.signIn("beta");
    expect((await other.post(`/account/kept/${id}/end`, { _csrf: await other.csrf() })).status).toBe(404);
    expect((await kept.post(`/account/kept/${id}/end`, {})).status).toBe(403);
    const res = await kept.post(`/account/kept/${id}/end`, { _csrf: await kept.csrf() });
    expect([res.status, res.location]).toEqual([303, "/login"]);
    expect(kept.jar.has("wfw_session")).toBe(false);
  });

  it("lets a company admin forbid it, also where passkeys are off", async () => {
    const boss = new Browser();
    await boss.signIn("beta", [["keep", "yes"]]);
    const laptop = new Browser();
    await laptop.signIn("beta", [["keep", "yes"]]);
    expect((await boss.get("/people")).text).toContain('href="/sign-in-rules"');
    const rules = await boss.get("/sign-in-rules");
    expect(rules.status).toBe(200);
    expect(rules.text).not.toContain('name="rule"');
    expect((await boss.post("/sign-in-rules/keep", { _csrf: await boss.csrf(), allow: "no" })).status).toBe(303);
    expect((await laptop.get("/account")).location).toBe("/login");
    const again = new Browser();
    await again.signIn("beta", [["keep", "yes"]]);
    expect(again.cookies.find((c) => c.startsWith("wfw_session="))).toContain("Max-Age=28800");
    expect((await again.get("/account")).text).toContain("does not allow staying signed in");
  });

  it("asks again to confirm a big action on a device left signed in", async () => {
    await db.pool.query(`SELECT wf.set_gate_mode('fresh_check', 'enforce', 'test')`);
    const kept = new Browser();
    await kept.signIn("acme", [["keep", "yes"]]);
    await db.pool.query(`UPDATE wf.ws_sessions SET last_seen = now() - interval '31 minutes', created_at = now() - interval '2 days' WHERE kept`);
    expect((await kept.get("/account")).status).toBe(200);
    const res = await kept.post("/sign-in-rules/keep", { _csrf: await kept.csrf(), allow: "no" });
    expect(res.status).toBe(403);
    expect(res.text).toContain("Confirm it is you");
    expect((await db.pool.query(`SELECT count(*)::int AS n FROM wf.ws_signin_rules WHERE company = 'acme' AND NOT keep_allowed`)).rows[0].n).toBe(0);
  });
});

describe.skipIf(!playwright)("in a real browser", () => {
  let browser: any;
  beforeAll(async () => {
    browser = await playwright!.chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
  });

  it("opens the site and is in the dashboard, with a kept session after 31 idle minutes; without it, not", async () => {
    await db.pool.query(`UPDATE wf.ws_signin_rules SET keep_allowed = true`);
    for (const keep of [true, false]) {
      const context = await browser.newContext();
      const page = await context.newPage();
      await page.goto(`${base}/login`);
      await page.fill('input[name="company"]', "acme");
      await page.fill('input[name="email"]', "boss@acme.test");
      await page.fill('input[name="password"]', PW);
      if (keep) await page.check('input[name="keep"]');
      await Promise.all([page.waitForNavigation(), page.click('button:has-text("Sign in")')]);
      await db.pool.query(`UPDATE wf.ws_sessions SET last_seen = now() - interval '31 minutes' WHERE revoked_at IS NULL`);
      const next = await context.newPage(); // the next visit
      await next.goto(`${base}/`);
      if (keep) {
        expect(next.url()).toBe(`${base}/`); // the desk (ADR-0098)
        expect(await next.textContent("h1")).toBe("Your desk");
        expect(await next.content()).toContain("Company acme");
      } else {
        expect(next.url()).toBe(`${base}/login`);
      }
      await context.close();
    }
  });

  it("sends the request from a phone without sideways scrolling", async () => {
    await db.pool.query(`DELETE FROM wf.ws_access_requests`);
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await context.newPage();
    await page.goto(`${base}/ask-for-access`);
    expect(await page.locator('input[name="website"]').isVisible()).toBe(true); // off the screen, not hidden from robots
    expect((await page.locator('input[name="website"]').boundingBox()).x).toBeLessThan(0);
    await page.fill('input[name="company"]', "Phone Co");
    await page.fill('input[name="name"]', "Pia");
    await page.fill('input[name="email"]', "pia@phone.test");
    await page.check('input[value="hr"]');
    expect(await page.evaluate(() => (globalThis as any).document.documentElement.scrollWidth - (globalThis as any).document.documentElement.clientWidth)).toBeLessThanOrEqual(0);
    await Promise.all([page.waitForNavigation(), page.click('button:has-text("Send request")')]);
    expect(await page.textContent("main")).toContain("received");
    expect(await count()).toBe(1);
    await context.close();
  });
});
