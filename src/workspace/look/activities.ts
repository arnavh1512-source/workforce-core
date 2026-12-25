/**
 * "Take a break" (ADR-0082): one ten-second thing to do for each season and festival, by CSS
 * alone (checkboxes; season.css shows each step's drawing). Nothing is stored, sent or counted.
 */
import { html, Safe } from "../../console/html.ts";
import { bunting, carpet, diya, firework, flower, garland, gift, house, kite, lantern, mango, person, pot, rangoli, sweets, tree, umbrella } from "./scenes.ts";
import type { Theme } from "./seasons.ts";

const g = (inner: string, attrs = "") => `<g${attrs ? ` ${attrs}` : ""}>${inner}</g>`;
const at = (x: number, y: number, inner: string, scale = 1) => g(inner, `transform="translate(${x} ${y})${scale === 1 ? "" : ` scale(${scale})`}"`);
const circle = (cx: number, cy: number, r: number, fill: string, more = "") => `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${fill}"${more ? ` ${more}` : ""}/>`;
const rect = (x: number, y: number, w: number, h: number, fill: string, rx = 0) => `<rect x="${x}" y="${y}" width="${w}" height="${h}"${rx ? ` rx="${rx}"` : ""} fill="${fill}"/>`;
const path = (d: string, fill: string, more = "") => `<path d="${d}" fill="${fill}"${more ? ` ${more}` : ""}/>`;
const line = (d: string, colour: string, width = 1.5) => `<path d="${d}" fill="none" stroke="${colour}" stroke-width="${width}" stroke-linecap="round"/>`;

export type Activity = {
  title: string; steps: string[]; end: string;
  /** Steps come one at a time, in order. */ seq?: boolean;
  sky?: string; base: string;
  /** Shown once step i is ticked. */ parts: string[];
  /** Shown until step i is ticked. */ before?: string[];
  /** Shown when every step is ticked. */ fin?: string;
};

const PAPER = "#fbf6ea", DUSK = "#34314f", SKY = "#e2edf5", GREEN = "#cbe4ae";
const COLOURS = ["#e8417f", "#f2b60c", "#2aa3b8", "#4f9d2d", "#7a4fd0", "#f28c28", "#e8333a"];
const floor = (fill: string) => rect(0, 132, 320, 18, fill);
const each = <T>(n: number, f: (i: number) => T) => Array.from({ length: n }, (_, i) => f(i));
const sparkle = (x: number, y: number) => path(`M${x} ${y - 7}l2 5 5 2-5 2-2 5-2-5-5-2 5-2z`, "#ffd66b");
const stars = sparkle(40, 24) + sparkle(280, 30) + sparkle(96, 14) + sparkle(230, 12);
const spot = (i: number, n: number, from = 40, to = 280) => Math.round(from + (i * (to - from)) / Math.max(1, n - 1));
const splash = (x: number, y: number, c: string) => [[0, 0, 17], [16, -8, 8], [-15, 9, 10], [9, 15, 6], [-18, -10, 5], [21, 8, 3]].map(([dx, dy, r]) => circle(x + dx!, y + dy!, r!, c)).join("");
const bowl = (x: number) => path(`M${x - 30} 104h60c0 18-14 28-30 28s-30-10-30-28z`, "#c9642c") + rect(x - 34, 100, 68, 6, "#8a4a2c", 3);
const sapling = line("M0 0v-20", "#4f9d2d", 2.5) + path("M0-18q-14-2-14-14 14 0 14 14zM0-12q14-2 14-14-14 0-14 14z", "#6cb35a");
const bloom = (c: string) => flower(c, 8);
const bare = (x: number) => circle(x, 66, 4.5, "#8a6a45");

