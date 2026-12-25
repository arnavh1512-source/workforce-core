import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClientRegistry } from "../../../domains/shopify-bi/src/clients.ts";
import { hashPassword, LoginLimiter, verifyPassword, type Operator } from "../../../domains/shopify-bi/src/console/auth.ts";
import { buildHost } from "../../../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer, type ConsoleOptions } from "../../../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../../../domains/shopify-bi/src/console/test-runs.ts";
import { dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { WorkspaceServer, type WorkspaceOptions } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { adminConfig, freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";
import { domainPages } from "../../pages.ts";

/** What the security review of 2026-12-24 found in the two web servers. */
const PW = "a long test password";
const login = `wshd_m_${randomBytes(3).toString("hex")}`;
let db: TestDb;
let api: ReturnType<typeof calls>;
let pool: pg.Pool;
let dir: string;
let runner: TestRunner;
let host: Awaited<ReturnType<typeof buildHost>>;
let operator: Operator;
const open: Array<{ close(): Promise<void> }> = [];
const passwords = { hash: hashPassword, verify: verifyPassword };

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  const password = randomBytes(12).toString("base64url");
  await provisionLogin(db.pool, { name: login, memberOf: "wf_member", password });
  pool = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: login, password, max: 6 });
  pool.on("error", () => {});
  dir = await mkdtemp(join(tmpdir(), "wf-web-"));
  host = await buildHost(db.pool, new ClientRegistry());
  runner = new TestRunner({ pool: db.pool, host, clients: new ClientRegistry() });
  operator = { username: "owner", passwordHash: await hashPassword(PW) };
});
afterAll(async () => {
  for (const s of open) await s.close();
  await runner?.stop();
  await pool?.end();
  await db?.drop();
  await rm(dir, { recursive: true, force: true });
  const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
  await admin.connect();
  await dropLogin(admin, login);
  await admin.end();
});

const hidden = (text: string, name: string) => new RegExp(`name="${name}" value="([^"]*)"`).exec(text)?.[1] ?? "";
const gate = (mode: "observe" | "enforce") => db.pool.query(`SELECT wf.set_gate_mode('fresh_check', $1, 'test')`, [mode]);
const from = (ip: string) => ({ "x-forwarded-for": ip });

class Browser {
  readonly jar = new Map<string, string>();
  setCookies: string[] = [];
  readonly base: string;
  private readonly origin: string;
  constructor(base: string, secure = false) {
    this.base = base;
    this.origin = secure ? base.replace("http:", "https:") : base;
  }
  async send(method: string, path: string, fields?: Record<string, string>, headers: Record<string, string> = {}) {
    const res = await fetch(this.base + path, {
      method, redirect: "manual", body: fields === undefined ? null : new URLSearchParams(fields).toString(),
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(method === "POST" ? { "content-type": "application/x-www-form-urlencoded", origin: this.origin } : {}), ...headers },
    });
    this.setCookies = res.headers.getSetCookie();
    for (const c of this.setCookies) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v && !/Max-Age=0/.test(c)) this.jar.set(k!, v);
      else this.jar.delete(k!);
    }
    return { status: res.status, text: await res.text(), headers: res.headers };
  }
  get(path: string, headers: Record<string, string> = {}) {
    return this.send("GET", path, undefined, headers);
  }
  post(path: string, fields: Record<string, string> = {}, headers: Record<string, string> = {}) {
    return this.send("POST", path, fields, headers);
  }
}

