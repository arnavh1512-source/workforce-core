// The owner town's interface in a real browser: nothing may leave the screen, be cut off, or overlap, at every width,
// with 0 to 60 companies, long names and counts over 99, and at 125 and 150 percent browser zoom (the same screen,
// with that many fewer CSS pixels). Needs Playwright with Chromium, and the three.js build the page would fetch:
//   THREE_BUILD=/path/to/three/build  (PLAYWRIGHT=/path/to/playwright if it is not installed globally in /opt/node-tools)
// Without them the test is skipped. LAYOUT_WIDTHS=1440,390 runs part of it.
import { existsSync, readFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const apps = fileURLToPath(new URL("../../apps/", import.meta.url));
const require = createRequire(import.meta.url);
const PLAYWRIGHT = process.env.PLAYWRIGHT ?? "/opt/node-tools/node_modules/playwright";
const THREE = process.env.THREE_BUILD ?? fileURLToPath(new URL("../../node_modules/three/build", import.meta.url));
const ready = existsSync(PLAYWRIGHT) && existsSync(join(THREE, "three.module.min.js"));
const check = readFileSync(fileURLToPath(new URL("owner-town-layout.check.js", import.meta.url)), "utf8").replace(/^\/\/.*\n/gm, "");

const WIDTHS = (process.env.LAYOUT_WIDTHS ?? "1920,1440,1280,1024,760,390").split(",").map(Number);
const HEIGHT: Record<number, number> = { 1920: 1080, 1440: 900, 1280: 720, 1024: 768, 760: 900, 390: 844 };
const ZOOMS = (process.env.LAYOUT_ZOOMS ?? "1,1.25,1.5").split(",").map(Number);
const SEL = {
  parts: "#ui .chip, #ui .star, #ui .round, #ui .btn, #ui .field, #ui h1, #ui h2, #ui .counts li, #ui output, #ui input[type=range], #ui p.demo, #ui .poprows button, #over .name, #over .startag, #over .bub, #toast span",
  whole: ".chip .nm, .star, .btn, h1, .counts li, output, .name, .startag",
  boxes: "#ui .head, #ui .stars, #ui .clock, #ui .panel, #ui .chat, #ui .ok, #ui .pop, #ui .chip, #toast",
  floating: "#over .name, #over .startag, #over .bub",
  scrollers: ".p-body, .msgs, .poprows, .oks",
  nested: "#ui .head, #ui .clock", // on a phone the round buttons are part of the header card; their contents are still checked
};
const NAMES = ["Lotus Yoga Studio", "Cedar Hardware Store North", "Cedar Hardware Store South", "Twin Lakes Physiotherapy", "WWWWWWWWWWWWWWWWWWWWWWWWWWWW", "Harbour Lane Stationers", "The Extraordinarily Long Co X", "Internationalisation Partners"];

describe.skipIf(!ready)("the owner town's interface never overflows or overlaps", () => {
  let server: Server, browser: any, url = "";
  beforeAll(async () => {
    server = createServer((q, a) => {
      let path = (q.url ?? "/").split("?")[0]!; if (path.endsWith("/")) path += "index.html";
      try { const body = readFileSync(join(apps, path)); a.writeHead(200, { "content-type": { js: "text/javascript", css: "text/css", html: "text/html" }[path.split(".").pop()!] ?? "text/plain" }); a.end(body); }
      catch { a.writeHead(404); a.end(); }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${(server.address() as { port: number }).port}/owner-town/?manual&demo=0&cast=usual`;
    browser = await require(PLAYWRIGHT).chromium.launch({ args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"] });
  }, 60_000);
  afterAll(async () => { await browser?.close(); server?.close(); });

  for (const width of WIDTHS) for (const zoom of ZOOMS) {
    it(`${width} wide at ${zoom * 100}%`, async () => {
      const w = Math.round(width / zoom), h = Math.round((HEIGHT[width] ?? 900) / zoom), touch = width < 500;
      const context = await browser.newContext({ viewport: { width: w, height: h }, hasTouch: touch, isMobile: touch });
      const page = await context.newPage(), problems: string[] = [], errors: string[] = [];
      page.on("pageerror", (e: Error) => errors.push(e.message));
      await page.route("https://cdn.jsdelivr.net/**", (r: any) => r.fulfill({ path: join(THREE, r.request().url().split("/").pop()), contentType: "text/javascript" }));
      await page.route("https://fonts.**", (r: any) => r.abort());
      await page.goto(url); await page.waitForFunction("window.ready", null, { timeout: 60_000 });
      // the drawing itself is not looked at here
      await page.evaluate("town.renderer.render = () => {}");
      // measured where things end up, not on their way there
      await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
      const look = async (what: string) => {
        await page.evaluate("new Promise((done) => setTimeout(() => { town.step(0.05); town.step(0.001); setTimeout(() => { town.step(0.001); done(); }, 20); }, 20))");
        const found: string[] = await page.evaluate(`(${check})(${JSON.stringify(SEL)})`);
        problems.push(...found.map((f) => `${what}: ${f}`));
        const row = await page.evaluate("({ n: town.sim.companies.length, shown: document.querySelectorAll('.chip.co').length, small: [...document.querySelectorAll('.dock button')].filter((b) => b.getBoundingClientRect().height < 44 || b.getBoundingClientRect().width < 44).length, labels: [...document.querySelectorAll('.chip.co .nm')].map((e) => e.textContent) })");
        const broken: string[] = await page.evaluate("[...document.querySelectorAll('.dock .nm')].filter((e) => e.offsetParent && !e.textContent.includes('\u2026') && e.firstChild && [...e.textContent.matchAll(/\\S+/g)].some((m) => { const r = document.createRange(); r.setStart(e.firstChild, m.index); r.setEnd(e.firstChild, m.index + m[0].length); return r.getClientRects().length > 1; }) && e.textContent.split(' ').every((w) => w.length < 12)).map((e) => e.textContent)");
        if (broken.length) problems.push(`${what}: a word is broken in two in the bottom row: ${broken.join(" | ")}`);
        if (row.small) problems.push(`${what}: ${row.small} buttons in the bottom row are under 44 px`);
        if (new Set(row.labels).size !== row.labels.length) problems.push(`${what}: two company buttons read the same: ${row.labels.join(" | ")}`);
      };
      for (const count of [0, 1, 8, 30, 60]) {
        await page.evaluate(([count, names]: [number, string[]]) => {
          const town = (window as any).town, sim = town.sim;
          for (let i = sim.companies.length; i < count; i++) sim.ui.add((i < names.length ? names[i]! : names[i % names.length]!.slice(0, 24) + " " + i).slice(0, 28));
          // far more than 99 open letters, on the newest company and, past 99 companies' worth, in the sums
          const c = sim.companies.at(-1); if (c) for (let i = 0; i < 130; i++) sim.letters.set(`x${count}-${i}`, { id: `x${count}-${i}`, company: c.id, companyName: c.name, color: c.color, text: "A long enough message about the bills", theme: null, status: "trained", verdict: "clear", note: "" });
          town.app.setPaused(false); for (let i = 0; i < 12; i++) town.step(0.05, false); town.ui.refresh(); town.cam.home(); town.cam.snap();
        }, [count, NAMES] as [number, string[]]);
        await look(`${count} companies`);
        if (count !== 8 && count !== 60) continue;
        const press = async (chip: string) => { const b = page.locator(`[data-chip=${chip}]`); if (!(await b.count())) return false; await b.click(); return true; };
        if (await press("more")) { await look(`${count}, the More panel`); await page.keyboard.press("Escape"); }
        if (await press("owner")) { await look(`${count}, a panel`); await page.keyboard.press("Escape"); }
        if (await press("talk")) { await look(`${count}, the chat`); await page.keyboard.press("Escape"); }
        else if (await press("menu")) { await look(`${count}, the menu`); await page.keyboard.press("Escape"); }
        await page.locator(".setbtn").count().then(async (n: number) => { if (!n) return; await page.locator(".setbtn").click(); await look(`${count}, settings`); await page.keyboard.press("Escape"); });
      }
      await context.close();
      expect(errors).toEqual([]);
      expect(problems.slice(0, 25), `${problems.length} problems at ${w}x${h}`).toEqual([]);
    }, 120_000);
  }
});
