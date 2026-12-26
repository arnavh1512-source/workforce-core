import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script of the public site, without types
import * as palette from "../../apps/front/js/palette.js";
import { CHAPTERS as PAGE_CHAPTERS } from "../../src/workspace/front-pages.ts";
import { PUBLIC_DEPARTMENTS } from "../../src/workspace/front-departments.ts";

/** Colour on the public site (ADR-0097): quiet grounds, coloured light behind the town, and every word can be read. */
type Words = { ink: string; soft: string; accent: string };
const { CHAPTERS, DEPARTMENTS, BANDS, FAR, WORDS, luminance, wordsOn, tint } = palette as {
  CHAPTERS: Array<{ id: string; bg: string; glow: string; far: string }>; DEPARTMENTS: Record<string, string>; BANDS: Record<string, string>; FAR: number;
  WORDS: { light: Words; dark: Words }; luminance: (hex: string) => number; wordsOn: (hex: string) => Words; tint: (house: string) => string;
};
const css = readFileSync(new URL("../../apps/front/front.css", import.meta.url), "utf8");
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };
/** Between two colours, as the film mixes them: in linear light. */
const mix = (a: string, b: string, q: number) => {
  const to = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4), back = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
  return `#${[1, 3, 5].map((i) => { const x = to(parseInt(a.slice(i, i + 2), 16) / 255), y = to(parseInt(b.slice(i, i + 2), 16) / 255); return Math.round(back(x + (y - x) * q) * 255).toString(16).padStart(2, "0"); }).join("")}`;
};

/** One colour laid on another in part, as the browser does it. */
const over = (a: string, b: string, q: number) => `#${[1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - q) + parseInt(b.slice(i, i + 2), 16) * q).toString(16).padStart(2, "0")).join("")}`;

describe("colour on the public site", () => {
  it("every chapter has a light of its own on a quiet ground: colour is behind the town, not painted over the page", () => {
    expect(CHAPTERS.map((c) => c.id)).toEqual(PAGE_CHAPTERS.map(([id]) => id));
    expect(new Set(CHAPTERS.map((c) => c.glow)).size).toBe(8);
    const spread = (hex: string) => { const v = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)); return Math.max(...v) - Math.min(...v); };
    for (const c of CHAPTERS) {
      expect(spread(c.glow), c.id).toBeGreaterThan(80);
      expect(spread(c.bg), c.id).toBeLessThan(20);
    }
  });
  it.each(CHAPTERS.map((c) => [c.id, c] as const))("every word reads on %s, on its ground and in the strongest of its lights", (_id, c) => {
    const words = wordsOn(c.bg);
    for (const ground of [c.bg, over(c.bg, c.glow, 0.5), c.glow, over(c.bg, c.far, FAR)]) for (const [kind, colour] of Object.entries(words)) expect(contrast(colour, ground), `${kind} on ${ground}`).toBeGreaterThanOrEqual(4.5);
  });
  it.each([...Object.entries(BANDS), ...Object.keys(DEPARTMENTS).map((house) => [house, tint(house)])] as Array<[string, string]>)("every word reads in the light of %s", (_name, light) => {
    for (const [kind, colour] of Object.entries(WORDS.light)) expect(contrast(colour, light), kind).toBeGreaterThanOrEqual(4.5);
  });
  it("while one ground turns into the next, what stays on the screen can still be read", () => {
    for (let i = 1; i < CHAPTERS.length; i++) for (let q = 0; q <= 40; q++) {
      const ground = mix(CHAPTERS[i - 1]!.bg, CHAPTERS[i]!.bg, q / 40);
      expect(contrast(wordsOn(ground).ink, ground), `${CHAPTERS[i]!.id} ${q}`).toBeGreaterThanOrEqual(3.6);
    }
  });
  it("the stylesheet carries the same colours", () => {
    for (const c of CHAPTERS) expect(css, c.id).toContain(`.ch-${c.id} { --sky: ${c.bg}; --glow: ${c.glow}; --far: ${c.far};`);
    for (const house of Object.keys(DEPARTMENTS)) expect(css, house).toMatch(new RegExp(`\\.d-${house} \\{[^}]*--light: ${tint(house)};`));
    for (const [name, light] of Object.entries(BANDS)) expect(css, name).toContain(`.band-${name} { --light: ${light}; }`);
    for (const w of [WORDS.light, WORDS.dark]) expect(css).toContain(`--ink: ${w.ink}; --soft: ${w.soft}; --blue: ${w.accent}`);
    expect(css).toContain(`var(--far) ${FAR * 100}%`);
    expect(PUBLIC_DEPARTMENTS.map((d) => d.house).sort()).toEqual(Object.keys(DEPARTMENTS).sort());
  });
});
