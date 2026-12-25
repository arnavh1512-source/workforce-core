import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClientRegistry } from "../../../domains/shopify-bi/src/clients.ts";
import { hashPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { consoleLoginProblems } from "../../../domains/shopify-bi/src/console/db.ts";
import { buildHost } from "../../../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer } from "../../../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../../../domains/shopify-bi/src/console/test-runs.ts";
import { ConsoleClient } from "../../../domains/shopify-bi/test/db/console-helpers.ts";
import pg from "pg";
import { CONSOLE_ROLES, dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { adminConfig, freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { calls, fakePassword } from "../../../test/db/workspace-helpers.ts";
import { domainPages } from "../../pages.ts";

/** ADR-0042: the Companies pages, in the real console on a real console login (not a superuser). */
const PW = "correct horse battery staple";
const login = `wsop_${randomBytes(3).toString("hex")}`;
let db: TestDb, dir: string, pool: pg.Pool, runner: TestRunner, server: ConsoleServer, base: string;
let api: ReturnType<typeof calls>;

beforeAll(async () => {
  db = await freshDb();
  api = calls(db.pool);
  const password = randomBytes(24).toString("base64url");
  await provisionLogin(db.pool, { name: login, memberOf: CONSOLE_ROLES, password });
  pool = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: login, password, max: 5 });
  pool.on("error", () => {});
  dir = await mkdtemp(join(tmpdir(), "wf-ws-operator-"));
  const clients = new ClientRegistry();
  const host = await buildHost(pool, clients);
  runner = new TestRunner({ pool, host, clients });
  server = new ConsoleServer({ pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, pages: domainPages(pool, { workspaceUrl: "http://127.78.0.1:4810/" }) });
  base = `http://127.0.0.1:${await server.listen(0)}`;
});
afterAll(async () => {
  await runner?.stop();
  await server?.close();
  await pool?.end();
  await db?.drop();
  const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
  await admin.connect();
  await dropLogin(admin, login);
  await admin.end();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const signIn = async () => {
  const c = new ConsoleClient(base);
  expect(await c.login("owner", PW)).toBe(303);
  await c.get("/companies");
  return c;
};
const count = async (sql: string) => Number((await db.pool.query(`SELECT count(*) AS n FROM ${sql}`)).rows[0].n);
const inviteIn = (text: string) => /<pre>(http:[^<]+)<\/pre>/.exec(text)![1]!;
const tokenOf = (link: string) => link.split("/invite/")[1]!;

describe("Companies pages in the operator console", () => {
  it("run on the ordinary console login, and need the operator's session", async () => {
    expect(await consoleLoginProblems(pool)).toEqual([]);
    for (const path of ["/companies", "/companies/acme"]) expect((await new ConsoleClient(base).get(path)).status).toBe(303);
    for (const path of ["/companies", "/companies/acme/disable", "/companies/acme/invite-admin"]) expect((await new ConsoleClient(base).post(path, {})).status).toBe(401);
    expect((await (await signIn()).get("/")).text).toContain(`href="/companies"`);
  });

  it("create a company once, with the form token", async () => {
    const c = await signIn();
    expect((await c.post("/companies", { id: "acme", name: "Acme" }, { csrf: null })).status).toBe(403);
    expect((await c.post("/companies", { id: "acme", name: "Acme" }, { origin: "http://evil.example" })).status).toBe(403);
    expect(await count("wf.ws_companies")).toBe(0);
    expect((await c.post("/companies", { id: "acme", name: "Acme <b>Ltd</b>" })).status).toBe(303);
    expect((await c.post("/companies", { id: "acme", name: "Again" })).status).toBe(409);
    expect((await c.post("/companies", { id: "Bad Id", name: "x" })).status).toBe(400);
    const list = (await c.get("/companies")).text;
    expect(list).toContain("Acme &lt;b&gt;Ltd&lt;/b&gt;");
    expect(list).not.toContain("<b>Ltd");
    expect((await c.get("/companies/nope")).status).toBe(404);
  });

  it("shows of a company's AI money only the limit and the percent used (ADR-0059)", async () => {
    await db.pool.query(`INSERT INTO wf.usage_records (project_id, agent, model, input_tokens, output_tokens, cost_usd) VALUES ('acme', 'made-up-agent', 'claude-haiku-5-5', 1, 1, 12.3456)`);
    const page = (await (await signIn()).get("/companies/acme")).text;
    expect(page).toContain("monthly limit $100.00, 12% used this month");
    for (const not of ["12.34", "made-up-agent", "claude-haiku"]) expect(page, not).not.toContain(not);
  });

  it("make the first admin's link, cancel it, and never show the company's people", async () => {
    const c = await signIn();
    const first = await c.post("/companies/acme/invite-admin", { email: "typo@acme.test", name: "Typo" });
    const link = inviteIn(first.text);
    expect(link).toMatch(/^http:\/\/127\.78\.0\.1:4810\/invite\/[A-Za-z0-9_-]{43}$/);
    expect((await c.get("/companies/acme")).text).not.toContain("/invite/");
    expect((await c.post("/companies/acme/cancel-invite", { email: "typo@acme.test" })).status).toBe(303);
    await expect(api.member("ws_invite_accept", tokenHash(tokenOf(link)), fakePassword())).rejects.toMatchObject({ code: "WF156" });

    const real = inviteIn((await c.post("/companies/acme/invite-admin", { email: "boss@acme.test", name: "Boss" })).text);
    await api.member("ws_invite_accept", tokenHash(tokenOf(real)), fakePassword());
    const session = await api.signIn("acme", "boss@acme.test");
    await api.member("ws_invite_user", session, "staff@acme.test", "Staff", ["sales"], false, tokenHash("x"));
    const page = (await c.get("/companies/acme")).text;
    expect(page).toContain("boss@acme.test");
    for (const hidden of ["staff@acme.test", ">Staff<"]) expect(page).not.toContain(hidden);
    expect((await c.post("/companies/acme/invite-admin", { email: "me@operator.test", name: "Me" })).status).toBe(409);
    expect((await c.post("/companies/nope/invite-admin", { email: "a@b.co", name: "A" })).status).toBe(404);
  });

  it("make a reset link for a locked-out admin, with a reason, and say the company will see it", async () => {
    const c = await signIn();
    const boss = (await db.pool.query(`SELECT id FROM wf.ws_users WHERE email = 'boss@acme.test'`)).rows[0].id as string;
    const staff = (await db.pool.query(`SELECT id FROM wf.ws_users WHERE email = 'staff@acme.test'`)).rows[0].id as string;
    expect((await c.get("/companies/acme")).text).toContain(`href="/companies/acme/reset-link"`);
    for (const path of ["/companies", "/companies/acme"]) expect((await c.get(path)).text).not.toContain(staff);
    const page = (await c.get("/companies/acme/reset-link")).text;
    expect(page).toContain("The company will see this");
    expect(page).toContain(`value="${boss}"`);
    expect(page).toContain("boss@acme.test");
    for (const hidden of ["staff@acme.test", "Staff", staff]) expect(page).not.toContain(hidden);
    expect((await c.get("/companies/nope/reset-link")).status).toBe(404);
    expect((await new ConsoleClient(base).get("/companies/acme/reset-link")).status).toBe(303);

    const post = (fields: Record<string, string>, o?: { csrf?: string | null; origin?: string }) => c.post("/companies/acme/reset-link", { user: boss, reason: "forgot it", ...fields }, o);
    const links = () => count("wf.ws_invites");
    const before = await links();
    expect((await new ConsoleClient(base).post("/companies/acme/reset-link", { user: boss, reason: "x" })).status).toBe(401);
    expect((await post({}, { csrf: null })).status).toBe(403);
    expect((await post({}, { origin: "http://evil.example" })).status).toBe(403);
    expect((await post({ reason: "  " })).status).toBe(400);
    expect((await post({ user: staff })).status).toBe(404);
    expect((await post({ user: "nonsense" })).status).toBe(404);
    expect(await links()).toBe(before);

    const done = await post({ reason: `Forgot it <script>x</script>` });
    expect(done.status).toBe(200);
    expect(done.text).not.toContain("<script>x");
    const link = inviteIn(done.text);
    expect((await c.get("/companies/acme/reset-link")).text).not.toContain("/invite/");
    await api.member("ws_invite_accept", tokenHash(tokenOf(link)), fakePassword());
    const session = await api.signIn("acme", "boss@acme.test");
    const [, top] = await api.member("ws_list_changes", session, null);
    expect(top).toMatchObject({ action: "password_reset" });
    expect((await api.member("ws_my_notices", session)).map((n: { kind: string }) => n.kind).sort()).toEqual(["owner_reset", "password_reset"]);
    const audit = (await db.pool.query(`SELECT action, detail FROM wf.audit_log WHERE action IN ('console:company_reset_link', 'workspace_owner_reset_link')`)).rows;
    expect(audit).toHaveLength(2);
    expect(JSON.stringify(audit)).not.toMatch(/Forgot|@/);
    // The rule for inviting an admin is as before.
    expect((await c.post("/companies/acme/invite-admin", { email: "me@operator.test", name: "Me" })).status).toBe(409);
  });

  it("disable a company only when its id is typed: every session stops", async () => {
    const c = await signIn();
    const session = await api.signIn("acme", "boss@acme.test");
    expect((await c.post("/companies/acme/disable", { confirm: "acm" })).status).toBe(400);
    await api.member("ws_me", session);
    expect((await c.post("/companies/acme/disable", { confirm: "acme" }, { csrf: "x" })).status).toBe(403);
    expect((await c.post("/companies/acme/disable", { confirm: "acme" })).status).toBe(303);
    await expect(api.member("ws_me", session)).rejects.toMatchObject({ code: "WF150" });
    expect((await c.get("/companies/acme")).text).toContain("DISABLED");
    expect((await c.post("/companies/acme/enable", {})).status).toBe(303);
    await api.signIn("acme", "boss@acme.test");
    expect((await c.post("/companies/acme/enable", {})).status).toBe(409);
    const audit = (await db.pool.query(`SELECT action, detail FROM wf.audit_log WHERE action LIKE '%compan%'`)).rows;
    expect(audit.map((r) => r.action)).toEqual(expect.arrayContaining(["console:company_create", "console:company_disable", "workspace_company_disabled"]));
    expect(JSON.stringify(audit)).not.toContain("@");
  });
});
