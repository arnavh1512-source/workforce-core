/**
 * The season's and the festival's pictures (ADR-0082): our own drawings, written as inline SVG.
 * Presentation attributes only (the security policy refuses style attributes); all movement is
 * in season.css, on transform and opacity. No figures of faith, no flags: lamps, colours, kites,
 * flowers, food, rain, light.
 */
import { BUILDINGS } from "./art.ts";
import type { Moment, Theme } from "./seasons.ts";

const g = (inner: string, attrs = "") => `<g${attrs ? ` ${attrs}` : ""}>${inner}</g>`;
const at = (x: number, y: number, inner: string, scale = 1) => g(inner, `transform="translate(${x} ${y})${scale === 1 ? "" : ` scale(${scale})`}"`);
const circle = (cx: number, cy: number, r: number, fill: string, more = "") => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"${more ? ` ${more}` : ""}/>`;
const rect = (x: number, y: number, w: number, h: number, fill: string, rx = 0) => `<rect x="${x}" y="${y}" width="${w}" height="${h}"${rx ? ` rx="${rx}"` : ""} fill="${fill}"/>`;
const path = (d: string, fill: string, more = "") => `<path d="${d}" fill="${fill}"${more ? ` ${more}` : ""}/>`;
const line = (d: string, colour: string, width = 1.5) => `<path d="${d}" fill="none" stroke="${colour}" stroke-width="${width}" stroke-linecap="round" stroke-linejoin="round"/>`;
/** The same picture each time: a small fixed spread, never Math.random. */
const spread = (n: number, max: number, seed: number) => Math.round((((n * 137.508 + seed * 53.7) % 100) / 100) * max);

// ---- the things of the festivals, each drawn standing on (0, 0) unless said ----
export const diya = () => g(path("M-7-5h14c0 4-3 6-7 6s-7-2-7-6z", "#b5562b") + path("M-7-5h14l-2 1h-10z", "#e08a4e"))
  + g(path("M0-15c3 4 3 6 0 8-3-2-3-4 0-8z", "#ffb52e") + path("M0-11c1.500 2 1.500 3 0 4-1.500-1-1.500-2 0-4z", "#fff2b0"), `class="flame"`);
