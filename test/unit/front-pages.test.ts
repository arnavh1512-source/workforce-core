import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { frontFiles } from "../../apps/front-files.ts";
import { TOOLS } from "../../src/connectors/index.ts";
import { loadScene } from "../../src/console/scene.ts";
import { EXAMPLE, EXAMPLE_TOTAL, FRONT, frontDocument, frontSettings, hopDocument, HOUSES, MOVED } from "../../src/workspace/front-pages.ts";
import { signInDoorway } from "../../src/workspace/access-pages.ts";
import { frontStyle } from "../../src/workspace/front-routes.ts";
import { DEPARTMENTS } from "../../src/workspace/guide-words.ts";

/** The public site (decisions 52 and 54, ADR-0086): says only what is true, asks nothing from outside, and reads without its film. */
const settings = frontSettings({});
const escaped = (s: string) => s.replaceAll("&", "&amp;").replaceAll("'", "&#39;").replaceAll('"', "&quot;");
const pages = FRONT.map((p) => [p.path, frontDocument(p, settings, true)] as const);
const page = (path: string) => pages.find(([p]) => p === path)![1];
const text = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ");
const scene = loadScene("/front", frontFiles());
const served = (path: string) => scene.reply(path, {});

describe("the public pages", () => {
  it("are the six, and no more", () => {
    expect(FRONT.map((p) => p.path)).toEqual(["/", "/safety", "/questions-and-answers", "/contact", "/privacy", "/terms"]);
  });

  it.each(pages)("%s has nothing inline, nothing from outside, no emoji, and may be indexed", (path, body) => {
    expect(body).not.toMatch(/<style|\sstyle=|\son[a-z]+=|data:|javascript:/i);
    for (const [tag] of body.matchAll(/<script[^>]*>[\s\S]*?<\/script>/gi)) expect(tag).toMatch(/^<script( type="module")? src="\/front\/js\/[a-z]+\.js"( data-page="home")?><\/script>$/);
    expect(body.replaceAll("http://www.w3.org/2000/svg", "")).not.toMatch(/(?:src|href|action)="(?:https?:)?\/\//i);
    expect(body).not.toMatch(/\p{Extended_Pictographic}|noindex|<form[^>]*(action|method)=/u);
    expect(body).toContain(`<link rel="canonical" href="${path}">`);
    const known = [...FRONT.map((p) => p.path), ...MOVED.map(([from]) => from), "/ask-for-access", "/login"];
    for (const [, address] of body.matchAll(/(?:src|href)="(\/[^"#?]*)/g)) {
      if (address!.startsWith("/front/")) expect(served(address!), address).not.toBeNull();
      else expect(known, `${path} links ${address}`).toContain(address);
    }
    expect((body.match(/<h1[ >]/g) ?? []).length).toBe(1);
    expect([...body.matchAll(/<h([1-6])/g)].map((m) => Number(m[1])).every((level, i, all) => i === 0 || level <= all[i - 1]! + 1), "headings in order").toBe(true);
  });

  it("is its words alone when the site was given no public files", () => {
    for (const p of FRONT) expect(frontDocument(p, settings, false), p.path).not.toMatch(/<script|<img|<canvas|stylesheet|\/front\//);
  });

  it("names exactly the departments and tools that exist, in the app's own words", () => {
    const home = page("/");
    expect(HOUSES.map(([d]) => d).sort()).toEqual(Object.keys(DEPARTMENTS).sort());
    for (const [slug, house] of HOUSES) {
      const d = DEPARTMENTS[slug]!;
      expect(home).toContain(`data-house="${house}"`);
      expect(home).toContain(escaped(d.examples[0]));
      expect(readFileSync(new URL("../../apps/town/js/layout.js", import.meta.url), "utf8")).toContain(`id: '${house}'`);
    }
    const questions = page("/questions-and-answers");
    expect([...questions.matchAll(/<dt>([^<]+)<\/dt>/g)].map((m) => m[1])).toEqual(TOOLS.map((t) => t.name));
    for (const t of TOOLS) expect(questions).toContain(escaped(t.gives));
  });

  it("adds its example up truly and says that it is made up", () => {
    expect(EXAMPLE_TOTAL).toBe(EXAMPLE.reduce((n, [, amount]) => n + amount, 0));
    const home = page("/");
    expect(home.split("₹37,750").length - 1).toBe(4); // two ledgers, the card, the sheet on the small screen
    for (const [customer, amount] of EXAMPLE) expect(home).toContain(`<th scope="row">${customer}</th>`), expect(home).toContain(`data-amount="${amount}"`);
    expect(home).toContain("Made-up example");
    const film = readFileSync(new URL("../../apps/front/js/film.js", import.meta.url), "utf8");
    for (const [customer, amount] of EXAMPLE) expect(film).toContain(`['${customer}', '${amount.toLocaleString("en-IN")}'`);
  });

  it("says once, plainly, what is not yet tried, and invents no price, customer or award", () => {
    for (const path of ["/privacy", "/terms"]) expect(page(path)).toContain("Draft, to be read by a lawyer.");
    expect(page("/")).toContain("Workforce is new. We begin with a few companies, on low-risk work.");
    expect(page("/questions-and-answers")).toContain("No company uses it yet");
    expect(page("/safety")).toContain("No outside company has tested the product yet.");
    expect(page("/questions-and-answers")).toContain("not yet with a real account");
    for (const [path, body] of pages) {
      expect(text(body), path).not.toMatch(/\$\d|per month|free trial|award|testimonial|trusted by|world.class|revolution|seamless|supercharge/i);
      if (path !== "/") expect(body, path).not.toContain("₹");
    }
  });

  it("offers no agent of one's own to order, build or buy, and claims nothing that is not built", () => {
    for (const [path, body] of pages) {
      expect(text(body), path).not.toMatch(/custom (ai )?agent|your own agent|(build|buy|order|make|create) (an?|your) (own )?agent|agent maker/i);
      expect(text(body), path).not.toMatch(/(notic|spot|learn)\w* (the )?repeat|offers? to take (it|them|that) over/i);
    }
  });

  it("has nothing playful left", () => {
    for (const [path, body] of pages) expect(body, path).not.toMatch(/season-|class="mochi"|fold break|Take a break|snow/i);
  });

  it("takes its name, address and the owner's door from settings, with plain stand-ins", () => {
    expect(settings).toEqual({ name: "Workforce", contact: "hello@example.com", ownerDoor: null });
    expect(frontSettings({ productName: "Sample Name", contactEmail: "a@b.test", ownerDoor: "https://owner.example/login" })).toEqual({ name: "Sample Name", contact: "a@b.test", ownerDoor: "https://owner.example/login" });
    expect(frontSettings({ contactEmail: '"><x@y.zz', ownerDoor: "javascript:alert(1)" })).toMatchObject({ contact: "hello@example.com", ownerDoor: null });
    expect(String(signInDoorway(settings))).not.toContain("Owner");
    expect(String(signInDoorway(frontSettings({ ownerDoor: "https://owner.example/" })))).toContain('href="https://owner.example/"');
  });

  it("sends the moved addresses on, and Ask for access to its form", () => {
    expect(MOVED.map(([from, to, status]) => `${status} ${from} ${to}`)).toEqual([
      "301 /how-it-works /#ask", "301 /departments /#departments", "301 /try /#ask", "301 /tools /questions-and-answers#tools",
    ]);
    expect(page("/")).toContain('href="/ask-for-access"');
    expect(MOVED.map(([from]) => from)).not.toContain("/ask-for-access");
    // Where we are weak belongs in docs/SECURITY.md, not on the page.
    expect(page("/safety")).not.toMatch(/flood|controls our server/i);
    for (const [, to] of MOVED) {
      const [path, id] = to.split("#");
      expect(FRONT.map((p) => p.path)).toContain(path || "/");
      if (id) expect(page(path!)).toContain(`id="${id}"`);
    }
  });

  it("keeps the hop to one step", () => {
    expect(hopDocument(settings)).toContain('<meta http-equiv="refresh" content="0; url=/?hop=1">');
  });
});

describe("the public files", () => {
  it("are all there, and every script's import is one of them", () => {
    expect(scene.paths.length).toBeGreaterThan(40);
    for (const path of scene.paths.filter((p) => p.endsWith(".js") && !p.startsWith("/front/vendor/"))) {
      const code = served(path)!.body.toString("utf8");
      for (const from of [...code.matchAll(/^\s*(?:import|export)[^'"\n]*\bfrom\s*['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]\s*\)/gm)].map((m) => m[1] ?? m[2])) {
        expect(served(new URL(from!, `http://x${path}`).pathname), `${path} imports ${from}`).not.toBeNull();
      }
    }
  });

  it("asks nothing from outside", () => {
    const css = served("/front/front.css")!.body.toString("utf8");
    expect(css).not.toMatch(/@import|https?:/);
    for (const [, url] of css.matchAll(/url\("([^"]+)"\)/g)) expect(served(url!), url).not.toBeNull();
    for (const name of ["mode", "main", "film", "model", "model-worker", "model-build"]) expect(served(`/front/js/${name}.js`)!.body.toString("utf8"), name).not.toMatch(/https?:\/\/|eval\(|new Function|innerHTML|setAttribute\(['"]style/);
    expect(frontStyle.body).not.toMatch(/@import|url\(|https?:/);
    expect(existsSync(new URL("../../apps/front/fonts/LICENSE.txt", import.meta.url))).toBe(true);
  });

  it("stays within its weight: scripts under 350 KB packed, a whole film visit under 1.5 MB", () => {
    const size = (path: string) => { const r = scene.reply(path, { "accept-encoding": "gzip" })!; return r.body.length; };
    const scripts = scene.paths.filter((p) => p.endsWith(".js")).reduce((n, p) => n + size(p), 0);
    expect(scripts).toBeLessThan(350 * 1024);
    const visit = scripts + ["/front/front.css", "/front/img/hero.webp", "/front/fonts/text-400.woff2", "/front/fonts/text-600.woff2", "/front/fonts/display-500.woff2"].reduce((n, p) => n + size(p), 0);
    expect(visit + Buffer.byteLength(page("/"))).toBeLessThan(1.5 * 1024 * 1024);
    // the still page and the small screen's layers, each with every picture it can fetch
    for (const pictures of [/\/img\/(?!p-|d-|hero)[a-z-]+\.webp$/, /\/img\/p-[a-z-]+\.webp$/]) {
      expect(scene.paths.filter((p) => pictures.test(p)).reduce((n, p) => n + size(p), 0) + visit - scripts).toBeLessThan(1.5 * 1024 * 1024);
    }
  });

  it("keeps its words at 4.5:1 or more on every paper the film and the still page put behind them", () => {
    const rgb = (s: string) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16));
    const lum = (s: string) => { const [r, g, b] = rgb(s).map((c) => c / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };
    const css = served("/front/front.css")!.body.toString("utf8");
    const tokens = (block: string) => Object.fromEntries([...block.matchAll(/--(ink|soft|blue): (#[0-9a-f]{6})/g)].map((m) => [m[1]!, m[2]!]));
    const light = tokens(/:root \{[\s\S]*?\}/.exec(css)![0]), dark = tokens(/:root\[data-tone="dark"\] \{[^}]*\}/.exec(css)![0]);
    const papers = [...served("/front/js/film.js")!.body.toString("utf8").matchAll(/bg: '(#[0-9a-f]{6})'/g)].map((m) => m[1]!);
    expect(papers.length).toBeGreaterThanOrEqual(6);
    for (const paper of new Set(papers)) {
      const ink = rgb(paper).reduce((a, b) => a + b) < 400 ? dark : light; // the rule main.js goes by
      for (const [name, colour] of Object.entries(ink)) expect(ratio(colour, paper), `${name} on ${paper}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
