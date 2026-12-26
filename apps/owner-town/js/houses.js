// The houses of the hill town, built from the company town's own pieces (deep windows, doors, awnings, pots, roof
// tiles, rooftop units, desks) so both towns have the same detail. Front +z, body z -3.5..3.5, forecourt 3.5..8.4.
import * as THREE from 'three';
import { Kit, toy, U, rbox, box, ball, dome, cyl, cone, torus, puck, capsule, lathe, extrude, rng } from '../../town/js/build.js';
import { helpers } from '../../town/js/buildings.js';

const PI = Math.PI, WHITE = '#ffffff', CREAM = '#fff4df', WOOD = '#d79a5e', INKC = '#59607e', STONE = '#e3d6c4';
const mix = (a, b, t) => '#' + new THREE.Color(a).lerp(new THREE.Color(b), t).getHexString();
const lt = (c, t) => mix(c, '#ffffff', t), dk = (c, t) => mix(c, '#2a2440', t);
const ROOFS = ['#b8513f', '#46608c', '#3f7d6c', '#8a5a9e', '#c4743c'];

/** A paved forecourt with a path to the door and pots at the corners. */
function forecourt(k, h, w, c, i) {
  k.add(rbox(w, 0.12, 4.2, 0.05), dk(STONE, 0.18), { p: [0, -0.04, 5.6] });
  const n = Math.round(w / 0.8); for (let j = 0; j < n; j++) k.add(box(w / n - 0.05, 0.06, 3.9), j % 3 ? STONE : lt(STONE, 0.25), { p: [-w / 2 + (j + 0.5) * w / n, 0.01, 5.6], cast: false });
  k.add(rbox(2, 0.04, 3.8, 0.015), c, { p: [0, 0.04, 5.6] });
  h.pot(-w / 2 + 0.6, 7.2, 0.95, i); h.pot(w / 2 - 0.6, 7.2, 0.95, i + 1);
  // a signpost in the company's colour
  k.add(cyl(0.07, 0.07, 2.2, 6), INKC, { p: [-1.6, 1.1, 7.2] }); k.add(puck(0.55, 0.14, 0.05, 18), c, { p: [-1.6, 2.4, 7.2], r: [PI / 2, 0, 0] }); k.add(puck(0.3, 0.06, 0.02, 14), WHITE, { p: [-1.6, 2.4, 7.34], r: [PI / 2, 0, 0], glow: 0.4 });
}
/** What stands on the forecourt: a desk, or a bench. */
function outside(k, h, x, c, i) {
  if (i % 2) h.desk(x, c, 2.1, i);
  else { k.add(rbox(2.2, 0.16, 0.7, 0.05), WOOD, { p: [x, 0.62, 6.4] }); k.add(rbox(2.2, 0.5, 0.12, 0.05), WOOD, { p: [x, 1.12, 6.05], r: [-0.14, 0, 0] }); for (const s of [-1, 1]) k.add(rbox(0.14, 0.62, 0.62, 0.05), INKC, { p: [x + s * 0.9, 0.3, 6.35] }); }
}
/** A board in the company's colour above the door; its name hangs here. */
function signBoard(k, c, y, z) { k.add(rbox(6.4, 1.1, 0.22, 0.09), c, { p: [0, y, z + 0.1] }); k.add(rbox(6, 0.8, 0.1, 0.05), '#fffaf0', { p: [0, y, z + 0.24] }); for (const s of [-1, 1]) { k.add(cyl(0.05, 0.05, 0.5, 6), INKC, { p: [s * 2.9, y + 0.75, z + 0.2], r: [0.5, 0, 0] }); k.add(ball(8, 6), '#ffe6ac', { p: [s * 2.9, y + 0.9, z + 0.42], s: 0.16, glow: 1.6 }); } }