export const kite = (colour: string, second: string) => path("M0-14L11 0 0 16-11 0z", colour) + path("M0-14L11 0H-11z", second) + line("M0-14V16M-11 0Q0-7 11 0", "#2c2a3b", 0.8) + line("M0 16q6 8 0 14t2 14", "#857e8f", 0.9);
export const flower = (colour: string, r = 3) => [0, 72, 144, 216, 288].map((a) => g(circle(0, -r, r * 0.75, colour), `transform="rotate(${a})"`)).join("") + circle(0, 0, r * 0.6, "#ffd66b");
export const carpet = (rings: string[], rx: number) => rings.map((c, i) => `<ellipse cx="0" cy="0" rx="${Math.round(rx * (1 - i / (rings.length + 0.4)))}" ry="${Math.round(rx * 0.3 * (1 - i / (rings.length + 0.4)))}" fill="${c}"/>`).join("") + at(0, 0, flower("#fff", 2.5));
export const rangoli = () => carpet(["#a23b62", "#ffd66b", "#2aa3b8", "#fff", "#ef6f91"], 34);
export const lantern = (colour: string) => line("M0-16V-8", "#857e8f", 1) + rect(-4, -9, 8, 3, "#8a6a45", 1) + path("M-7-6h14l2 10-4 8h-10l-4-8z", colour) + path("M-3-4h6l1 8-2 6h-4l-2-6z", "#ffe9a8") + rect(-3, 12, 6, 2, "#8a6a45");
export const bunting = (x1: number, x2: number, y: number, colours: string[]) => {
  const n = Math.round((x2 - x1) / 24);
  return line(`M${x1} ${y}Q${(x1 + x2) / 2} ${y + 14} ${x2} ${y}`, "#857e8f", 0.8) + Array.from({ length: n }, (_, i) => {
    const t = (i + 0.5) / n, x = Math.round(x1 + (x2 - x1) * t), dip = Math.round(y + 28 * t * (1 - t));
    return path(`M${x - 5} ${dip}h10l-5 11z`, colours[i % colours.length]!);
  }).join("");
};
export const garland = (x1: number, x2: number, y: number, colours: string[], leaf = false) => {
  const n = Math.round((x2 - x1) / 9);
  return Array.from({ length: n + 1 }, (_, i) => {
    const t = i / n, x = Math.round(x1 + (x2 - x1) * t), dip = Math.round(y + 24 * t * (1 - t));
    return leaf && i % 2 ? path(`M${x} ${dip}q5 6 0 12q-5-6 0-12z`, "#4f9d2d") : circle(x, dip, 4, colours[i % colours.length]!);
  }).join("");
};
export const lights = (x1: number, x2: number, y: number) => line(`M${x1} ${y}Q${(x1 + x2) / 2} ${y + 10} ${x2} ${y}`, "#4d5b6e", 0.8) + Array.from({ length: 7 }, (_, i) => {
  const t = (i + 0.5) / 7, x = Math.round(x1 + (x2 - x1) * t), dip = Math.round(y + 20 * t * (1 - t) + 3);
  return circle(x, dip, 2.6, ["#e8333a", "#ffd66b", "#2f9e78", "#3f86e0"][i % 4]!, `class="twinkle t${i % 3}"`);
}).join("");
export const firework = (colour: string) => g(Array.from({ length: 10 }, (_, i) => g(line("M0-7V-17", colour, 2) + circle(0, -21, 1.4, colour), `transform="rotate(${i * 36})"`)).join(""), `class="burst"`);
export const tree = () => rect(-3, -10, 6, 10, "#8a6a45") + path("M0-74L18-46h-8l16 22h-9l15 18H-32l15-18h-9l16-22h-8z", "#2f7d52")
  + [[-4, -54], [8, -40], [-12, -28], [10, -20], [0, -14], [-22, -12], [22, -10]].map(([x, y], i) => circle(x!, y!, 3, ["#e8333a", "#ffd66b", "#3f86e0"][i % 3]!, `class="twinkle t${i % 3}"`)).join("")
  + path("M0-84l3 7h7l-6 4 2 8-6-5-6 5 2-8-6-4h7z", "#ffd66b");
export const pot = (colour: string) => path("M-11-20h22l-3 4c8 8 6 16-8 16s-16-8-8-16z", colour) + rect(-12, -23, 24, 4, "#8a4a2c", 2) + line("M-9-9q9 5 18 0", "#fff6e6", 1.5);
export const sweets = () => path("M-22-6h44l-4 6h-36z", "#857e8f") + [-12, 0, 12].map((x) => path(`M${x - 7}-6c0-6 4-8 7-13 3 5 7 7 7 13z`, "#f0a62e") + circle(x, -16, 1.2, "#fff6e6")).join("");
export const stall = () => rect(-26, -20, 52, 20, "#fff6e6") + rect(-28, -24, 56, 5, "#8a6a45", 2) + rect(-24, -44, 3, 22, "#8a6a45") + rect(21, -44, 3, 22, "#8a6a45") + path("M-30-44h60l-4 10q-4 4-8 0-4 4-8 0-4 4-8 0-4 4-8 0-4 4-8 0-4 4-8 0z", "#e8333a")
  + [-15, -5, 5, 15, -10, 0, 10].map((x, i) => `<ellipse cx="${x}" cy="${i < 4 ? -27 : -33}" rx="5.500" ry="4.500" fill="${i % 3 ? "#f2b60c" : "#f28c28"}"/>`).join("");
