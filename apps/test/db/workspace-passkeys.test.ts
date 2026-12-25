import { randomBytes } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { loadMigrations, migrateUp } from "../../../src/db/migrate.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { adminConfig, freshDb, MIGRATIONS, migrateDownThrough, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";
import { Device, type Lie } from "./passkey-helpers.ts";

/** Passkeys, backup codes, sign-in rules and the fresh check over real HTTP and Postgres (ADR-0054). */
const PW = "a long test password";
const login = `wspk_m_${randomBytes(3).toString("hex")}`;
let db: TestDb;
let api: ReturnType<typeof calls>;
let pool: pg.Pool;
let server: WorkspaceServer;
let base: string;
const logged: string[] = [];

beforeAll(async () => {
  for (const k of ["log", "warn", "error"] as const) vi.spyOn(console, k).mockImplementation((...a) => void logged.push(a.join(" ")));
  db = await freshDb();
  api = calls(db.pool);
  const password = randomBytes(12).toString("base64url");
  await provisionLogin(db.pool, { name: login, memberOf: "wf_member", password });
  pool = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: login, password, max: 6 });
  pool.on("error", () => {});
  server = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, limiter: new (await import("../../../src/workspace/limits.ts")).AttemptLimiter({ windowMs: 1 }) });
  base = `http://localhost:${await server.listen(0, "localhost")}`;
});
afterAll(async () => {
  vi.restoreAllMocks();
  await server?.close();
  await pool?.end();
  await db?.drop();
  const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
  await admin.connect();
  await dropLogin(admin, login);
  await admin.end();
});

const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;
const hidden = (text: string, name: string) => new RegExp(`name="${name}" value="([^"]*)"`).exec(text)?.[1] ?? "";

class Browser {
  readonly jar = new Map<string, string>();
  setCookies: string[] = [];
  private async send(method: string, path: string, body?: string, headers: Record<string, string> = {}) {
    const res = await fetch(base + path, {
      method, redirect: "manual", body: body ?? null,
      headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(body === undefined ? {} : { "content-type": "application/x-www-form-urlencoded", origin: base }), ...headers },
    });
    this.setCookies = res.headers.getSetCookie();
    for (const c of this.setCookies) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) this.jar.set(k!, v);
      else this.jar.delete(k!);
    }
    return { status: res.status, text: await res.text(), headers: res.headers, location: res.headers.get("location") };
  }
  get(path: string) {
    return this.send("GET", path);
  }
  post(path: string, fields: Array<[string, string]> | Record<string, string> = {}, headers: Record<string, string> = {}) {
    return this.send("POST", path, new URLSearchParams(fields as Record<string, string>).toString(), headers);
  }
  csrfToken = "";
  async csrf() {
    const home = await this.get("/account");
    return (this.csrfToken = hidden(home.text, "_csrf") || this.csrfToken);
  }
  async act(path: string, fields: Array<[string, string]> = []) {
    return this.post(path, [["_csrf", await this.csrf()], ...fields]);
  }
  async signIn(company: string, email: string, extra: Record<string, string> = {}, password = PW) {
    const token = hidden((await this.get("/login")).text, "form_token");
    return this.post("/login", { form_token: token, company, email, password, ...extra });
  }
  async accept(link: string, extra: Array<[string, string]> = []) {
    const path = `/invite/${link}`;
    const token = hidden((await this.get(path)).text, "form_token");
    return this.post(path, [["form_token", token], ["password", PW], ["again", PW], ...extra]);
  }
  async codeSignIn(company: string, email: string, code: string) {
    const token = hidden((await this.get("/login/code")).text, "form_token");
    return this.post("/login/code", { form_token: token, company, email, code });
  }
  /** Ask for sign-in options and answer them with a device. */
  async passkey(device: Device, lie: Lie = {}, extra: Record<string, string> = {}) {
    const options = JSON.parse((await this.post("/login/passkey/options")).text);
    return this.post("/login/passkey", { response: device.get(options, lie), ...extra });
  }
  /** Add a device; the database already allows it (first device, or just confirmed). */
  async add(device: Device, name = "Phone", lie: Lie = {}) {
    const _csrf = await this.csrf();
    const res = await this.post("/devices/options", { _csrf });
    if (res.status !== 200) return res;
    return this.post("/devices/add", { _csrf, name, response: device.create(JSON.parse(res.text), lie) });
  }
  /** Submit a form and confirm with a passkey when asked. */
  async confirmed(path: string, device: Device, fields: Array<[string, string]> = []) {
    const first = await this.act(path, fields);
    if (!first.text.includes("Confirm it is you")) return first;
    const _csrf = hidden(first.text, "_csrf");
    const what: Array<[string, string]> = [["_csrf", _csrf], ["fresh_action", hidden(first.text, "fresh_action")], ["fresh_target", hidden(first.text, "fresh_target")]];
    const options = JSON.parse((await this.post("/devices/confirm/options", what)).text);
    return this.post(path, [...what, ...fields, ["fresh_response", device.get(options)]]);
  }
}