/** A company's own building. Shape by n, colour given. */
export function companyHouse(n, color, simple = false) {
  const k = new Kit(), rnd = rng(100 + n), h = helpers(k, rnd, []), shape = n % 8, body = lt(color, 0.5), trim = WHITE, roof = ROOFS[n % ROOFS.length], front = 3.5;
  let top = 8;
  const block = (w, ht, d, y = 0, c = body) => { k.add(rbox(w, ht, d, 0.16), c, { p: [0, y + ht / 2, 0], top: lt(c, 0.25) }); };
  const windows = (w, y, cols, z = front, ww = 1.25, hh = 1.45, o = {}) => { for (let i = 0; i < cols; i++) h.win(0, (i - (cols - 1) / 2) * (w / cols), y, z, ww, hh, o); };
  // houses beside the road show their side walls to you: windows on both floors, flower boxes, a little awning
  const sides = (w, y) => { if (!simple) for (const f of [1, 3]) { for (const x of [-1.7, 1.7]) { h.win(f, x, y, w / 2, 1.1, 1.3); h.win(f, x, 1.8, w / 2, 1.2, 1.35, { box: true }); } h.on(f, 0, 0, w / 2, () => { h.awning(0, 3.2, 0, 5.4, 0.55, color); h.pot(0, 0.6, 0.8, n + f); }); } };
  k.add(rbox(9.4, 0.4, 7.8, 0.1), '#c9bfd6', { p: [0, 0.18, 0] });
  if (shape === 0) { block(8.4, 6, 7); h.gable(8.4, 7, 6, 2.8, roof); windows(8.4, 4.7, 3, front, 1.3, 1.4, { box: !simple }); sides(8.4, 4.5); k.add(rbox(0.9, 2, 0.9, 0.1), dk(roof, 0.2), { p: [2.6, 8.4, -1.4] }); top = 9.4; }
  else if (shape === 1) { block(8.4, 8, 7); h.parapet(8.4, 7, 8, color); windows(8.4, 4.7, 3); windows(8.4, 6.7, 3, front, 1.25, 1.2); sides(8.4, 5.6); if (!simple) { h.ac(-2.4, 8, -1.2); h.ac(-2.4, 8, 1); h.garden(1.8, 8, 0, 3, 3.6); } k.add(cyl(0.9, 0.9, 1.4, 14), '#d9dff2', { p: [2.4, 9.8, -2] }); k.add(cone(1, 0.6, 14), color, { p: [2.4, 10.8, -2] }); for (const s of [-0.5, 0.5]) k.add(box(0.14, 1.2, 0.14), INKC, { p: [2.4 + s, 8.6, -2] }); top = 11; }
  else if (shape === 2) { block(8.4, 7.4, 7); h.gable(8.4, 7, 7.4, 2.4, color); windows(8.4, 4.6, 2, front, 1.5, 1.5); windows(8.4, 6.5, 3, front, 1, 1.1); sides(8.4, 4.6);
    k.add(rbox(7.6, 0.2, 1.1, 0.06), trim, { p: [0, 3.65, front + 0.55] }); for (let i = 0; i < 12; i++) k.add(cyl(0.04, 0.04, 0.7, 5), INKC, { p: [-3.6 + i * 0.65, 4.05, front + 1.05] }); k.add(rbox(7.6, 0.1, 0.1, 0.03), INKC, { p: [0, 4.4, front + 1.05] }); top = 10.4; }
  else if (shape === 3) { block(8.6, 6, 7); h.parapet(8.6, 7, 6, trim); for (const x of [-2.4, 2.4]) h.skylight(x, 6, -0.6, 2.6, 2.4); if (!simple) h.ac(0, 6, 1.8); windows(8.6, 4.7, 4, front, 1.2, 1.3); sides(8.6, 4.4); k.add(cyl(0.45, 0.55, 3.4, 12), '#e8edf5', { p: [3.2, 7.6, -2.4] }); k.add(torus(0.48, 0.12, 8, 14), color, { p: [3.2, 9, -2.4], r: [PI / 2, 0, 0] }); top = 9.4; }
  else if (shape === 4) { block(8.2, 4.2, 7); h.gable(8.6, 7.4, 4.2, 1.3, roof); block(5.6, 2.6, 4.6, 5.2, CREAM); h.gable(5.6, 4.6, 7.8, 2, roof); for (const s of [-1, 1]) h.win(0, s * 1.3, 6.6, 2.32, 1.1, 1.2); sides(8.2, 2.4); k.add(ball(10, 8), '#ffcf45', { p: [0, 10.3, 0], s: 0.3, gloss: 0.6 }); top = 10.4; }
  else if (shape === 5) { block(8.4, 5.8, 7); k.add(extrude('barrel', (s) => { s.absarc(0, 0, 1, 0, PI, false); s.lineTo(1, 0); }, 1, 0, 24), color, { p: [0, 5.75, 0], r: [0, PI / 2, 0], s: [3.55, 2.4, 8.5] }); for (const x of [-3.2, 0, 3.2]) k.add(torus(1, 0.04, 6, 24, PI), trim, { p: [x, 5.78, 0], r: [0, PI / 2, 0], s: [3.58, 2.43, 3] }); h.win(0, 0, 4.9, front, 1.3, 1.3, { round: true }); windows(8.4, 4.7, 2, front, 1.3, 1.3); sides(8.4, 4); top = 8.4; }
  else if (shape === 6) { block(8.4, 5.2, 7); h.gable(8.4, 7, 5.2, 1.7, roof); k.add(rbox(3, 5, 3, 0.16), body, { p: [0, 8, 0.6], top: lt(body, 0.2) }); k.add(cone(2.5, 2.6, 4), color, { p: [0, 11.8, 0.6], r: [0, PI / 4, 0] }); k.add(puck(1, 0.2, 0.06, 24), WHITE, { p: [0, 9, 2.1], r: [PI / 2, 0, 0] }); k.add(box(0.1, 0.66, 0.06), '#2c2a3b', { p: [0, 9.26, 2.34] }); k.add(box(0.5, 0.1, 0.06), '#2c2a3b', { p: [0.2, 9, 2.34] }); for (const s of [-1, 1]) h.win(0, s * 2.8, 4.3, front, 1.1, 1); top = 13; }
  else { block(8.6, 4.6, 7); block(6.8, 2.4, 5.4, 4.6, lt(color, 0.7)); block(4.6, 2.2, 4, 7, body); h.parapet(8.6, 7, 4.6, color, 0.3, 0.4); h.parapet(4.6, 4, 9.2, color, 0.3, 0.4); windows(6.8, 5.9, 4, 2.72, 1.05, 1.2); windows(4.6, 8.2, 2, 2.02, 1.1, 1.1); if (!simple) { h.garden(-3.4, 4.6, 2.2, 1.6, 1.6); h.garden(3.4, 4.6, 2.2, 1.6, 1.6); } k.add(cyl(0.05, 0.07, 2, 8), INKC, { p: [0.8, 10.4, 0] }); k.add(ball(8, 6), '#ff5148', { p: [0.8, 11.5, 0], s: 0.2, glow: 1.4 }); top = 11.6; }
  // ground floor: a door, windows, an awning on some, and the forecourt
  h.door(0, front, 1.9, 2.5, color, { arch: shape === 6 });
  if (!simple) {
    for (const s of [-1, 1]) h.win(0, s * 2.75, 1.75, front, 1.6, 1.5);
    if (shape % 2 === 1) h.awning(0, 3.55, front, 7.6, 1.2, color);
    forecourt(k, h, 9.2, color, n); outside(k, h, -3, color, n); outside(k, h, 3, color, n + 1);
  }
  if (!simple) {
    // a table with a parasol, a string of lamps under the eaves and a pennant on the roof
    const px = n % 2 ? 2.9 : -2.9; k.add(cyl(0.05, 0.05, 2.5, 6), WHITE, { p: [px, 1.25, 5.3] }); for (let q = 0; q < 8; q++) k.add(new THREE.ConeGeometry(1.35, 0.6, 2, 1, true, q * PI / 4, PI / 4), q % 2 ? WHITE : color, { p: [px, 2.7, 5.3] });
    for (let i = 0; i < 11; i++) k.add(ball(6, 4), i % 2 ? '#ffd23d' : '#ff8fc0', { p: [-4 + i * 0.8, 3.05 - Math.sin((i % 5) / 4 * PI) * 0.16, front + 0.55], s: 0.13, glow: 1.6 });
    k.add(cyl(0.06, 0.06, 2.4, 6), INKC, { p: [-3.3, top - 1.6, -2.4] }); k.add(extrude('flag', (s) => { s.moveTo(0, 0); s.lineTo(1.9, -0.55); s.lineTo(0, -1.1); }, 0.1, 0.02), color, { p: [-3.25, top - 0.45, -2.4], sway: 0.12 });
  }
  const signY = shape % 2 === 1 ? 3.95 : 3.35, sz = front + (shape === 2 ? 1.15 : 0);
  signBoard(k, color, shape === 2 ? 3.05 : signY, sz);
  // the door, and the line under which a season hangs its lamps (season.js)
  const eave = { x: 0, y: [6, 8, 7.4, 6, 4.2, 5.8, 5.2, 4.6][shape], z: front, w: shape === 5 ? 8 : 8.4 };
  return { mesh: k.mesh(), sign: new THREE.Vector3(0, signY, front + 0.5), top, front, door: h.at, eave };
}

