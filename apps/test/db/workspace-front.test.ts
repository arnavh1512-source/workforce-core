import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { FRONT } from "../../../src/workspace/front-pages.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { adminConfig, freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";

/** The public front over HTTP and in a real browser (decision 52). Made-up data only. */
const where = process.env.WF_PLAYWRIGHT ?? join(dirname(process.execPath), "../lib/node_modules/playwright");
const playwright = existsSync(where) ? (createRequire(import.meta.url)(where) as { chromium: { launch(): Promise<any> } }) : null;
const PW = "a long test password";
const company = `secretco-${randomBytes(3).toString("hex")}`;
let db: TestDb;
let pool: pg.Pool;
let server: WorkspaceServer;
let base: string;

beforeAll(async () => {
  db = await freshDb();
  const api = calls(db.pool);
  pool = new pg.Pool({ ...adminConfig(), database: db.name, max: 4, options: "-c role=wf_member" });
  pool.on("error", () => {});
  await api.owner("ws_owner_create_company", "owner", company, "Hidden Trading House");
  const invite = tokenHash("meera");
  await api.owner("ws_owner_invite_admin", "owner", company, "meera@hidden.test", "Meera Hidden", invite);
  await api.member("ws_invite_accept", invite, await hashPassword(PW));
  server = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword } });
  base = `http://127.0.0.1:${await server.listen(0, "127.0.0.1")}`;
});
afterAll(async () => {
  await server?.close();
  await pool?.end();
  await db?.drop();
});

const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { redirect: "manual", headers });

describe("over HTTP", () => {
  it("serves every public page to anybody, under the same policy, naming no company", async () => {
    for (const page of FRONT) {
      const res = await get(page.path);
      const text = await res.text();
      expect(res.status, page.path).toBe(200);
      expect(res.headers.get("content-security-policy"), page.path).toBe("default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
      expect(res.headers.getSetCookie(), page.path).toEqual([]);
      expect(text).not.toMatch(/<script|noindex|secretco|Hidden Trading|Meera/i);
      for (const [, css] of text.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)) expect((await get(css!)).status, css).toBe(200);
    }
  });

  it("answers the same whether a company exists or not, and hides no signed-in page behind a public one", async () => {
    const answers = [];
    for (const q of [company, "nothing-here"]) answers.push(await (await get(`/contact?company=${q}`)).text());
    expect(answers[0]).toBe(answers[1]);
    const taken = (server as unknown as { signed: Array<{ method: string; path: RegExp }> }).signed;
    for (const page of FRONT.filter((p) => p.path !== "/")) expect(taken.filter((r) => r.path.test(page.path)), page.path).toEqual([]);
  });

  it("keeps every other page out of search engines", async () => {
    for (const path of ["/login", "/login/code", "/no-such-page", `/invite/${"z".repeat(43)}`]) {
      expect(await (await get(path)).text(), path).toContain('<meta name="robots" content="noindex">');
    }
    const signIn = await (await get("/login")).text();
    expect(signIn).toContain('No link yet? <a href="/ask-for-access">Ask for access</a>');
    expect(signIn).not.toContain("Owner&#39;s sign-in");
    expect(signIn).not.toContain("I run this site");
  });

  it("shows the public home without a cookie, takes one step for a link from elsewhere, and never two", async () => {
    expect(await (await get("/")).text()).toContain("In three lines");
    const from = { "sec-fetch-site": "cross-site" };
    const hop = await (await get("/", from)).text();
    expect(hop).toContain('content="0; url=/?hop=1"');
    expect(await (await get("/?hop=1", from)).text()).toContain("In three lines");
    for (const site of ["same-origin", "none"]) expect(await (await get("/", { "sec-fetch-site": site })).text(), site).not.toContain("hop=1");
    // A cookie that is no longer good still goes to sign in, as before.
    const stale = await get("/", { cookie: `wfw_session=${randomBytes(32).toString("base64url")}` });
    expect([stale.status, stale.headers.get("location")]).toEqual([303, "/login"]);
  });
});

describe.skipIf(!playwright)("in a real browser", () => {
  let browser: any;
  let elsewhere: Server;
  let mail: string;
  beforeAll(async () => {
    elsewhere = createServer((_req, res) => res.writeHead(200, { "content-type": "text/html" }).end(`<a href="${base}/">Open your dashboard</a>`));
    await new Promise<void>((r) => elsewhere.listen(0, "localhost", r));
    mail = `http://localhost:${(elsewhere.address() as { port: number }).port}/`; // another site than 127.0.0.1
    browser = await playwright!.chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
    elsewhere?.close();
  });

  it("a signed-in person who follows a link from another site lands in their dashboard", async () => {
    const context = await browser.newContext();
    const page = await context.newPage();
    const follow = async () => {
      await page.goto(mail);
      await page.click("a");
      await page.waitForLoadState("networkidle");
    };
    await follow();
    await page.waitForURL(`${base}/?hop=1`); // not signed in: one step, then the public home, and no loop
    expect(await page.locator("h2", { hasText: "In three lines" }).count()).toBe(1);

    await page.goto(`${base}/login`);
    await page.fill('input[name="company"]', company);
    await page.fill('input[name="email"]', "meera@hidden.test");
    await page.fill('input[name="password"]', PW);
    await page.click('button:has-text("Sign in")');
    await page.waitForURL(`${base}/`);
    const cookie = (await context.cookies()).find((c: any) => c.name === "wfw_session");
    expect(cookie.sameSite).toBe("Strict");
    await follow();
    await page.waitForURL(`${base}/?hop=1`);
    expect(await page.locator("h1").textContent()).toBe("Your desk");
    await context.close();
  });

  it("Try it moves on by keyboard and click, and nothing scrolls sideways on a phone", async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: "reduce" });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on("console", (m: any) => m.type() === "error" && problems.push(m.text()));
    await page.goto(`${base}/try`);
    expect(await page.locator(".stage-1").isVisible()).toBe(true);
    await page.click(".stage-1 .next");
    expect(await page.locator(".stage-2").isVisible()).toBe(true);
    expect(await page.locator(".stage-1").isVisible()).toBe(false);
    await page.locator("#try-2").focus();
    await page.keyboard.press("ArrowRight");
    expect(await page.locator(".stage-3").isVisible()).toBe(true);
    for (const p of FRONT) {
      await page.goto(base + p.path);
      expect(await page.evaluate(() => (globalThis as any).document.documentElement.scrollWidth - (globalThis as any).document.documentElement.clientWidth), p.path).toBeLessThanOrEqual(0);
    }
    expect(problems).toEqual([]);
    await context.close();
  });
});
