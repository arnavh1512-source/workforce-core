import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TOOLS } from "../../src/connectors/index.ts";
import { FRONT, frontDocument, frontSettings, hopDocument, signInDoorway } from "../../src/workspace/front-pages.ts";
import { frontStyle } from "../../src/workspace/front-routes.ts";
import { DEPARTMENTS } from "../../src/workspace/guide-words.ts";
import { momentAt } from "../../src/workspace/look/seasons.ts";

/** The public front (decision 52): says only what is there, asks nothing from outside, and reads well by day and night. */
const settings = frontSettings({});
const day = momentAt(new Date("2027-01-05T11:00:00+05:30"));
const escaped = (s: string) => s.replaceAll("&", "&amp;").replaceAll("'", "&#39;").replaceAll('"', "&quot;");
const pages = FRONT.map((p) => [p.path, frontDocument(p, settings, day)] as const);
const page = (path: string) => pages.find(([p]) => p === path)![1];
const text = (html: string) => html.replace(/<svg[\s\S]*?<\/svg>/g, "").replace(/<[^>]+>/g, " ");

describe("the public pages", () => {
  it.each(pages)("%s has no script, style attribute, outside address or emoji, and may be indexed", (path, body) => {
    expect(body).not.toMatch(/<script|<style|\sstyle=|\son[a-z]+=|data:|javascript:/i);
    expect(body.replaceAll("http://www.w3.org/2000/svg", "")).not.toMatch(/(?:src|href|action)="(?:https?:)?\/\//i);
    expect(body).not.toMatch(/\p{Extended_Pictographic}|noindex|<form[^>]*(action|method)=/u);
    expect(body).toContain(`<link rel="canonical" href="${path}">`);
    for (const href of [...body.matchAll(/href="(\/[^"#?]*)"/g)].map((m) => m[1]!).filter((h) => !h.startsWith("/static/") && h !== "/login")) expect(FRONT.map((p) => p.path), `${path} links ${href}`).toContain(href);
  });

  it("names exactly the departments and tools that exist, in the app's own words", () => {
    const departments = page("/departments");
    expect([...departments.matchAll(/<li class="d-([a-z_]+)">/g)].map((m) => m[1]).sort()).toEqual(Object.keys(DEPARTMENTS).sort());
    for (const d of Object.values(DEPARTMENTS)) {
      expect(departments).toContain(escaped(d.does));
      for (const never of d.never) expect(departments).toContain(escaped(never));
    }
    const tools = page("/tools");
    expect([...tools.matchAll(/<li><h2>([^<]+)<\/h2>/g)].map((m) => m[1])).toEqual(TOOLS.map((t) => t.name));
    for (const t of TOOLS) expect(tools).toContain(escaped(t.gives));
  });

  it("marks drafts and made-up examples, and invents no price, customer or award", () => {
    for (const path of ["/privacy", "/terms"]) expect(page(path)).toContain("Draft, to be read by a lawyer.");
    expect(page("/try")).toContain("Made-up example.");
    for (const [path, body] of pages) {
      expect(text(body), path).not.toMatch(/\$\d|₹|per month|free trial|award|testimonial|trusted by|world.class|revolution|seamless|supercharge/i);
      if (path !== "/try" && path !== "/") expect(body, path).not.toContain("Rs ");
    }
  });

  it("shows nothing playful on safety, privacy, terms and contact", () => {
    for (const path of ["/safety", "/privacy", "/terms", "/contact"]) expect(page(path)).not.toMatch(/season-|class="public fun"|class="mochi"|fold break/);
  });

  it("takes its name, address and the owner's door from settings, with plain stand-ins", () => {
    expect(settings).toEqual({ name: "Workforce", contact: "hello@example.com", ownerDoor: null });
    expect(frontSettings({ productName: "Sample Name", contactEmail: "a@b.test", ownerDoor: "https://owner.example/login" })).toEqual({ name: "Sample Name", contact: "a@b.test", ownerDoor: "https://owner.example/login" });
    expect(frontSettings({ contactEmail: '"><x@y.zz', ownerDoor: "javascript:alert(1)" })).toMatchObject({ contact: "hello@example.com", ownerDoor: null });
    expect(String(signInDoorway(settings))).not.toContain("Owner");
    expect(String(signInDoorway(frontSettings({ ownerDoor: "https://owner.example/" })))).toContain('href="https://owner.example/"');
  });

  it("asks for nothing outside in its stylesheet, and keeps the hop to one step", () => {
    expect(frontStyle.body).not.toMatch(/@import|url\(|https?:/);
    expect(hopDocument(settings)).toContain('<meta http-equiv="refresh" content="0; url=/?hop=1">');
  });

  it("keeps the words on the sky at 4.5:1 or more, day and night", () => {
    const hex = (s: string) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
    const lum = (s: string) => { const [r, g, b] = hex(s) as [number, number, number]; return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
    const ratio = (a: string, b: string) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };
    const css = readFileSync(new URL("../../src/workspace/look/front.css", import.meta.url), "utf8");
    const skies = [...css.matchAll(/\.hero(?:\.sky-([a-z]+))? \{[^}]*?background: (#[0-9a-f]{6})/g)].map((m) => [m[1] ?? "winter", m[2]!] as const);
    expect(skies.map(([s]) => s).sort()).toEqual(["autumn", "monsoon", "night", "spring", "summer", "winter"]);
    for (const [name, colour] of skies) expect(ratio(name === "night" ? "#ffffff" : "#2c2a3b", colour), name).toBeGreaterThanOrEqual(4.5);
  });
});
