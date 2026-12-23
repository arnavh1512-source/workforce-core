import { randomBytes } from "node:crypto";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { mkdtempSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { ClientRegistry } from "../../../domains/shopify-bi/src/clients.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { buildHost } from "../../../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer } from "../../../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../../../domains/shopify-bi/src/console/test-runs.ts";
import { ConsoleClient } from "../../../domains/shopify-bi/test/db/console-helpers.ts";
import { freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";

/** The stop switch and its banner over real HTTP, on the operator console and the company site (ADR-0051). */
const PW = "a long test password";
const login = `wsstop_m_${randomBytes(3).toString("hex")}`;
let db: TestDb;
let api: ReturnType<typeof calls>;
let pool: pg.Pool;
let site: WorkspaceServer;
let console_: ConsoleServer;
let runner: TestRunner;
let dir: string;
let base: string;
let consoleBase: string;

class Browser {
  readonly jar = new Map<string, string>();
  private async send(method: string, path: string, body: BodyInit | null, headers: Record<string, string> = {}) {
    const res = await fetch(base + path, { method, redirect: "manual", body, headers: { cookie: [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "), ...headers } });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) this.jar.set(k!, v);
      else this.jar.delete(k!);
    }
    return { status: res.status, text: await res.text(), location: res.headers.get("location") };
  }
  get(path: string) {
    return this.send("GET", path, null);
  }
  post(path: string, fields: Record<string, string>, headers: Record<string, string> = {}) {
    return this.send("POST", path, new URLSearchParams(fields), headers);
  }
  async csrf() {
    return /name="_csrf" value="([^"]+)"/.exec((await this.get("/account")).text)![1]!;
  }
  async act(path: string, fields: Record<string, string> = {}) {
    return this.post(path, { _csrf: await this.csrf(), ...fields });
  }
}
async function person(company: string, email: string, token: string): Promise<Browser> {
  const b = new Browser();
  const form = /name="form_token" value="([^"]+)"/.exec((await b.get(`/invite/${token}`)).text)![1]!;
  expect((await b.post(`/invite/${token}`, { form_token: form, password: PW, again: PW })).status).toBe(303);
  const l = /name="form_token" value="([^"]+)"/.exec((await b.get("/login")).text)![1]!;
  expect((await b.post("/login", { form_token: l, company, email, password: PW })).location).toBe("/");
  return b;
}
let boss: Browser, sam: Browser, other: Browser, owner: ConsoleClient;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  const password = randomBytes(12).toString("base64url");
  await provisionLogin(db.pool, { name: login, memberOf: "wf_member", password });
  pool = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: login, password, max: 5 });
  const masterKeyFile = resolve(mkdtempSync(resolve(tmpdir(), "wf-key-")), "master.key");
  createKeyFile(masterKeyFile); // a department's page is its files
  site = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile });
  base = `http://127.0.0.1:${await site.listen(0)}`;
  const company = async (id: string) => {
    await api.owner("ws_owner_create_company", "owner", id, `Company ${id}`);
    const token = randomBytes(32).toString("base64url");
    await api.owner("ws_owner_invite_admin", "owner", id, `boss@${id}.test`, "Boss", tokenHash(token));
    return person(id, `boss@${id}.test`, token);
  };
  boss = await company("acme");
  other = await company("beta");
  const invited = await boss.act("/people/invite", { email: "sam@acme.test", name: "Sam" });
  sam = await person("acme", "sam@acme.test", /\/invite\/([A-Za-z0-9_-]{43})/.exec(invited.text)![1]!);
  dir = await mkdtemp(join(tmpdir(), "wf-stop-"));
  const clients = new ClientRegistry();
  const host = await buildHost(db.pool, clients);
  runner = new TestRunner({ pool: db.pool, host, clients });
  console_ = new ConsoleServer({ pool: db.pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner });
  consoleBase = `http://127.0.0.1:${await console_.listen(0)}`;
  owner = new ConsoleClient(consoleBase);
  expect(await owner.login("owner", PW)).toBe(303);
}, 90_000);
afterAll(async () => {
  await runner?.stop();
  await console_?.close();
  await site?.close();
  await pool?.end();
  await dropLogin(db.pool, login).catch(() => {});
  await db?.drop();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const banner = "<strong>Agents are stopped.</strong>";
const stopped = async (p: string) => (await db.pool.query(`SELECT wf.is_stopped($1) AS s`, [p])).rows[0].s as boolean;

describe("a company admin's switch", () => {
  it("only an admin sees or uses it; a forged or cross-site press does nothing", async () => {
    expect((await sam.get("/stop")).status).toBe(403);
    expect((await sam.act("/stop", { reason: "no" })).status).toBe(403);
    expect((await sam.act("/stop/start", { confirm: "yes" })).status).toBe(403);
    expect((await sam.get("/")).text).not.toContain('href="/stop"');
    expect((await boss.post("/stop", { _csrf: "wrong", reason: "x" })).status).toBe(403);
    expect((await boss.post("/stop", { _csrf: await boss.csrf(), reason: "x" }, { origin: "http://evil.test" })).status).toBe(403);
    expect((await new Browser().post("/stop", { reason: "x" })).status).toBe(401);
    expect(await stopped("acme")).toBe(false);
  });

  it("stops with a reason, shows the banner on every page, and starts again only when confirmed", async () => {
    expect((await boss.act("/stop", { reason: "" })).status).toBe(400);
    expect((await boss.act("/stop", { reason: "<b>odd</b> email" })).location).toBe("/stop");
    expect(await stopped("acme")).toBe(true);
    for (const path of ["/", "/account", "/people", "/changes", "/guide", "/stop", "/d/sales"]) {
      const text = (await boss.get(path)).text;
      expect(text, path).toContain(banner);
      expect(text, path).toContain("&lt;b&gt;odd&lt;/b&gt; email");
      expect(text, path).not.toContain("<b>odd</b>");
    }
    // Staff see it too, without the reason; another company sees nothing.
    const theirs = (await sam.get("/")).text;
    expect(theirs).toContain(banner);
    expect(theirs).not.toContain("odd");
    expect((await other.get("/")).text).not.toContain(banner);
    expect((await boss.act("/stop/start", {})).status).toBe(400);
    expect(await stopped("acme")).toBe(true);
    expect((await boss.act("/stop/start", { confirm: "yes", note: "checked" })).location).toBe("/stop");
    expect(await stopped("acme")).toBe(false);
    expect((await boss.get("/")).text).not.toContain(banner);
    expect((await boss.get("/changes")).text).toContain("Started the agents again");
  });

  it("when the switch cannot be read the page says so instead of looking normal", async () => {
    await db.pool.query(`REVOKE EXECUTE ON FUNCTION wf.ws_stop_status(text) FROM wf_member`);
    try {
      expect((await sam.get("/")).text).toContain("cannot be checked");
    } finally {
      await db.pool.query(`GRANT EXECUTE ON FUNCTION wf.ws_stop_status(text) TO wf_member`);
    }
  });
});

describe("the owner's switch in the operator console", () => {
  it("stops one company or everything, puts a banner on every console page, and starts only when START is typed", async () => {
    const page = await owner.get("/stop");
    expect(page.text).toContain('<option value="acme">');
    expect((await owner.post("/stop/set", { project: "no-such", reason: "x" })).status).toBe(404);
    expect((await owner.post("/stop/set", { project: "acme", reason: "x" }, { csrf: "forged" })).status).toBe(403);
    expect((await new ConsoleClient(consoleBase).post("/stop/set", { project: "", reason: "x" }, { csrf: "forged" })).status).toBe(401);
    expect(await stopped("acme")).toBe(false);
    expect((await owner.post("/stop/set", { project: "", reason: "bad update" })).status).toBe(303);
    expect(await stopped("anything")).toBe(true);
    expect((await owner.post("/stop/set", { project: "", reason: "again" })).status).toBe(409);
    for (const path of ["/", "/runs", "/costs", "/alerts", "/clients", "/stop"]) {
      const r = await owner.get(path);
      expect(r.text, path).toContain("<strong>Agents are stopped</strong>");
    }
    // The company cannot start what the owner stopped, by button or by hand.
    expect((await boss.get("/stop")).text).toContain("Only the owner can start them again");
    expect((await boss.act("/stop/start", { confirm: "yes" })).status).toBe(403);
    expect(await stopped("acme")).toBe(true);
    expect((await owner.post("/stop/start", { project: "", level: "owner", note: "", confirm: "yes" })).status).toBe(400);
    expect(await stopped("acme")).toBe(true);
    expect((await owner.post("/stop/start", { project: "", level: "owner", note: "fixed", confirm: "START" })).status).toBe(303);
    expect(await stopped("acme")).toBe(false);
    expect((await owner.get("/")).text).not.toContain("<strong>Agents are stopped</strong>");
    const audit = (await db.pool.query(`SELECT action FROM wf.audit_log WHERE action IN ('console:agents_stop', 'console:agents_start') ORDER BY id`)).rows.map((r) => r.action);
    expect(audit).toEqual(["console:agents_stop", "console:agents_start"]);
  });
});
