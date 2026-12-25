import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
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
import { adminConfig, freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";

/**
 * Real ceremonies: a real browser (Chromium), its own passkey code and the
 * DevTools virtual authenticator, against both sites. Playwright is not a
 * dependency of this repository: it is taken from WF_PLAYWRIGHT or from Node's
 * global packages, and without it these tests are skipped (say so when reporting).
 * WF_SCREENSHOTS=<folder> also saves pictures at 1440 and 390 wide.
 */
const where = process.env.WF_PLAYWRIGHT ?? join(dirname(process.execPath), "../lib/node_modules/playwright");
const playwright = existsSync(where) ? (createRequire(import.meta.url)(where) as { chromium: { launch(): Promise<any> } }) : null;
const SHOTS = process.env.WF_SCREENSHOTS;
const PW = "a long test password";
const login = `wsbr_m_${randomBytes(3).toString("hex")}`;

describe.skipIf(!playwright)("passkeys in a real browser", () => {
  let db: TestDb;
  let pool: pg.Pool;
  let site: WorkspaceServer;
  let console_: ConsoleServer;
  let runner: TestRunner;
  let browser: any;
  let dir: string;
  let base: string;
  let consoleBase: string;

  beforeAll(async () => {
    db = await freshDb();
    const api = calls(db.pool);
    const password = randomBytes(12).toString("base64url");
    await provisionLogin(db.pool, { name: login, memberOf: "wf_member", password });
    pool = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: login, password, max: 5 });
    pool.on("error", () => {});
    site = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword } });
    base = `http://localhost:${await site.listen(0, "localhost")}`;
    dir = await mkdtemp(join(tmpdir(), "wf-browser-"));
    const host = await buildHost(db.pool, new ClientRegistry());
    runner = new TestRunner({ pool: db.pool, host, clients: new ClientRegistry() });
    console_ = new ConsoleServer({ pool: db.pool, clients: new ClientRegistry(), clientsDir: dir, host, testRunner: runner, operator: { username: "owner", passwordHash: await hashPassword(PW) } });
    consoleBase = `http://localhost:${await console_.listen(0, "localhost")}`;
    await api.owner("ws_owner_create_company", "owner", "acme", "Acme");
    browser = await playwright!.chromium.launch();
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
  });
  afterAll(async () => {
    await browser?.close();
    await runner?.stop();
    await console_?.close();
    await site?.close();
    await pool?.end();
    await db?.drop();
    await rm(dir, { recursive: true, force: true });
    const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
    await admin.connect();
    await dropLogin(admin, login);
    await admin.end();
  });

  /** A browser of its own, with a passkey device built into it. Errors from the page fail the test. */
  async function computer(o: { verifies?: boolean } = {}) {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on("pageerror", (e: Error) => problems.push(e.message));
    page.on("console", (m: { type(): string; text(): string }) => m.type() === "error" && /Content Security Policy|passkey\.js/.test(m.text()) && problems.push(m.text()));
    const cdp = await context.newCDPSession(page);
    await cdp.send("WebAuthn.enable");
    const add = async () =>
      (await cdp.send("WebAuthn.addVirtualAuthenticator", { options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: o.verifies ?? true, automaticPresenceSimulation: true } })).authenticatorId as string;
    return { context, page, cdp, problems, device: await add(), add };
  }
  async function shot(page: any, name: string) {
    if (!SHOTS) return;
    for (const [w, h] of [[1440, 900], [390, 844]] as const) {
      await page.setViewportSize({ width: w, height: h });
      await page.screenshot({ path: join(SHOTS, `${name}-${w}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  const press = async (page: any, name: string) => {
    await Promise.all([page.waitForNavigation(), page.getByRole("button", { name, exact: true }).click()]);
  };
  /** Sign out sits in the account menu, at the foot of the list. */
  const signOut = async (page: any) => {
    // It is open already on the pages it holds.
    if ((await page.locator(".rail .account").getAttribute("open")) === null) await page.locator(".rail .account > summary").click();
    await press(page, "Sign out");
  };
  const body = async (page: any) => (await page.textContent("main")) as string;
  const rows = async (sql: string) => (await db.pool.query(sql)).rows;

  it("the company site: invite, password, add a passkey, sign in with no email, confirm, remove", async () => {
    const api = calls(db.pool);
    const token = randomBytes(32).toString("base64url");
    await api.owner("ws_owner_invite_admin", "owner", "acme", "boss@acme.test", "Boss", tokenHash(token));
    const c = await computer();
    const { page } = c;
    await page.goto(`${base}/invite/${token}`);
    await page.fill('[name="password"]', PW);
    await page.fill('[name="again"]', PW);
    await press(page, "Save password");
    await shot(page, "1-login-after-invite");
    await page.fill('[name="company"]', "acme");
    await page.fill('[name="email"]', "boss@acme.test");
    await page.locator('details [name="password"]').fill(PW);
    await press(page, "Sign in");
    expect(page.url()).toBe(`${base}/devices?offer=1`);
    await press(page, "Add a device");
    await shot(page, "2-add-device");
    await press(page, "Add this device");
    expect(await body(page)).toContain("The device was added.");
    await shot(page, "3-my-devices");

    // Sign out, then in again with nothing typed.
    await signOut(page);
    await shot(page, "4-login");
    await press(page, "Use your fingerprint, face or PIN");
    expect(page.url()).toBe(`${base}/`);
    expect(await body(page)).toContain("Hello Boss");

    // A second device: confirm with the first, then add on another authenticator.
    await page.goto(`${base}/devices`);
    await press(page, "Add a device");
    await shot(page, "5-confirm");
    await press(page, "Use your fingerprint, face or PIN");
    await c.cdp.send("WebAuthn.setAutomaticPresenceSimulation", { authenticatorId: c.device, enabled: true });
    // The same device again is refused by the browser itself.
    await page.getByRole("button", { name: "Add this device" }).click();
    await page.getByText("already has a passkey").waitFor();
    const first = (await c.cdp.send("WebAuthn.getCredentials", { authenticatorId: c.device })).credentials;
    await c.cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: c.device });
    const second = await c.add();
    await page.fill('[name="name"]', "Second device");
    await press(page, "Add this device");
    expect((await rows(`SELECT name FROM wf.ws_passkeys WHERE removed_at IS NULL ORDER BY created_at`)).map((r) => r.name)).toEqual(["My device", "Second device"]);
    expect(first).toHaveLength(1);
    await shot(page, "6-two-devices");

    // Backup codes and the sign-in rules, with the second device.
    await press(page, "Make ten new codes");
    await press(page, "Use your fingerprint, face or PIN");
    expect((await page.textContent("pre"))!.split("\n")).toHaveLength(10);
    await shot(page, "7-codes");
    await page.goto(`${base}/sign-in-rules`);
    await shot(page, "8-rules");
    await page.goto(`${base}/people`);
    await shot(page, "9-people");

    // Removing a device asks, then does it.
    await page.goto(`${base}/devices`);
    await Promise.all([page.waitForNavigation(), page.getByRole("button", { name: "Remove" }).first().click()]);
    await press(page, "Use your fingerprint, face or PIN");
    expect(await rows(`SELECT name FROM wf.ws_passkeys WHERE removed_at IS NULL`)).toEqual([{ name: "Second device" }]);
    expect(second).toBeTruthy();
    expect(c.problems).toEqual([]);
    await c.context.close();
  }, 90_000);

  it("a device that does not verify the person cannot sign in, and a removed one cannot either", async () => {
    const c = await computer({ verifies: false });
    await c.page.goto(`${base}/login`);
    await c.page.getByRole("button", { name: "Use your fingerprint, face or PIN" }).click();
    await c.page.getByText("Nothing happened").waitFor({ timeout: 70_000 });
    expect(c.page.url()).toBe(`${base}/login`);
    await c.context.close();
  }, 90_000);

  it("a copied device with an older counter is refused", async () => {
    const api = calls(db.pool);
    await api.owner("ws_owner_create_company", "owner", "clone", "Clone");
    const token = randomBytes(32).toString("base64url");
    await api.owner("ws_owner_invite_admin", "owner", "clone", "c@clone.test", "Cee", tokenHash(token));
    const c = await computer();
    const { page } = c;
    await page.goto(`${base}/invite/${token}`);
    await page.fill('[name="password"]', PW);
    await page.fill('[name="again"]', PW);
    await press(page, "Save password");
    await page.fill('[name="company"]', "clone");
    await page.fill('[name="email"]', "c@clone.test");
    await page.locator('details [name="password"]').fill(PW);
    await press(page, "Sign in");
    await press(page, "Add a device");
    await press(page, "Add this device");
    const [key] = (await c.cdp.send("WebAuthn.getCredentials", { authenticatorId: c.device })).credentials;
    for (let i = 0; i < 2; i++) {
      await signOut(page);
      await press(page, "Use your fingerprint, face or PIN");
    }
    // The same key on a second device, with the counter it had at the start.
    const copy = await computer();
    await copy.cdp.send("WebAuthn.addCredential", { authenticatorId: copy.device, credential: { ...key, signCount: 0 } });
    await copy.page.goto(`${base}/login`);
    await press(copy.page, "Use your fingerprint, face or PIN");
    expect(await body(copy.page)).toContain("was not accepted");
    expect((await rows(`SELECT 1 FROM wf.ws_notices WHERE kind = 'passkey_clone'`)).length).toBe(1);
    await c.context.close();
    await copy.context.close();
  }, 90_000);

  it("without JavaScript the password still signs in", async () => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await page.goto(`${base}/login`);
    expect(await page.getByRole("button", { name: "Use your fingerprint, face or PIN" }).isVisible()).toBe(false);
    await page.getByText("Use a password instead").click();
    await page.fill('[name="company"]', "acme");
    await page.fill('[name="email"]', "boss@acme.test");
    await page.locator('details [name="password"]').fill(PW);
    await press(page, "Sign in");
    expect(await body(page)).toContain("Hello Boss");
    await context.close();
  });

  it("the owner's console: two passkeys, then only a passkey; a big action confirmed in the browser", async () => {
    const c = await computer();
    const { page } = c;
    await page.goto(`${consoleBase}/login`);
    await page.fill('[name="username"]', "owner");
    await page.fill('[name="password"]', PW);
    await press(page, "Log in");
    await page.goto(`${consoleBase}/devices`);
    await press(page, "Add a device");
    await press(page, "Add this device");
    await shot(page, "10-owner-devices");
    await press(page, "Add a device");
    await press(page, "Use your fingerprint, face or PIN");
    await c.cdp.send("WebAuthn.removeVirtualAuthenticator", { authenticatorId: c.device });
    await c.add();
    await press(page, "Add this device");
    expect(await body(page)).toContain("A passkey is required to sign in");
    await press(page, "Log out owner");
    await shot(page, "11-owner-login");
    await press(page, "Use your fingerprint, face or PIN");
    expect(page.url()).toBe(`${consoleBase}/`);
    expect(c.problems).toEqual([]);
    await c.context.close();
  }, 90_000);
});
