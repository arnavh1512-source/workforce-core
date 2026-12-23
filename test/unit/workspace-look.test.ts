import { existsSync, readdirSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/** The company site's look (apps/workspace-look): inside the site's security policy, and readable. */
const dir = new URL("../../apps/workspace-look/", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, dir), "utf8");
const sheets = ["look.css", "direction-b.css"];
const pages = () => ["pages", "pages/b"].flatMap((d) => readdirSync(new URL(d + "/", dir)).filter((f) => f.endsWith(".html") || f.endsWith(".svg")).map((f) => `${d}/${f}`));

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

describe("the company site's look", () => {
  it.each(sheets)("%s asks for nothing from outside", (file) => {
    const css = read(file);
    expect(css).not.toMatch(/url\(|@import|@font-face|\/\/[a-z0-9]|https?:/i);
  });

  it("keeps every named text pair at 4.5:1 or more", () => {
    const root = vars(read("look.css"), ":root");
    for (const [fg, bg] of PAIRS) {
      expect(root[fg], fg).toBeDefined();
      expect(root[bg], bg).toBeDefined();
      expect(ratio(root[fg]!, root[bg]!), `${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(DEPARTMENTS)("gives %s a text colour that reads on its tint, on paper and on the ground", (slug) => {
    const css = read("look.css");
    const root = vars(css, ":root");
    const d = vars(css, `.d-${slug}`);
    for (const bg of [d["d-soft"], root.paper, root.ground]) expect(ratio(d["d-ink"]!, bg!)).toBeGreaterThanOrEqual(4.5);
    for (const fg of [root.ink, root.soft]) expect(ratio(fg!, d["d-soft"]!)).toBeGreaterThanOrEqual(4.5);
  });

  it("has sample pages that work under the site's security policy", () => {
    expect(existsSync(new URL("pages/index.html", dir))).toBe(true);
    for (const p of pages()) {
      const text = read(p);
      expect(text, p).not.toMatch(/<script|<style|\sstyle=|\son[a-z]+=|data:/i);
      // the only full address allowed is the name of the SVG format
      expect(text.replaceAll("http://www.w3.org/2000/svg", ""), p).not.toMatch(/(?:src|href|action)="(?:https?:)?\/\/|@import|url\((?!#)/i);
    }
  });
});