type Who = { browser: Browser; company: string; email: string; id: string };
const userId = async (company: string, email: string) => (await rows(`SELECT id FROM wf.ws_users WHERE company = $1 AND email = $2`, [company, email]))[0].id as string;
async function company(id: string): Promise<Who> {
  await api.owner("ws_owner_create_company", "owner", id, `Company ${id}`);
  const token = randomBytes(32).toString("base64url");
  await api.owner("ws_owner_invite_admin", "owner", id, `boss@${id}.test`, "Boss", tokenHash(token));
  const browser = new Browser();
  await browser.accept(token);
  expect((await browser.signIn(id, `boss@${id}.test`)).location).toBe("/");
  return { browser, company: id, email: `boss@${id}.test`, id: await userId(id, `boss@${id}.test`) };
}
/** Invited directly in the database, so that a test's sign-in rules and checks are not in the way. */
async function person(c: string, name: string, admin = false): Promise<Who> {
  const token = randomBytes(32).toString("base64url");
  const email = `${name}@${c}.test`;
  const boss = await db.pool.query(`INSERT INTO wf.ws_users (company, email, display_name, is_admin, status) VALUES ($1, $2, $3, $4, 'invited') RETURNING id`, [c, email, name, admin]);
  await db.pool.query(`SELECT wf._ws_link($1, 'invite', $2, NULL)`, [boss.rows[0].id, tokenHash(token)]);
  const browser = new Browser();
  await browser.accept(token);
  await browser.signIn(c, email);
  return { browser, company: c, email, id: boss.rows[0].id };
}
const devicesOf = async (who: Who) => (await rows(`SELECT id, name, counter FROM wf.ws_passkeys WHERE user_id = $1 AND removed_at IS NULL ORDER BY created_at`, [who.id])) as Array<{ id: string; name: string; counter: string }>;
const notices = async (who: Who) => (await rows(`SELECT kind FROM wf.ws_notices WHERE user_id = $1 ORDER BY id`, [who.id])).map((r) => r.kind as string);
const gate = (mode: "observe" | "enforce") => db.pool.query(`SELECT wf.set_gate_mode('fresh_check', $1, 'test')`, [mode]);
// "/" answers 200 to anybody (the public home, decision 52): signed in is a page that holds this session's form token.
const signedIn = async (b: Browser) => {
  const res = await b.get("/");
  return res.status === 200 && res.text.includes('name="_csrf"');
};

let a: Who, b: Who;
const keys = new Map<string, Device>();
/** A person with one device. */
async function withKey(who: Who): Promise<Device> {
  const d = new Device(base);
  expect((await who.browser.add(d)).status).toBe(303);
  keys.set(who.id, d);
  return d;
}

beforeAll(async () => {
  a = await company("acme");
  b = await company("beta");
  await withKey(a);
  await withKey(b);
});

