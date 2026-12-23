import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClientRegistry } from "../../../domains/shopify-bi/src/clients.ts";
import { hashPassword, LoginLimiter, type Operator } from "../../../domains/shopify-bi/src/console/auth.ts";
import { buildHost } from "../../../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer } from "../../../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../../../domains/shopify-bi/src/console/test-runs.ts";
import { ConsoleClient } from "../../../domains/shopify-bi/test/db/console-helpers.ts";
import { freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { domainPages } from "../../pages.ts";
import { Device, type Lie } from "./passkey-helpers.ts";

/** The owner's sign-in and fresh check on the operator console (ADR-0054). */
const PW = "a long test password";
let db: TestDb;
let dir: string;
let runner: TestRunner;
let host: Awaited<ReturnType<typeof buildHost>>;
let operator: Operator;
let server: ConsoleServer;
let base: string;
const open: ConsoleServer[] = [];

/** A console on this database; a new one is the same as a restart. */
async function start(op: Operator = operator) {
  const s = new ConsoleServer({
    pool: db.pool, clients: new ClientRegistry(), clientsDir: dir, operator: op, host, testRunner: runner,
    pages: domainPages(db.pool, { clients: () => [] }), limiter: new LoginLimiter({ perKey: 50, global: 500 }),
  });
  open.push(s);
  const port = await s.listen(0, "localhost");
  return { s, base: `http://localhost:${port}` };
}

beforeAll(async () => {
  db = await freshDb();
  dir = await mkdtemp(join(tmpdir(), "wf-owner-pk-"));
  host = await buildHost(db.pool, new ClientRegistry());
  runner = new TestRunner({ pool: db.pool, host, clients: new ClientRegistry() });
  operator = { username: "owner", passwordHash: await hashPassword(PW) };
  ({ s: server, base } = await start());
});
afterAll(async () => {
  await runner?.stop();
  for (const s of open) await s.close();
  await db?.drop();
  await rm(dir, { recursive: true, force: true });
});

const rows = async (sql: string, args: unknown[] = []) => (await db.pool.query(sql, args)).rows;
const hidden = (text: string, name: string) => new RegExp(`name="${name}" value="([^"]*)"`).exec(text)?.[1] ?? "";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");

class Owner extends ConsoleClient {
  ask(path: string, fields: Record<string, string> = {}) {
    return this.post(path, fields, { origin: this.base });
  }
  /** Submit, and confirm with a passkey when asked. */
  async confirmed(path: string, device: Device, fields: Record<string, string> = {}) {
    const first = await this.ask(path, fields);
    if (!first.text.includes("Confirm it is you")) return first;
    const what = { fresh_action: hidden(first.text, "fresh_action"), fresh_target: hidden(first.text, "fresh_target") };
    const options = JSON.parse((await this.ask("/devices/confirm/options", what)).text);
    return this.ask(path, { ...fields, ...what, fresh_response: device.get(options) });
  }
  async add(device: Device, name = "Phone", lie: Lie = {}) {
    const options = await this.ask("/devices/options");
    if (options.status !== 200) return options;
    return this.ask("/devices/add", { name, response: device.create(JSON.parse(options.text), lie) });
  }
  async passkey(device: Device, lie: Lie = {}) {
    const res = await this.post("/login/passkey/options", {}, { csrf: null, origin: this.base });
    const r = await this.post("/login/passkey", { response: device.get(JSON.parse(res.text), lie) }, { csrf: null, origin: this.base });
    if (r.status === 303) await this.get("/devices");
    return r;
  }
  async code(username: string, code: string) {
    const token = hidden((await this.get("/login/code")).text, "login_token");
    return this.post("/login/code", { login_token: token, username, code }, { csrf: null });
  }
}
const signedIn = async (who = operator) => {
  const c = new Owner(base);
  expect(await c.login(who.username, PW)).toBe(303);
  await c.get("/devices");
  return c;
};

describe("the owner's passkeys", () => {
  let owner: Owner;
  let one: Device, two: Device;
  let codes: string[];

  it("the password signs in until two devices are registered; adding the second asks first", async () => {
    owner = await signedIn();
    one = new Device(base);
    expect((await owner.add(one)).status).toBe(303);
    const still = new Owner(base);
    expect(await still.login("owner", PW)).toBe(303);
    two = new Device(base);
    expect((await owner.add(two, "Second")).status).toBe(403);
    const asked = await owner.ask("/devices/add-start");
    expect(asked.status).toBe(403);
    expect(asked.text).not.toContain('name="fresh_password" autocomplete="current-password" required');
    // With a passkey registered, the password is no confirmation.
    expect((await owner.ask("/devices/add-start", { fresh_action: "device_add", fresh_target: "", fresh_password: PW })).status).toBe(403);
    expect((await owner.confirmed("/devices/add-start", one)).status).toBe(200);
    expect((await owner.add(two, "Second")).status).toBe(303);
    const page = await owner.get("/devices");
    expect(page.text).toContain("A passkey is required to sign in");
    expect(page.text).toContain("A device was added");
    expect(page.text).not.toContain(one.id);
  });

  it("then the password alone is refused and a passkey signs in; a lie does not", async () => {
    const pw = new Owner(base);
    expect(await pw.login("owner", PW)).toBe(401);
    expect((await pw.get("/")).status).toBe(303);
    expect(await pw.login("owner", "a wrong password!")).toBe(401);
    const key = new Owner(base);
    expect((await key.passkey(one)).status).toBe(303);
    expect((await key.get("/")).status).toBe(200);
    for (const lie of [{ origin: "http://evil.test" }, { rpId: "evil.test" }, { uv: false }, { wrongKey: true }, { handle: null }, { handle: two.handle + "x" }, { counter: 1 }] as Lie[]) {
      const res = await new Owner(base).passkey(one, lie);
      expect({ lie, status: res.status }).toEqual({ lie, status: 401 });
    }
    expect((await new Owner(base).passkey(new Device(base), { handle: one.handle })).status).toBe(401);
    expect((await rows(`SELECT 1 FROM wf.audit_log WHERE action = 'owner_passkey_counter_back'`)).length).toBe(1);
  });

  it("an answer is used once", async () => {
    const c = new Owner(base);
    const options = JSON.parse((await c.post("/login/passkey/options", {}, { csrf: null, origin: base })).text);
    const response = one.get(options);
    expect((await c.post("/login/passkey", { response }, { csrf: null, origin: base })).status).toBe(303);
    expect((await c.post("/login/passkey", { response }, { csrf: null, origin: base })).status).toBe(401);
  });

  it("backup codes: made after confirming, each used once", async () => {
    const page = await owner.confirmed("/devices/codes", one);
    codes = /<pre>([^<]+)<\/pre>/.exec(page.text)![1]!.split("\n");
    expect(codes).toHaveLength(10);
    const c = new Owner(base);
    expect((await c.code("someone", codes[0]!)).status).toBe(401);
    expect((await c.code("owner", "aaaa-aaaa-aaaa-aaaa")).status).toBe(401);
    expect((await c.get("/")).status).toBe(303);
    expect((await c.code("owner", codes[0]!)).status).toBe(303);
    expect((await c.get("/devices")).status).toBe(200);
    expect((await c.ask("/devices/add-start")).status).toBe(200);
    expect((await new Owner(base).code("owner", codes[0]!)).status).toBe(401);
  });

  it("after `console:passwd` on the server the password works again, and lets the owner recover", async () => {
    const reset: Operator = { username: "owner", passwordHash: await hashPassword(PW) };
    const two_ = await start(reset);
    const c = new Owner(two_.base);
    expect(await c.login("owner", PW)).toBe(303);
    await c.get("/devices");
    const [first] = await rows(`SELECT id FROM wf.ws_owner_passkeys WHERE removed_at IS NULL ORDER BY created_at LIMIT 1`);
    const asked = await c.ask(`/devices/${first.id}/remove`);
    expect(asked.status).toBe(403);
    const what = { fresh_action: hidden(asked.text, "fresh_action"), fresh_target: hidden(asked.text, "fresh_target") };
    const elsewhere = new Owner(two_.base);
    expect(await elsewhere.login("owner", PW)).toBe(303);
    expect((await elsewhere.get("/devices")).status).toBe(200);
    expect((await c.ask(`/devices/${first.id}/remove`, { ...what, fresh_password: PW })).status).toBe(303);
    expect((await elsewhere.get("/devices")).status, "signed in elsewhere, maybe on the lost device").toBe(303);
    expect((await c.get("/devices")).status).toBe(200);
    expect((await rows(`SELECT count(*)::int AS n FROM wf.ws_owner_passkeys WHERE removed_at IS NULL`))[0].n).toBe(1);
  });
});

describe("the owner's big actions", () => {
  let c: Owner;
  let d: Device;
  const gate = (mode: "observe" | "enforce") => db.pool.query(`SELECT wf.set_gate_mode('fresh_check', $1, 'test')`, [mode]);
  beforeAll(async () => {
    await db.pool.query(`DELETE FROM wf.ws_owner_passkeys`);
    c = await signedIn();
    d = new Device(base);
    expect((await c.add(d)).status).toBe(303);
  });
  const companies = async () => (await rows(`SELECT project_id, disabled_at IS NOT NULL AS off FROM wf.ws_companies ORDER BY 1`)).map((r) => `${r.project_id}${r.off ? " off" : ""}`);
  const missing = async () => (await rows(`SELECT detail->>'action' AS a FROM wf.audit_log WHERE action = 'fresh_check_missing' AND detail ? 'operator'`)).map((r) => r.a);

  it("observed: the action happens and the missing confirmation is written down", async () => {
    expect((await c.ask("/companies", { id: "first", name: "First" })).status).toBe(303);
    expect(await missing()).toEqual(["company_create"]);
  });

  it("enforced: create, disable, resume all and the price list ask first; a confirmation is for that one thing", async () => {
    await gate("enforce");
    try {
      const asked = await c.ask("/companies", { id: "second", name: "Second" });
      expect([asked.status, hidden(asked.text, "fresh_action")]).toEqual([403, "company_create"]);
      expect(await companies()).toEqual(["first"]);
      expect((await c.confirmed("/companies", d, { id: "second", name: "Second" })).status).toBe(303);
      expect(await companies()).toEqual(["first", "second"]);

      // A confirmation for disabling "first" does not disable "second", and not for another action.
      const options = JSON.parse((await c.ask("/devices/confirm/options", { fresh_action: "company_disable", fresh_target: "/companies/first/disable" })).text);
      const use = await c.ask("/companies/second/disable", { confirm: "second", fresh_action: "company_disable", fresh_target: "/companies/first/disable", fresh_response: d.get(options) });
      expect(use.status).toBe(403);
      expect(await companies()).toEqual(["first", "second"]);
      expect((await c.confirmed("/companies/second/disable", d, { confirm: "second" })).status).toBe(303);
      expect(await companies()).toEqual(["first", "second off"]);

      // Stopping needs none; starting everything again does.
      expect((await c.ask("/stop/set", { project: "", reason: "test" })).status).toBe(303);
      const start_ = await c.ask("/stop/start", { project: "", level: "owner", note: "", confirm: "START" });
      expect([start_.status, hidden(start_.text, "fresh_action")]).toEqual([403, "resume_all"]);
      expect((await rows(`SELECT count(*)::int AS n FROM wf.stops WHERE ended_at IS NULL`))[0].n).toBe(1);
      expect((await c.confirmed("/stop/start", d, { project: "", level: "owner", note: "", confirm: "START" })).status).toBe(303);
      expect((await rows(`SELECT count(*)::int AS n FROM wf.stops WHERE ended_at IS NULL`))[0].n).toBe(0);

      for (const [path, action] of [["/maker/prices", "price_list"], ["/maker/prices/1/undo", "price_list"], [`/maker/quotes/00000000-0000-0000-0000-000000000000/waive`, "waive"], [`/maker/agents/00000000-0000-0000-0000-000000000000/approve`, "agent_approve"]]) {
        const res = await c.ask(path!, {});
        expect({ path, status: res.status, action: hidden(res.text, "fresh_action") }).toEqual({ path, status: 403, action });
      }
    } finally {
      await gate("observe");
    }
  });

  it("the console's own database login cannot read the passkey tables", async () => {
    for (const t of ["ws_owner_passkeys", "ws_owner_codes", "ws_challenges", "ws_fresh", "ws_passkeys"]) {
      const client = await db.pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL ROLE wf_human");
        await expect(client.query(`SELECT * FROM wf.${t}`)).rejects.toMatchObject({ code: "42501" });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    }
    expect(sha("x")).toHaveLength(64);
  });

  it("at an IP address the console says why passkeys are off", async () => {
    const s = new ConsoleServer({ pool: db.pool, clients: new ClientRegistry(), clientsDir: dir, operator, host, testRunner: runner });
    open.push(s);
    const at = `http://127.0.0.1:${await s.listen(0, "127.0.0.1")}`;
    const x = new Owner(at);
    expect((await x.get("/login")).text).not.toContain("data-passkey");
    expect(await x.login("owner", PW)).toBe(303);
    expect((await x.get("/devices")).text).toContain("Passkeys are off");
    expect(s.passkeyState()).toMatchObject({ on: false });
    expect(server.passkeyState()).toMatchObject({ on: true, rpId: "localhost" });
  });
});
