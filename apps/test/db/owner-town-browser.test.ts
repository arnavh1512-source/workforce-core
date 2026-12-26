import { randomBytes } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ClientRegistry } from "../../../domains/shopify-bi/src/clients.ts";
import { hashPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { buildHost } from "../../../domains/shopify-bi/src/console/host-builder.ts";
import { ConsoleServer } from "../../../domains/shopify-bi/src/console/server.ts";
import { TestRunner } from "../../../domains/shopify-bi/src/console/test-runs.ts";
import { CONSOLE_ROLES, dropLogin, provisionLogin } from "../../../src/db/logins.ts";
import { checkFeedback } from "../../../src/feedback/owner.ts";
import { adminConfig, freshDb, tcpTarget, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";
import { domainPages } from "../../pages.ts";
import { cycle, DAYS } from "./town-season-cycle.ts";

/**
 * The owner's town in a real browser (ADR-0084), with the real console. Made-up companies only. Playwright is taken
 * from WF_PLAYWRIGHT or Node's global packages; without it these tests are skipped (say so when reporting).
 * The pictures are drawn in software here, so the town is stepped by hand.
 */
const where = process.env.WF_PLAYWRIGHT ?? join(dirname(process.execPath), "../lib/node_modules/playwright");
const playwright = existsSync(where) ? (createRequire(import.meta.url)(where) as { chromium: { launch(o?: object): Promise<any> } }) : null;
const PW = "a long test password";
/** Words only the standalone demo town, or something that acts, would say. */
const MADE_UP = /Sunny Side|Blue Kettle|Marigold|Nook and Page|Example data|made[- ]up|demo|₹|Ask the town|\bApprove\b|Not now|Remove this building|New company name|planned|Agent Maker|\bMaker\b|workshop/i;
const HOSTILE = "<img src=x onerror=alert(1)> Ltd";

describe.skipIf(!playwright)("the owner's town in a real browser", () => {
  const login = `otb_${randomBytes(3).toString("hex")}`;
  let db: TestDb, pool: pg.Pool, dir: string, runner: TestRunner, server: ConsoleServer, base: string, browser: any;
  let api: ReturnType<typeof calls>, lotus: Awaited<ReturnType<ReturnType<typeof calls>["company"]>>;

  beforeAll(async () => {
    db = await freshDb();
    api = calls(db.pool);
    const password = randomBytes(24).toString("base64url");
    await provisionLogin(db.pool, { name: login, memberOf: CONSOLE_ROLES, password });
    pool = new pg.Pool({ ...(await tcpTarget()), database: db.name, user: login, password, max: 6 });
    pool.on("error", () => {});
    dir = mkdtempSync(join(tmpdir(), "wf-owner-town-browser-"));
    const clients = new ClientRegistry();
    const host = await buildHost(pool, clients);
    runner = new TestRunner({ pool, host, clients });
    server = new ConsoleServer({ pool, clients, clientsDir: dir, operator: { username: "owner", passwordHash: await hashPassword(PW) }, host, testRunner: runner, pages: domainPages(pool) });
    base = `http://127.0.0.1:${await server.listen(0)}`;
    browser = await playwright!.chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    await runner?.stop();
    await server?.close();
    await pool?.end();
    await db?.drop();
    const admin = new pg.Client({ ...adminConfig(), database: "postgres" });
    await admin.connect();
    await dropLogin(admin, login);
    await admin.end();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  async function computer(o: Record<string, unknown> = {}) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...o });
    await context.addInitScript(() => {
      const seen: string[] = ((window as any).seen = []);
      new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) if (n.textContent && !/^(SCRIPT|STYLE)$/.test(n.nodeName)) seen.push(n.textContent); }).observe(document, { childList: true, subtree: true });
    });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on("console", (m: any) => { if (m.type() === "error" || /Content Security Policy/i.test(m.text())) problems.push(m.text()); });
    page.on("pageerror", (e: Error) => problems.push(e.message));
    page.on("dialog", (d: any) => { problems.push(`dialog ${d.message()}`); void d.dismiss(); });
    const signIn = async () => {
      await page.goto(`${base}/login`);
      await page.fill('input[name="username"]', "owner");
      await page.fill('input[name="password"]', PW);
      await page.click('button:has-text("Log in")');
    };
    return { context, page, problems, signIn };
  }
  const ready = (page: any) => page.waitForSelector("#hello.gone", { state: "attached", timeout: 90_000 });
  /** The page again, stepped by hand. */
  const still = async (page: any) => { await page.goto(`${base}/town?manual`); await page.waitForFunction(() => (window as any).ready, null, { timeout: 90_000, polling: 200 }); };
  const read = async (page: any) => { await page.evaluate(() => (window as any).town.ui.poll()); await page.waitForTimeout(100); };
  /** Lets the town live for a while, without drawing it, then draws it once. */
  const live = (page: any, seconds: number) => page.evaluate((s: number) => {
    const t = (window as any).town;
    for (let i = 0; i < s * 10; i++) t.sim.update(0.1);
    t.step(0.05);
  }, seconds);
  const company = (page: any, id: string) => page.evaluate((id: string) => {
    const t = (window as any).town, c = t.sim.byId(id), h = t.world.houses.get(id), board = [...document.querySelectorAll("#over .name[data-state]")].find((e) => e.querySelector(".co-name")?.textContent === c?.name) as HTMLElement | undefined;
    return c ? { name: c.name, closed: !!c.closed, dim: !!h.dim, pop: h.pop, state: board?.dataset.state, label: board?.getAttribute("aria-label"), carriers: c.members.length } : null;
  }, id);
  const everSaid = async (page: any) => ((await page.evaluate(() => (window as any).seen)) as string[]).join("\n");

  it("is where the owner lands, and on the first day has one button to add a company", async () => {
    const c = await computer();
    await c.signIn();
    await c.page.waitForURL(`${base}/town`);
    await ready(c.page);
    expect(await c.page.textContent(".welcome")).toContain("Add your first company");
    expect(await c.page.getAttribute(".welcome a", "href")).toBe("/companies#add");
    expect(await c.page.isHidden(".head .add-co")).toBe(true);
    expect(await everSaid(c.page)).not.toMatch(MADE_UP);
    expect(c.problems).toEqual([]);
    await c.context.close();
  }, 180_000);

  it("shows real companies by their state, springs a new one up, carries new feedback, and writes markup as words", async () => {
    lotus = await api.company("lotus");
    await api.owner("ws_owner_create_company", "owner", "shut", "Shut Co");
    await api.owner("ws_owner_disable_company", "owner", "shut");
    await api.owner("ws_owner_create_company", "owner", "bare", HOSTILE);
    const c = await computer();
    await c.signIn();
    await ready(c.page);
    await still(c.page);
    await live(c.page, 3);
    expect(await company(c.page, "lotus")).toMatchObject({ state: "needs", label: "Company lotus, Needs you", closed: false, dim: false, carriers: 1, pop: 1 });
    expect(await company(c.page, "shut")).toMatchObject({ state: "closed", label: "Shut Co, Closed", closed: true, dim: true, carriers: 0 });
    expect(await company(c.page, "bare")).toMatchObject({ name: HOSTILE, state: "noadmin" });
    expect(await c.page.$$("#ui img, #over img")).toEqual([]);
    expect(await c.page.textContent('#over .name[data-state="noadmin"] small')).toBe("No admin yet");

    // A company added since the last look springs up.
    await api.owner("ws_owner_create_company", "owner", "fresh", "Fresh Co");
    await read(c.page);
    expect((await company(c.page, "fresh"))!.pop).toBe(0);
    await live(c.page, 2);
    await c.page.evaluate(() => { for (let i = 0; i < 12; i++) (window as any).town.step(0.1); });
    expect((await company(c.page, "fresh"))!.pop).toBe(1);

    // Real feedback: a small agent takes the letter over to Noct. Its words stay on its page.
    await api.member("ws_feedback_send", lotus.token, 2, "files", "Zyzzyva the upload page does not work at all");
    await read(c.page);
    const letters = () => c.page.evaluate(() => [...(window as any).town.sim.letters.values()].map((l: any) => l.status));
    expect(await letters()).toHaveLength(1);
    let carried = false;
    for (let i = 0; i < 60 && (await letters())[0] !== "queued"; i++) { await live(c.page, 4); carried ||= (await letters())[0] === "carried"; }
    expect([carried, (await letters())[0]]).toEqual([true, "queued"]);
    await c.page.click('.chip[data-chip="feedback"]');
    expect(await c.page.textContent(".panel")).toContain("Company lotus");
    expect(await c.page.getAttribute('.panel a.btn.go', "href")).toBe("/owner");
    // Checked on its page: it leaves the desk.
    await checkFeedback(pool, "owner");
    await read(c.page);
    expect(await letters()).toEqual([]);

    // The keyboard reaches a company: its button, then the panel's links.
    await c.page.click(".panel .p-head button");
    await c.page.focus('.chip[data-chip="lotus"]');
    await c.page.keyboard.press("Enter");
    await c.page.waitForFunction(() => document.activeElement?.tagName === "H2", null, { polling: 100 });
    expect(await c.page.textContent(".panel")).toContain("no AI key");
    expect(await c.page.getAttribute(".panel a.btn.go", "href")).toBe("/companies/lotus");

    // Winter by the one way in, shared with the company town.
    await c.page.evaluate(() => { const t = (window as any).town; t.world.setSeason({ season: "winter", night: true }); t.step(0.1); });
    expect(await c.page.evaluate(() => [!!(window as any).town.world.scene.getObjectByName("snow"), (window as any).town.world.night > 0.9])).toEqual([true, true]);

    expect(await everSaid(c.page)).not.toMatch(MADE_UP);
    expect(await everSaid(c.page)).not.toMatch(/Zyzzyva|boss@/);
    expect(c.problems).toEqual([]);

    // Signed out in another tab: the companies leave the screen and one link remains.
    await c.context.clearCookies();
    await read(c.page);
    expect(await c.page.textContent(".banner")).toContain("Sign in again");
    expect(await c.page.getAttribute(".banner a", "href")).toBe("/login");
    expect([await c.page.$$(".chip"), await c.page.$$(".need"), await c.page.$$(".head"), await c.page.$$("#over .name")]).toEqual([[], [], [], []]);
    expect(await c.page.evaluate(() => (window as any).town.sim.companies.length)).toBe(0);
    await c.context.close();
  }, 300_000);

  it("wears every season and festival on the town's own houses, and takes each down again", async () => {
    const c = await computer();
    await c.signIn();
    await ready(c.page);
    await still(c.page);
    await live(c.page, 3);
    await c.page.evaluate(() => (window as any).town.world.setSeason({ season: null, festival: null }));
    const days = await c.page.evaluate(cycle, DAYS);
    expect(days).toEqual(DAYS.map((d) => ({ name: d.name, done: true, left: [0, 0, 0, 0] })));
    expect(c.problems).toEqual([]);
    await c.context.close();
  }, 300_000);

  it("springs up a company that was added on its page in the same tab", async () => {
    const c = await computer();
    await c.signIn();
    await ready(c.page);
    await c.page.click(".head .add-co");
    await api.owner("ws_owner_create_company", "owner", "later", "Later Co");
    await still(c.page);
    expect((await company(c.page, "later"))!.pop).toBeLessThan(1);
    await c.context.close();
  }, 180_000);

  it("keeps the simple page one click away, and opens it by itself on a phone, with less movement asked, and without scripts", async () => {
    const c = await computer();
    await c.signIn();
    await ready(c.page);
    await c.page.click('.head a[href="/simple"]');
    await c.page.waitForURL(`${base}/simple`);
    await c.page.click('.view-slot a[href="/town"]');
    await ready(c.page);
    await c.context.close();
    for (const [o, why] of [[{ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, "phone"], [{ reducedMotion: "reduce" }, "motion"], [{ javaScriptEnabled: false }, "noscript"]] as const) {
      const d = await computer(o);
      await d.signIn();
      await d.page.waitForURL(`${base}/simple?why=${why}`);
      expect(await d.page.textContent("body")).toContain("Needs you");
      await d.context.close();
    }
    const nogl = await computer();
    await nogl.context.addInitScript(() => { const real = HTMLCanvasElement.prototype.getContext; (HTMLCanvasElement.prototype as any).getContext = function (kind: string, ...a: unknown[]) { return kind === "webgl2" ? null : (real as any).call(this, kind, ...a); }; });
    await nogl.signIn();
    await nogl.page.waitForURL(`${base}/simple?why=webgl`);
    await nogl.context.close();
  }, 240_000);
});