describe("adding a passkey", () => {
  it("right after signing in needs no second proof, tells the person, and keeps nothing about the finger", async () => {
    const w = await person("acme", "amy");
    const d = new Device(base);
    const done = await w.browser.add(d, "Amy's <laptop>");
    expect([done.status, done.location]).toEqual([303, "/devices?added=1"]);
    expect(await notices(w)).toEqual(["passkey_added"]);
    const page = await w.browser.get("/devices");
    expect(page.text).toContain("Amy&#39;s &lt;laptop&gt;");
    expect(page.text).not.toContain(d.id);
    expect(page.text).not.toContain(d.handle);
    expect(page.text).toContain("Add a second device");
    // The handle is random: nothing of the person in it.
    expect(Buffer.from(d.handle, "base64url").toString("latin1")).not.toMatch(/amy|acme/i);
    expect(Buffer.from(d.handle, "base64url")).toHaveLength(32);
  });

  it("the options ask for verification by the person, a discoverable key and no attestation, for the configured host", async () => {
    const w = await person("acme", "opts");
    const _csrf = await w.browser.csrf();
    const o = JSON.parse((await w.browser.post("/devices/options", { _csrf })).text);
    expect(o).toMatchObject({ rp: { id: "localhost" }, attestation: "none", authenticatorSelection: { userVerification: "required", residentKey: "required" } });
    expect(o.authenticatorSelection.authenticatorAttachment).toBeUndefined();
    const s = JSON.parse((await new Browser().post("/login/passkey/options")).text);
    expect(s).toMatchObject({ rpId: "localhost", userVerification: "required" });
    expect(s.allowCredentials).toBeUndefined();
  });

  it("later needs a fresh confirmation, with a passkey for whoever has one", async () => {
    const d = keys.get(a.id)!;
    const second = new Device(base);
    expect((await a.browser.add(second)).status).toBe(403);
    await db.pool.query(`UPDATE wf.ws_sessions SET created_at = created_at - interval '6 minutes'`);
    const asked = await a.browser.act("/devices/add-start");
    expect(asked.status).toBe(403);
    expect(asked.text).toContain("Confirm it is you");
    expect(asked.text).not.toContain('name="fresh_password"');
    // A password is not accepted from someone who has a passkey, whatever the page shows.
    const forced = await a.browser.act("/devices/add-start", [["fresh_action", "device_add"], ["fresh_target", ""], ["fresh_password", PW]]);
    expect(forced.status).toBe(403);
    const ok = await a.browser.confirmed("/devices/add-start", d);
    expect(ok.status).toBe(200);
    expect((await a.browser.add(second, "Second")).status).toBe(303);
    expect((await devicesOf(a)).map((x) => x.name)).toEqual(["Phone", "Second"]);
  });

  it("refuses a lie at registration: other origin, other RP, no verification, the same key again", async () => {
    const w = await person("acme", "liar");
    for (const lie of [{ origin: "http://localhost:1" }, { origin: "http://evil.test" }, { rpId: "evil.test" }, { uv: false }, { up: false }] as Lie[]) {
      const res = await w.browser.add(new Device(base), "X", lie);
      expect({ lie, status: res.status }).toEqual({ lie, status: 400 });
    }
    expect(await devicesOf(w)).toEqual([]);
    // Another company's key cannot be registered again here: unique across all companies.
    const theirs = keys.get(b.id)!;
    const taken = await w.browser.add(new Device(base), "X", { id: theirs.id });
    expect(taken.status).toBe(400);
    expect(taken.text).toContain("already registered");
    expect(await devicesOf(w)).toEqual([]);
  });

  it("a challenge is used once, and only for what it was made for", async () => {
    const w = await person("acme", "once");
    const _csrf = await w.browser.csrf();
    const o = JSON.parse((await w.browser.post("/devices/options", { _csrf })).text);
    const answer = new Device(base).create(o);
    expect((await w.browser.post("/devices/add", { _csrf, name: "One", response: answer })).status).toBe(303);
    await db.pool.query(`UPDATE wf.ws_passkeys SET credential_id = credential_id || 'x' WHERE user_id = $1`, [w.id]);
    await db.pool.query(`INSERT INTO wf.ws_fresh (site, binding, action) SELECT 'company', token_hash, 'device_add' FROM wf.ws_sessions WHERE user_id = $1`, [w.id]);
    expect((await w.browser.post("/devices/add", { _csrf, name: "Again", response: answer })).status).toBe(400);
    expect(await devicesOf(w)).toHaveLength(1);
    // Made for another session.
    const x = await person("acme", "other-session");
    const theirs = JSON.parse((await x.browser.post("/devices/options", { _csrf: await x.browser.csrf() })).text);
    expect((await w.browser.post("/devices/add", { _csrf, name: "Stolen", response: new Device(base).create(theirs) })).status).toBe(400);
    // A sign-in challenge is not a registration one.
    const s = JSON.parse((await w.browser.post("/login/passkey/options")).text);
    const forged = new Device(base).create({ challenge: s.challenge, rp: { id: "localhost" }, user: { id: "x" } });
    expect((await w.browser.post("/devices/add", { _csrf, name: "Wrong purpose", response: forged })).status).toBe(400);
    expect(await devicesOf(w)).toHaveLength(1);
    // Nor is one made to confirm an action.
    const y = await person("acme", "wrong-purpose");
    const yc = await y.browser.csrf();
    const confirm = JSON.parse((await y.browser.post("/devices/confirm/options", { _csrf: yc, fresh_action: "stop", fresh_target: "" })).text);
    expect((await y.browser.post("/devices/add", { _csrf: yc, name: "Wrong", response: new Device(base).create({ challenge: confirm.challenge, rp: { id: "localhost" }, user: { id: "x" } }) })).status).toBe(400);
    expect(await devicesOf(y)).toEqual([]);
  });
});

