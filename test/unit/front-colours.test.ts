import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
// @ts-expect-error a plain script of the public site, without types
import * as palette from "../../apps/front/js/palette.js";
import { CHAPTERS as PAGE_CHAPTERS } from "../../src/workspace/front-pages.ts";
import { PUBLIC_DEPARTMENTS } from "../../src/workspace/front-departments.ts";

/** Colour on the public site (ADR-0097): bright grounds, and every word on them can be read. */
type Words = { ink: string; soft: string; accent: string };
const { CHAPTERS, DEPARTMENTS, BANDS, CALL, WORDS, luminance, wordsOn } = palette as {
  CHAPTERS: Array<{ id: string; bg: string; top?: string }>; DEPARTMENTS: Record<string, string>; BANDS: Record<string, string>; CALL: { bg: string; ink: string };
  WORDS: { light: Words; dark: Words }; luminance: (hex: string) => number; wordsOn: (hex: string) => Words;
};
const css = readFileSync(new URL("../../apps/front/front.css", import.meta.url), "utf8");
const contrast = (a: string, b: string) => { const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number]; return (x + 0.05) / (y + 0.05); };
/** Between two colours, as the film mixes them: in linear light. */
const mix = (a: string, b: string, q: number) => {
  const to = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4), back = (v: number) => (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055);
  return `#${[1, 3, 5].map((i) => { const x = to(parseInt(a.slice(i, i + 2), 16) / 255), y = to(parseInt(b.slice(i, i + 2), 16) / 255); return Math.round(back(x + (y - x) * q) * 255).toString(16).padStart(2, "0"); }).join("")}`;
};

describe("colour on the public site", () => {
  it("every chapter has a colour of its own, and none is near white", () => {
    expect(CHAPTERS.map((c) => c.id)).toEqual(PAGE_CHAPTERS.map(([id]) => id));
    expect(new Set(CHAPTERS.map((c) => c.bg)).size).toBe(8);
    for (const c of CHAPTERS) {
      const v = [1, 3, 5].map((i) => parseInt(c.bg.slice(i, i + 2), 16));
      expect(Math.max(...v) - Math.min(...v), c.id).toBeGreaterThan(50);
    }
  });
  it.each([...CHAPTERS.flatMap((c) => [[c.id, c.bg], ...(c.top ? [[`${c.id}, the sky`, c.top]] : [])]), ...Object.entries(DEPARTMENTS), ...Object.entries(BANDS)] as Array<[string, string]>)(
    "every word reads on %s", (_name, ground) => {
      const w = wordsOn(ground);
      for (const [kind, colour] of Object.entries(w)) expect(contrast(colour, ground), `${kind} on ${ground}`).toBeGreaterThanOrEqual(kind === "ink" || !Object.values(DEPARTMENTS).includes(ground) ? 4.5 : 3);
    });
  it("while one colour turns into the next, what stays on the screen can still be read", () => {
    for (let i = 1; i < CHAPTERS.length; i++) for (let q = 0; q <= 40; q++) {
      const ground = mix(CHAPTERS[i - 1]!.bg, CHAPTERS[i]!.bg, q / 40);
      expect(contrast(wordsOn(ground).ink, ground), `${CHAPTERS[i]!.id} ${q}`).toBeGreaterThanOrEqual(3.6);
    }
  });
  it("a department that is picked lends the ground its colour, and the words still read", () => {
    const { tint } = palette as { tint: (house: string) => string };
    for (const { house } of PUBLIC_DEPARTMENTS) for (const w of Object.values(WORDS.light)) expect(contrast(w, tint(house)), house).toBeGreaterThanOrEqual(4.5);
  });
  it("the one button that asks for access reads, and is the same everywhere", () => {
    expect(contrast(CALL.ink, CALL.bg)).toBeGreaterThanOrEqual(4.5);
    expect(css).toContain(`--call: ${CALL.bg}`);
  });
  it("the stylesheet carries the same colours", () => {
    for (const c of CHAPTERS) expect(css, c.id).toMatch(new RegExp(`\\.ch-${c.id} \\{[^}]*--sky: ${c.bg}`));
    for (const [house, colour] of Object.entries(DEPARTMENTS)) expect(css, house).toMatch(new RegExp(`\\.d-${house} \\{[^}]*--band: ${colour}[^}]*--band-ink: ${wordsOn(colour).ink}`));
    for (const [name, colour] of Object.entries(BANDS)) expect(css, name).toMatch(new RegExp(`\\.band-${name} \\{[^}]*--band: ${colour}[^}]*--band-ink: ${wordsOn(colour).ink}`));
    for (const w of [WORDS.light, WORDS.dark]) expect(css).toContain(`--ink: ${w.ink}; --soft: ${w.soft}; --blue: ${w.accent}`);
    expect(PUBLIC_DEPARTMENTS.map((d) => d.house).sort()).toEqual(Object.keys(DEPARTMENTS).sort());
  });
});
