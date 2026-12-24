import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { html } from "../../src/console/html.ts";
import { BUILDINGS, FACES, SIGNS, TOWN_ORDER } from "../../src/workspace/look/art.ts";
import { guidePage } from "../../src/workspace/guide-pages.ts";
import { homePage, loginPage, signedIn, signedOut, STYLE } from "../../src/workspace/pages.ts";

/** The company site's look (src/workspace/look, apps/workspace-look/DESIGN.md): inside the site's security policy, and readable. */
const asset = (p: string) => new URL(`../../src/workspace/look/${p}`, import.meta.url);

const DEPARTMENTS = ["hr", "finance", "sales", "customer_support", "legal", "it", "procurement", "marketing", "invoices", "reports", "front_desk", "inventory", "operations", "outcome"];
/** Every text colour that may sit on every background it is used on. */
const PAIRS: Array<[string, string]> = [
  ...["ink", "soft", "link"].flatMap((fg) => ["ground", "paper", "well"].map((bg): [string, string] => [fg, bg])),
  ["on-ink", "ink"], ["on-ink", "ink-hover"], ["on-ink", "danger"], ["on-ink", "danger-hover"],
  ["ok", "ok-soft"], ["ok", "paper"], ["wait", "wait-soft"], ["wait", "paper"], ["danger", "danger-soft"], ["danger", "paper"], ["danger", "ground"],
  ["info", "info-soft"], ["ink", "ok-soft"], ["ink", "wait-soft"], ["ink", "danger-soft"], ["ink", "info-soft"], ["soft", "info-soft"],
];

const hex = (s: string) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
const lum = (s: string) => { const [r, g, b] = hex(s) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };
const vars = (css: string, selector: string) => {
  const block = css.match(new RegExp(`(?:^|\\n)${selector.replace(".", "\\.")}\\s*\\{([^}]*)\\}`))?.[1] ?? "";
  return Object.fromEntries([...block.matchAll(/--([a-z-]+):\s*(#[0-9a-f]{6})\b/g)].map((m) => [m[1]!, m[2]!]));
};

const me = {
  userId: "u", company: "c", companyName: "Made-up Traders", email: "a@c.example", name: "Asha", isAdmin: true, csrf: "t",
  departments: [...TOWN_ORDER].reverse().map((slug) => ({ slug, name: slug })),
};
const page = () => signedIn(me, "Your desk", html``, [], null, "", { unread: 0, outage: null }, { path: "/d/finance/courier", waiting: { finance: 2 }, results: 1 });

describe("the company site's look", () => {
  it("asks for nothing from outside: only its own two typefaces, which are there with their licences", () => {
    expect(STYLE).not.toMatch(/@import|\/\/[a-z0-9]|https?:/i);
    const urls = [...STYLE.matchAll(/url\(([^)]*)\)/g)].map((m) => m[1]!);
    expect(urls.filter((u) => !/^\/static\/(fonts\/[a-z0-9-]+\.woff2|agent-(guide|sorter)\.svg)$/.test(u))).toEqual([]);
    for (const u of urls.filter((x) => x.includes("fonts/"))) expect(existsSync(asset(u.slice("/static/".length))), u).toBe(true);
    for (const f of ["Fredoka", "Nunito"]) expect(readFileSync(asset(`fonts/LICENSE-${f}.txt`), "utf8")).toContain("SIL OPEN FONT LICENSE");
  });

  it("keeps every named text pair at 4.5:1 or more", () => {
    const root = vars(STYLE, ":root");
    for (const [fg, bg] of PAIRS) {
      expect(root[fg], fg).toBeDefined();
      expect(root[bg], bg).toBeDefined();
      expect(ratio(root[fg]!, root[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(DEPARTMENTS)("gives %s a text colour that reads on its tint, on paper and on the ground", (slug) => {
    const css = STYLE;
    const root = vars(css, ":root");
    const d = vars(css, `.d-${slug}`);
    for (const bg of [d["d-soft"], root.paper, root.ground]) expect(ratio(d["d-ink"]!, bg!)).toBeGreaterThanOrEqual(4.5);
    for (const fg of [root.ink, root.soft]) expect(ratio(fg!, d["d-soft"]!)).toBeGreaterThanOrEqual(4.5);
  });

  it("has drawings and pages that work under the site's security policy", () => {
    const texts = [page(), String(loginPage("t")), signedOut("x", html``), readFileSync(asset("town.svg"), "utf8"), ...Object.values(BUILDINGS), ...Object.values(FACES), ...Object.values(SIGNS)];
    for (const text of texts) {
      expect(text).not.toMatch(/<script|<style|\sstyle=|\son[a-z]+=|data:/i);
      expect(text.replaceAll("http://www.w3.org/2000/svg", "")).not.toMatch(/(?:src|href|action)="(?:https?:)?\/\/|url\((?!#)/i);
    }
  });

  it("lists only my departments, in the town's order, with what waits, and says which one is being read", () => {
    const rail = page().slice(0, page().indexOf("</header>"));
    expect([...rail.matchAll(/href="\/d\/([a-z_]+)"/g)].map((m) => m[1])).toEqual([...TOWN_ORDER]);
    expect(rail).toContain('href="/d/finance" aria-current="page"');
    expect(rail).toContain('<b>2<span class="sr"> parcels waiting</span></b>');
  });

  it("has a phone's menu and a bar of four", () => {
    expect(page()).toContain('<details class="menu"><summary>Menu');
    const dock = page().slice(page().indexOf('<nav class="dock"'));
    expect([...dock.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1])).toEqual(["/", "/outcome", "/drop", "/help"]);
  });

  it("lists my departments on the desk in the town's order too, and says quietly when nothing waits", () => {
    const desk = String(homePage(me, {}, { suggestions: 0, questions: 0 }, true));
    expect([...desk.matchAll(/<li class="d-([a-z_]+)">/g)].map((m) => m[1])).toEqual([...TOWN_ORDER]);
    expect(desk).toContain("Nothing waits for you.");
    expect(desk).not.toMatch(/0 (suggestion|question)/);
  });

  it("folds a Guide answer's thirteen links away, and keeps them all", () => {
    const guide = String(guidePage(me, "", null));
    expect(guide).toContain("<details><summary>Choose where to open it</summary>");
    for (const slug of TOWN_ORDER) expect(guide).toContain(`href="/d/${slug}"`);
  });
});
