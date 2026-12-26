import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { frontFiles } from "../../apps/front-files.ts";
import { TOOLS } from "../../src/connectors/index.ts";
import { loadScene } from "../../src/console/scene.ts";
import { EXAMPLE, EXAMPLE_TOTAL, FRONT, frontDocument, GLANCE, frontSettings, hopDocument, HOUSES, MOVED } from "../../src/workspace/front-pages.ts";
import { signInDoorway } from "../../src/workspace/access-pages.ts";
import { frontStyle } from "../../src/workspace/front-routes.ts";
import { doorDocument } from "../../src/workspace/door-page.ts";
import { html } from "../../src/console/html.ts";
import { example } from "../../src/workspace/front-money.ts";
import { DEPARTMENTS } from "../../src/workspace/guide-words.ts";
import { PUBLIC_DEPARTMENTS, rupees, worked } from "../../src/workspace/front-departments.ts";

/** The public site (decisions 52 and 54, ADR-0086): says only what is true, asks nothing from outside, and reads without its film. */
const settings = frontSettings({});
const escaped = (s: string) => s.replaceAll("&", "&amp;").replaceAll("'", "&#39;").replaceAll('"', "&quot;");
const pages = FRONT.map((p) => [p.path, frontDocument(p, settings, true)] as const);
const page = (path: string) => pages.find(([p]) => p === path)![1];
const text = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ");
const scene = loadScene("/front", frontFiles());
const served = (path: string) => scene.reply(path, {});

