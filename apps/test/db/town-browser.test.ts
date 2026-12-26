import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { adminConfig, freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { calls, files } from "../../../test/db/workspace-helpers.ts";
import { townFiles } from "../../town-files.ts";
import { cycle, DAYS } from "./town-season-cycle.ts";

/**
 * The town on the company site in a real browser (ADR-0083), with the real server. Made-up data only.
 * Playwright is not a dependency of this repository: it is taken from WF_PLAYWRIGHT or from Node's global
 * packages, and without it these tests are skipped (say so when reporting). The pictures are drawn in
 * software here, so the town is stepped by hand rather than waited for.
 */
const where = process.env.WF_PLAYWRIGHT ?? join(dirname(process.execPath), "../lib/node_modules/playwright");
const playwright = existsSync(where) ? (createRequire(import.meta.url)(where) as { chromium: { launch(o?: object): Promise<any> } }) : null;
const PW = "a long test password";
/** Words only the standalone demo town says. */
const MADE_UP = /demo|pretend|made[- ]up|example|OK, go ahead|Not now|Ask the town|Give .* something to do|Money check-up|Sales ledger/i;
const TITLE = "<img src=x onerror=alert(1)> leads";

describe.skipIf(!playwright)("the town in a real browser", () => {
  let db: TestDb;
  let pool: pg.Pool;
  let site: WorkspaceServer;
  let browser: any;
  let dir: string;
  let base: string;
  let api: ReturnType<typeof calls>;
  let boss: string;
  let bossId: string;

  beforeAll(async () => {
    db = await freshDb();
    api = calls(db.pool);
    pool = new pg.Pool({ ...adminConfig(), database: db.name, max: 4, options: "-c role=wf_member" });
    pool.on("error", () => {});
    dir = await mkdtemp(join(tmpdir(), "wf-town-browser-"));
    createKeyFile(join(dir, "master.key"));
    site = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: join(dir, "master.key"), town: townFiles() });
    base = `http://127.0.0.1:${await site.listen(0, "127.0.0.1")}`;
    const hash = await hashPassword(PW);
    for (const id of ["acme", "quiet"]) {
      await api.owner("ws_owner_create_company", "owner", id, `Company ${id}`);
      await api.owner("ws_owner_invite_admin", "owner", id, `boss@${id}.test`, "Boss", tokenHash(`boss-${id}`));
      await api.member("ws_invite_accept", tokenHash(`boss-${id}`), hash);
    }
    boss = await api.signIn("acme", "boss@acme.test");
    bossId = (await api.member("ws_me", boss)).userId;
    // A member of Sales, so that its file names are theirs to see in the town.
    await db.pool.query(`INSERT INTO wf.ws_memberships (user_id, company, department) VALUES ($1, 'acme', 'sales')`, [bossId]);
    await files(api).add(boss, "sales", "<b>price list<b>.txt");
    await db.pool.query(`INSERT INTO wf.ws_ai_keys (company, key_version, nonce, sealed, last4, set_by) VALUES ('acme', 1, decode(repeat('00', 12), 'hex'), decode(repeat('ab', 40), 'hex'), 'Zq9x', $1)`, [bossId]);
    browser = await playwright!.chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    await site?.close();
    await pool?.end();
    await db?.drop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  /** A browser of its own. Every word ever put on the screen is kept, and every complaint of the page. */
  async function computer(o: Record<string, unknown> = {}) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...o });
    await context.addInitScript(() => {
      const seen: string[] = ((window as any).seen = []);
      new MutationObserver((list) => { for (const m of list) for (const n of m.addedNodes) if (n.textContent && !/^(SCRIPT|STYLE)$/.test(n.nodeName)) seen.push(n.textContent); }).observe(document, { childList: true, subtree: true });
    });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on("console", (m: any) => { if (m.type() === "error" && !/status of 401/.test(m.text())) problems.push(m.text()); if (/Content Security Policy/i.test(m.text())) problems.push(m.text()); });
    page.on("pageerror", (e: Error) => problems.push(e.message));
    page.on("dialog", (d: any) => { problems.push(`dialog ${d.message()}`); void d.dismiss(); });
    const signIn = async (company: string) => {
      await page.goto(`${base}/login`);
      await page.fill('input[name="company"]', company);
      await page.fill('input[name="email"]', `boss@${company}.test`);
      await page.fill('input[name="password"]', PW);
      await page.click("button.go");
      await page.waitForURL(`${base}/`); // the desk, for everybody (ADR-0098); these tests are of somebody who chose the town
      await page.goto(`${base}/account`);
      await page.check('#start-choice input[value="town"]');
      await page.click("#start-choice button");
      await page.waitForURL(`${base}/account?saved=1`);
      await page.goto(`${base}/town?start`).catch((e: Error) => { if (!/interrupted|ERR_ABORTED/.test(e.message)) throw e; }); // it may send one on at once
    };
    return { context, page, problems, signIn };
  }
  const ready = async (page: any) => {
    await page.waitForSelector("#hello.gone", { state: "attached", timeout: 90_000 });
    await page.evaluate(() => { (window as any).town.app.manual = true; });
  };
  /** Lets the town live for a while, without drawing it. */
  const live = (page: any, seconds: number) => page.evaluate((s: number) => {
    const t = (window as any).town;
    for (let i = 0; i < s * 12; i++) { t.sim.update(0.08, t.sim.time); t.world.outcome.update(0.08, t.sim.time); if (i % 6 === 0) t.ui.update(0.5); }
  }, seconds);
  const read = async (page: any) => { await page.evaluate(() => (window as any).town.ui.refresh()); await page.waitForTimeout(150); };
  const state = (page: any) => page.evaluate(() => {
    const t = (window as any).town;
    return {
      live: t.sim.live, jobs: t.sim.jobs.filter((j: any) => !j.duty).map((j: any) => j.title), parcels: t.sim.roles.parcels.length,
      results: t.world.outcome.items.map((i: any) => [i.title, i.state]), sales: t.world.buildings.sales.busy, hr: t.world.buildings.hr.busy,
      remy: t.sim.byId.remy.desk, resting: t.sim.agents.filter((a: any) => a.rest).map((a: any) => a.id),
    };
  });
  const everSaid = async (page: any) => ((await page.evaluate(() => (window as any).seen)) as string[]).join("\n");

  it("shows a company with nothing going on as a town where nothing is made up, its agents resting without a key", async () => {
    const c = await computer();
    await c.signIn("quiet");
    await c.page.waitForURL(`${base}/town`);
    await ready(c.page);
    await live(c.page, 60);
    const s = await state(c.page);
    expect([s.live, s.jobs, s.parcels, s.results, s.sales, s.hr]).toEqual([true, [], 0, [], 0, 0]);
    expect(s.resting).toHaveLength(13);
    expect(await c.page.textContent(".begin")).toContain("Your agents are resting: there is no AI key yet.");
    expect(await c.page.$$eval(".begin li a", (a: any[]) => a.map((x) => x.getAttribute("href")))).toEqual(["/ai-key", "/drop", "/people"]);
    expect(await everSaid(c.page)).not.toMatch(MADE_UP);
    expect(c.problems).toEqual([]);
    await c.context.close();
  }, 180_000);

  it("shows real work in its building, carries the result to the Outcome hall, and writes markup as words", async () => {
    const c = await computer();
    await c.signIn("acme");
    await ready(c.page);
    expect((await state(c.page)).resting).toEqual([]);
    expect((await state(c.page)).sales).toBe(0);

    const ask = await api.member("ws_ask_role", boss, "sales", "which leads?");
    await db.pool.query(`UPDATE wf.ws_asks SET state = 'working', lease_until = now() + interval '1 hour' WHERE id = $1`, [ask]);
    await read(c.page);
    await live(c.page, 45);
    let s = await state(c.page);
    expect([s.sales > 0, s.hr, s.remy, s.jobs]).toEqual([true, 0, "sales", ["A request"]]);
    expect(await c.page.textContent('.chip[data-building="sales"] em')).toBe("1");

    // The keyboard reaches the same links: the building's button, then Tab.
    await c.page.focus('.chip[data-building="sales"]');
    await c.page.keyboard.press("Enter");
    await c.page.waitForSelector(".panel:not([hidden]) h2");
    await c.page.waitForFunction(() => document.activeElement?.tagName === "H2");
    await c.page.keyboard.press("Tab");
    await c.page.keyboard.press("Tab");
    expect(await c.page.evaluate(() => document.activeElement!.getAttribute("href"))).toBe("/d/sales");
    expect(await c.page.textContent(".panel")).toContain("Remy is working on 1 request.");
    expect(await c.page.textContent(".panel")).toContain("<b>price list<b>.txt");

    await db.pool.query(`UPDATE wf.ws_asks SET state = 'done', lease_until = NULL WHERE id = $1`, [ask]);
    const e = (await db.pool.query(`INSERT INTO wf.ws_errands (company, maker, ref, department, state) VALUES ('acme', 'ask', $1, 'sales', 'delivered') RETURNING id`, [`${ask}/0`])).rows[0].id;
    const result = (await db.pool.query(`INSERT INTO wf.ws_results (company, department, errand_id, admins_only, kind, title, answer, saving, next_step, sources, sections, agent, level, made_at)
      VALUES ('acme', 'sales', $1, false, 'text', $2, 'a', 'b', 'c', '[]', '[]', 'a', 'entry', now()) RETURNING id`, [e, TITLE])).rows[0].id;
    await read(c.page);
    expect((await state(c.page)).results).toEqual([[TITLE, "ready"]]);
    await live(c.page, 90);
    s = await state(c.page);
    expect([s.sales, s.results]).toEqual([0, [[TITLE, "delivered"]]]);
    await c.page.click(".panel .p-head button");
    await c.page.click('.chip[data-building="hall"]');
    expect(await c.page.getAttribute(`.panel a[href="/outcome/results/${result}"]`, "href")).toBeTruthy();
    expect(await c.page.textContent(".panel")).toContain(TITLE);
    expect(await c.page.$$("#ui img, #ui b b, #over img")).toEqual([]);

    // A winter's night, by the one way in; an unknown id does nothing.
    await c.page.evaluate(() => { const w = (window as any).town.world; w.setSeason({ season: "no-such-season" }); w.setSeason({ season: "winter", night: true }); w.update(0.1, 1); });
    expect(await c.page.evaluate(() => [!!(window as any).town.world.scene.getObjectByName("snow"), (window as any).town.world.night > 0.9])).toEqual([true, true]);
    await c.page.evaluate(() => (window as any).town.world.setSeason({ season: null, night: false }));
    expect(await c.page.evaluate(() => !!(window as any).town.world.scene.getObjectByName("snow"))).toBe(false);

    expect(await everSaid(c.page)).not.toMatch(MADE_UP);
    expect(await everSaid(c.page)).not.toMatch(/Zq9x|which leads/);
    expect(c.problems).toEqual([]);

    // Signed out elsewhere: the company's things leave the screen and one link remains.
    const [cookie] = (await c.context.cookies()).filter((x: any) => x.name === "wfw_session");
    await db.pool.query(`UPDATE wf.ws_sessions SET revoked_at = now() WHERE token_hash = $1`, [tokenHash(cookie.value)]);
    await read(c.page);
    expect(await c.page.textContent(".banner")).toContain("Sign in again");
    expect([await c.page.$$(".chip"), await c.page.$$(".need"), await c.page.$$(".head")]).toEqual([[], [], []]);
    await c.context.close();
  }, 300_000);

  it("wears every season and festival and takes it down again, with real work going on as before", async () => {
    const c = await computer();
    await c.signIn("acme");
    await ready(c.page);
    const ask = await api.member("ws_ask_role", boss, "sales", "which buyers?");
    await db.pool.query(`UPDATE wf.ws_asks SET state = 'working', lease_until = now() + interval '1 hour' WHERE id = $1`, [ask]);
    await read(c.page);
    await live(c.page, 45);
    const working = async () => [(await state(c.page)).remy, (await state(c.page)).sales > 0];
    expect(await working()).toEqual(["sales", true]);

    const days = await c.page.evaluate(cycle, DAYS);
    expect(days).toEqual(DAYS.map((d) => ({ name: d.name, done: true, left: [0, 0, 0, 0] })));
    expect(await working()).toEqual(["sales", true]);

    // Whoever has nothing to do joins in; whoever has work goes on working.
    await c.page.evaluate(() => (window as any).town.world.setSeason({ season: "autumn", festival: "navratri" }));
    await live(c.page, 40);
    const at = await c.page.evaluate(() => {
      const t = (window as any).town;
      return { dancing: t.sim.agents.filter((a: any) => a.label === "dancing garba").length, busy: t.sim.agents.filter((a: any) => a.label === "dancing garba" && (a.job || a.call)).length };
    });
    expect([at.dancing > 0, at.busy]).toEqual([true, 0]);
    expect(await working()).toEqual(["sales", true]);

    // By clicking alone: the lamp is lit with one click on it, and the finished moment comes.
    const point = await c.page.evaluate(() => {
      const t = (window as any).town;
      t.world.setSeason({ season: "autumn", festival: "diwali" });
      const thing = t.world.today();
      t.cam.flyTo(thing.pos.x, thing.pos.z, 40);
      for (let i = 0; i < 40; i++) t.cam.update(0.25);
      const v = thing.pos.clone().setY(thing.cue + 0.7).project(t.world.camera);
      return { x: ((v.x + 1) / 2) * innerWidth, y: ((1 - v.y) / 2) * innerHeight, done: thing.done };
    });
    expect(point.done).toBe(false);
    // A click on a person counts as one, so whoever stands around the lamp steps aside; on a slow machine a press
    // can last too long to be a click, so it is pressed again.
    for (let n = 0; n < 6 && !(await c.page.evaluate(() => (window as any).town.world.today().done)); n++) {
      await c.page.evaluate(() => { const t = (window as any).town, at = t.world.today().pos; for (const a of t.sim.agents) if (Math.hypot(a.pos.x - at.x, a.pos.z - at.z) < 12) a.pos.x += 24; });
      await c.page.waitForTimeout(300);
      await c.page.mouse.click(point.x, point.y);
      await c.page.evaluate(() => { const t = (window as any).town; for (let i = 0; i < 30; i++) t.world.update(0.1, 10_000 + i / 10); });
    }
    expect(await c.page.evaluate(() => { const t = (window as any).town; for (let i = 0; i < 30; i++) t.world.update(0.1, 20_000 + i / 10); return t.world.today().done; })).toBe(true);
    await c.page.evaluate(() => (window as any).town.world.setSeason({ season: null, festival: null }));

    expect(await everSaid(c.page)).not.toMatch(MADE_UP);
    expect(c.problems).toEqual([]);
    await db.pool.query(`UPDATE wf.ws_asks SET state = 'done', lease_until = NULL WHERE id = $1`, [ask]);
    await c.context.close();
  }, 300_000);

  it("opens the simple page by itself on a phone, with less movement asked, and without scripts", async () => {
    for (const [o, why] of [[{ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }, "phone"], [{ reducedMotion: "reduce" }, "motion"], [{ javaScriptEnabled: false }, "noscript"]] as const) {
      const c = await computer(o);
      await c.signIn("acme");
      await c.page.waitForURL(`${base}/?why=${why}`);
      expect(await c.page.textContent("body")).toContain("This is the simple page");
      await c.context.close();
    }
  }, 120_000);
});