// ---- the owner's four houses ---------------------------------------------------------------------------------------
const kits = new WeakMap();
const H = (k) => kits.get(k) || kits.set(k, helpers(k, rng(7), [])).get(k);
export function payHouse(k) {
  const h = H(k), green = '#2f9e78';
  k.add(rbox(10.6, 0.5, 7, 0.12), '#d9cfe2', { p: [0, 0.25, 0.2] });
  for (let i = 0; i < 2; i++) k.add(rbox(6 - i, 0.22, 0.7, 0.06), STONE, { p: [0, 0.12 + i * 0.2, 4.6 - i * 0.55] });
  k.add(rbox(8.6, 4.2, 4.6, 0.16), '#fff1cf', { p: [0, 2.6, -0.5], top: WHITE });
  for (const x of [-4, -2.4, 2.4, 4]) { k.add(cyl(0.34, 0.42, 4.2, 16), WHITE, { p: [x, 2.6, 2.3] }); k.add(rbox(1, 0.25, 1, 0.07), WHITE, { p: [x, 4.75, 2.3] }); k.add(rbox(1, 0.25, 1, 0.07), WHITE, { p: [x, 0.6, 2.3] }); }
  k.add(rbox(10, 0.6, 6, 0.14), green, { p: [0, 5.15, -0.3] }); h.parapet(9.6, 5.8, 5.45, '#ffd23d', 0.34, 0.45, -0.3); h.skylight(-3, 5.45, -1, 2.4, 2); h.ac(3.2, 5.45, -1.6); for (let i = 0; i < 9; i++) k.add(rbox(0.8, 0.26, 0.4, 0.06), '#ffd23d', { p: [1.6 + (i % 3) * 0.5 + (i / 3 | 0) * 0.2, 5.6 + (i / 3 | 0) * 0.27, 0.9], gloss: 0.9 }); h.garden(-3.2, 5.45, 1.4, 2.4, 1.2);
  k.add(puck(0.9, 0.3, 0.12, 28), green, { p: [0, 5.2, 3.2], r: [PI / 2, 0, 0], gloss: 0.5 });
  for (const y of [5.55, 5.25]) k.add(box(0.8, 0.12, 0.08), CREAM, { p: [0, y, 3.54] }); k.add(torus(0.26, 0.065, 6, 14, PI), CREAM, { p: [-0.06, 5.4, 3.54], r: [0, 0, -PI / 2] }); k.add(box(0.13, 0.58, 0.08), CREAM, { p: [0.1, 4.95, 3.54], r: [0, 0, 0.7] });
  // the vault: a great round steel door with its wheel, and a teller's machine
  k.add(puck(1.5, 0.36, 0.1, 28), '#8b93ad', { p: [3.1, 2.3, 2.6], r: [PI / 2, 0, 0], gloss: 0.8 }); k.add(puck(1.15, 0.2, 0.06, 28), '#c9cddc', { p: [3.1, 2.3, 2.96], r: [PI / 2, 0, 0], gloss: 0.9 });
  k.add(torus(0.62, 0.09, 6, 20), '#59607e', { p: [3.1, 2.3, 3.14] }); for (let i = 0; i < 3; i++) k.add(box(1.3, 0.11, 0.1), '#59607e', { p: [3.1, 2.3, 3.14], r: [0, 0, i * PI / 3] }); k.add(ball(10, 8), '#ffd23d', { p: [3.1, 2.3, 3.2], s: 0.22, gloss: 0.8 });
  for (let i = 0; i < 10; i++) { const a = i / 10 * PI * 2; k.add(ball(6, 4), '#59607e', { p: [3.1 + Math.cos(a) * 1.32, 2.3 + Math.sin(a) * 1.32, 2.82], s: 0.1 }); }
  k.add(rbox(1.3, 2.2, 0.6, 0.1), '#2f9e78', { p: [-3.2, 1.6, 2.5] }); k.add(box(0.8, 0.6, 0.06), '#bfe9ff', { p: [-3.2, 2.1, 2.83], glow: -1 }); k.add(box(0.7, 0.12, 0.08), '#1c3a30', { p: [-3.2, 1.45, 2.83] });
  // a great coin on the roof, and gold bars
  k.add(cyl(0.14, 0.14, 3, 8), '#59607e', { p: [0, 7, -0.2] }); k.add(puck(1.55, 0.34, 0.12, 30), '#ffcb1f', { p: [0, 9.4, -0.17], r: [PI / 2, 0, 0], gloss: 0.9, glow: 0.35 });
  for (const z of [0.22, -0.56]) { for (const y of [9.95, 9.55]) k.add(box(1.3, 0.18, 0.08), '#8a5a00', { p: [0, y, z] }); k.add(torus(0.4, 0.09, 6, 14, PI), '#8a5a00', { p: [-0.1, 9.74, z], r: [0, 0, -PI / 2] }); k.add(box(0.2, 0.9, 0.08), '#8a5a00', { p: [0.16, 9.0, z], r: [0, 0, 0.7] }); }
  for (let i = 0; i < 6; i++) k.add(rbox(0.9, 0.24, 0.45, 0.06), '#ffd23d', { p: [-1.9 + (i % 3) * 0.55 + (i > 2 ? 0.27 : 0), 0.62 + (i > 2 ? 0.25 : 0), 3.6], gloss: 0.9 });
  h.door(0, 1.85, 2, 2.9, '#1f6f56'); for (const s of [-1, 1]) { for (const f of [1, 3]) h.win(f, 0, 3, 4.32, 1.2, 1.6); for (let i = 0; i < 5; i++) k.add(puck(0.45, 0.2, 0.06, 18), i % 2 ? '#ffd23d' : '#f2b300', { p: [s * 4.6, 0.5 + i * 0.2, 3.3], gloss: 0.6 }); h.pot(s * 3.2, 3.6, 1, 1); }
}
export function feedHouse(k) {
  const h = H(k), blue = '#3f86c8';
  k.add(rbox(10.6, 0.4, 7, 0.1), '#d9cfe2', { p: [0, 0.2, 0.2] });
  k.add(rbox(9.4, 4.8, 5.4, 0.18), blue, { p: [0, 2.6, -0.3], top: lt(blue, 0.25) }); h.parapet(9.4, 5.4, 5, WHITE, 0.34, 0.45, -0.3);
  k.add(dome(28, 12), '#a9dcf4', { p: [0, 5.2, -0.3], s: [3.2, 2.8, 2.4], top: '#ffffff', gloss: 0.8, glow: -0.6 });
  for (let i = -2; i <= 2; i++) k.add(torus(1, 0.03, 6, 28, PI), WHITE, { p: [0, 5.2, -0.3], r: [0, i * 0.5, 0], s: [3.22, 2.82, 3.22 - Math.abs(i) * 0.35] });
  h.ac(3.5, 5, -1.4); h.garden(-3.6, 5, 0.4, 1.8, 2.4);
  k.add(rbox(3, 1.9, 0.3, 0.14), WHITE, { p: [3.1, 6.4, 2.2], r: [0, -0.2, 0.14] }); for (const s of [-1, 1]) k.add(box(1.8, 0.11, 0.07), '#d9558a', { p: [3.1 + s * 0.7, 6.72 + s * 0.1, 2.4], r: [0, -0.2, 0.14 - s * 0.55] }); k.add(ball(12, 9), '#e8453c', { p: [3.11, 6.32, 2.4], s: [0.3, 0.3, 0.12], gloss: 0.5 });
  for (const s of [-1, 1]) { h.win(0, s * 3, 2.2, 2.42, 2, 1.8, { box: true }); h.win(s > 0 ? 1 : 3, 0, 2.6, 4.72, 1.4, 1.5); h.pot(s * 4.8, 3.4, 1.1, 0); }
  h.door(0, 2.42, 2.2, 2.9, dk(blue, 0.35)); h.awning(0, 3.8, 2.45, 3.8, 1.1, '#d9558a');
  // a wall of letter slots, the post box, and a sorting table with its trays
  k.add(rbox(2.6, 1.9, 0.2, 0.08), CREAM, { p: [-3.1, 4.25, 2.45] }); for (let i = 0; i < 12; i++) { const x = -4.05 + (i % 4) * 0.62, y = 4.85 - (i / 4 | 0) * 0.56; k.add(box(0.48, 0.12, 0.06), '#2c2a3b', { p: [x, y, 2.58] }); if (i % 3) k.add(box(0.34, 0.22, 0.04), i % 2 ? WHITE : '#ffd9e8', { p: [x, y - 0.14, 2.62], r: [0, 0, 0.1] }); }
  k.add(cyl(0.6, 0.6, 1.6, 14), '#e3282f', { p: [3.6, 1.3, 3.4] }); k.add(dome(14, 6), '#e3282f', { p: [3.6, 2.1, 3.4], s: [0.66, 0.45, 0.66] }); k.add(box(0.6, 0.1, 0.06), '#2c2a3b', { p: [3.6, 1.75, 4.0] });
  k.add(rbox(3.4, 0.16, 1.2, 0.05), WOOD, { p: [-2.6, 1.15, 4] }); for (const x of [-4.1, -1.1]) k.add(box(0.14, 1.1, 1), INKC, { p: [x, 0.58, 4] }); ['#ff5f8f', '#2f9bff', '#12b886'].forEach((c, i) => { k.add(rbox(0.9, 0.22, 0.85, 0.05), c, { p: [-3.65 + i * 1.05, 1.34, 4] }); for (let j = 0; j < 3 - i % 2; j++) k.add(box(0.66, 0.07, 0.6), j % 2 ? CREAM : WHITE, { p: [-3.65 + i * 1.05, 1.5 + j * 0.08, 4], r: [0, j * 0.3 - 0.2, 0] }); });
  for (let i = 0; i < 3; i++) k.add(rbox(1.1, 0.8, 0.9, 0.3), '#c9a25c', { p: [1.6 + i * 0.75, 0.75 + (i % 2) * 0.1, 3.9 + (i % 2) * 0.4], r: [0, i, 0.1] });
}
export function dojoHouse(k) {
  const h = H(k), red = '#b23a32';
  k.add(rbox(11, 0.6, 7.4, 0.12), '#8a6a54', { p: [0, 0.3, 0.2] }); for (let i = 0; i < 2; i++) k.add(rbox(4.4 - i * 0.6, 0.2, 0.6, 0.06), '#b08868', { p: [0, 0.1 + i * 0.2, 4.6 - i * 0.45] });
  k.add(rbox(9, 3.9, 5, 0.12), '#f6e7c8', { p: [0, 2.55, -0.4], top: WHITE });
  k.at(0, 0, -0.4, 0, () => h.gable(9.6, 5.2, 4.5, 1.2, red)); k.add(rbox(5, 1.8, 3, 0.1), '#f6e7c8', { p: [0, 6.4, -0.8] }); k.at(0, 0, -0.8, 0, () => h.gable(5.8, 3.6, 7.2, 1.4, red));
  k.add(puck(0.6, 0.14, 0.05, 24), WHITE, { p: [0, 6.5, 0.75], r: [PI / 2, 0, 0] }); k.add(ball(12, 9), red, { p: [0, 6.5, 0.92], s: [0.3, 0.3, 0.1] });
  for (const x of [-4.3, -1.5, 1.5, 4.3]) k.add(rbox(0.36, 3.9, 0.36, 0.08), '#6b3f2c', { p: [x, 2.55, 2.2] });
  k.add(rbox(9.2, 0.3, 0.4, 0.08), '#6b3f2c', { p: [0, 4.4, 2.2] });
  for (const s of [-1, 1]) { h.win(0, s * 2.9, 2.3, 2.12, 2.1, 2.4, { frame: '#6b3f2c' }); h.win(s > 0 ? 1 : 3, 0, 2.6, 4.52, 1.4, 1.5); lantern(k, s * 4.9, 3.4, 3.1); h.pot(s * 4.9, 3.9, 1, 3); }
  h.door(0, 2.12, 2.4, 3, '#4a2c22');
  // the training yard: a fence, straw dummies, a board and a rack
  for (const s of [-1, 1]) { for (let i = 0; i < 5; i++) k.add(box(0.18, 1.1, 0.18), '#6b3f2c', { p: [s * 5.3, 0.6, 2.4 + i * 1.3] }); k.add(box(0.1, 0.14, 5.3), '#6b3f2c', { p: [s * 5.3, 0.95, 5] }); }
  for (const x of [-3.6, -2.2]) { k.add(box(0.16, 1.8, 0.16), '#6b3f2c', { p: [x, 0.9, 4.2] }); k.add(puck(0.4, 0.9, 0.15, 10), '#e0b45a', { p: [x, 1.1, 4.2] }); k.add(ball(9, 7), '#e0b45a', { p: [x, 2.35, 4.2], s: 0.34 }); k.add(box(1.1, 0.14, 0.14), '#6b3f2c', { p: [x, 1.7, 4.2] }); k.add(torus(0.4, 0.06, 5, 14), red, { p: [x, 1.45, 4.2], r: [PI / 2, 0, 0] }); }
  k.add(rbox(1.9, 1.5, 0.14, 0.05), '#2f6b52', { p: [3.1, 2, 4.2] }); for (const s of [-1, 1]) k.add(box(0.12, 2.4, 0.12), '#6b3f2c', { p: [3.1 + s * 1, 1.2, 4.2] }); for (let i = 0; i < 3; i++) k.add(box(1.3 - i * 0.25, 0.08, 0.04), WHITE, { p: [3.05, 2.45 - i * 0.38, 4.3] });
  for (let i = 0; i < 4; i++) k.add(cyl(0.05, 0.05, 2, 6), '#b08868', { p: [4.2 + i * 0.22, 1, 3.2], r: [0, 0, 0.12] });
}
export function towerHouse(k) {
  const h = H(k), gold = '#f2c14a', coral = '#d9553f';
  k.add(rbox(9, 0.5, 7, 0.12), '#d9cfe2', { p: [0, 0.25, 0.2] }); for (let i = 0; i < 2; i++) k.add(rbox(4 - i * 0.6, 0.2, 0.6, 0.06), STONE, { p: [0, 0.1 + i * 0.2, 4.4 - i * 0.45] });
  k.add(rbox(6, 6.2, 5, 0.2), gold, { p: [0, 3.4, -0.4], top: '#ffe08a' }); h.parapet(6, 5, 6.4, WHITE, 0.34, 0.45, -0.4);
  k.add(rbox(4, 4, 3.6, 0.16), '#fff1cf', { p: [0, 8.6, -0.4], top: WHITE }); // a pointed roof on four sides: from above a two-sided one looked like a loose board lying over the clock
  k.add(cone(3.1, 3.2, 4), coral, { p: [0, 12.2, -0.4], r: [0, PI / 4, 0], s: [1, 1, 0.92] });
  k.add(cyl(0.06, 0.06, 2, 8), INKC, { p: [0, 14, -0.4] }); k.add(extrude('flag', (s) => { s.moveTo(0, 0); s.lineTo(1.9, -0.55); s.lineTo(0, -1.1); }, 0.1, 0.02), '#3f86c8', { p: [0.05, 15, -0.4] });
  k.add(puck(1.15, 0.22, 0.08, 28), WHITE, { p: [0, 8.8, 1.55], r: [PI / 2, 0, 0] }); k.add(box(0.12, 0.8, 0.06), '#2c2a3b', { p: [0, 9.12, 1.82] }); k.add(box(0.55, 0.12, 0.06), '#2c2a3b', { p: [0.24, 8.8, 1.82] });
  for (const s of [-1, 1]) { h.win(0, s * 1.8, 4.5, 2.12, 1.2, 1.7, { box: true }); h.win(s > 0 ? 1 : 3, 0, 4, 3.02, 1.4, 1.6); h.pot(s * 3.6, 3, 1.2, 1); }
  h.win(0, 0, 4.6, 2.12, 1.2, 1.7); h.door(0, 2.12, 2.2, 2.9, '#7a3a2a', { arch: true });
  // the balcony, with its rail, plants and a banner
  k.add(rbox(6.6, 0.3, 1.5, 0.08), WHITE, { p: [0, 6.6, 2.5] }); for (let i = 0; i < 12; i++) k.add(cyl(0.06, 0.06, 0.9, 6), INKC, { p: [-3.1 + i * 0.564, 7.2, 3.15] }); k.add(rbox(6.5, 0.14, 0.16, 0.05), coral, { p: [0, 7.68, 3.15] });
  for (const s of [-1, 1]) { k.add(box(0.14, 0.9, 1.4), INKC, { p: [s * 3.2, 7.2, 2.5] }); h.pot(s * 2.6, 2.5, 0.7, 2); k.add(rbox(1, 2.4, 0.08, 0.02), coral, { p: [s * 2.35, 5.4, 3.2], sway: 0.05 }); k.add(puck(0.28, 0.05, 0.02, 14), '#ffd23d', { p: [s * 2.35, 5.8, 3.26], r: [PI / 2, 0, 0] }); }
}
function lantern(k, x, y, z) { k.add(ball(12, 9), '#e8553c', { p: [x, y, z], s: [0.42, 0.52, 0.42], glow: 1.3, top: '#ffb347' }); for (const dy of [-0.55, 0.55]) k.add(cyl(0.2, 0.2, 0.12, 10), INKC, { p: [x, y + dy, z] }); k.add(box(0.04, 1, 0.04), INKC, { p: [x, y + 1.05, z] }); }