describe("signing in with a passkey", () => {
  let w: Who;
  let d: Device;
  beforeAll(async () => {
    w = await person("acme", "sam");
    d = await withKey(w);
  });

  it("needs no email or company, and starts a session that the existing ends still end", async () => {
    const browser = new Browser();
    const page = await browser.get("/login");
    expect(page.text).toContain("Use your fingerprint, face or PIN");
    expect(page.text).toContain("<summary>Use a password instead</summary>");
    expect(page.headers.get("content-security-policy")).toContain("script-src 'self'; connect-src 'self'");
    expect(page.headers.get("content-security-policy")).not.toContain("unsafe-inline");
    expect((await w.browser.get("/")).headers.get("content-security-policy")).not.toContain("script-src");
    const res = await browser.passkey(d);
    expect([res.status, res.location]).toEqual([303, "/"]);
    expect((await browser.get("/")).text).toContain("Hello sam");
    await w.browser.act("/account/sign-out-everywhere");
    expect(await signedIn(browser)).toBe(false);
    await w.browser.passkey(d);
  });

  it("two tabs both work", async () => {
    const browser = new Browser();
    const one = JSON.parse((await browser.post("/login/passkey/options")).text);
    const two = JSON.parse((await browser.post("/login/passkey/options")).text);
    expect(one.challenge).not.toBe(two.challenge);
    expect((await browser.post("/login/passkey", { response: d.get(one) })).status).toBe(303);
    expect((await browser.post("/login/passkey", { response: d.get(two) })).status).toBe(303);
  });

  it("an answer cannot be replayed, expires after 5 minutes and belongs to its browser", async () => {
    const browser = new Browser();
    const o = JSON.parse((await browser.post("/login/passkey/options")).text);
    const response = d.get(o);
    expect((await browser.post("/login/passkey", { response })).status).toBe(303);
    d.counter += 5;
    const again = await browser.post("/login/passkey", { response });
    expect(again.status).toBe(400);
    // Signed again with a higher counter: still the same challenge, still refused.
    expect((await browser.post("/login/passkey", { response: d.get(o) })).status).toBe(400);
    const late = JSON.parse((await browser.post("/login/passkey/options")).text);
    await db.pool.query(`UPDATE wf.ws_challenges SET expires_at = clock_timestamp() - interval '1 second' WHERE challenge_hash = $1`, [tokenHash(late.challenge)]);
    expect((await browser.post("/login/passkey", { response: d.get(late) })).status).toBe(400);
    const mine = JSON.parse((await browser.post("/login/passkey/options")).text);
    const thief = new Browser();
    await thief.post("/login/passkey/options");
    expect((await thief.post("/login/passkey", { response: d.get(mine) })).status).toBe(400);
    expect((await rows(`SELECT extract(epoch FROM expires_at - created_at)::int AS s FROM wf.ws_challenges WHERE challenge_hash = $1`, [tokenHash(mine.challenge)]))[0].s).toBe(300);
  });

  it("a wrong answer uses the challenge up too", async () => {
    const browser = new Browser();
    const o = JSON.parse((await browser.post("/login/passkey/options")).text);
    expect((await browser.post("/login/passkey", { response: d.get(o, { wrongKey: true }) })).status).toBe(401);
    expect((await browser.post("/login/passkey", { response: d.get(o) })).status).toBe(400);
  });

  it("every other lie gets the same answer as a passkey nobody has", async () => {
    const unknown = await new Browser().passkey(new Device(base), { handle: d.handle });
    expect(unknown.status).toBe(401);
    const other = keys.get(b.id)!;
    for (const lie of [{ origin: "http://evil.test" }, { rpId: "evil.test" }, { uv: false }, { up: false }, { wrongKey: true }, { handle: other.handle }, { handle: null }] as Lie[]) {
      const res = await new Browser().passkey(d, lie);
      expect({ lie, status: res.status, text: res.text }).toEqual({ lie, status: 401, text: unknown.text });
    }
    const crossSite = await new Browser().post("/login/passkey/options", {}, { origin: "http://evil.test" });
    expect(crossSite.status).toBe(403);
    const browser = new Browser();
    const o = JSON.parse((await browser.post("/login/passkey/options")).text);
    expect((await browser.post("/login/passkey", { response: d.get(o) }, { origin: "http://evil.test" })).status).toBe(403);
    expect(await signedIn(browser)).toBe(false);
  });

  it("a removed device, a disabled person and a disabled company are refused at once", async () => {
    const x = await person("acme", "gone");
    const key = await withKey(x);
    const unknown = await new Browser().passkey(new Device(base));
    const refused = async () => {
      const res = await new Browser().passkey(key);
      expect([res.status, res.text]).toEqual([401, unknown.text]);
    };
    await db.pool.query(`UPDATE wf.ws_users SET status = 'disabled' WHERE id = $1`, [x.id]);
    await refused();
    await db.pool.query(`UPDATE wf.ws_users SET status = 'active' WHERE id = $1`, [x.id]);
    await db.pool.query(`UPDATE wf.ws_passkeys SET removed_at = clock_timestamp() WHERE user_id = $1`, [x.id]);
    await refused();
    const c = await company("closed");
    const ck = await withKey(c);
    await api.owner("ws_owner_disable_company", "owner", "closed");
    expect((await new Browser().passkey(ck)).status).toBe(401);
  });

  it("removing a stolen device signs it out at once, and leaves the person signed in here", async () => {
    const x = await person("acme", "stolen");
    const mine = await withKey(x);
    const phone = new Device(base);
    expect((await x.browser.confirmed("/devices/add-start", mine)).status).toBe(200);
    expect((await x.browser.add(phone)).status).toBe(303);
    const thief = new Browser();
    expect((await thief.passkey(phone)).location).toBe("/");
    expect(await signedIn(thief)).toBe(true);
    const phoneRow = (await devicesOf(x))[1]!;
    expect((await x.browser.confirmed(`/devices/${phoneRow.id}/remove`, mine)).status).toBe(303);
    expect(await signedIn(thief), "the thief's open session").toBe(false);
    expect(await signedIn(x.browser), "my own").toBe(true);
    expect((await new Browser().passkey(phone)).status).toBe(401);
  });

  it("a counter that goes backwards is refused and the person is warned", async () => {
    const x = await person("acme", "copied");
    const key = await withKey(x);
    key.counter = 10;
    expect((await new Browser().passkey(key)).status).toBe(303);
    for (const counter of [11, 5]) {
      const res = await new Browser().passkey(key, { counter });
      expect(res.status).toBe(401);
    }
    expect((await notices(x)).filter((k) => k === "passkey_clone")).toHaveLength(2);
    expect((await devicesOf(x))[0]!.counter).toBe("11");
  });

  it("attempts are limited per passkey", async () => {
    const key = new Device(base);
    const seen: number[] = [];
    const slow = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword } });
    const was = base;
    base = `http://localhost:${await slow.listen(0, "localhost")}`;
    for (let i = 0; i < 7; i++) seen.push((await new Browser().passkey(key, { origin: base })).status);
    base = was;
    await slow.close();
    expect(seen).toEqual([401, 401, 401, 401, 401, 429, 429]);
  });
});

