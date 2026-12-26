import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
import { calls, files } from "../../../test/db/workspace-helpers.ts";
import { domainPages } from "../../pages.ts";

/** ADR-0080: the owner's Companies pages in the real console, and what the company then sees on its site. */
const PW = "correct horse battery staple";
const logins = [`ocop_${randomBytes(3).toString("hex")}`, `ocws_${randomBytes(3).toString("hex")}`] as const;
let db: TestDb, dir: string, pool: pg.Pool, sitePool: pg.Pool, runner: TestRunner, server: ConsoleServer, site: WorkspaceServer, base: string, siteBase: string;
let api: ReturnType<typeof calls>;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  const connect = async (name: string, memberOf: readonly string[] | string) => {
    const password = randomBytes(24).toString("base64url");
    await provisionLogin(db.pool, { name, memberOf: memberOf as never, password });
    const p = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: name, password, max: 6 });
    p.on("error", () => {});
    return p;
  };
  pool = await connect(logins[0], CONSOLE_ROLES);
  sitePool = await connect(logins[1], "wf_member");
  dir = await mkdtemp(join(tmpdir(), "wf-owner-co-"));
  const clients = new ClientRegistry();
  const host = await buildHost(pool, clients);
  runner = new TestRunner({ pool, host, clients });
  createKeyFile(join(dir, "master.key"));
  site = new WorkspaceServer({ pool: sitePool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: join(dir, "master.key") });
  siteBase = `http://127.0.0.1:${await site.listen(0, "127.0.0.1")}`;
  server = new ConsoleServer({ pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, pages: domainPages(pool, { workspaceUrl: "http://127.78.0.1:4810/" }) });
  base = `http://127.0.0.1:${await server.listen(0)}`;
});
afterAll(async () => {
  await runner?.stop();
  await server?.close();
  await site?.close();
  await pool?.end();
  await sitePool?.end();
  await db?.drop();
  const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
  await admin.connect();
  for (const l of logins) await dropLogin(admin, l);
  await admin.end();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

const signIn = async () => {
  const c = new ConsoleClient(base);
  expect(await c.login("owner", PW)).toBe(303);
  await c.get("/companies");
  return c;
};
const count = async (sql: string) => Number((await db.pool.query(`SELECT count(*) AS n FROM ${sql}`)).rows[0].n);
const rows = async (sql: string) => (await db.pool.query(sql)).rows;

/** A browser of the company's own site. */
function browser() {
  const jar = new Map<string, string>();
  const send = async (method: string, path: string, body?: Array<[string, string]>) => {
    const res = await fetch(siteBase + path, { method, redirect: "manual", body: body ? new URLSearchParams(body).toString() : null,
      headers: { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; "), ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}) } });
    for (const c of res.headers.getSetCookie()) {
      const [k, v] = c.split(";")[0]!.split("=");
      if (v) jar.set(k!, v); else jar.delete(k!);
    }
    return { status: res.status, text: await res.text() };
  };
  const signIn = async (company: string, email: string) => {
    const token = /name="form_token" value="([^"]+)"/.exec((await send("GET", "/login")).text)![1]!;
    expect((await send("POST", "/login", [["form_token", token], ["company", company], ["email", email], ["password", PW]])).status).toBe(303);
  };
  return { get: (path: string) => send("GET", path), signIn };
}

const NEW = { name: "Acme Traders Pvt. Ltd.", id: "", kind: "pharma_supply", admin_name: "Asha <b>Rao</b>", admin_email: "asha@acme.test" };

describe("add a company in one short form", () => {
  it("shows the form with every department ticked, and no search box for few companies", async () => {
    const c = await signIn();
    const page = (await c.get("/companies")).text;
    expect(page).toContain("Add a company");
    expect((page.match(/name="department"/g) ?? []).length).toBe(13);
    expect((page.match(/name="department" value="[a-z_]+" checked/g) ?? []).length).toBe(13);
    expect(page).not.toContain("Find a company by name");
    expect(page).not.toMatch(/<script| style=/);
  });

  it("the suggest button fills the form back and makes nothing; no confirmation is asked for it", async () => {
    const c = await signIn();
    const res = await c.post("/companies", { ...NEW, suggest: "yes" });
    expect(res.status).toBe(200);
    expect(res.text).toContain('value="acme-traders-pvt-ltd"');
    expect(res.text).toContain('value="finance" checked');
    expect(res.text).not.toContain('value="legal" checked');
    expect(await count("wf.ws_companies")).toBe(0);
    expect((await c.post("/companies", { ...NEW, kind: "", suggest: "yes" })).status).toBe(400);
    expect((await c.post("/companies", { ...NEW, suggest: "yes" }, { csrf: null })).status).toBe(403);
  });

  it("makes the company, its departments and the link, shown once with a message to send", async () => {
    const c = await signIn();
    const bad = await c.post("/companies", { ...NEW });
    expect(bad.status).toBe(400); // admin given, no department ticked
    expect(bad.text).toContain("At least one department");
    expect(await count("wf.ws_companies")).toBe(0);
    const fields = { ...NEW, id: "acme", department: "finance" };
    expect((await c.post("/companies", fields, { csrf: null })).status).toBe(403);
    expect((await c.post("/companies", fields, { origin: "http://evil.example" })).status).toBe(403);
    const res = await c.post("/companies", fields);
    expect(res.status).toBe(200);
    const link = /(http:\/\/127\.78\.0\.1:4810\/invite\/[A-Za-z0-9_-]{43})/.exec(res.text)![1]!;
    expect(res.text).toContain("Hello Asha &lt;b&gt;Rao&lt;/b&gt;, your Workforce is ready.");
    expect(res.text).not.toContain("<b>Rao");
    expect(res.text).toContain("nothing to install");
    expect(res.text).toContain("next three steps");
    expect((await c.get("/companies/acme")).text).not.toContain("/invite/");
    expect((await rows(`SELECT slug FROM wf.ws_departments WHERE company = 'acme' AND off_at IS NULL ORDER BY position`)).map((r) => r.slug)).toEqual(["finance", "outcome"]);
    await api.member("ws_invite_accept", tokenHash(link.split("/invite/")[1]!), await hashPassword(PW));
    expect((await c.post("/companies", fields)).status).toBe(409);
    expect((await rows(`SELECT action FROM wf.audit_log WHERE action IN ('console:company_create', 'console:company_invite_admin')`)).length).toBe(2);
  });
});

describe("the company's page", () => {
  it("switches a department off with a reason, and the company's site no longer has it", async () => {
    const c = await signIn();
    await c.post("/companies", { id: "beta", name: "Beta" });
    const invite = tokenHash("beta-invite");
    await api.owner("ws_owner_invite_admin", "owner", "beta", "boss@beta.test", "Boss", invite);
    const boss = await api.accept(invite, "beta", "boss@beta.test");
    const sam = await api.person(boss, "sam", ["sales"]);
    await db.pool.query(`UPDATE wf.ws_users SET password_hash = $1 WHERE company = 'beta'`, [await hashPassword(PW)]);
    const session = await api.signIn("beta", "boss@beta.test");
    await files(api).add(session, "sales", "SECRETNAME.txt");
    await api.member("ws_feedback_send", session, 4, "files", "It is good.");
    const b = browser(), s = browser();
    await b.signIn("beta", "boss@beta.test");
    await s.signIn("beta", sam.email);
    expect((await s.get("/d/sales")).status).toBe(200);

    const page = (await c.get("/companies/beta")).text;
    expect(page).toContain("What they have been working on");
    expect(page).toContain("Nothing is deleted");
    expect(page).toContain("Ambrose does not read its files");
    expect(page).not.toContain("SECRETNAME");
    expect(page).toContain(`<a href="/owner">1 new feedback message</a>`);
    expect((await c.get("/companies")).text).toContain(`<a href="/owner">1 new feedback message</a>`);
    expect(page).not.toContain("sam@beta.test");
    const off = (fields: Record<string, string>, o?: { csrf?: string | null }) => c.post("/companies/beta/departments", { department: "sales", on: "no", reason: "not paid for", ...fields }, o);
    expect((await off({}, { csrf: null })).status).toBe(403);
    expect((await off({ reason: " " })).status).toBe(400);
    expect((await off({ department: "outcome" })).status).toBe(409);
    expect((await off({ department: "nope" })).status).toBe(404);
    expect((await off({ on: "maybe" })).status).toBe(400);
    expect((await off({})).status).toBe(303);
    expect((await off({})).status).toBe(409);
    expect((await new ConsoleClient(base).post("/companies/beta/departments", { department: "hr", on: "no", reason: "x" })).status).toBe(401);
    expect((await c.get("/companies/beta")).text).toContain("<strong>Off</strong>");

    expect((await s.get("/d/sales")).status).toBe(404);
    const home = (await s.get("/")).text;
    expect(home).toContain("Sales is switched off for now");
    expect(home).not.toContain('href="/d/sales"');
    for (const path of ["/", "/meet", "/outcome", "/people", "/business", "/goals", "/drop"]) {
      const text = (await b.get(path)).text;
      expect([path, text.includes('href="/d/sales'), text.includes('value="sales"')]).toEqual([path, false, false]);
    }
    expect((await b.get("/changes")).text).toContain("Switched a department off");
    expect((await b.get("/changes")).text).toContain("department: Sales");

    expect((await off({ on: "yes", reason: "paid" })).status).toBe(303);
    expect((await s.get("/d/sales")).status).toBe(200);
  });

  it("with Reports off, Ambrose's box and the reports form are gone", async () => {
    const c = await signIn();
    const b = browser();
    await b.signIn("beta", "boss@beta.test");
    expect((await b.get("/")).text).toContain('action="/ask"');
    await c.post("/companies/beta/departments", { department: "reports", on: "no", reason: "later" });
    expect((await b.get("/")).text).not.toContain('action="/ask"');
    const page = (await b.get("/reports")).text;
    expect(page).toContain("Reports is switched off");
    expect(page).not.toContain('action="/reports"');
  });
});

describe("the companies page", () => {
  it("has a card for each, those that need the owner first, with a plain word", async () => {
    const c = await signIn();
    const page = (await c.get("/companies")).text;
    expect(page).toContain("Needs you: no AI key");
    expect(page).toContain("Departments:</strong> Finance</p>");
    expect(page).not.toMatch(/SECRETNAME|sam@|<script| style=/);
    for (let i = 0; i < 9; i++) await api.owner("ws_owner_create_company", "owner", `many-${i}`, `Many ${i}`);
    await db.pool.query(`UPDATE wf.ws_companies SET disabled_at = clock_timestamp() WHERE project_id = 'many-0'`);
    const full = (await c.get("/companies")).text;
    expect(full).toContain("Find a company by name");
    expect(full).toContain("Needs you: no admin yet");
    expect(full.indexOf(">many-0<")).toBeGreaterThan(full.indexOf(">many-8<"));
    const found = (await c.get("/companies?q=ACME")).text;
    expect(found).toContain(">acme</a>");
    expect(found).not.toContain(">many-1</a>");
    expect((await c.get("/companies?q=%3Cscript%3E")).text).not.toContain("<script>");
  });
});