export const ACTIVITIES: Record<Theme, Activity> = {
  winter: { title: "Dress the snowman", steps: ["Put on the hat", "Tie the scarf", "Add a carrot nose"], end: "The snowman looks ready for the cold.",
    sky: SKY, base: floor("#eef4f8") + circle(160, 108, 30, "#fff", 'stroke="#c3d5e2" stroke-width="1.500"') + circle(160, 66, 22, "#fff", 'stroke="#c3d5e2" stroke-width="1.500"') + circle(152, 60, 2.6, "#2c2a3b") + circle(168, 60, 2.6, "#2c2a3b") + line("M152 77q8 6 16 0", "#2c2a3b", 1.8) + [98, 110, 122].map((y) => circle(160, y, 2.6, "#2c2a3b")).join(""),
    parts: [rect(140, 42, 40, 6, "#2c2a3b", 2) + rect(147, 18, 26, 26, "#2c2a3b", 2) + rect(147, 36, 26, 5, "#a23b62"), rect(139, 83, 42, 9, "#a23b62", 4) + rect(170, 88, 10, 26, "#a23b62", 3), path("M160 66l24 5-24 5z", "#f28c28")],
    fin: [[60, 40], [90, 90], [240, 50], [270, 100], [210, 24], [110, 30]].map(([x, y]) => circle(x!, y!, 3, "#fff", 'stroke="#9fb6c8"')).join("") },
  spring: { title: "Open the flowers", steps: each(5, (i) => `Open flower ${i + 1}`), end: "The whole branch is in flower.",
    sky: "#e4f2ee", base: floor(GREEN) + line("M20 120Q100 40 300 72", "#8a6a45", 6) + line("M110 76q10-30 40-36M200 66q20 24 50 30", "#8a6a45", 3),
    before: [bare(66), bare(112), bare(150), bare(212), bare(276)],
    parts: [[66, 82], [112, 64], [150, 40], [212, 66], [276, 68]].map(([x, y], i) => at(x!, y!, bloom(["#ef6f91", "#f7a8bd", "#a65fd4", "#ef6f91", "#f7a8bd"][i]!))) },
  summer: { title: "Fill the mango basket", steps: each(5, (i) => `Pick mango ${i + 1}`), end: "A full basket. Enough for everyone.",
    sky: "#fdefcd", base: floor("#e6d49b") + circle(70, 34, 30, "#6cb35a") + circle(104, 42, 24, "#5aa04b") + rect(76, 56, 9, 76, "#8a6a45") + path("M184 100h96l-12 32h-72z", "#c9914a") + line("M188 112h88M192 122h80", "#8a6a45", 2),
    before: [[52, 40], [78, 28], [96, 50], [62, 58], [112, 36]].map(([x, y]) => at(x!, y!, mango())),
    parts: [[206, 96], [232, 92], [258, 96], [220, 82], [246, 80]].map(([x, y]) => at(x!, y!, mango(), 1.3)) },
  monsoon: { title: "Open the umbrellas", steps: each(4, (i) => `Umbrella ${i + 1}`), end: "Everyone is dry. Let it pour.",
    sky: "#d5dde6", base: floor("#a9cb9a") + each(22, (i) => line(`M${18 + i * 14} ${10 + ((i * 53 + (i % 4) * 7) % 47)}l-3 10`, "#5f87ad", 1.3)).join("") + each(4, (i) => at(spot(i, 4, 56, 264), 132, person(COLOURS[i]!), 1.5)).join(""),
    parts: each(4, (i) => at(spot(i, 4, 56, 264) + 3, 62, umbrella(COLOURS[(i + 3) % 7]!), 1.9)),
    fin: path("M44 58a116 46 0 0 1 232 0", "none", 'stroke="#f2b60c" stroke-width="4"') + path("M52 60a108 42 0 0 1 216 0", "none", 'stroke="#2aa3b8" stroke-width="4"') },
  autumn: { title: "Sweep the leaves", steps: each(5, (i) => `Sweep leaf ${i + 1}`), end: "A tidy path, and one good pile.",
    sky: "#f8eadb", base: floor("#dcc48f") + circle(50, 40, 28, "#d99a2b") + circle(74, 56, 18, "#c9642c") + rect(46, 58, 9, 74, "#8a6a45"),
    before: each(5, (i) => at(100 + i * 30, 129, path("M0-9q12 2 0 12-12-6 0-12z", i % 2 ? "#c9642c" : "#d99a2b"))),
    parts: each(5, (i) => at(268, 130 - i * 7, path(`M${-28 + i * 5} 2q${28 - i * 5}-22 ${56 - i * 10} 0z`, i % 2 ? "#c9642c" : "#d99a2b"))) },
  newyear: { title: "Fill the sky for the new year", steps: each(4, (i) => `Light number ${i + 1}`), end: "Here is to a good year of work, and good rest too.",
    sky: DUSK, base: at(128, 58, house("reports", { night: true, season: "winter" }), 0.8) + floor("#55516f"),
    parts: each(4, (i) => at([52, 108, 222, 276][i]!, [52, 30, 34, 62][i]!, g(firework(COLOURS[i]!), ""), 1.5)), fin: stars },
  uttarayan: { title: "Fly the kite", seq: true, steps: ["Let out some string", "Let it climb", "Higher still", "Cut the other kite"], end: "Kai po che! The sky is yours.",
    sky: SKY, base: floor(GREEN) + at(46, 132, person("#e8417f"), 1.3) + g(at(90, 100, kite("#e8417f", "#f2b60c"), 1.4), 'class="flyer"') + g(at(226, 40, kite("#2aa3b8", "#7a4fd0"), 1.4), 'class="rival"'),
    // The string, redrawn as the kite climbs.
    before: [line("M58 108Q80 120 90 122", "#857e8f", 1.2)],
    parts: [line("M58 108Q90 110 102 100", "#857e8f", 1.2), line("M58 108Q104 94 120 78", "#857e8f", 1.2), line("M58 108Q124 92 146 60", "#857e8f", 1.2), ""], fin: stars },
  republic: { title: "Fill the vase", steps: each(5, (i) => `Place flower ${i + 1}`), end: "A vase of many colours, standing together.",
    sky: PAPER, base: rect(0, 132, 320, 18, "#e3dccd") + path("M138 90h44l-6 42h-32z", "#4f5b93") + rect(134, 86, 52, 7, "#3d4775", 3),
    parts: [[-48, 44, "#f2b60c"], [-24, 26, "#8c5a7c"], [0, 18, "#e8417f"], [26, 30, "#3f86e0"], [50, 48, "#f28c28"]].map(([x, y, c]) => line(`M160 88Q${160 + (x as number) / 3} 66 ${160 + (x as number)} ${y}`, "#4f9d2d", 2.5) + at(160 + (x as number), y as number, bloom(c as string))) },
  holi: { title: "Colour the white wall", steps: ["Pink", "Yellow", "Blue", "Green", "Purple", "Orange"], end: "No wall should stay that white at Holi.",
    sky: PAPER, base: rect(24, 16, 272, 116, "#fff") + line("M24 16h272v116H24zM24 55h272M24 94h272M92 16v39M160 16v39M228 16v39M58 55v39M126 55v39M194 55v39M262 55v39M92 94v38M160 94v38M228 94v38", "#e3dccd", 1) + floor("#d9c9a8"),
    parts: each(6, (i) => splash([70, 150, 236, 100, 196, 262][i]!, [46, 66, 44, 102, 106, 96][i]!, ["#e8417f", "#f2b60c", "#2aa3b8", "#4f9d2d", "#7a4fd0", "#f28c28"][i]!)) },
  ugadi: { title: "Six tastes for the new year", steps: ["Sweet jaggery", "Sour tamarind", "A pinch of salt", "Hot pepper", "Bitter neem flowers", "Raw mango"], end: "All six in one bowl: a year has a bit of everything.",
    sky: PAPER, base: floor("#e3dccd") + garland(30, 290, 14, ["#f28c28", "#f2b60c"], true) + bowl(160),
    parts: [rect(138, 90, 14, 12, "#a8702c", 3), path("M152 96q14-16 24-4-8 2-12 10z", "#7a3b1d"), each(6, (i) => circle(172 + (i % 3) * 5, 94 + Math.floor(i / 3) * 4, 1.8, "#857e8f")).join(""), path("M180 100q4-18 14-16-2 4-4 4 0 10-10 12z", "#e8333a"), each(5, (i) => at(140 + i * 10, 82 + (i % 2) * 5, flower("#f6f2ea", 3))).join(""), at(160, 76, mango(), 1.3)] },
  eidfitr: { title: "Set the table of sweets", steps: ["Seviyan", "Dates", "Laddoos", "Sharbat"], end: "The table is set. Come and share.",
    sky: PAPER, base: floor("#e3dccd") + rect(36, 100, 248, 8, "#8a6a45", 3) + rect(48, 108, 7, 24, "#8a6a45") + rect(265, 108, 7, 24, "#8a6a45") + at(80, 40, lantern("#2aa3b8"), 1.3) + at(240, 40, lantern("#a23b62"), 1.3),
    parts: [path("M58 88h44c0 8-10 12-22 12s-22-4-22-12z", "#c9642c") + line("M64 87q6-8 12 0t12 0 8 0", "#f2b60c", 2.5), path("M110 96h36l-4 4h-28z", "#857e8f") + each(5, (i) => `<ellipse cx="${116 + i * 6}" cy="${93 - (i % 2) * 4}" rx="4" ry="6" fill="#7a3b1d"/>`).join(""), at(176, 100, sweets(), 1.1), rect(214, 74, 22, 26, "#f7a8bd", 4) + rect(220, 66, 2, 14, "#8a6a45") + rect(244, 82, 18, 18, "#f7a8bd", 4)],
    fin: stars },
  eidadha: { title: "Hang the lanterns", steps: each(5, (i) => `Lantern ${i + 1}`), end: "The evening is lit for the guests.",
    sky: DUSK, base: line("M16 24Q160 60 304 24", "#a49dba", 1.5) + floor("#55516f") + rect(84, 112, 152, 6, "#8a6a45", 3) + at(130, 112, sweets()) + at(192, 112, pot("#c9642c"), 0.9),
    parts: each(5, (i) => at(spot(i, 5, 46, 274), [46, 56, 60, 56, 46][i]!, lantern(["#2aa3b8", "#a23b62", "#c9a15a", "#4f9d2d", "#3f86e0"][i]!), 1.4)), fin: stars },
  independence: { title: "Plant the garden", steps: each(5, (i) => `Plant sapling ${i + 1}`), end: "Five new plants. Water them in your head.",
    sky: SKY, base: floor("#a8702c") + rect(0, 128, 320, 6, "#c9914a") + at(60, 34, kite("#e8417f", "#2aa3b8"), 1.1) + at(250, 26, kite("#7a4fd0", "#f2b60c"), 1.1),
    before: each(5, (i) => `<ellipse cx="${spot(i, 5)}" cy="134" rx="11" ry="4" fill="#7a5230"/>`),
    parts: each(5, (i) => at(spot(i, 5), 132, sapling, 1.4)), fin: stars },
  rakhi: { title: "Make a rakhi", seq: true, steps: ["Twist the thread", "Add the flower", "Thread the beads", "Tie the tassels"], end: "A rakhi made with care, ready to give.",
    sky: PAPER, base: line("M40 118q60 14 240 0", "#e3dccd", 2),
    parts: [line("M36 76q31-18 62 0t62 0 62 0 62 0", "#e8333a", 4) + line("M36 76q31 18 62 0t62 0 62 0 62 0", "#f2b60c", 4), at(160, 76, circle(0, 0, 30, "#f2b60c") + flower("#e8417f", 16)), [-56, -44, 44, 56].map((x, i) => circle(160 + x, 76, 6, i % 2 ? "#2aa3b8" : "#7a4fd0")).join(""), [36, 284].map((x) => each(3, (i) => line(`M${x} 76l${(i - 1) * 8} 26`, "#e8333a", 2.5)).join("")).join("")],
    fin: stars },
  onam: { title: "Lay the flower carpet", seq: true, steps: ["First ring", "Second ring", "Third ring", "Fourth ring", "The centre"], end: "A pookalam fit for a welcome.",
    sky: PAPER, base: `<ellipse cx="160" cy="82" rx="126" ry="60" fill="#eee8dc"/>`,
    parts: [["#4f9d2d", 118, 56], ["#f28c28", 94, 45], ["#fff6e6", 70, 33], ["#e8417f", 46, 22]].map(([c, rx, ry]) => `<ellipse cx="160" cy="82" rx="${rx}" ry="${ry}" fill="${c}"/>` + each(14, (i) => circle(Math.round(160 + (rx as number) * 0.9 * Math.cos(i * 0.449)), Math.round(82 + (ry as number) * 0.9 * Math.sin(i * 0.449)), 2.4, "#f2b60c")).join("")).concat(at(160, 82, flower("#7a4fd0", 13))),
    fin: stars },
  janmashtami: { title: "Decorate the pot", steps: ["A painted band", "A row of dots", "Flowers on top", "A garland"], end: "A fine pot, full of butter.",
    sky: PAPER, base: floor("#e3dccd") + line("M160 0v36", "#8a6a45", 3) + at(160, 96, pot("#c9642c"), 2.6),
    parts: [rect(136, 78, 48, 8, "#2aa3b8", 3), each(6, (i) => circle(136 + i * 10, 96, 3, "#ffd66b")).join(""), at(146, 34, bloom("#f2b60c")) + at(166, 30, bloom("#e8417f")) + at(182, 36, bloom("#f28c28")), garland(122, 198, 50, ["#f28c28", "#f2b60c"], true)] },
  ganesh: { title: "Fill the plate with modaks", steps: each(5, (i) => `Modak ${i + 1}`), end: "A full plate. Share them round.",
    sky: PAPER, base: floor("#e3dccd") + `<ellipse cx="160" cy="116" rx="110" ry="18" fill="#857e8f"/><ellipse cx="160" cy="113" rx="102" ry="15" fill="#c9c3d1"/>` + at(36, 66, flower("#e8333a", 9)) + at(284, 66, flower("#e8333a", 9)),
    parts: [[104, 112], [132, 116], [162, 118], [192, 116], [220, 112]].map(([x, y]) => path(`M${x! - 16} ${y}c0-12 9-16 16-30 7 14 16 18 16 30z`, "#fff6e6", 'stroke="#c9914a" stroke-width="1.500"') + line(`M${x} ${y! - 28}q-6 14-7 27M${x} ${y! - 28}q6 14 7 27`, "#c9914a", 1)),
    fin: stars },
  navratri: { title: "Make the dandiya ready", steps: ["Paint the left stick", "Paint the right stick", "Add gold bands", "Tie the ribbons"], end: "Ready for the first round of garba.",
    sky: DUSK, base: floor("#55516f") + bunting(10, 310, 8, COLOURS) + line("M110 126L190 40", "#c9a15a", 9) + line("M210 126L130 40", "#c9a15a", 9),
    parts: [line("M210 126L130 40", "#e8417f", 9), line("M110 126L190 40", "#2aa3b8", 9), [[145, 56], [160, 73], [175, 56], [128, 108], [192, 108]].map(([x, y]) => circle(x!, y!, 5, "#ffd66b")).join(""), line("M130 40q-30 0-34 30M190 40q30 0 34 30", "#f2b60c", 3) + line("M130 40q-20 8-18 40M190 40q20 8 18 40", "#7a4fd0", 3)],
    fin: at(60, 100, diya(), 1.6) + at(260, 100, diya(), 1.6) + stars },
  dussehra: { title: "Garland the door", steps: ["Mango leaves", "First marigolds", "Second marigolds", "Flowers at the step"], end: "The door says welcome.",
    sky: PAPER, base: floor("#e3dccd") + rect(104, 36, 112, 96, "#8a6a45", 4) + rect(114, 46, 92, 86, "#c9914a") + line("M160 46v86", "#8a6a45", 2) + circle(150, 92, 3, "#ffd66b") + circle(170, 92, 3, "#ffd66b"),
    parts: [each(9, (i) => path(`M${108 + i * 13} 34q7 9 0 18-7-9 0-18z`, "#4f9d2d")).join(""), garland(102, 218, 32, ["#f28c28"]), garland(102, 218, 46, ["#f2b60c", "#f28c28"]), [[86, 128], [72, 130], [234, 128], [248, 130]].map(([x, y]) => at(x!, y!, flower("#f28c28", 6))).join("")],
    fin: stars },
  diwali: { title: "Light the seven lamps", steps: each(7, (i) => `Lamp ${i + 1}`), end: "The whole street glows. Happy Diwali.",
    sky: DUSK, base: at(30, 40, house("finance", { night: false, season: "autumn" }), 0.9) + at(184, 40, house("hr", { night: false, season: "autumn" }), 0.9) + floor("#55516f") + each(7, (i) => path(`M${spot(i, 7, 28, 292) - 10} 134h20c0 6-4 9-10 9s-10-3-10-9z`, "#b5562b")).join(""),
    parts: each(7, (i) => at(spot(i, 7, 28, 292), 138, diya(), 1.5)),
    fin: at(30, 40, house("finance", { night: true, season: "autumn" }), 0.9) + at(184, 40, house("hr", { night: true, season: "autumn" }), 0.9) + stars + at(160, 124, rangoli(), 0.6) },
  gurunanak: { title: "Lay the plates for the shared meal", steps: each(5, (i) => `Plate ${i + 1}`), end: "A place for everyone, side by side.",
    sky: PAPER, base: floor("#e3dccd") + rect(20, 92, 280, 30, "#8c5a7c", 4) + at(160, 62, pot("#857e8f"), 1.8) + at(70, 50, diya(), 1.4) + at(250, 50, diya(), 1.4),
    parts: each(5, (i) => { const x = spot(i, 5, 50, 270); return `<ellipse cx="${x}" cy="106" rx="22" ry="9" fill="#e3e0e8"/><ellipse cx="${x - 6}" cy="105" rx="8" ry="4" fill="#f2b60c"/><ellipse cx="${x + 9}" cy="107" rx="7" ry="3.500" fill="#c9914a"/>`; }) },
  christmas: { title: "Trim the tree", steps: ["Red baubles", "Blue baubles", "Strings of gold", "The star", "Presents"], end: "The tree is ready. Merry Christmas.",
    sky: DUSK, base: floor("#eef4f8") + at(160, 134, path("M0-112L30-70h-12l26 34h-15l25 30h-108l25-30h-15l26-34h-12z", "#2f7d52")) + rect(154, 126, 12, 10, "#8a6a45"),
    parts: [[[150, 52], [178, 78], [138, 96], [190, 112]].map(([x, y]) => circle(x!, y!, 6, "#e8333a")).join(""), [[170, 54], [142, 74], [170, 100], [130, 118]].map(([x, y]) => circle(x!, y!, 6, "#3f86e0")).join(""), line("M146 46q16 14 30 4M134 80q28 18 52 2M122 108q40 20 78 2", "#ffd66b", 3), path("M160 10l5 11h11l-9 7 4 12-11-8-11 8 4-12-9-7h11z", "#ffd66b"), at(100, 132, gift("#a23b62"), 1.5) + at(224, 132, gift("#3f86e0"), 1.5) + at(254, 132, gift("#2aa3b8"))],
    fin: stars },
};

/** The folded panel on Home. */
export function breakPanel(theme: Theme): Safe {
  const a = ACTIVITIES[theme];
  const drawn = `<svg class="stage season-art" viewBox="0 0 320 150" aria-hidden="true">${rect(0, 0, 320, 150, a.sky ?? PAPER, 10)}${a.base}`
    + (a.before ?? []).map((s, i) => g(s, `class="q q${i + 1}"`)).join("")
    + a.parts.map((s, i) => g(s, `class="p p${i + 1}"`)).join("")
    + `${a.fin ? g(a.fin, 'class="fin"') : ""}</svg>`;
  return html`<details class="fold break"><summary>Take a break <span class="muted">${a.title}</span></summary><div class="in"><form class="act act-${theme}${a.seq ? " seq" : ""}">${new Safe(drawn)}
    <div class="steps">${a.steps.map((s, i) => html`<input type="checkbox" class="step s${i + 1} sr" id="step-${i + 1}" autocomplete="off"><label for="step-${i + 1}">${s}</label>`)}</div>
    <p class="endline" role="status">${a.end}</p><button type="reset" class="quiet again">Start again</button></form></div></details>`;
}