describe("backup codes", () => {
  let w: Who;
  let d: Device;
  let codes: string[];
  const make = async () => /<pre>([^<]+)<\/pre>/.exec((await w.browser.confirmed("/devices/codes", d)).text)![1]!.split("\n");
  beforeAll(async () => {
    w = await person("acme", "coder");
    d = await withKey(w);
    codes = await make();
  });

  it("ten are shown once and stored as hashes; making them needs a fresh confirmation", async () => {
    expect(new Set(codes).size).toBe(10);
    const stored = JSON.stringify(await rows(`SELECT * FROM wf.ws_backup_codes WHERE user_id = $1`, [w.id]));
    for (const c of codes) expect(stored).not.toContain(c.replaceAll("-", ""));
    expect((await w.browser.get("/devices")).text).not.toContain(codes[0]!);
    const asked = await w.browser.act("/devices/codes");
    expect(asked.status).toBe(403);
    expect(asked.text).not.toContain("<pre>");
  });

  it("one signs in once, tells the person, and lets them replace the device", async () => {
    const browser = new Browser();
    const res = await browser.codeSignIn("acme", w.email, codes[0]!.toUpperCase());
    expect([res.status, res.location]).toEqual([303, "/devices?code=1"]);
    expect((await browser.get("/devices?code=1")).text).toContain("Add a new device now");
    expect(await notices(w)).toContain("code_used");
    expect((await new Browser().codeSignIn("acme", w.email, codes[0]!)).status).toBe(401);
    expect((await new Browser().codeSignIn("beta", w.email, codes[1]!)).status).toBe(401);
    expect((await new Browser().codeSignIn("acme", b.email, codes[1]!)).status).toBe(401);
    expect((await browser.act("/devices/add-start")).status).toBe(200);
    expect((await browser.add(new Device(base), "Replacement")).status).toBe(303);
  });

  it("new ones end the old ones", async () => {
    const newer = await make();
    expect((await new Browser().codeSignIn("acme", w.email, codes[2]!)).status).toBe(401);
    expect((await new Browser().codeSignIn("acme", w.email, newer[0]!)).status).toBe(303);
  });
});