describe("the public pages", () => {
  it("are the film's six, and behind it what the product does, each department and how to start", () => {
    expect(FRONT.map((p) => p.path)).toEqual(["/", "/find-my-money", "/what-it-does", "/departments", ...PUBLIC_DEPARTMENTS.map((d) => d.path), "/starting", "/safety", "/questions-and-answers", "/contact", "/privacy", "/terms"]);
    expect(PUBLIC_DEPARTMENTS.map((d) => d.path)).toContain("/departments/customer-support");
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
    // and every part of a page that is linked to is there
    for (const [, to, id] of body.matchAll(/href="(\/[^"#?]*)?#([^"]+)"/g)) expect(to ? page(to) : body, `${path} links #${id}`).toContain(`id="${id}"`);
    expect((body.match(/<h1[ >]/g) ?? []).length).toBe(1);
    expect([...body.matchAll(/<h([1-6])/g)].map((m) => Number(m[1])).every((level, i, all) => i === 0 || level <= all[i - 1]! + 1), "headings in order").toBe(true);
  });

  it("Find my money shows what the product's own code finds in its made-up lists, and says what it cannot do", () => {
    const r = example(), body = page("/find-my-money");
    expect(r.cases.map((c) => c.kind)).toEqual(["overdue", "overdue", "idle", "twice"]);
    expect(r.figures).toEqual({ owed: 297_500_000, overdue: 256_500_000, idle: 78_300_000, paidMore: 14_400_000 });
    for (const c of r.cases) expect(body).toContain(rupees(c.amount / 100));
    for (const part of ["40 pieces came damaged", "not added together", "made-up lists only", "It sends nothing", "does not check your GST"]) expect(text(body), part).toContain(part);
    expect(text(body)).not.toMatch(/guarantee|save you|recover/i);
    expect(page("/")).toContain('href="/find-my-money"');
  });

  it("the first screen says in one look what the agents help with, for departments there are, and leads to each", () => {
    const home = page("/"), first = home.slice(home.indexOf('class="glance"'), home.indexOf('id="ask"'));
    expect(GLANCE).toHaveLength(6);
    for (const [slug, helps] of GLANCE) {
      expect(text(first)).toContain(DEPARTMENTS[slug]!.name);
      expect(first).toContain(escaped(helps));
      expect(first).toContain(`href="${PUBLIC_DEPARTMENTS.find((d) => d.slug === slug)!.path}"`);
    }
    expect(text(first)).toContain("It never sends or pays.");
  });

  it("is its words alone when the site was given no public files", () => {
    for (const p of FRONT) expect(frontDocument(p, settings, false), p.path).not.toMatch(/<script|<img|<canvas|stylesheet|\/front\//);
  });

  it("names exactly the departments and tools that exist", () => {
    const home = page("/");
    expect(PUBLIC_DEPARTMENTS.map((d) => d.slug).sort()).toEqual(Object.keys(DEPARTMENTS).sort());
    const town = readFileSync(new URL("../../apps/town/js/layout.js", import.meta.url), "utf8");
    for (const d of PUBLIC_DEPARTMENTS) {
      expect(home).toContain(`data-house="${d.house}"`);
      expect(home).toContain(escaped(d.asks[0]!));
      expect(town).toContain(`id: '${d.house}'`);
      expect(page(d.path)).toContain(`<h1>${escaped(DEPARTMENTS[d.slug]!.name)}</h1>`);
      expect(page("/departments")).toContain(escaped(DEPARTMENTS[d.slug]!.does));
    }
    const product = page("/what-it-does");
    expect([...product.matchAll(/<dt>([^<]+)<\/dt>/g)].map((m) => m[1])).toEqual(TOOLS.map((t) => t.name));
    for (const t of TOOLS) expect(product).toContain(escaped(t.gives));
  });

  it("gives each department a page worth reading alone: its own words, and no sentence used on two", () => {
    const seen = new Map<string, string>();
    for (const d of PUBLIC_DEPARTMENTS) {
      expect(d.asks.length, d.slug).toBeGreaterThanOrEqual(8);
      expect(d.asks.length, d.slug).toBeLessThanOrEqual(10);
      expect((d.problem.match(/[.?!](\s|$)/g) ?? []).length, d.slug).toBe(2);
      // the words of the page itself: not the headings, and not the list of the other departments
      const own = /<div class="department[^"]*">([\s\S]*?)<nav class="others"/.exec(page(d.path))![1]!;
      for (const [, tag, words] of own.replace(/<h[123][\s\S]*?<\/h[123]>/g, "").matchAll(/<(p|li|td|th)\b[^>]*>([\s\S]*?)<\/\1>/g)) {
        for (const sentence of words!.replace(/<[^>]+>/g, " ").split(/(?<=[.?!])\s+/).map((x) => x.trim()).filter((x) => x.split(/\s+/).length >= 5)) {
          void tag;
          expect(seen.get(sentence) ?? d.slug, sentence).toBe(d.slug);
          seen.set(sentence, d.slug);
        }
      }
    }
    expect(seen.size).toBeGreaterThan(150);
  });

  it("works every department's example out truly, each one different, and marks it made up", () => {
    const answers = new Set<string>();
    for (const d of PUBLIC_DEPARTMENTS) {
      const e = worked(d.example), body = page(d.path);
      expect(body).toContain("Made-up example.");
      expect(body).toContain(escaped(e.answer));
      for (const file of d.example.files) expect(file, d.slug).toMatch(/^sample-/);
      answers.add(e.answer);
      for (const column of e.total) {
        const sum = d.example.rows.reduce((n, [, ...r]) => n + (column < r.length ? r[column]! : d.example.worked!.of(r)), 0);
        expect(e.sum(column), `${d.slug} column ${column}`).toBe(sum);
        expect(body, d.slug).toContain(`>${e.money.includes(column) ? rupees(sum) : sum.toLocaleString("en-IN")}</td>`);
      }
    }
    expect(answers.size).toBe(13);
  });

  it("adds its example up truly and says that it is made up", () => {
    expect(EXAMPLE_TOTAL).toBe(EXAMPLE.reduce((n, [, amount]) => n + amount, 0));
    const home = page("/");
    expect(home.split("₹38,25,000").length - 1).toBe(4); // two ledgers, the card, the sheet on the small screen
    for (const [customer, amount] of EXAMPLE) expect(home).toContain(`<th scope="row">${customer}</th>`), expect(home).toContain(`data-amount="${amount}"`);
    expect(home).toContain("Made-up example");
    const film = readFileSync(new URL("../../apps/front/js/film.js", import.meta.url), "utf8");
    for (const [customer, amount] of EXAMPLE) expect(film).toContain(`['${customer}', '${amount.toLocaleString("en-IN")}'`);
    expect(page("/what-it-does")).toContain("₹38,25,000");
  });

  it("says once, plainly, what is not yet tried, and invents no price, customer or award", () => {
    for (const path of ["/privacy", "/terms"]) expect(page(path)).toContain("Draft, to be read by a lawyer.");
    expect(page("/")).toContain("Workforce is new. We begin with a few companies, one or two departments at a time.");
    expect(page("/questions-and-answers")).toContain("No company uses it yet");
    expect(page("/safety")).toContain("No outside company has tested the product yet.");
    for (const path of ["/starting", "/questions-and-answers"]) expect(page(path)).toContain("the connected tools have never been tried with a real account");
    for (const word of ["no sign-in with your Google or Microsoft accounts", "no outside company has tested the product", "no ISO 27001 or SOC 2 certificate"]) expect(page("/questions-and-answers").toLowerCase()).toContain(word.toLowerCase());
    for (const [path, body] of pages) {
      expect(text(body), path).not.toMatch(/\$\d|per month|free trial|award|testimonial|trusted by|world.class|revolution|seamless|supercharge/i);
      // An amount stands only in an example, and an example says it is made up.
      if (path === "/find-my-money") expect(body.slice(0, body.indexOf("₹")), path).toContain("Made-up example");
      else if (path !== "/" && path !== "/what-it-does" && !path.startsWith("/departments/")) expect(body, path).not.toContain("₹");
    }
  });

  it("offers no agent of one's own to order, build or buy, and claims nothing that is not built", () => {
    for (const [path, body] of pages) {
      expect(text(body), path).not.toMatch(/custom (ai )?agent|your own agent|(build|buy|order|make|create) (an?|your) (own )?agent|agent maker/i);
      expect(text(body), path).not.toMatch(/(notic|spot|learn)\w* (the )?repeat|offers? to take (it|them|that) over/i);
    }
  });

  it("speaks to an established company, not a cafe, a clinic or a small shop", () => {
    for (const [path, body] of pages) expect(text(body), path).not.toMatch(/\bcaf[eé]\b|\bclinic|small (and growing )?(shop|business|compan)|corner shop|enterprise-grade|world-class|guarantee/i);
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
    expect(MOVED.map(([from, to, status]) => `${status} ${from} ${to}`)).toEqual(["301 /how-it-works /what-it-does", "301 /try /#ask", "301 /tools /what-it-does#tools"]);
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

describe("the pages at the door", () => {
  it.each(["Sign in", "Set your password", "Ask for access", "Request received"])("%s wears the public site's look, with no season and nothing inline", (title) => {
    const page = doorDocument(title, html`<form method="post" action="/x"></form>`, settings, true);
    expect(page).toContain('<meta name="robots" content="noindex">');
    expect(page).toContain('<header class="head">');
    expect(page).not.toMatch(/season|town\.svg|<script|<style|\sstyle=|\son[a-z]+=|https?:\/\/(?!www\.w3)/);
    for (const [, address] of page.matchAll(/(?:src|href)="(\/front\/[^"#?]*)/g)) expect(served(address!), address).not.toBeNull();
    expect(doorDocument(title, html``, settings, false)).not.toMatch(/\/front\//);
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
    // the grounds of the film and the still page, and the bands of the other pages, are all in one file (ADR-0097)
    const palette = served("/front/js/palette.js")!.body.toString("utf8"), part = (from: string, to: string) => palette.slice(palette.indexOf(from), palette.indexOf(to));
    const papers = [...(part("CHAPTERS", "DEPARTMENTS") + part("BANDS", "CALL")).matchAll(/(?:bg|glow|blue|yellow|mint|violet|night|coral|peach): '(#[0-9a-f]{6})'/g)].map((m) => m[1]!); // the second light is laid on in part: front-colours.test.ts
    expect(papers.length).toBeGreaterThanOrEqual(16);
    expect(served("/front/js/film.js")!.body.toString("utf8")).not.toMatch(/bg: '#/);
    for (const paper of new Set(papers)) {
      const ink = lum(paper) < 0.19 ? dark : light; // the rule main.js goes by (palette.js, isDark)
      for (const [name, colour] of Object.entries(ink)) expect(ratio(colour, paper), `${name} on ${paper}`).toBeGreaterThanOrEqual(4.5);
    }
  });
});
