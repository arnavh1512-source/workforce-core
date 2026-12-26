// Takes the public site's still pictures from the real scene, with nothing behind it: the page gives the ground (they are what is seen before the film is ready,
// without WebGL or scripts, on small screens and with less movement asked). Needs Playwright's Chromium and
// ffmpeg on the build machine only.
// Run: node --experimental-strip-types apps/front/tools/stills.mjs [name ...]
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadScene } from "../../../src/console/scene.ts";
import { frontFiles } from "../../front-files.ts";
import { PLACES } from "../../town/js/layout.js";

const { chromium } = createRequire(import.meta.url)(process.env.WF_PLAYWRIGHT ?? join(dirname(process.execPath), "../lib/node_modules/playwright"));
const img = fileURLToPath(new URL("../img/", import.meta.url));

/** name: [t, how it is framed, width, height]. The hero is framed as the film's first frame on a wide screen. */
const at = (shot, more = {}) => ({ shot, ...more });
const TOWN = [0, 11, 86, 89, 4], BLOCK = [-44.5, -19, 11.5, 14, 8], HALL_TILE = [0, 67.5, 12.4, 8.2, 8];
const DAWN = { at: [-2, 2, 6], az: -22, el: 26, tile: TOWN, top: 16 };
const HIGH = { at: [-30, 0, 8], az: -7, el: 47, tile: [-31, 6, 26, 37, 8], top: 10 };
const WORK = { at: [-45, 7.5, -19], az: 55, el: 32, tile: BLOCK, top: 19 };
const HALL = { at: [0, 2.8, 67.5], az: -17, el: 10, tile: HALL_TILE, top: 7 };
const TOP = { at: [0, 0, 11], az: 0, el: 58, tile: TOWN, top: 8 };
const WHOLE = { at: [0, 6, 8], az: 14, el: 40, tile: TOWN, top: 30 };
const NIGHT = { at: [-2, 2, 11], az: -34, el: 28, tile: TOWN, top: 16 };
/** The pages of the door: the white town, and the same with one house at work. */
const DOOR = { at: [0, 2, 8], az: -24, el: 36, tile: TOWN, top: 16 };
const hero = { heroBottom: 400, top: 70, bottom: 58 };
const layer = (only, shot, more = {}) => at(shot, { only, clear: true, ...more });
const SHOTS = {
  hero: [0, hero, 1600, 1000],
  dawn: [0, at(DAWN), 1200, 900],
  ask: [1.8, at(HIGH), 1200, 900],
  work: [2.5, at(WORK), 1200, 900],
  check: [3.45, at({ ...WORK, az: 46, el: 40 }), 1200, 900],
  answer: [4.12, at(HALL, { accepted: true }), 1200, 900],
  departments: [5.55, at(TOP), 1200, 900],
  ambrose: [6.45, at(WHOLE), 1200, 900],
  night: [7, at(NIGHT), 1200, 900],
  door: [1.2, at(DOOR, { lines: false }), 1200, 1200],
  "door-lit": [1.9, at(DOOR, { lines: false, sheets: false, roof: true }), 1200, 1200],
  "p-town": [0, at({ ...DAWN, el: 30 }), 720, 560],
  "p-ask": [1.2, at(HIGH), 720, 900],
  "p-ask-line": [1.8, layer("line", HIGH), 720, 900],
  "p-work": [2.5, at(WORK, { sheets: false, lines: false, roof: false }), 720, 900],
  "p-work-white": [1.25, at(WORK, { white: true, roof: true }), 720, 900],
  "p-work-roof": [2.01, layer("roof", WORK), 720, 900],
  "p-ring": [3.5, layer("ring", WORK), 720, 900],
  "p-hall": [4.12, at(HALL, { lines: false }), 720, 900],
  "p-hall-blue": [4.12, at(HALL, { lines: false, accepted: true }), 720, 900],
  "p-depts-white": [5.55, at(TOP, { white: true }), 720, 900],
  "p-depts": [5.55, at(TOP), 720, 900],
  "p-evening": [6.45, at(WHOLE, { lines: false }), 720, 900],
  "p-arcs": [6.5, layer("arcs", WHOLE), 720, 900],
  "p-night": [7, at(NIGHT), 720, 900],
  "d-hall": [4.12, at({ at: [0, 3.2, 67.5], az: -26, el: 11, tile: HALL_TILE, top: 7 }, { accepted: true, lines: false }), 1600, 900],
  "d-files": [2.5, at({ at: [-45, 8, -19], az: 66, el: 40, tile: BLOCK, top: 17 }), 1600, 900],
  "d-line": [1.62, at({ at: [-32, 1, -12], az: 24, el: 32, tile: [-34, -14, 22, 20, 8], top: 9 }), 1600, 900],
  "d-door": [1.2, at({ at: [0, 6, -38], az: -18, el: 14, tile: [0, -38, 16, 11, 8], top: 17 }), 1600, 900],
  "d-roofs": [1.2, at({ at: [30, 2, -30], az: -36, el: 30, tile: [31, -31, 28, 19, 8], top: 13 }), 1600, 900],
};

