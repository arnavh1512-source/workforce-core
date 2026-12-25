import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ACTIVITIES } from "../../../src/workspace/look/activities.ts";
import { mainDay, momentAt, THEMES, type Festival, type Theme } from "../../../src/workspace/look/seasons.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { adminConfig, freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";

/**
 * Seasons and small fun in a real browser (ADR-0082). Playwright is not a dependency: it is
 * taken from WF_PLAYWRIGHT or Node's global packages, and without it these are skipped.
 */
const where = process.env.WF_PLAYWRIGHT ?? join(dirname(process.execPath), "../lib/node_modules/playwright");
const playwright = existsSync(where) ? (createRequire(import.meta.url)(where) as { chromium: { launch(): Promise<any> } }) : null;
const PW = "a long test password";
const SEASON_DAY: Record<string, string> = { winter: "2027-02-05", spring: "2027-03-05", summer: "2027-04-20", monsoon: "2027-07-05", autumn: "2027-11-20" };
const dayFor = (t: Theme) => SEASON_DAY[t] ?? mainDay(t as Festival, 2027)!;

describe.skipIf(!playwright)("seasons and small fun in a real browser", () => {
  const clock = { at: new Date() };
  const company = `b${randomBytes(3).toString("hex")}`;
  let db: TestDb;
  let pool: pg.Pool;
  let site: WorkspaceServer;
  let browser: any;
  let base: string;
  const problems: string[] = [];
  beforeAll(async () => {
    db = await freshDb();
    const api = calls(db.pool);
    pool = new pg.Pool({ ...adminConfig(), database: db.name, max: 4, options: "-c role=wf_member" });
    pool.on("error", () => {});
    await api.owner("ws_owner_create_company", "owner", company, "Made-up Traders");
    const invite = tokenHash("meera");
    await api.owner("ws_owner_invite_admin", "owner", company, "meera@x.test", "Meera", invite);
    await api.member("ws_invite_accept", invite, await hashPassword(PW));
    site = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, now: () => clock.at });
    base = `http://127.0.0.1:${await site.listen(0, "127.0.0.1")}`;
    browser = await playwright!.chromium.launch();
  });
  afterAll(async () => {
    await browser?.close();
    await site?.close();
    await pool?.end();
    await db?.drop();
  });

  async function signedIn(o: Record<string, unknown> = {}) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, ...o });
    const page = await context.newPage();
    page.on("console", (m: any) => m.type() === "error" && problems.push(m.text()));
    page.on("pageerror", (e: Error) => problems.push(e.message));
    await page.goto(`${base}/login`);
    await page.fill('input[name="company"]', company);
    await page.fill('input[name="email"]', "meera@x.test");
    await page.fill('input[name="password"]', PW);
    await page.click('button:has-text("Sign in")');
    await page.waitForURL(`${base}/`);
    return { context, page };
  }
  const wider = (page: any): Promise<number> => page.evaluate(() => (globalThis as any).document.documentElement.scrollWidth - (globalThis as any).document.documentElement.clientWidth);

  it("every season's and festival's activity reaches its end, by clicking alone", async () => {
    const { context, page } = await signedIn({ reducedMotion: "reduce" });
    for (const theme of THEMES) {
      clock.at = new Date(`${dayFor(theme)}T11:00:00+05:30`);
      expect(momentAt(clock.at).theme, theme).toBe(theme);
      await page.goto(base);
      const panel = page.locator("details.break");
      expect(await panel.getAttribute("open"), `${theme} is folded`).toBeNull();
      await panel.locator("summary").click();
      const end = panel.locator(".endline");
      expect(await end.isVisible(), `${theme} not yet`).toBe(false);
      for (const label of await panel.locator(".steps label").all()) await label.click();
      expect(await end.isVisible(), theme).toBe(true);
      expect(await end.textContent()).toBe(ACTIVITIES[theme].end);
      const opacity = (selector: string) => panel.locator(selector).evaluateAll((els: any[]) => els.map((e) => (globalThis as any).getComputedStyle(e).opacity));
      if (theme !== "uttarayan") expect(new Set(await opacity(".p")), `${theme} drawn`).toEqual(new Set(["1"]));
      await panel.locator('button[type="reset"]').click();
      expect(await end.isVisible(), `${theme} starts again`).toBe(false);
    }
    await context.close();
    expect(problems).toEqual([]);
  }, 120_000);

  it("moves where movement is wanted, is still where it is not, and never scrolls sideways on a phone", async () => {
    clock.at = new Date("2027-01-05T11:00:00+05:30");
    for (const [motion, moves] of [["no-preference", true], ["reduce", false]] as const) {
      const { context, page } = await signedIn({ reducedMotion: motion });
      const strip = page.locator(".town-strip");
      const one = await strip.screenshot();
      await page.waitForTimeout(1000);
      expect(one.equals(await strip.screenshot()), motion).toBe(!moves);
      await context.close();
    }
    const { context, page } = await signedIn({ viewport: { width: 390, height: 844 } });
    for (const path of ["/", "/account", "/news"]) {
      await page.goto(base + path);
      expect(await wider(page), path).toBeLessThanOrEqual(0);
    }
    await context.close();
    expect(problems).toEqual([]);
  });
});