export const mango = () => `<ellipse cx="0" cy="0" rx="10" ry="8" fill="#f2b60c" transform="rotate(-20)"/>` + path("M4-8q8-6 12 0-8 5-12 0z", "#4f9d2d");
export const sticks = () => g(rect(-2, -30, 4, 32, "#a23b62", 2) + rect(-2, -24, 4, 4, "#ffd66b") + rect(-2, -14, 4, 4, "#2aa3b8"), `transform="rotate(35 0 -14)"`) + g(rect(-2, -30, 4, 32, "#2aa3b8", 2) + rect(-2, -24, 4, 4, "#ffd66b") + rect(-2, -14, 4, 4, "#a23b62"), `transform="rotate(-35 0 -14)"`);
export const umbrella = (colour: string) => path("M-15 0a15 13 0 0 1 30 0q-5-4-10 0-5-4-10 0-5-4-10 0z", colour) + line("M0 0v17a3 3 0 0 0 6 0", "#2c2a3b", 1.6);
export const person = (coat: string) => rect(-5, -12, 3.500, 12, "#2c2a3b", 1.5) + rect(1.500, -12, 3.500, 12, "#2c2a3b", 1.5) + path("M-9-10c0-12 4-15 9-15s9 3 9 15z", coat) + circle(0, -30, 6, "#d99a6c") + path("M-6-31c0-8 12-8 12 0-4-3-8-3-12 0z", "#241712");
const leafTree = (crown: string, shade: string) => rect(-3, -18, 6, 18, "#8a6a45") + circle(0, -30, 17, crown) + circle(9, -22, 11, shade);
export const gift = (colour: string) => rect(-9, -14, 18, 14, colour, 2) + rect(-2, -14, 4, 14, "#ffd66b") + line("M0-14c-8-10-12 2 0 0 8-10 12 2 0 0", "#ffd66b", 1.8);

// ---- weather: a field of small things, drawn twice one above the other so that falling never shows a seam ----
function falling(kind: Theme, width: number, height: number): string {
  const what: Record<string, [n: number, one: (i: number, x: number, y: number) => string]> = {
    winter: [16, (i, x, y) => circle(x, y, 1.6 + (i % 3) * 0.7, "#fff", `stroke="#9fb6c8" stroke-width=".600"`)],
    monsoon: [34, (_i, x, y) => line(`M${x} ${y}l-3 9`, "#5f87ad", 1.1)],
    spring: [9, (i, x, y) => `<ellipse cx="${x}" cy="${y}" rx="3" ry="1.800" fill="${i % 2 ? "#ef6f91" : "#f7a8bd"}" transform="rotate(${i * 47} ${x} ${y})"/>`],
    autumn: [8, (i, x, y) => g(path("M0-5q6 3 0 10-6-7 0-10z", i % 2 ? "#c9642c" : "#d99a2b"), `transform="translate(${x} ${y}) rotate(${i * 61})"`)],
    holi: [20, (i, x, y) => circle(x, y, 1.5 + (i % 3), ["#e8417f", "#2aa3b8", "#f2b60c", "#7a4fd0", "#4f9d2d"][i % 5]!)],
  };
  const w = what[kind];
  if (!w) return "";
  const [n, one] = w;
  return [1, 2].map((layer) => {
    const count = Math.round((n * width) / 1200) + 3;
    const field = Array.from({ length: count }, (_, i) => one(i + layer, spread(i + layer * 31, width, layer), spread(i * 7 + layer * 3, height, layer + 2))).join("");
    return g(field + at(0, -height, field), `class="fall fall${layer} h${height} k-${kind}"`);
  }).join("");
}

