import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ACTIVITIES, breakPanel } from "../../src/workspace/look/activities.ts";
import { mochiPage, MOCHI_PAGES, mochiTip, TIPS } from "../../src/workspace/look/mochi.ts";
import { emptyScene, festivalMark, townOverlay, townStrip } from "../../src/workspace/look/scenes.ts";
import { seasonCss } from "../../src/workspace/look/season-css.ts";
import { momentAt, THEMES, type Festival, type Moment, type Season, type Theme } from "../../src/workspace/look/seasons.ts";
import { lookFiles, playful } from "../../src/workspace/look-routes.ts";

/** The season's pictures and small fun (ADR-0082): inside the security policy, still when asked, and only where allowed. */
const moment = (theme: Theme, night = false): Moment => {
  const season = (["winter", "spring", "summer", "monsoon", "autumn"] as string[]).includes(theme);
  return { date: "2027-06-10", hour: night ? 21 : 12, season: season ? (theme as Season) : "winter", festival: season ? null : (theme as Festival), theme, activity: theme, night };
};
const safe = (text: string, what: string) => {
  expect(text, what).not.toMatch(/<script|<style|\sstyle=|\son[a-z]+=|data:|javascript:|\bNaN\b|undefined/i);
  expect(text.replaceAll("http://www.w3.org/2000/svg", ""), what).not.toMatch(/(?:src|href|action)="(?:https?:)?\/\/|url\((?!#|\/static\/)|https?:/i);
  expect(text, what).not.toMatch(/\p{Extended_Pictographic}/u);
};

describe("every season and festival", () => {
  it.each(THEMES)("%s draws its street, sign-in layer, small scene, mark and activity", (theme) => {
    for (const night of [false, true]) {
      const strip = townStrip(moment(theme, night));
      const over = townOverlay(moment(theme, night));
      safe(strip, `${theme} strip`);
      safe(over, `${theme} over`);
      for (const s of [strip, over]) {
        expect(s).toContain('aria-hidden="true"');
        expect(s).not.toContain("<text");
      }
      expect(Buffer.byteLength(strip), `${theme} weight`).toBeLessThan(45_000);
    }
    safe(emptyScene(theme, "winter"), `${theme} scene`);
    safe(festivalMark(theme), `${theme} mark`);
    const panel = String(breakPanel(theme));
    safe(panel, `${theme} panel`);
    const a = ACTIVITIES[theme];
    expect(a.parts).toHaveLength(a.steps.length);
    expect(a.steps.length).toBeLessThanOrEqual(7);
    expect([...panel.matchAll(/type="checkbox"/g)]).toHaveLength(a.steps.length);
    expect(panel).toContain('<details class="fold break">');
    expect(panel).toContain(a.end);
  });

  it("has a different activity for each", () => {
    expect(new Set(THEMES.map((t) => ACTIVITIES[t].title)).size).toBe(THEMES.length);
  });

  it("lights the windows at night and lays snow in winter", () => {
    expect(townStrip(moment("winter", true))).toContain('fill="#ffd66b"');
    expect(townStrip(moment("winter"))).toContain("k-winter");
    expect(townStrip(moment("monsoon"))).toContain("k-monsoon");
    expect(townStrip(moment("monsoon"))).not.toContain("k-winter");
  });

  it("serves a stylesheet and two pictures for each, which ask for nothing outside", () => {
    expect(lookFiles()).toHaveLength(THEMES.length * 3);
    for (const f of lookFiles()) safe(f.body, f.path.source);
  });
});

describe("movement", () => {
  const css = seasonCss("winter");
  it("moves only transform and opacity", () => {
    for (const [, body] of css.matchAll(/@keyframes [\w-]+ \{((?:[^{}]*\{[^{}]*\})+)\s*\}/g)) {
      for (const [, property] of body!.matchAll(/([a-z-]+)\s*:/g)) expect(["transform", "opacity"]).toContain(property);
    }
    for (const [, list] of css.matchAll(/transition:\s*([^;}]+)/g)) if (list !== "none !important") expect(list).not.toMatch(/\b(?!transform|opacity)(all|width|height|top|left|margin|color)\b/);
  });
  it("stops all of it when less movement is asked for, and only moves where everything is on", () => {
    expect(css).toMatch(/prefers-reduced-motion: reduce\)[\s\S]*animation: none !important; transition: none !important/);
    for (const line of css.split("\n").filter((l) => /\banimation:/.test(l) && !/none !important/.test(l))) expect(line).toMatch(/^\.fun /);
  });
});

describe("Mochi", () => {
  it("has at least forty different tips", () => {
    expect(new Set(TIPS).size).toBeGreaterThanOrEqual(40);
  });
  it("hides on one page a day, chosen by the date, and moves about", () => {
    const days = Array.from({ length: 60 }, (_, i) => new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10));
    for (const d of days) {
      expect(MOCHI_PAGES).toContain(mochiPage(d));
      expect(mochiPage(d)).toBe(mochiPage(d));
      expect(playful(mochiPage(d))).toBe(true);
      expect(TIPS).toContain(mochiTip(d));
    }
    expect(new Set(days.map(mochiPage)).size).toBeGreaterThan(4);
  });
});

describe("where nothing playful shows", () => {
  it.each(["/stop", "/help", "/help/t/x", "/ai-money", "/ai-key", "/worth", "/account", "/devices", "/devices/first", "/sign-in-rules", "/people", "/left", "/changes", "/maker", "/login", "/d/hr/tools", "/d/hr/free-tools", "/a-page-not-yet-made"])("%s is plain", (path) => {
    expect(playful(path)).toBe(false);
  });
  it.each(["/", "/outcome", "/outcome/results/abc", "/news", "/d/hr", "/d/hr/ask", "/d/finance/courier", "/goals", "/meet/sales"])("%s may be dressed", (path) => {
    expect(playful(path)).toBe(true);
  });
  it("keeps the deciding of season and festival free of drawing, for the town to use", () => {
    expect(readFileSync(new URL("../../src/workspace/look/seasons.ts", import.meta.url), "utf8")).not.toMatch(/<svg|<path|^import /m);
  });
});