// ---- the company site ----------------------------------------------------------
async function site(extra: Partial<WorkspaceOptions> = {}) {
  const s = new WorkspaceServer({ pool, passwords, ...extra });
  open.push(s);
  return `http://localhost:${await s.listen(0, "localhost")}`;
}
async function company(base: string, id: string) {
  await api.owner("ws_owner_create_company", "owner", id, `Company ${id}`);
  const token = randomBytes(32).toString("base64url");
  await api.owner("ws_owner_invite_admin", "owner", id, `boss@${id}.test`, "Boss", tokenHash(token));
  const b = new Browser(base);
  const page = await b.get(`/invite/${token}`);
  expect((await b.post(`/invite/${token}`, { form_token: hidden(page.text, "form_token"), password: PW, again: PW })).status).toBe(303);
}
async function signIn(b: Browser, company_: string, password = PW, headers: Record<string, string> = {}, email = `boss@${company_}.test`) {
  const token = hidden((await b.get("/login")).text, "form_token");
  return b.post("/login", { form_token: token, company: company_, email, password }, headers);
}
async function codeSignIn(b: Browser, company_: string, code: string, headers: Record<string, string> = {}) {
  const token = hidden((await b.get("/login/code")).text, "form_token");
  return b.post("/login/code", { form_token: token, company: company_, email: `boss@${company_}.test`, code }, headers);
}
/** Many wrong sign-ins with one form token, so that each is one request. */
async function guesses(base: string, n: number, who: (i: number) => { company: string; email: string; ip: string }) {
  const b = new Browser(base);
  let token = hidden((await b.get("/login")).text, "form_token");
  const got: number[] = [];
  for (let i = 0; i < n; i++) {
    const w = who(i);
    const res = await b.post("/login", { form_token: token, company: w.company, email: w.email, password: "wrong wrong wrong" }, from(w.ip));
    token = hidden(res.text, "form_token") || token; // a refused sign-in comes with a new form
    got.push(res.status);
  }
  return got;
}