/** Snow lying on a roof, in the building's own 120 by 96 box. */
function cap(slug: string): string {
  const white = (d: string) => path(d, "#fff", `stroke="#c3d5e2" stroke-width=".800"`);
  if (slug === "finance" || slug === "legal") return white("M14 42L60 14l46 28-8-1q-4 3-7-3t-9-4-10-8-12-6-13 6-9 8-9 4-7 4z");
  if (slug === "hr" || slug === "operations" || slug === "invoices") return white("M16 46L60 16l44 30-8-1q-4 4-7-2t-10-5-9-9-10-5-11 5-9 9-10 5-7 3z");
  if (slug === "it" || slug === "reports") return white("M30 14q2-7 10-5t12-2 14 2 12-1 12 6q-30 3-60 0z") + white("M16 51q4-6 10-3t10 2z") + white("M84 59q4-6 10-3t10 2z");
  if (slug === "sales" || slug === "marketing") return white("M16 27q3-9 14-6t18-3 22 3 20-2 14 8q-44 3-88 0z");
  if (slug === "procurement" || slug === "inventory") return [18, 46, 74].map((x) => white(`M${x} 26l28 20-9-2q-3 2-5-4t-8-6z`)).join("");
  return white("M33 29q10-14 27-13t27 13q-6 4-10 0t-9 2-10-2-10 2-8-3z");
}

/** A town building as it stands in the season: lit at night, with snow in winter. */
export function house(slug: string, m: Pick<Moment, "night" | "season">): string {
  let inner = BUILDINGS[slug]!.replace(/^<svg[^>]*>/, "").replace(/<\/svg>$/, "");
  if (m.night) {
    inner = inner.replaceAll('fill="#bfe0f2"', 'fill="#ffd66b"').replaceAll('fill="#fff6e6"', 'fill="#a49dba"').replaceAll('fill="#efe1c8"', 'fill="#837b9e"')
      + path("M55 89V75a5 5 0 0 1 10 0v14z", "#ffd66b");
  }
  return inner + (m.season === "winter" ? cap(slug) : "");
}

const SKY: Record<Moment["season"], [sky: string, ground: string]> = {
  winter: ["#e2edf5", "#eef4f8"], spring: ["#e4f2ee", "#cbe4ae"], summer: ["#fdefcd", "#e6d49b"], monsoon: ["#d5dde6", "#a9cb9a"], autumn: ["#f8eadb", "#dcc48f"],
};
const NIGHT: [string, string] = ["#34314f", "#55516f"];
const RICH = ["#e8417f", "#f2b60c", "#2aa3b8", "#4f9d2d", "#7a4fd0"];
const CALM = ["#4f5b93", "#2aa3b8", "#c9a15a", "#8c5a7c", "#3f86e0"];
const MARIGOLD = ["#f28c28", "#f2b60c"];

