import { existsSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { createKeyFile } from "../../../src/workspace/file-crypto.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { adminConfig, freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { calls, files } from "../../../test/db/workspace-helpers.ts";
import { townFiles } from "../../town-files.ts";

/**
 * Repeated work in a real browser (ADR-0087): the agent walks up in the town with its plan, the card opens,
 * the press makes a real standing job, and "Never" keeps it away. Made-up data only. Playwright is taken as
 * in town-browser.test.ts; without it these are skipped.
 */
const where = process.env.WF_PLAYWRIGHT ?? join(dirname(process.execPath), "../lib/node_modules/playwright");
const playwright = existsSync(where) ? (createRequire(import.meta.url)(where) as { chromium: { launch(o?: object): Promise<any> } }) : null;
const PW = "a long test password";

describe.skipIf(!playwright)("repeated work in a real browser", () => {
  let db: TestDb, pool: pg.Pool, site: WorkspaceServer, browser: any, dir: string, base: string;
  let api: ReturnType<typeof calls>;
  let meera: string;

  beforeAll(async () => {
    db = await freshDb();
    api = calls(db.pool);
    pool = new pg.Pool({ ...adminConfig(), database: db.name, max: 4, options: "-c role=wf_member" });
    pool.on("error", () => {});
    dir = await mkdtemp(join(tmpdir(), "wf-repeats-browser-"));
    createKeyFile(join(dir, "master.key"));
    site = new WorkspaceServer({ pool, passwords: { hash: hashPassword, verify: verifyPassword }, masterKeyFile: join(dir, "master.key"), town: townFiles() });
    base = `http://127.0.0.1:${await site.listen(0, "127.0.0.1")}`;
    const hash = await hashPassword(PW);
    await api.owner("ws_owner_create_company", "owner", "acme", "Acme Traders");
    await api.owner("ws_owner_invite_admin", "owner", "acme", "boss@acme.test", "Boss", tokenHash("boss"));
    await api.member("ws_invite_accept", tokenHash("boss"), hash);
    const boss = await api.signIn("acme", "boss@acme.test");
    await api.member("ws_invite_user", boss, "meera@acme.test", "Meera", ["finance"], false, tokenHash("meera"));
    await api.member("ws_invite_accept", tokenHash("meera"), hash);
    meera = await api.signIn("acme", "meera@acme.test");
    const id = (await api.member("ws_me", meera)).userId;
    const file = await files(api).add(meera, "finance", "payments.xlsx");
    await db.pool.query(`INSERT INTO wf.ws_ai_keys (company, key_version, nonce, sealed, last4, set_by) VALUES ('acme', 1, decode(repeat('00', 12), 'hex'), decode(repeat('ab', 40), 'hex'), 'Zq9x', $1)`, [id]);
    await db.pool.query(`UPDATE wf.ws_files SET added_at = clock_timestamp() - interval '30 days' WHERE id = $1`, [file]);
    for (const [question, days] of [["Which customers have not paid?", [21, 14, 7, 1]], ["List the suppliers we must pay", [20, 13, 6]]] as const) {
      for (const d of days) {
        const ask = (await api.member("ws_ask_role", meera, "finance", question)) as string;
        await db.pool.query(`UPDATE wf.ws_asks SET state = 'done', created_at = clock_timestamp() - $2 * interval '1 day' WHERE id = $1`, [ask, d]);
        await db.pool.query(`UPDATE wf.ws_jobs SET state = 'done' WHERE ask_id = $1`, [ask]);
        const e = (await db.pool.query(`INSERT INTO wf.ws_errands (company, maker, ref, department, state) VALUES ('acme', 'ask', $1, 'finance', 'delivered') RETURNING id`, [`${ask}/0`])).rows[0].id;
        await db.pool.query(
          `INSERT INTO wf.ws_results (company, department, errand_id, admins_only, kind, title, answer, saving, next_step, sources, sections, agent, level, made_at, status, opened_at)
           VALUES ('acme', 'finance', $1, false, 'list', 'A list', 'Five.', 's', 'n', '[{"label": "payments.xlsx"}]', '[]', 'a', 'entry', now(), 'accepted', now())`, [e]);
      }
    }
    browser = await playwright!.chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  }, 120_000);
  afterAll(async () => {
    await browser?.close();
    await site?.close();
    await pool?.end();
    await db?.drop();
    if (dir) await rm(dir, { recursive: true, force: true });
  });

  it("walks up with the plan, opens the card, takes over on one press, and keeps \"Never\" away", async () => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    const problems: string[] = [];
    page.on("console", (m: any) => { if (m.type() === "error" || /Content Security Policy/i.test(m.text())) problems.push(m.text()); });
    page.on("pageerror", (e: Error) => problems.push(e.message));
    await page.goto(`${base}/login`);
    await page.fill('input[name="company"]', "acme");
    await page.fill('input[name="email"]', "meera@acme.test");
    await page.fill('input[name="password"]', PW);
    await page.click("button.go");
    await page.waitForURL(`${base}/`);
    await page.click('a[href="/town"]'); // from the desk (ADR-0098)
    await page.waitForURL(`${base}/town`);
    const ready = async () => {
      await page.waitForSelector("#hello.gone", { state: "attached", timeout: 90_000 });
      await page.evaluate(() => { (window as any).town.app.manual = true; });
    };
    const live = (seconds: number) => page.evaluate((s: number) => {
      const t = (window as any).town;
      for (let i = 0; i < s * 12; i++) t.sim.update(0.08, t.sim.time);
    }, seconds);
    const ana = () => page.evaluate(() => {
      const a = (window as any).town.sim.byId.ana;
      return { plan: a.plan ?? null, far: Math.hypot(a.pos.x + 8.6, a.pos.z - 51.6), says: a.say?.text ?? null };
    });
    await ready();
    await live(60);
    // She starts anywhere in the town and finishes what she is doing first: up to three minutes, but arrive she must.
    for (let i = 0; i < 6 && (await ana()).far >= 2; i++) await live(20);
    const there = await ana();
    expect(there.plan).toBe("You asked for this 4 times. Shall I take it over?");
    expect(there.says).toBe(there.plan);
    expect(there.far).toBeLessThan(2);
    expect(await page.$$eval(".need.plan", (a: any[]) => a.length)).toBe(1);
    expect(await page.textContent(".need.plan")).toContain("See the plan");
    // Clicking the agent's house button or the card: the card opens on its own page.
    await page.click(".need.plan");
    await page.waitForURL(/\/repeats\/[0-9a-f-]{36}$/);
    expect(await page.textContent("main")).toContain("The whole plan");
    for (const name of ["needed", "quick", "cheap"]) await page.check(`input[name="${name}"][value="yes"]`);
    await page.click("text=Save my answers");
    await page.click("text=Let the agent take it over");
    expect(await page.textContent("main")).toContain("has taken this over");
    expect((await db.pool.query(`SELECT question, every, ended_at FROM wf.ws_schedules`)).rows).toEqual([{ question: "Which customers have not paid?", every: "week", ended_at: null }]);

    // A week later the next card comes; "Never for this" keeps it away.
    await db.pool.query(`UPDATE wf.ws_repeats SET shown_at = clock_timestamp() - interval '8 days' WHERE shown_at IS NOT NULL`);
    await db.pool.query(`UPDATE wf.ws_repeat_people SET looked_at = NULL`);
    await page.goto(`${base}/news`);
    expect(await page.textContent("main")).toContain("List the suppliers we must pay");
    await page.click("text=Never for this");
    await db.pool.query(`UPDATE wf.ws_repeats SET shown_at = clock_timestamp() - interval '30 days' WHERE shown_at IS NOT NULL`);
    await db.pool.query(`UPDATE wf.ws_repeat_people SET looked_at = NULL`);
    await page.goto(`${base}/town`);
    await ready();
    await live(20);
    expect((await ana()).plan).toBeNull();
    expect(await page.$$eval(".need.plan", (a: any[]) => a.length)).toBe(0);
    expect(problems).toEqual([]);
    await context.close();
  }, 280_000);
});