describe("the fresh check on big actions", () => {
  let boss: Who;
  let d: Device;
  let p1: Who, p2: Who;
  beforeAll(async () => {
    boss = await company("fresh");
    d = await withKey(boss);
    p1 = await person("fresh", "one");
    p2 = await person("fresh", "two");
  });
  const status = async (who: Who) => (await rows(`SELECT status, is_admin FROM wf.ws_users WHERE id = $1`, [who.id]))[0];
  const missing = async () => (await rows(`SELECT detail->>'action' AS a FROM wf.audit_log WHERE action = 'fresh_check_missing' AND subject = 'fresh'`)).map((r) => r.a);

  it("in observe mode the action happens and the missing confirmation is written down", async () => {
    expect((await boss.browser.act(`/people/${p1.id}/admin`, [["admin", "yes"]])).status).toBe(303);
    expect(await status(p1)).toEqual({ status: "active", is_admin: true });
    expect(await missing()).toEqual(["make_admin"]);
    await boss.browser.act(`/people/${p1.id}/admin`, [["admin", "no"]]);
  });

  it("enforced: each listed action asks, happens after confirming, and only then", async () => {
    await gate("enforce");
    try {
      const actions: Array<[string, Array<[string, string]>, string]> = [
        // First, while the only admin has a passkey.
        ["/sign-in-rules", [["rule", "admin_passkey"]], "signin_rules"],
        [`/people/${p1.id}/disable`, [], "user_disable"],
        [`/people/${p2.id}/admin`, [["admin", "yes"]], "make_admin"],
        ["/people/invite", [["email", "new@fresh.test"], ["name", "New"], ["admin", "yes"]], "make_admin"],
        ["/stop", [["reason", "a test"]], "stop"],
      ];
      const snap = async () => JSON.stringify([await rows(`SELECT id, status, is_admin FROM wf.ws_users WHERE company = 'fresh' ORDER BY id`), await rows(`SELECT rule FROM wf.ws_signin_rules WHERE company = 'fresh'`), await rows(`SELECT id FROM wf.stops WHERE project_id = 'fresh' AND ended_at IS NULL`)]);
      for (const [path, fields, action] of actions) {
        const before = await snap();
        const asked = await boss.browser.act(path, fields);
        expect({ path, status: asked.status, action: hidden(asked.text, "fresh_action") }).toEqual({ path, status: 403, action });
        expect(await snap()).toBe(before);
        const done = await boss.browser.confirmed(path, d, fields);
        expect({ path, ok: done.status === 200 || done.status === 303 }).toEqual({ path, ok: true });
        if (action !== "make_admin" || path !== "/people/invite") expect({ path, changed: (await snap()) !== before }).toEqual({ path, changed: true });
      }
      // Removing admin and enabling need none; an undo that makes an admin or disables does.
      expect((await boss.browser.act(`/people/${p2.id}/admin`, [["admin", "no"]])).status).toBe(303);
      const undo = async (kind: string) => (await rows(`SELECT id FROM wf.ws_changes WHERE company = 'fresh' AND action = $1 AND undone_by IS NULL ORDER BY id DESC LIMIT 1`, [kind]))[0].id;
      const back = await boss.browser.act(`/changes/${await undo("admin")}/undo`);
      expect(hidden(back.text, "fresh_action")).toBe("make_admin");
      expect((await status(p2)).is_admin).toBe(false);
      expect((await boss.browser.act(`/people/${p1.id}/enable`)).status).toBe(303);
      expect(hidden((await boss.browser.act(`/changes/${await undo("enabled")}/undo`)).text, "fresh_action")).toBe("user_disable");
      expect((await status(p1)).status).toBe("active");
    } finally {
      await gate("observe");
    }
  });

  it("a confirmation is for one action on one thing, once, for 5 minutes, in one session", async () => {
    await gate("enforce");
    try {
      const _csrf = await boss.browser.csrf();
      const ask = async (action: string, target: string) => JSON.parse((await boss.browser.post("/devices/confirm/options", { _csrf, fresh_action: action, fresh_target: target })).text);
      const use = (path: string, action: string, target: string, response: string) => boss.browser.post(path, { _csrf, fresh_action: action, fresh_target: target, fresh_response: response });
      // Made for disabling p1, offered for disabling p2 and for stopping.
      const forP1 = d.get(await ask("user_disable", p1.id));
      expect((await use(`/people/${p2.id}/disable`, "user_disable", p2.id, forP1)).status).toBe(403);
      expect((await status(p2)).status).toBe("active");
      const forStop = d.get(await ask("stop", ""));
      expect((await use(`/people/${p1.id}/disable`, "user_disable", p1.id, forStop)).status).toBe(403);
      const lied = d.get(await ask("stop", ""));
      expect((await use(`/people/${p1.id}/disable`, "stop", "", lied)).status).toBe(403);
      expect((await status(p1)).status).toBe("active");
      // That one did confirm "stop", and no more than "stop": it cannot be replayed either.
      expect((await use(`/people/${p1.id}/disable`, "user_disable", p1.id, lied)).status).toBe(403);
      // Too old.
      await db.pool.query(`INSERT INTO wf.ws_fresh (site, binding, action, target, made_at) SELECT 'company', token_hash, 'user_disable', $2, clock_timestamp() - interval '5 minutes 1 second' FROM wf.ws_sessions WHERE user_id = $1`, [boss.id, p1.id]);
      expect((await boss.browser.act(`/people/${p1.id}/disable`)).status).toBe(403);
      // Another session of the same person has its own.
      const second = new Browser();
      await second.passkey(d);
      await second.confirmed(`/people/${p2.id}/link`, d);
      await db.pool.query(`INSERT INTO wf.ws_fresh (site, binding, action, target) VALUES ('company', $1, 'user_disable', $2)`, [tokenHash(second.jar.get("wfw_session")!), p1.id]);
      expect((await boss.browser.act(`/people/${p1.id}/disable`)).status).toBe(403);
      expect((await status(p1)).status).toBe("active");
      expect((await second.act(`/people/${p1.id}/disable`)).status).toBe(303);
      expect((await second.act(`/people/${p1.id}/disable`)).status).not.toBe(303);
    } finally {
      await gate("observe");
    }
  });

  it("someone with a password only confirms with the password", async () => {
    const c = await company("plain");
    const q = await person("plain", "q");
    await gate("enforce");
    try {
      const asked = await c.browser.act(`/people/${q.id}/disable`);
      expect(asked.text).toContain('name="fresh_password"');
      const fields: Array<[string, string]> = [["fresh_action", "user_disable"], ["fresh_target", q.id]];
      expect((await c.browser.act(`/people/${q.id}/disable`, [...fields, ["fresh_password", "not the password at all"]])).status).toBe(403);
      expect((await rows(`SELECT status FROM wf.ws_users WHERE id = $1`, [q.id]))[0].status).toBe("active");
      expect((await c.browser.act(`/people/${q.id}/disable`, [...fields, ["fresh_password", PW]])).status).toBe(303);
    } finally {
      await gate("observe");
    }
  });

  it("accepting a quote is one of them", async () => {
    const got = await db.pool.query(`SELECT pg_get_functiondef('wf.ws_maker_quote_decide(text,uuid,boolean)'::regprocedure) AS d`);
    expect(got.rows[0].d).toContain("'quote_accept'");
  });
});