/** What a theme adds: `sky` behind the buildings, `roofs` on them, `ground` in front. `x` places are across the width. */
type Dress = { sky: string; roofs: string; ground: string };
function dress(m: Moment, width: number, floor: number, mid: number, roofAt: Array<[number, number]>, skyTop: number): Dress {
  const d: Dress = { sky: "", roofs: "", ground: "" };
  const along = (step: number, from: number, item: (i: number) => string) => Array.from({ length: Math.floor((width - from * 2) / step) + 1 }, (_, i) => at(from + i * step, floor + 8, item(i))).join("");
  const kites = (colours: string[]) => [0.12, 0.27, 0.42, 0.58, 0.73, 0.88].map((f, i) => g(at(Math.round(width * f), skyTop + 14 + (i % 3) * 9, g(kite(colours[i % colours.length]!, colours[(i + 2) % colours.length]!), `class="bob b${i % 3}"`), 0.75), "")).join("");
  const bursts = () => [0.22, 0.39, 0.55, 0.79].map((f, i) => at(Math.round(width * f), skyTop + 16 + (i % 2) * 10, firework(RICH[i % RICH.length]!), m.night ? 1 : 0.8)).join("");
  // Strung above the roofs, so that no building's sign is covered.
  const strings = (make: (x1: number, x2: number, y: number) => string) => roofAt.map(([x, y]) => make(x - 44, x + 44, y - 12)).join("");
  switch (m.theme) {
    case "winter": d.ground = at(mid, floor + 6, circle(0, -10, 11, "#fff", 'stroke="#c3d5e2"') + circle(0, -26, 7.5, "#fff", 'stroke="#c3d5e2"') + circle(-2.5, -28, 1.1, "#2c2a3b") + circle(2.5, -28, 1.1, "#2c2a3b") + path("M0-26l8 2-8 1z", "#f28c28") + rect(-7, -20, 14, 3, "#a23b62", 1.5) + rect(-6, -36, 12, 3, "#2c2a3b") + rect(-4, -43, 8, 8, "#2c2a3b")); break;
    case "spring": d.ground = [-90, -30, 30, 90].map((x, i) => at(mid + x, floor + 7, leafTree(i % 2 ? "#f4a9bd" : "#8cc56f", i % 2 ? "#ef8ea8" : "#6cb35a"), 0.75)).join("") + along(70, 24, (i) => flower(i % 2 ? "#ef6f91" : "#a65fd4", 3)); break;
    case "summer": d.sky = at(mid, skyTop + 24, circle(0, 0, 14, "#f2b60c") + g(Array.from({ length: 8 }, (_, i) => g(line("M0-19v-7", "#f2b60c", 2.6), `transform="rotate(${i * 45})"`)).join(""), 'class="turn"'));
      d.ground = at(mid, floor + 8, stall(), 1.05) + at(mid - 64, floor + 8, leafTree("#6cb35a", "#5aa04b") + at(-6, -30, mango(), 0.45) + at(8, -22, mango(), 0.45)); break;
    case "monsoon": d.ground = [0.1, 0.36, 0.66, 0.9].map((f, i) => `<ellipse class="ripple r${i % 3}" cx="${Math.round(width * f)}" cy="${floor + 8}" rx="24" ry="3.500" fill="#8fb4d4"/>`).join("")
      + [-34, 0, 34].map((x, i) => at(mid + x, floor + 7, person(["#a23b62", "#3f86e0", "#f2b60c"][i]!) + at(3, -44, umbrella(["#e8333a", "#2f9e78", "#7a4fd0"][i]!)), 0.95)).join(""); break;
    case "autumn": d.ground = [-60, 60].map((x) => at(mid + x, floor + 7, leafTree("#d99a2b", "#c9642c"), 0.9)).join("") + along(46, 30, (i) => path("M0-4q7 1 0 5-7-4 0-5z", i % 2 ? "#c9642c" : "#d99a2b")) + at(mid, floor + 7, path("M-20 0q20-18 40 0z", "#c9813a")); break;
    case "newyear": d.sky = bursts(); d.roofs = strings((a, b, y) => bunting(a, b, y, RICH)); d.ground = at(mid - 20, floor + 7, gift("#a23b62")) + at(mid + 8, floor + 7, gift("#2aa3b8"), 1.3); break;
    case "uttarayan": d.sky = kites(RICH); d.ground = at(mid - 18, floor + 8, person("#e8417f")) + at(mid + 18, floor + 8, person("#2aa3b8")) + at(mid + 48, floor + 8, sweets(), 0.8); break;
    case "republic": d.sky = kites(CALM); d.ground = along(48, 24, (i) => line("M0 0v-10", "#4f9d2d") + at(0, -12, flower(["#f2b60c", "#8c5a7c", "#3f86e0"][i % 3]!, 4))); break;
    case "independence": d.sky = kites(["#e8417f", "#2aa3b8", "#7a4fd0", "#f2b60c"]); d.ground = along(84, 40, (i) => at(0, 0, pot(i % 2 ? "#c9642c" : "#a23b62"), 0.7) + at(0, -22, flower("#f7a8bd", 5))) + at(mid, floor + 7, leafTree("#8cc56f", "#6cb35a"), 0.8); break;
    case "holi": d.sky = [0.16, 0.34, 0.63, 0.83].map((f, i) => at(Math.round(width * f), skyTop + 22 + (i % 2) * 8, g(Array.from({ length: 16 }, (_, k) => circle(spread(k, 46, i) - 23, spread(k * 3 + 1, 22, i) - 11, 1.4 + (k % 4) * 0.8, RICH[i % RICH.length]!)).join(""), `class="puff p${i % 3}"`))).join("");
      d.ground = along(58, 20, (i) => `<ellipse cx="0" cy="0" rx="17" ry="3.500" fill="${RICH[i % RICH.length]}"/>`) + [-30, 0, 30].map((x, i) => at(mid + x, floor + 8, pot(RICH[i]!), 0.85)).join(""); break;
    case "ugadi": d.roofs = strings((a, b, y) => garland(a, b, y, MARIGOLD, true)); d.ground = at(mid, floor + 6, rangoli(), 0.85) + at(mid - 46, floor + 8, pot("#c9642c"), 0.9) + at(mid + 46, floor + 8, pot("#a8702c"), 0.9); break;
    case "eidfitr": case "eidadha": d.roofs = roofAt.map(([x, y], i) => at(x - 60, y - 16, g(lantern(["#2aa3b8", "#a23b62", "#c9a15a"][i % 3]!), `class="swing s${i % 3}"`))).join("");
      d.ground = at(mid, floor + 8, rect(-48, -10, 96, 4, "#8a6a45", 2) + rect(-42, -6, 4, 6, "#8a6a45") + rect(38, -6, 4, 6, "#8a6a45")) + at(mid - 22, floor - 2, sweets()) + at(mid + 24, floor - 2, m.theme === "eidfitr" ? sweets() : pot("#c9642c"), 0.9); break;
    case "rakhi": d.roofs = strings((a, b, y) => garland(a, b, y, ["#e8417f", "#f2b60c"])); d.ground = [-60, 0, 60].map((x, i) => at(mid + x, floor - 6, line("M-28 0Q-14-8 0 0T28 0", RICH[i]!, 2.5) + at(0, 0, carpet([RICH[i]!, "#ffd66b", RICH[(i + 2) % 5]!], 13)) + at(0, 0, flower("#e8333a", 5)))).join(""); break;
    case "onam": d.roofs = strings((a, b, y) => garland(a, b, y, MARIGOLD)); d.ground = at(mid, floor + 4, carpet(["#4f9d2d", "#f28c28", "#fff", "#e8417f", "#f2b60c", "#7a4fd0"], 66)); break;
    case "janmashtami": d.roofs = strings((a, b, y) => garland(a, b, y, MARIGOLD, true)); d.sky = at(mid, skyTop, line("M0 0V30", "#8a6a45", 2) + at(0, 52, g(pot("#c9642c") + at(0, -25, flower("#f2b60c", 4)), 'class="swing s0"'))); d.ground = along(34, 22, (i) => flower(i % 2 ? "#f7a8bd" : "#fff", 3)); break;
    case "ganesh": d.roofs = strings((a, b, y) => garland(a, b, y, ["#f28c28", "#e8333a", "#f2b60c"])); d.ground = at(mid, floor + 8, sweets(), 1.4) + [-62, -46, 46, 62].map((x) => at(mid + x, floor + 4, flower("#e8333a", 5))).join(""); break;
    case "navratri": d.roofs = strings((a, b, y) => bunting(a, b, y, RICH)); d.ground = [-66, -22, 22, 66].map((x, i) => at(mid + x, floor + 5, g(sticks(), `class="sway s${i % 2}"`))).join("") + along(96, 48, () => diya()); break;
    case "dussehra": d.roofs = strings((a, b, y) => garland(a, b, y, MARIGOLD, true) + garland(a + 8, b - 8, y + 7, MARIGOLD)); d.ground = along(48, 24, () => flower("#f28c28", 4)) + at(mid, floor + 8, sweets()); break;
    case "diwali": d.sky = m.night ? bursts() : ""; d.roofs = strings(lights); d.ground = along(40, 14, (i) => (Math.abs(14 + i * 40 - mid) < 44 ? "" : diya())) + at(mid, floor + 6, rangoli()) + at(mid - 44, floor + 8, diya(), 1.2) + at(mid + 44, floor + 8, diya(), 1.2); break;
    case "gurunanak": d.roofs = strings(lights); d.ground = along(34, 14, (i) => (Math.abs(14 + i * 34 - mid) < 30 ? "" : diya())) + at(mid, floor + 8, pot("#857e8f"), 1.3); break;
    case "christmas": d.roofs = strings(lights); d.ground = at(mid, floor + 8, tree()) + at(mid - 40, floor + 8, gift("#a23b62")) + at(mid + 42, floor + 8, gift("#3f86e0")) + at(mid + 62, floor + 8, gift("#2f9e78"), 0.8); break;
  }
  return d;
}

