import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { createServer, request, type Server } from "node:http";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadScene, SCENE_CSP } from "../../../src/console/scene.ts";
import { FRONT, MOVED } from "../../../src/workspace/front-pages.ts";
import { WorkspaceServer } from "../../../src/workspace/server.ts";
import { tokenHash } from "../../../src/workspace/store.ts";
import { hashPassword, verifyPassword } from "../../../domains/shopify-bi/src/console/auth.ts";
import { adminConfig, freshDb, type TestDb } from "../../../test/db/helpers.ts";
import { calls } from "../../../test/db/workspace-helpers.ts";
import { frontFiles } from "../../front-files.ts";

/** The public site over HTTP and in a real browser (decisions 52 and 54, ADR-0086). Made-up data only. */
const where = process.env.WF_PLAYWRIGHT ?? join(dirname(process.execPath), "../lib/node_modules/playwright");
const playwright = existsSync(where) ? (createRequire(import.meta.url)(where) as { chromium: { launch(options?: object): Promise<any> } }) : null;
const PW = "a long test password";
const company = `secretco-${randomBytes(3).toString("hex")}`;
let db: TestDb;
let pool: pg.Pool;
let server: WorkspaceServer;
let bare: WorkspaceServer;
let base: string;
let bareBase: string;
const STRICT = "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

beforeAll(async () => {
  db = await freshDb();
  const api = calls(db.pool);
  pool = new pg.Pool({ ...adminConfig(), database: db.name, max: 4, options: "-c role=wf_member" });
  pool.on("error", () => {});
  await api.owner("ws_owner_create_company", "owner", company, "Hidden Trading House");
  const invite = tokenHash("meera");
  await api.owner("ws_owner_invite_admin", "owner", company, "meera@hidden.test", "Meera Hidden", invite);
  await api.member("ws_invite_accept", invite, await hashPassword(PW));
  const passwords = { hash: hashPassword, verify: verifyPassword };
  server = new WorkspaceServer({ pool, passwords, frontFiles: frontFiles() });
  base = `http://127.0.0.1:${await server.listen(0, "127.0.0.1")}`;
  bare = new WorkspaceServer({ pool, passwords });
  bareBase = `http://127.0.0.1:${await bare.listen(0, "127.0.0.1")}`;
});
afterAll(async () => {
  await server?.close();
  await bare?.close();
  await pool?.end();
  await db?.drop();
});

const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { redirect: "manual", headers });

/** A path exactly as written: fetch would tidy "..". */
const raw = (path: string) => new Promise<{ status: number; body: string }>((done, failed) => {
  const u = new URL(base);
  request({ host: u.hostname, port: u.port, path, headers: { host: u.host } }, (res) => {
    let body = "";
    res.on("data", (d) => (body += d)).on("end", () => done({ status: res.statusCode!, body }));
  }).on("error", failed).end();
});