describe("the company's sign-in rule", () => {
  let boss: Who;
  let d: Device;
  let keyed: Who, bare: Who;
  const rule = (value: string) => boss.browser.confirmed("/sign-in-rules", d, [["rule", value]]);
  beforeAll(async () => {
    boss = await company("rules");
    keyed = await person("rules", "keyed");
    await withKey(keyed);
    bare = await person("rules", "bare");
  });

  it("cannot be tightened while an admin has no passkey", async () => {
    const res = await boss.browser.act("/sign-in-rules", [["rule", "admin_passkey"]]);
    expect(res.status).toBe(409);
    expect(res.text).toContain(boss.email);
    expect(await rows(`SELECT 1 FROM wf.ws_signin_rules WHERE company = 'rules'`)).toEqual([]);
    d = await withKey(boss);
  });

  it("passkey for admins: an admin's password alone is refused, staff keep theirs", async () => {
    const old = new Browser();
    await old.signIn("rules", boss.email);
    expect((await rule("admin_passkey")).status).toBe(303);
    expect(await signedIn(old)).toBe(false);
    const again = new Browser();
    const res = await again.signIn("rules", boss.email);
    expect(res.status).toBe(403);
    expect(await signedIn(again)).toBe(false);
    // Said only after the right password.
    expect((await new Browser().signIn("rules", boss.email, {}, "wrong password here")).status).toBe(401);
    expect((await new Browser().signIn("rules", bare.email)).location).toBe("/");
    expect((await new Browser().passkey(d)).status).toBe(303);
  });

  it("passkey for all: someone without one may only add one; the last one cannot be removed", async () => {
    expect((await rule("passkey_only")).status).toBe(303);
    const x = new Browser();
    expect((await x.signIn("rules", bare.email)).location).toBe("/");
    expect((await x.get("/")).location).toBe("/devices/first");
    expect((await x.get("/people")).location).toBe("/devices/first");
    const first = await x.get("/devices/first");
    expect(first.text).toContain("Add one now");
    const _csrf = hidden(first.text, "_csrf");
    for (const path of ["/account/password", "/account/sign-out-everywhere", "/notices/1/dismiss", "/devices/codes"]) {
      expect({ path, status: (await x.post(path, { _csrf, current: PW, password: PW, again: PW })).status }).toEqual({ path, status: 403 });
    }
    x.csrfToken = _csrf;
    const key = new Device(base);
    const added = await x.add(key);
    expect([added.status, added.location]).toEqual([303, "/"]);
    expect((await x.get("/")).status).toBe(200);
    expect((await new Browser().signIn("rules", bare.email)).status).toBe(403);
    const [only] = await devicesOf(bare);
    const res = await x.confirmed(`/devices/${only!.id}/remove`, key);
    expect(res.status).toBe(409);
    expect(await devicesOf(bare)).toHaveLength(1);
    // Leaving from the add-first state works too.
    const fresh = await person("rules", "leaves");
    expect((await fresh.browser.get("/")).location).toBe("/devices/first");
    const page = await fresh.browser.get("/devices/first");
    expect((await fresh.browser.post("/logout", { _csrf: hidden(page.text, "_csrf") })).location).toBe("/login");
  });

  it("the admin sees how many devices each person has, never their names", async () => {
    const page = await boss.browser.get("/people");
    expect(page.text).toContain("Devices: 1");
    expect(/<details class="person">[\s\S]*<\/details>/.exec(page.text)![0]).not.toContain("Phone");
    const changes = /<table[^>]*>[\s\S]*<\/table>/.exec((await boss.browser.get("/changes")).text)![0];
    expect(changes).not.toContain("Phone");
    expect(changes).toContain("Added a passkey device");
  });

  it("another person's device is not found", async () => {
    const [theirs] = await devicesOf(keyed);
    expect((await boss.browser.act(`/devices/${theirs!.id}/remove`)).status).toBe(404);
    expect(await devicesOf(keyed)).toHaveLength(1);
  });

  it("a reset link lists the devices, removes the ticked ones and ends the backup codes", async () => {
    const x = await person("acme", "lost");
    const key = await withKey(x);
    const code = /<pre>([^<\n]+)/.exec((await x.browser.confirmed("/devices/codes", key)).text)![1]!;
    const token = randomBytes(32).toString("base64url");
    await db.pool.query(`SELECT wf._ws_link($1, 'reset', $2, NULL)`, [x.id, tokenHash(token)]);
    const page = await new Browser().get(`/invite/${token}`);
    expect(page.text).toContain("Phone");
    const [only] = await devicesOf(x);
    await new Browser().accept(token, [["remove", only!.id]]);
    expect(await devicesOf(x)).toEqual([]);
    expect((await new Browser().passkey(key)).status).toBe(401);
    expect((await new Browser().codeSignIn("acme", x.email, code)).status).toBe(401);
    expect(await notices(x)).toContain("passkey_removed");
  });
});