/** Winter's snow and the other weather go on under a festival. */
const weather = (m: Moment, width: number, height: number) => falling(m.theme === "holi" ? "holi" : m.season, width, height);

const moonAndStars = (width: number, x: number, y: number, height: number) => at(x, y, circle(0, 0, 10, "#f6efd2") + circle(4, -3, 8, NIGHT[0]))
  + Array.from({ length: Math.round(width / 70) }, (_, i) => circle(spread(i, width, 5), 4 + spread(i * 3, height, 9), 1, "#d8d3ea")).join("");

const STRIP_HOUSES: Array<[slug: string, x: number]> = [["invoices", 20], ["customer_support", 162], ["reports", 280], ["finance", 398], ["sales", 690], ["hr", 808], ["procurement", 926], ["legal", 1054]];

/** The street at the top of Home: about 120 px high, cropped at the sides on a narrow page. Decoration only. */
export function townStrip(m: Moment): string {
  const [sky, ground] = m.night ? NIGHT : SKY[m.season];
  const d = dress(m, 1200, 106, 600, STRIP_HOUSES.map(([, x]) => [x + 54, 36]), 0);
  // The box crops the sides (season.css), so the drawing is written like the site's others: viewBox and hidden.
  return `<div class="town-strip season-art" data-theme="${m.theme}"${m.night ? ' data-night="yes"' : ""}><svg class="street" viewBox="0 0 1200 120" aria-hidden="true">`
    + rect(0, 0, 1200, 120, sky) + (m.night ? moonAndStars(1200, 748, 24, 40) : "") + d.sky
    + STRIP_HOUSES.map(([slug, x]) => at(x, 24, house(slug, m), 0.9)).join("")
    + d.roofs + rect(0, 108, 1200, 12, ground) + (m.season === "winter" && !m.night ? line("M0 108H1200", "#c3d5e2", 1) : "") + d.ground + weather(m, 1200, 120) + `</svg></div>`;
}