describe("the company site behind a proxy", () => {
  it("one visitor's wrong tries do not lock other visitors out", async () => {
    const base = await site({ trustProxy: true });
    await company(base, "prox");
    const got = await guesses(base, 25, () => ({ company: "nobody", email: "x@x.test", ip: "203.0.113.1" }));
    expect(got.filter((s) => s === 401)).toHaveLength(5);
    await guesses(base, 25, (i) => ({ company: "nobody", email: `x${i}@x.test`, ip: "203.0.113.2" }));
    expect((await signIn(new Browser(base), "prox", PW, from("198.51.100.7"))).status).toBe(303);
  });

  it("without the setting the forwarded header changes nothing", async () => {
    const base = await site();
    const got = await guesses(base, 25, (i) => ({ company: "nobody", email: `y${i}@x.test`, ip: `203.0.113.${i}` }));
    expect(got.slice(20)).toEqual([429, 429, 429, 429, 429]);
  });

  it("an IPv6 /64 counts as one address", async () => {
    const base = await site({ trustProxy: true });
    const got = await guesses(base, 22, (i) => ({ company: "nobody", email: `z${i}@x.test`, ip: `2001:db8:5:5::${i + 1}` }));
    expect(got.slice(20)).toEqual([429, 429]);
  });

  it("a hundred sign-ins started by others do not stop the next visitor's", async () => {
    const base = await site({ trustProxy: true });
    const ask = async (ip: string) => (await new Browser(base).post("/login/passkey/options", {}, from(ip))).status;
    for (let i = 0; i < 101; i++) await ask("203.0.113.1");
    expect([await ask("203.0.113.1"), await ask("198.51.100.9")]).toEqual([429, 200]);
  });

  it("refused sign-ins do not write a log row each", async () => {
    const base = await site();
    await company(base, "flood");
    const rows = async () => Number((await db.pool.query(`SELECT count(*) FROM wf.audit_log WHERE action = 'workspace_login_failed' AND detail->>'why' = 'rate_limited'`)).rows[0].count);
    const before = await rows();
    await guesses(base, 60, () => ({ company: "flood", email: "q@q.test", ip: "-" }));
    const b = new Browser(base);
    for (let i = 0; i < 30; i++) await codeSignIn(b, "flood", "aaaa-aaaa-aaaa-aaaa");
    expect((await rows()) - before).toBeLessThanOrEqual(1);
  });

  it("an account under attack from many addresses still opens by backup code, and by password from the person's own address", async () => {
    const base = await site({ trustProxy: true });
    await company(base, "siege");
    const mine = new Browser(base);
    expect((await signIn(mine, "siege", PW, from("198.51.100.1"))).status).toBe(303);
    const csrf = hidden((await mine.get("/account")).text, "_csrf");
    const made = await mine.post("/devices/codes", { _csrf: csrf, fresh_action: "codes", fresh_target: "", fresh_password: PW });
    const codes = /<pre>([^<]+)<\/pre>/.exec(made.text)![1]!.split("\n");
    const got = await guesses(base, 105, (i) => ({ company: "siege", email: "boss@siege.test", ip: `203.0.113.${Math.floor(i / 5) + 1}` }));
    expect(got.slice(100)).toEqual(Array(5).fill(429));
    expect((await signIn(new Browser(base), "siege", PW, from("198.51.100.1"))).status, "the address used before").toBe(303);
    expect((await codeSignIn(new Browser(base), "siege", codes[0]!, from("192.0.2.77"))).status, "a backup code, from a new address").toBe(303);
    // The address used before is still held to its own limit.
    const again = await guesses(base, 6, () => ({ company: "siege", email: "boss@siege.test", ip: "198.51.100.1" }));
    expect(again).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it("with secure cookies the names are __Host- ones, only those are read, and HSTS is sent", async () => {
    const base = await site({ secureCookies: true });
    await company(await site(), "secure");
    const b = new Browser(base, true);
    const page = await b.get("/login");
    expect(page.headers.get("strict-transport-security")).toBe("max-age=31536000");
    expect(b.setCookies[0]).toMatch(/^__Host-wfw_form=[^;]+; HttpOnly; SameSite=Strict; Path=\/; Max-Age=600; Secure$/);
    expect((await signIn(b, "secure")).status).toBe(303);
    expect([...b.jar.keys()]).toEqual(["__Host-wfw_session"]);
    expect((await b.get("/")).status).toBe(200);
    expect((await b.get("/static/console.css")).headers.get("strict-transport-security")).toBe("max-age=31536000");
    const planted = new Browser(base, true);
    planted.jar.set("wfw_session", b.jar.get("__Host-wfw_session")!);
    expect((await planted.get("/account")).status).toBe(303); // "/" shows the public home to whoever has no sign-in cookie
    await planted.post("/login/passkey/options", {}, { origin: base });
    expect(planted.setCookies[0]).toMatch(/^__Host-wfw_pk=/);
    expect((await new Browser(await site()).get("/login")).headers.get("strict-transport-security")).toBeNull();
  });

  it("a reset link for somebody with an account needs a fresh 'it is you', and '*' from a form confirms nothing", async () => {
    const base = await site();
    await company(base, "reset");
    const boss = new Browser(base);
    await signIn(boss, "reset");
    const id = (await db.pool.query(`SELECT id FROM wf.ws_users WHERE company = 'reset'`)).rows[0].id as string;
    const _csrf = hidden((await boss.get("/account")).text, "_csrf");
    const asked = await boss.post(`/people/${id}/link`, { _csrf });
    expect(asked.status).toBe(403);
    expect(asked.text).toContain("Before you make a new sign-in link for this person, confirm it is you.");
    expect([hidden(asked.text, "fresh_action"), hidden(asked.text, "fresh_target")]).toEqual(["reset_link", id]);
    const star = await boss.post(`/people/${id}/link`, { _csrf, fresh_action: "reset_link", fresh_target: "*", fresh_password: PW });
    expect(star.status).toBe(403);
    expect(star.text).not.toContain("/invite/");
    expect((await boss.post("/devices/confirm/options", { _csrf, fresh_action: "reset_link", fresh_target: "*" })).status).toBe(400);
    expect((await db.pool.query(`SELECT count(*) FROM wf.ws_fresh WHERE target = '*' AND action = 'reset_link'`)).rows[0].count).toBe("0");
    const done = await boss.post(`/people/${id}/link`, { _csrf, fresh_action: "reset_link", fresh_target: id, fresh_password: PW });
    expect(done.status).toBe(200);
    expect(done.text).toMatch(/Password reset link for boss@reset\.test.*<pre>[^<]*\/invite\/[A-Za-z0-9_-]{43}<\/pre>/s);
  });
});

// ---- the owner console ---------------------------------------------------------
async function console_(extra: Partial<ConsoleOptions> = {}) {
  const s = new ConsoleServer({ pool: db.pool, clients: new ClientRegistry(), clientsDir: dir, operator, host, testRunner: runner, pages: domainPages(db.pool), ...extra });
  open.push(s);
  return `http://localhost:${await s.listen(0, "localhost")}`;
}
async function ownerLogin(base: string, password = PW, headers: Record<string, string> = {}, secure = false) {
  const b = new Browser(base, secure);
  const token = hidden((await b.get("/login")).text, "login_token");
  const r = await b.post("/login", { login_token: token, username: "owner", password }, headers);
  return { b, r };
}
const csrfOf = async (b: Browser) => hidden((await b.get("/companies")).text, "_csrf");
async function ownerCode(base: string, code: string, headers: Record<string, string> = {}) {
  const b = new Browser(base);
  const token = hidden((await b.get("/login/code")).text, "login_token");
  return b.post("/login/code", { login_token: token, username: "owner", code }, headers);
}

describe("the owner console and lock-outs", () => {
  it("behind a proxy, one visitor's wrong passwords lock only that visitor", async () => {
    const base = await console_({ trustProxy: true });
    for (let i = 0; i < 6; i++) await ownerLogin(base, "wrong password here", from("198.51.100.1"));
    expect((await ownerLogin(base, "wrong password here", from("198.51.100.1"))).r.status).toBe(429);
    expect((await ownerLogin(base, PW, from("192.0.2.1"))).r.status).toBe(303);
  });

  it("after the overall cap an address without failures still gets in, and a failing one gets one try", async () => {
    const base = await console_({ trustProxy: true });
    for (let i = 0; i < 20; i++) expect((await ownerLogin(base, "wrong password here", from(`198.51.100.${i}`))).r.status).toBe(401);
    expect((await ownerLogin(base, "wrong password here", from("203.0.113.5"))).r.status).toBe(401);
    expect((await ownerLogin(base, "wrong password here", from("203.0.113.5"))).r.status).toBe(429);
    expect((await ownerLogin(base, "wrong password here", from("198.51.100.0"))).r.status).toBe(429);
    expect((await ownerLogin(base, PW, from("192.0.2.1"))).r.status).toBe(303);
  });

  it("a backup code and the passkey post are not held up by wrong passwords, only by their own", async () => {
    const base = await console_();
    const { b } = await ownerLogin(base);
    const made = await b.post("/devices/codes", { _csrf: await csrfOf(b), fresh_action: "codes", fresh_target: "", fresh_password: PW });
    const codes = /<pre>([^<]+)<\/pre>/.exec(made.text)![1]!.split("\n");
    for (let i = 0; i < 6; i++) await ownerLogin(base, "wrong password here");
    expect((await ownerLogin(base)).r.status).toBe(429);
    expect((await new Browser(base).post("/login/passkey", { response: "x" })).status).toBe(401);
    expect((await ownerCode(base, codes[0]!)).status).toBe(303);
    for (let i = 0; i < 5; i++) expect((await ownerCode(base, "aaaa-aaaa")).status).toBe(401);
    expect((await ownerCode(base, codes[1]!)).status).toBe(429);
  });

  it("confirmations sent together are counted before the password is checked", async () => {
    let failed = 0;
    class Counted extends LoginLimiter {
      override fail(key: string, unguessable?: boolean) {
        if (key.startsWith("confirm ")) failed++;
        super.fail(key, unguessable);
      }
    }
    const base = await console_({ limiter: new Counted() });
    const { b } = await ownerLogin(base);
    const _csrf = await csrfOf(b);
    await Promise.all(Array.from({ length: 30 }, (_, i) => b.post("/companies", { _csrf, id: "zzz", name: "Z", fresh_action: "company_create", fresh_target: "/companies", fresh_password: `wrong guess ${i}` })));
    expect(failed).toBe(5);
  });

  it("right confirmations never use up the limit", async () => {
    const base = await console_({ limiter: new LoginLimiter({ perKey: 2, global: 3 }) });
    const { b } = await ownerLogin(base);
    const _csrf = await csrfOf(b);
    for (let i = 0; i < 6; i++) expect((await b.post("/companies", { _csrf, id: `okay${i}`, name: "Ok", fresh_action: "company_create", fresh_target: "/companies", fresh_password: PW })).status).toBe(303);
  });

  it("making an admin's invite or reset link asks first; '*' from a form confirms nothing", async () => {
    await company(await site(), "owned");
    const id = (await db.pool.query(`SELECT id FROM wf.ws_users WHERE company = 'owned'`)).rows[0].id as string;
    await api.owner("ws_owner_create_company", "owner", "empty", "Empty");
    const base = await console_();
    const { b } = await ownerLogin(base);
    const _csrf = await csrfOf(b);
    await gate("enforce");
    try {
      const cases: Array<[string, string, string, Record<string, string>]> = [
        ["/companies/owned/reset-link", "reset_link", "make a password reset link for a company&#39;s admin", { user: id, reason: "forgot it" }],
        ["/companies/empty/invite-admin", "invite_admin", "make an invite link for a company&#39;s admin", { email: "a@empty.test", name: "A" }],
      ];
      for (const [path, action, words, fields] of cases) {
        const asked = await b.post(path, { _csrf, ...fields });
        expect([path, asked.status]).toEqual([path, 403]);
        expect(asked.text).toContain(words);
        expect(hidden(asked.text, "fresh_action")).toBe(action);
        const star = await b.post(path, { _csrf, ...fields, fresh_action: action, fresh_target: "*", fresh_password: PW });
        expect(star.status).toBe(403);
        expect(star.text).not.toContain("/invite/");
        expect((await b.post("/devices/confirm/options", { _csrf, fresh_action: action, fresh_target: "*" })).status).toBe(400);
        const done = await b.post(path, { _csrf, ...fields, fresh_action: action, fresh_target: path, fresh_password: PW });
        expect([path, done.status]).toEqual([path, 200]);
        expect(done.text).toContain("/invite/");
      }
    } finally {
      await gate("observe");
    }
  });

  it("with secure cookies the names are __Host- ones, only those are read, and HSTS is sent", async () => {
    const base = await console_({ secureCookies: true });
    const b = new Browser(base, true);
    const page = await b.get("/login");
    expect(page.headers.get("strict-transport-security")).toBe("max-age=31536000");
    expect(b.setCookies[0]).toMatch(/^__Host-wfc_login=[^;]+; HttpOnly; SameSite=Strict; Path=\/; Max-Age=600; Secure$/);
    const r = await b.post("/login", { login_token: hidden(page.text, "login_token"), username: "owner", password: PW });
    expect(r.status).toBe(303);
    expect([...b.jar.keys()]).toEqual(["__Host-wfc_session"]);
    expect(b.setCookies.find((c) => c.startsWith("__Host-wfc_login="))).toMatch(/Path=\/; Max-Age=0; Secure/);
    expect((await b.get("/companies")).status).toBe(200);
    const planted = new Browser(base, true);
    planted.jar.set("wfc_session", b.jar.get("__Host-wfc_session")!);
    expect((await planted.get("/companies")).status).toBe(303);
    const code = new Browser(base, true);
    await code.get("/login/code");
    expect(code.setCookies[0]).toMatch(/^__Host-wfc_code=[^;]+; HttpOnly; SameSite=Strict; Path=\/; Max-Age=600; Secure$/);
    expect((await new Browser(await console_()).get("/login")).headers.get("strict-transport-security")).toBeNull();
  });
});

describe("round two", () => {
  it("a null byte in the email gives an account no new count of tries", async () => {
    const boss = await api.company("nul");
    const site = new WorkspaceServer({ pool, passwords } as WorkspaceOptions);
    open.push(site);
    const url = `http://localhost:${await site.listen(0, "localhost")}`;
    const attempt = async (email: string) => {
      const b = new Browser(url);
      const page = await b.send("GET", "/login");
      return (await b.send("POST", "/login", { form_token: hidden(page.text, "form_token"), company: "nul", email, password: "wrong wrong wrong" })).status;
    };
    const [name, host] = boss.email.split("@");
    const seen: number[] = [];
    for (let i = 0; i < 7; i++) seen.push(await attempt(`${name}${"\u0000".repeat(i)}@${host}`));
    expect(seen).toEqual([401, 401, 401, 401, 401, 429, 429]);
  });
});