/** A cherry tree in full flower: a forked trunk and many soft heads of blossom. */
export function cherry(k, x, z, s, rnd, far = false) {
  k.add(cyl(0.2, 0.42, 2.8, 9), '#8a5a44', { p: [x, 1.4 * s, z], s });
  if (!far) for (const a of [-1, 1]) k.add(cyl(0.09, 0.17, 1.8, 7), '#8a5a44', { p: [x + a * 0.65 * s, 3 * s, z], r: [0, 0, -a * 0.75], s });
  const heads = [[0, 4.7, 0, 1.5], [-1.45, 3.9, 0.2, 1.15], [1.45, 4, -0.1, 1.2], [-0.6, 4.1, 1, 1], [0.8, 4.5, 0.85, 0.9], [-0.2, 4, -1.05, 1.05], [0.6, 5.5, -0.3, 0.85], [-0.9, 5.1, -0.4, 0.9]];
  heads.slice(0, far ? 3 : 8).forEach(([dx, dy, dz, r], i) => k.add(ball(far ? 8 : 10, far ? 5 : 8), i % 3 ? '#f08fb4' : '#e87aa6', { p: [x + dx * s, dy * s, z + dz * s], s: r * s * (far ? 1.2 : 1), top: '#ffdcea', sway: 0.06 + i * 0.008 }));
  if (!far) for (let i = 0; i < 7; i++) { const a = i * 2.4, y = 3.6 + (i % 5) * 0.45, r = 1.5 + (i % 3) * 0.25; k.add(ball(5, 3), i % 2 ? '#ffffff' : '#ffc4da', { p: [x + Math.cos(a) * r * s, y * s, z + Math.sin(a) * r * 0.8 * s], s: 0.17 * s, sway: 0.08, cast: false }); }
}