/** Where the buildings stand in town.svg: slug, x, y, scale (their 60,94 sits there). */
const PICTURE: Array<[string, number, number, number]> = [["legal", 130, 436, 1.5], ["reports", 330, 424, 1.35], ["sales", 515, 440, 1.55], ["finance", 130, 604, 1.7], ["hr", 520, 606, 1.65]];

/** Laid over the sign-in page's town picture, in the same 640 by 640 box. Decoration only. */
export function townOverlay(m: Moment): string {
  const d = dress(m, 640, 618, 445, PICTURE.map(([, x, y, s]) => [x, Math.round(y - 82 * s)]), 40);
  const night = m.night
    // The sky down to town.svg's hills goes dark; what stands on the ground is only shaded.
    ? path("M0 0H640V365C600 350 540 400 420 385S150 340 0 400z", NIGHT[0]) + path("M0 400C150 340 300 370 420 385S600 350 640 365V640H0z", NIGHT[0], 'opacity=".400"') + moonAndStars(640, 560, 120, 300)
      + PICTURE.map(([slug, x, y, s]) => g(house(slug, { night: true, season: m.season }), `transform="translate(${x} ${y}) scale(${s}) translate(-60 -94)"`)).join("")
    : m.season === "winter" ? PICTURE.map(([slug, x, y, s]) => g(cap(slug), `transform="translate(${x} ${y}) scale(${s}) translate(-60 -94)"`)).join("")
    : m.season === "monsoon" ? rect(0, 0, 640, 640, "#4d5b6e").replace("/>", ' opacity=".160"/>') : "";
  return `<svg class="town-over season-art" viewBox="0 0 640 640" preserveAspectRatio="xMidYMax slice" aria-hidden="true" data-theme="${m.theme}"${m.night ? ' data-night="yes"' : ""}>${night}${d.sky}${d.roofs}${d.ground}${weather(m, 640, 640)}</svg>`;
}