describe("over HTTP", () => {
  it("serves every public page to anybody, under the policy for our own files only, naming no company", async () => {
    for (const page of FRONT) {
      const res = await get(page.path);
      const text = await res.text();
      expect(res.status, page.path).toBe(200);
      expect(res.headers.get("content-security-policy"), page.path).toBe(SCENE_CSP);
      expect(SCENE_CSP).toContain("script-src 'self'; style-src 'self';");
      expect(res.headers.getSetCookie(), page.path).toEqual([]);
      expect(text).not.toMatch(/noindex|secretco|Hidden Trading|Meera/i);
      expect(text).not.toMatch(/<script(?![^>]*\ssrc="\/front\/)/);
      for (const [, css] of text.matchAll(/<link rel="stylesheet" href="([^"]+)">/g)) expect((await get(css!)).status, css).toBe(200);
    }
  });

  it("gives no page behind the sign-in, nor the sign-in page, a looser policy", async () => {
    for (const path of ["/login", "/no-such-page", `/invite/${"z".repeat(43)}`, "/town", "/account"]) {
      expect((await get(path)).headers.get("content-security-policy"), path).toBe(STRICT);
    }
  });

  it("sends the old addresses on", async () => {
    for (const [from, to, status] of MOVED) {
      const res = await get(from);
      expect([res.status, res.headers.get("location")], from).toEqual([status, to]);
      expect(res.headers.get("content-security-policy"), from).toBe(STRICT);
    }
  });

  it("serves a fixed list of files and nothing else, whatever the address says", async () => {
    const scene = loadScene("/front", frontFiles());
    for (const path of scene.paths) {
      const res = await get(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("content-type"), path).toMatch(/^(text\/javascript|text\/css|font\/woff2|image\/webp)/);
      expect(res.headers.getSetCookie(), path).toEqual([]);
    }
    for (const path of ["/front/", "/front/js/", "/front/js/pages.js", "/front/tools/stills.mjs", "/front/fonts/LICENSE.txt", "/front/town/live.js", "/front/town/data.js", "/front/js/../../front-files.ts", "/front/js/..%2f..%2ffront-files.ts", "/front/%2e%2e/%2e%2e/package.json", "/front/vendor/gsap.js", "/front/js/main.js%00", "/front//etc/passwd"]) {
      const res = await raw(path);
      expect(res.status === 200 && !res.body.startsWith("<!DOCTYPE"), path).toBe(false);
      expect(res.body, path).not.toMatch(/frontFiles\(\)|"dependencies"|root:x:/);
    }
  });

  it("without the public files, shows the words alone, with no script and the strict policy", async () => {
    for (const page of FRONT) {
      const res = await fetch(bareBase + page.path);
      expect(res.headers.get("content-security-policy"), page.path).toBe(STRICT);
      expect(await res.text(), page.path).not.toMatch(/<script|stylesheet|\/front\//);
    }
    expect((await fetch(`${bareBase}/front/js/main.js`)).status).toBe(404);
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
    expect(await (await get("/")).text()).toContain("An assistant that has read all your company");
    const from = { "sec-fetch-site": "cross-site" };
    const hop = await (await get("/", from)).text();
    expect(hop).toContain('content="0; url=/?hop=1"');
    expect(await (await get("/?hop=1", from)).text()).toContain("An assistant that has read all your company");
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
    browser = await playwright!.chromium.launch({ args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"] });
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
    expect(await page.locator("h1", { hasText: "An assistant that has read" }).count()).toBe(1);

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

  const open = async (options: Record<string, unknown> = {}, before?: () => void) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, ...options });
    const page = await context.newPage();
    const problems: string[] = [];
    const asked: string[] = [];
    page.on("console", (m: any) => m.type() === "error" && problems.push(m.text()));
    page.on("pageerror", (e: Error) => problems.push(e.message));
    page.on("request", (r: any) => asked.push(r.url()));
    if (before) await page.addInitScript(before);
    await page.goto(`${base}/`);
    return { context, page, problems, asked };
  };
  const CHAPTER_IDS = ["dawn", "ask", "work", "check", "answer", "departments", "ambrose", "night"];
  const time = (page: any) => page.evaluate(() => (globalThis as any).__front.time());

  it("the film reaches each chapter by scrolling and by its link, the answer card answers, and nothing is left behind", { timeout: 240_000 }, async () => {
    const { context, page, problems, asked } = await open();
    await page.waitForSelector(".stage.ready", { timeout: 120_000 });
    expect(await page.getAttribute("html", "class")).toContain("film");
    for (const [i, id] of CHAPTER_IDS.entries()) {
      await page.evaluate((id: string) => { const s = (globalThis as any).document.getElementById(id); (globalThis as any).scrollTo(0, s.offsetTop); }, id);
      await page.waitForFunction((i: number) => Math.abs((globalThis as any).__front.time() - i) < 0.05, i, { timeout: 30_000 });
    }
    for (const [i, id] of [...CHAPTER_IDS.entries()].reverse()) {
      await page.click(`.reel a[href="#${id}"]`);
      await page.waitForFunction((i: number) => (globalThis as any).document.documentElement.dataset.ch === String(i), i, { timeout: 60_000 });
      expect(await page.getAttribute(`.reel a[href="#${id}"]`, "aria-current")).toBe("step");
      await page.waitForFunction((id: string) => Number((globalThis as any).document.querySelector(`#${id} .words`).style.opacity) > 0.95, id, { timeout: 30_000 });
    }
    await page.click('.reel a[href="#answer"]');
    await page.waitForFunction(() => Math.abs((globalThis as any).__front.time() - 4.54) < 0.05, null, { timeout: 60_000 });
    for (const [label, said] of [["Accept", /^Accepted\./], ["Change it", /^Say what to change/], ["Not right", /^Marked as not right/]] as const) {
      await page.click(`.answer button:has-text("${label}")`);
      expect(await page.textContent(".answer .said")).toMatch(said);
    }
    expect(asked.filter((u) => !u.startsWith(base))).toEqual([]);
    expect(await time(page)).toBeGreaterThan(4);
    await page.evaluate(() => (globalThis as any).dispatchEvent(new (globalThis as any).PageTransitionEvent("pagehide", { persisted: false })));
    expect(await page.evaluate(() => (globalThis as any).__front.disposed && (globalThis as any).ScrollTrigger.getAll().length === 0)).toBe(true);
    expect(problems).toEqual([]);
    await context.close();
  });

  it("on a small laptop the six departments of the first screen are all there, with the town under them", { timeout: 120_000 }, async () => {
    for (const viewport of [{ width: 1280, height: 720 }, { width: 1024, height: 768 }]) {
      const { context, page, problems } = await open({ viewport });
      await page.waitForSelector(".stage.ready", { timeout: 60_000 });
      const [last, line] = await page.evaluate(() => { const d = (globalThis as any).document; return [d.querySelector(".glance").getBoundingClientRect().bottom, d.querySelector(".reel").getBoundingClientRect().top]; });
      expect(line - last, `${viewport.width}`).toBeGreaterThan(200);
      await page.hover('.glance [data-house="sales"]'); // its house answers, and nothing breaks
      await page.waitForTimeout(400);
      expect(problems).toEqual([]);
      await context.close();
    }
  });

  it("by keyboard: the skip link, every department, and the answer", { timeout: 240_000 }, async () => {
    const { context, page, problems } = await open();
    await page.waitForSelector(".stage.ready", { timeout: 120_000 });
    await page.keyboard.press("Tab");
    expect(await page.evaluate(() => (globalThis as any).document.activeElement.textContent)).toBe("Skip to the page");
    const reached = new Set<string>();
    for (let i = 0; i < 80 && reached.size < 13; i++) {
      await page.keyboard.press("Tab");
      const house = await page.evaluate(() => (globalThis as any).document.activeElement.closest(".depts li")?.dataset.house ?? null);
      if (!house) continue;
      reached.add(house);
      await page.waitForSelector(`.depts li[data-house="${house}"] .what`, { state: "visible" });
      if (house === "finance") await page.waitForFunction(() => Math.abs((globalThis as any).__front.time() - 5) < 0.7, null, { timeout: 30_000 });
    }
    expect(reached.size).toBe(13);
    await page.focus('.answer button:has-text("Accept")');
    await page.keyboard.press("Enter");
    expect(await page.textContent(".answer .said")).toMatch(/^Accepted\./);
    expect(problems).toEqual([]);
    await context.close();
  });

  it("shows one chapter's words at a time at 200 places down the page, and the last chapter's buttons clear of the progress line", { timeout: 240_000 }, async () => {
    for (const viewport of [{ width: 1280, height: 720 }, { width: 1366, height: 768 }]) {
      const { context, page, problems } = await open({ viewport });
      await page.waitForSelector(".stage.ready", { timeout: 120_000 });
      const worst = await page.evaluate(async () => {
        const g = globalThis as any, doc = g.document, words = [...doc.querySelectorAll(".words")];
        const end = doc.documentElement.scrollHeight - g.innerHeight, seen: number[] = [];
        for (let i = 0; i <= 200; i++) {
          g.scrollTo(0, (end * i) / 200);
          g.ScrollTrigger.update();
          g.ScrollTrigger.getAll().forEach((s: any) => s.getTween()?.progress(1)); // the film has caught up
          const shown = words.filter((w: any) => { const r = w.getBoundingClientRect(); return Number(w.style.opacity || 1) > 0.01 && r.bottom > 0 && r.top < g.innerHeight; });
          seen.push(shown.length);
        }
        return Math.max(...seen);
      });
      expect(worst).toBe(1);
      // every chapter's words, at rest, stand between the header and the progress line
      for (const id of CHAPTER_IDS.slice(1)) {
        await page.evaluate((id: string) => { const g = globalThis as any, s = g.document.getElementById(id); g.scrollTo(0, s.offsetTop + Math.max(0, s.offsetHeight - g.innerHeight) * 0.9); }, id);
        await page.waitForTimeout(200);
        const spare = await page.evaluate((id: string) => {
          const doc = (globalThis as any).document, words = doc.querySelector(`#${id} .words`).getBoundingClientRect();
          return Math.min(words.top - doc.querySelector(".head").getBoundingClientRect().bottom, doc.querySelector(".reel").getBoundingClientRect().top - words.bottom);
        }, id);
        expect(spare, `${id} at ${viewport.width}x${viewport.height}`).toBeGreaterThanOrEqual(0);
      }
      await page.click('.reel a[href="#night"]');
      await page.waitForFunction(() => (globalThis as any).document.documentElement.dataset.ch === "7", null, { timeout: 60_000 });
      await page.waitForTimeout(1200);
      const gap = await page.evaluate(() => {
        const doc = (globalThis as any).document;
        const lowest = Math.max(...[...doc.querySelectorAll("#night .words a, #night .words p")].map((e: any) => e.getBoundingClientRect().bottom));
        return doc.querySelector(".reel").getBoundingClientRect().top - lowest;
      });
      expect(gap, `${viewport.width}x${viewport.height}`).toBeGreaterThan(4);
      const small = await page.evaluate(() => [...(globalThis as any).document.querySelectorAll(".reel a")].filter((a: any) => { const r = a.getBoundingClientRect(); return r.width < 44 || r.height < 44; }).length);
      expect(small).toBe(0);
      expect(problems).toEqual([]);
      await context.close();
    }
  });

  it.each([
    ["less movement asked", { reducedMotion: "reduce" }, undefined, ".still"],
    ["less movement asked on a phone", { viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: "reduce" }, undefined, ".still"],
    ["no WebGL", {}, () => { (globalThis as any).HTMLCanvasElement.prototype.getContext = function () { return null; }; }, ".still"],
    ["no scripts", { javaScriptEnabled: false }, undefined, ".still"],
    ["no scripts on a phone", { viewport: { width: 390, height: 844 }, javaScriptEnabled: false }, undefined, ".still"],
    ["a phone", { viewport: { width: 390, height: 844 }, hasTouch: true }, undefined, ".scene"],
  ] as const)("with %s the same story is there without the film, all of it", { timeout: 120_000 }, async (_name, options, before, pictures) => {
    const { context, page, problems, asked } = await open(options, before);
    await page.waitForLoadState("networkidle");
    expect((await page.getAttribute("html", "class")) ?? "").not.toContain("film");
    for (const id of CHAPTER_IDS) {
      await page.locator(`#h-${id}`).scrollIntoViewIfNeeded();
      expect(await page.locator(`#h-${id}`).isVisible(), id).toBe(true);
      await expect.poll(() => page.locator(`#${id} .words`).evaluate((el: any) => Number((globalThis as any).getComputedStyle?.(el).opacity ?? 1))).toBe(1);
      for (const picture of await page.locator(`#${id} ${pictures} img`).all()) {
        await picture.scrollIntoViewIfNeeded();
        await expect.poll(() => picture.evaluate((i: any) => i.complete && i.naturalWidth), { message: id }).toBe(pictures === ".still" ? 1200 : 720);
      }
    }
    expect(await page.textContent(".question")).toBe("Which receivables are overdue, and from whom?");
    expect(await page.textContent('[data-ledger="work"] [data-total]')).toBe("₹38,25,000");
    expect(await page.locator(".depts li").count()).toBe(13);
    expect(asked.filter((u) => /three|gsap|film\.js|model/.test(u)), "no film is fetched").toEqual([]);
    expect(problems).toEqual([]);
    await context.close();
  });

  it("on a phone the header is one line and its menu opens without scripts, on the site and at the door", async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, javaScriptEnabled: false });
    const page = await context.newPage();
    for (const path of ["/", "/safety", "/login", "/ask-for-access"]) {
      await page.goto(base + path);
      const rows = await page.locator(".head .brand, .head .menu summary, .head .button").evaluateAll((list: any[]) => list.map((e) => Math.round(e.getBoundingClientRect().top + e.getBoundingClientRect().height / 2)));
      expect(Math.max(...rows) - Math.min(...rows), path).toBeLessThan(6);
      expect(await page.locator('.head .menu a[href="/safety"]').isVisible(), path).toBe(false);
      await page.click(".head .menu summary");
      expect(await page.locator('.head .menu a[href="/safety"]').isVisible(), path).toBe(true);
    }
    await context.close();
  });

  it("on a phone the layers move with the scroll, and Accept answers in the picture too", { timeout: 120_000 }, async () => {
    const { context, page, problems } = await open({ viewport: { width: 390, height: 844 }, hasTouch: true });
    const roof = () => page.locator(".scene-work .l-roof").evaluate((el: any) => el.style.transform);
    await page.locator(".scene-work").evaluate((el: any) => el.scrollIntoView());
    await page.waitForTimeout(400);
    const early = await roof();
    await page.mouse.wheel(0, 500);
    await expect.poll(roof).not.toBe(early);
    const colour = () => page.locator(".scene-answer .l-colour").evaluate((el: any) => (globalThis as any).getComputedStyle(el).opacity);
    expect(await colour()).toBe("0");
    await page.click('.answer button:has-text("Accept")');
    await expect.poll(colour).toBe("1");
    expect(problems).toEqual([]);
    await context.close();
  });

  it("nothing scrolls sideways on a narrow phone, on any public page", async () => {
    const context = await browser.newContext({ viewport: { width: 320, height: 640 } });
    const page = await context.newPage();
    for (const p of FRONT) {
      await page.goto(base + p.path);
      expect(await page.evaluate(() => (globalThis as any).document.documentElement.scrollWidth - (globalThis as any).document.documentElement.clientWidth), p.path).toBeLessThanOrEqual(0);
    }
    await context.close();
  });
});