/** Each department's own house on its own piece of ground, seen from its front, a little from the side. */
for (const { id, x, z, ry, h } of PLACES) if (!["townhall", "skyport"].includes(id)) {
  const turned = Math.abs(Math.sin(ry)) > 0.5, side = Math.cos(ry), across = Math.sin(ry), cx = x + across * 2.5, cz = z + side * 2.5;
  SHOTS[`h-${id}`] = [1.2, at({ at: [cx, h * 0.55, cz], az: ry * 180 / Math.PI - (x > 10 ? -30 : 30), el: 24, tile: [cx, cz, turned ? 11.5 : 14, turned ? 14 : 11.5, 8], top: h + 6 }, { lines: false, sheets: false, roof: true }), 1200, 675];
}

const scene = loadScene("/front", frontFiles().filter((f) => f.at !== "img/"));
const PAGE = `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/front/front.css"><style>html,body{background:transparent!important}</style><body style="margin:0;background:transparent"><canvas id="c" style="display:block;width:100vw;height:100vh"></canvas><script src="/front/vendor/gsap.min.js"></script><script type="module">
import { createFilm } from '/front/js/film.js';
const film = await createFilm(document.getElementById('c'), { gsap: window.gsap, keep: true, pixelRatio: 2 });
film.resize(innerWidth, innerHeight);
window.shot = async (t, how) => { await document.fonts.ready; film.frame(t, how); return film.stats(); };
window.ready = true;
</script>`;
const server = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  const r = scene.reply(path, req.headers);
  if (r) return res.writeHead(r.status, { "Content-Type": r.type, ...r.headers }).end(r.body);
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(PAGE);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));

/** Extra shots for trying things out: WF_SHOTS='{"name":[t,how,w,h]}' and WF_OUT=folder. */
const shots = process.env.WF_SHOTS ? JSON.parse(process.env.WF_SHOTS) : SHOTS;
const out = process.env.WF_OUT ?? img;
mkdirSync(out, { recursive: true });
const work = mkdtempSync(join(tmpdir(), "wf-stills-"));
const browser = await chromium.launch({ args: ["--use-gl=swiftshader", "--enable-webgl", "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader"] });
const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(shots);
for (const name of names) {
  const [t, how, width, height] = shots[name];
  const page = await browser.newPage({ viewport: { width, height } });
  page.on("console", (m) => m.type() === "error" && console.log("page:", m.text()));
  page.on("pageerror", (e) => console.log("page:", e.message));
  const start = Date.now();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  await page.waitForFunction("window.ready", null, { timeout: 90_000 });
  const stats = await page.evaluate(([a, b]) => window.shot(a, b), [t, how]);
  const png = join(work, `${name}.png`);
  // drawn at twice the size and brought down, so that no edge is left jagged
  writeFileSync(png, await page.screenshot({ omitBackground: true, scale: "device", timeout: 90_000 }));
  const quality = name === "hero" ? "40" : name.startsWith("p-") ? "28" : name.startsWith("h-") ? "34" : "25";
  execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", png, "-c:v", "libwebp", "-quality", quality, "-preset", "drawing", "-compression_level", "6", join(out, `${name}.webp`)]);
  if (process.env.WF_OUT) execFileSync("ffmpeg", ["-y", "-loglevel", "error", "-i", png, join(out, `${name}.png`)]);
  console.log(name, `${Date.now() - start} ms`, JSON.stringify(stats));
  await page.close();
}
await browser.close();
server.close();
rmSync(work, { recursive: true, force: true });