/** Cherry petals falling everywhere, moved entirely on the graphics card. */
export function petals(mobile) {
  const N = mobile ? 70 : 150, rnd = rng(5), base = new Float32Array(N * 4), g = new THREE.InstancedBufferGeometry(), q = new THREE.PlaneGeometry(0.44, 0.32);
  g.index = q.index; g.setAttribute('position', q.attributes.position); g.setAttribute('uv', q.attributes.uv);
  for (let i = 0; i < N; i++) base.set([(rnd() - 0.5) * 100, rnd() * 18, rnd() * 80 - 30, rnd() * 6.3], i * 4);
  g.setAttribute('b', new THREE.InstancedBufferAttribute(base, 4)); g.instanceCount = N;
  const m = new THREE.Mesh(g, new THREE.ShaderMaterial({ side: THREE.DoubleSide, uniforms: { t: U.uTime, night: U.uNight },
    vertexShader: 'attribute vec4 b; uniform float t; varying vec2 v; void main(){ v = uv; float y = mod(b.y - t * 1.1, 18.0); vec3 p = vec3(b.x + sin(t * 0.7 + b.w) * 2.0 + mod(t * 0.9, 100.0) - (step(50.0, b.x + mod(t * 0.9, 100.0)) * 100.0), y, b.z + cos(t * 0.5 + b.w) * 1.5); float a = t * 2.0 + b.w; vec3 o = position; o.xy = mat2(cos(a), sin(a), -sin(a), cos(a)) * o.xy; o.y *= 0.3 + abs(sin(a * 1.3)); gl_Position = projectionMatrix * viewMatrix * vec4(p + o, 1.0); }',
    fragmentShader: 'uniform float night; varying vec2 v; void main(){ if (length((v - 0.5) * vec2(1.0, 1.15)) > 0.5 || (v.x > 0.82 && abs(v.y - 0.5) < 0.12)) discard; gl_FragColor = vec4(mix(vec3(1.0, 0.42, 0.62), vec3(0.3, 0.16, 0.42), night), 1.0); \n#include <colorspace_fragment>\n }' }));
  m.frustumCulled = false; return m;
}