const XMLNS = 'xmlns="http://www.w3.org/2000/svg"';
/** A still little scene for an empty list: two buildings in the season, and the festival's things. Served as a file. */
export function emptyScene(theme: Theme, season: Moment["season"]): string {
  const m: Moment = { date: "", hour: 12, season, festival: null, theme, activity: theme, night: false };
  const d = dress(m, 260, 100, 130, [[62, 30], [198, 30]], 0);
  return `<svg ${XMLNS} viewBox="0 0 260 112">${at(8, 18, house("hr", m), 0.9)}${at(144, 18, house("customer_support", m), 0.9)}${rect(6, 104, 248, 4, "#cdbfa2", 2)}${d.sky}${d.roofs}${d.ground}</svg>`;
}

/** The season's or festival's small thing: beside an empty line, and by the bell on a festival day. Served as a file. */
export function festivalMark(theme: Theme): string {
  const one: Partial<Record<Theme, string>> = {
    winter: [0, 60, 120].map((a) => g(line("M0-9V9M-3-7l3 3 3-3M-3 7l3-3 3 3", "#5f87ad", 1.6), `transform="rotate(${a})"`)).map((s) => at(12, 12, s)).join(""),
    summer: circle(12, 12, 5, "#f2b60c") + [0, 45, 90, 135, 180, 225, 270, 315].map((a) => at(12, 12, g(line("M0-7.500v-3", "#c98a00", 1.8), `transform="rotate(${a})"`))).join(""),
    monsoon: at(12, 9, umbrella("#3f86e0"), 0.65), autumn: at(12, 12, path("M0-9q11 5 0 18-11-13 0-18z", "#c9642c") + line("M0-4V12", "#8a4a2c", 1.2)),
    ugadi: at(12, 12, flower("#f28c28", 7)), rakhi: at(12, 12, line("M-11 0q5-5 11 0t11 0", "#e8333a", 2) + circle(0, 0, 5, "#f2b60c") + circle(0, 0, 2, "#e8417f")), onam: at(12, 14, carpet(["#4f9d2d", "#f28c28", "#e8417f"], 11)),
    dussehra: at(12, 12, flower("#f28c28", 7)),
    uttarayan: at(12, 9, kite("#f2b60c", "#e8417f"), 0.6), republic: at(12, 9, kite("#7fc6d4", "#c9a15a"), 0.6), independence: at(12, 9, kite("#e8417f", "#7fc6d4"), 0.6),
    diwali: at(12, 20, diya(), 1.2), gurunanak: at(12, 20, diya(), 1.2), navratri: at(12, 20, sticks(), 0.7), christmas: at(12, 23, tree(), 0.27),
    eidfitr: at(12, 11, lantern("#2aa3b8"), 0.75), eidadha: at(12, 11, lantern("#c9a15a"), 0.75), janmashtami: at(12, 22, pot("#e08a4e"), 0.9),
    ganesh: at(12, 20, sweets(), 0.5), newyear: at(12, 12, firework("#ffd66b"), 0.5), holi: circle(9, 10, 6, "#e8417f") + circle(16, 13, 5, "#2aa3b8") + circle(11, 17, 4, "#f2b60c"),
  };
  return `<svg ${XMLNS} viewBox="0 0 24 24">${one[theme] ?? at(12, 12, flower("#f7a8bd", 7))}</svg>`;
}