describe("a shared computer", () => {
  it("ends the session after 15 quiet minutes and never saves a passkey", async () => {
    const x = await person("acme", "shared");
    const browser = new Browser();
    await browser.signIn("acme", x.email, { shared: "yes" });
    expect(browser.setCookies.find((c) => c.startsWith("wfw_session"))).not.toContain("Max-Age");
    expect((await browser.get("/devices")).text).not.toContain("add-start");
    expect((await browser.act("/devices/add-start")).status).toBe(409);
    expect((await browser.add(new Device(base))).status).toBe(409);
    const idle = (min: number) => db.pool.query(`UPDATE wf.ws_sessions SET last_seen = clock_timestamp() - make_interval(mins => $2) WHERE token_hash = $1`, [tokenHash(browser.jar.get("wfw_session")!), min]);
    await idle(14);
    expect(await signedIn(browser)).toBe(true);
    await idle(16);
    expect(await signedIn(browser)).toBe(false);
    // Marked as shared between asking and answering: still not saved.
    const y = await person("acme", "shared-late");
    const _csrf = await y.browser.csrf();
    const o = JSON.parse((await y.browser.post("/devices/options", { _csrf })).text);
    await db.pool.query(`UPDATE wf.ws_sessions SET shared = true WHERE user_id = $1`, [y.id]);
    expect((await y.browser.post("/devices/add", { _csrf, name: "Late", response: new Device(base).create(o) })).status).toBe(400);
    expect(await devicesOf(y)).toEqual([]);
    // A passkey used on a shared computer does the same.
    const key = await withKey(x);
    const other = new Browser();
    await other.passkey(key, {}, { shared: "yes" });
    expect((await rows(`SELECT shared, via FROM wf.ws_sessions WHERE token_hash = $1`, [tokenHash(other.jar.get("wfw_session")!)]))[0]).toEqual({ shared: true, via: "passkey" });
  });
});

describe("what is written down, and where passkeys work", () => {
  it("no log or audit line holds a challenge, a credential id, a code or a handle", async () => {
    const audit = JSON.stringify(await rows(`SELECT * FROM wf.audit_log`)) + JSON.stringify(await rows(`SELECT * FROM wf.ws_changes`)) + JSON.stringify(await rows(`SELECT body FROM wf.ws_notices`));
    const secrets = [
      ...(await rows(`SELECT credential_id AS v FROM wf.ws_passkeys`)), ...(await rows(`SELECT handle AS v FROM wf.ws_passkey_handles`)),
      ...(await rows(`SELECT challenge_hash AS v FROM wf.ws_challenges`)), ...(await rows(`SELECT code_hash AS v FROM wf.ws_backup_codes`)),
    ].map((r) => r.v as string);
    expect(secrets.length).toBeGreaterThan(20);
    for (const s of secrets) {
      expect(audit).not.toContain(s);
      expect(logged.join("\n")).not.toContain(s);
    }
  });

  it("at an IP address there is no passkey button, and nothing for staff about why", async () => {
    const s = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword } });
    const port = await s.listen(0, "127.0.0.1");
    const page = await (await fetch(`http://127.0.0.1:${port}/login`)).text();
    expect(page).not.toContain("passkey");
    expect(page).not.toMatch(/HTTPS|IP address/);
    expect((await fetch(`http://127.0.0.1:${port}/login/passkey/options`, { method: "POST", headers: { origin: `http://127.0.0.1:${port}` } })).status).toBe(404);
    expect(s.passkeyState()).toMatchObject({ on: false });
    await s.close();
  });

  it("if the address stops allowing passkeys, a strict rule does not leave someone without one in a dead end", async () => {
    const c = await company("moved");
    const x = await person("moved", "x");
    await db.pool.query(`INSERT INTO wf.ws_signin_rules (company, rule, changed_by) VALUES ('moved', 'passkey_only', $1)`, [c.id]);
    const s = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword } });
    const was = base;
    base = `http://127.0.0.1:${await s.listen(0, "127.0.0.1")}`;
    const browser = new Browser();
    expect((await browser.signIn("moved", x.email)).location).toBe("/");
    expect((await browser.get("/")).status).toBe(200);
    base = was;
    await s.close();
    // Where passkeys work, the same person may still only add one.
    const here = new Browser();
    await here.signIn("moved", x.email);
    expect((await here.get("/")).location).toBe("/devices/first");
  });

  it("an RP ID that does not fit the address stops the start", async () => {
    const s = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, publicUrl: "https://app.example.com", rpId: "other.com" });
    await expect(s.listen(0, "127.0.0.1")).rejects.toThrow(/does not fit/);
  });

  it("the origin is the configured one, never the Host header", async () => {
    const s = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, publicUrl: "https://app.example.com" });
    const port = await s.listen(0, "localhost");
    const res = await fetch(`http://localhost:${port}/login/passkey/options`, { method: "POST", headers: { origin: `http://localhost:${port}` } });
    expect(res.status).toBe(403);
    await s.close();
  });
});

describe("rollback", () => {
  it("0046 comes off with data in place and goes back on", async () => {
    const d = await freshDb({ fromTemplate: false });
    try {
      await migrateUp(d.pool, MIGRATIONS, (await loadMigrations(MIGRATIONS)).find((m) => m.name === "passkeys")!.version);
      const x = calls(d.pool);
      const boss = await x.company("roll");
      await x.member("ws_signin_rules_get", boss.token);
      await d.pool.query(`INSERT INTO wf.ws_passkeys (user_id, company, credential_id, public_key, counter, name) VALUES ($1, 'roll', $2, $3, 0, 'n')`, [boss.id, "c".repeat(20), Buffer.alloc(40)]);
      await d.pool.query(`SELECT wf.request_gate_promotion('fresh_check', 'x')`);
      await migrateDownThrough(d.pool, "passkeys");
      await x.member("ws_me", boss.token);
      await migrateUp(d.pool, MIGRATIONS);
      await x.member("ws_me", boss.token);
    } finally {
      await d.drop();
    }
  });
});
