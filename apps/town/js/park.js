// Ground, roads, the park and its moving toys, water, trees and lamps.
import * as THREE from 'three';
import { Kit, toy, rbox, box, ball, cyl, cone, torus, puck, capsule, lathe, tube, extrude, flat, ribbon, rng, U, clamp } from './build.js';
import { RING, PLAY, BENCHES, PICNICS, PATHS, PLACES, COFFEE, STALL, MACHINE, LESSON, ENTRANCE, SORTING, WORKSHOP, HOMES, POSTS, postAt, LOOP, ringPoints, ringAt, nearestS, curbOf, toWorld, insideRing } from './layout.js';
import { islandEdge, ISLAND } from './sky.js';

const PI = Math.PI, GRASS = '#86cf56', WHITE = '#ffffff', SAND = '#f7dfa8', WOOD = '#d79a5e', METAL = '#7d86a8', LEAF = '#4fae48', LEAF2 = '#97df66';
const mix = (a, b, t) => '#' + new THREE.Color(a).lerp(new THREE.Color(b), t).getHexString();
const FLOWERS = ['#ff6f7d', '#ffd23f', '#ffffff', '#ff9ed0', '#b98cff', '#ff9a3d'];
const curve = (pts, step = 0.8) => { const c = new THREE.CatmullRomCurve3(pts.map((p) => new THREE.Vector3(p[0], 0, p[1])), false, 'centripetal'); return c.getSpacedPoints(Math.max(2, Math.round(c.getLength() / step))).map((p) => [p.x, p.z]); };
const circle = (x, z, r, n = 40, rz = r) => Array.from({ length: n }, (_, i) => [x + Math.cos(i / n * PI * 2) * r, z + Math.sin(i / n * PI * 2) * rz]);

/** The three stools round a coffee table, open towards the camera side. */
export const seatsOf = (t) => [-1.9, 1.9, Math.PI].map((a) => ({ x: t.x + Math.sin(a) * 1.55, z: t.z + Math.cos(a) * 1.55, ry: Math.atan2(-Math.sin(a), -Math.cos(a)) }));

const PATHLINES = PATHS.map((p) => ({ w: p.w, pts: curve(p.p, 1.3) }));
function nearPath(x, z, m) { for (const p of PATHLINES) for (const q of p.pts) if ((q[0] - x) ** 2 + (q[1] - z) ** 2 < (p.w / 2 + m) ** 2) return true; return false; }

// ---- ground ----------------------------------------------------------------
// ctx.hill (the owner's town): the same park and streets on open land. { x, z0, z1 } is the edge of that land.
function ground(k, hill, PLACES0) {
  const inner0 = hill && [[-hill.x, hill.z0], [hill.x, hill.z0], [hill.x, hill.z1], [-hill.x, hill.z1]];
  const NN = hill ? 0 : 96, ring = (f, y) => Array.from({ length: NN }, (_, i) => { const [x, z] = islandEdge(i / NN * PI * 2); return [ISLAND.x + (x - ISLAND.x) * f, y, ISLAND.z + (z - ISLAND.z) * f]; });
  const loft = (a, b, c1) => { const pos = [], idx = []; for (let i = 0; i < NN; i++) pos.push(...a[i], ...b[i]); for (let i = 0; i < NN; i++) { const p = i * 2, q = ((i + 1) % NN) * 2; idx.push(p, p + 1, q, q, p + 1, q + 1); } const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); k.add(g, c1); };
  if (!hill) { loft(ring(1.05, -2.6), ring(1.01, -1.55), '#cdb98a'); loft(ring(1.01, -1.55), ring(0.985, -0.95), '#e9cf98'); loft(ring(0.985, -0.95), ring(0.945, -0.42), SAND); loft(ring(0.945, -0.42), ring(0.905, -0.3), '#fae7b8'); loft(ring(0.905, -0.3), ring(0.898, -0.06), '#6fb347'); loft(ring(0.898, -0.06), ring(0.88, -0.03), '#8fd65c'); }
  const inner = inner0 || ring(0.88, 0).map((p) => [p[0], p[2]]), out = ringPoints(5.85, 1.5), inn = ringPoints(-5.85, 1.5);
  k.add(flat(inner, [out]), GRASS, { p: [0, -0.03, 0], sway: -1 }); k.add(flat(inn), GRASS, { p: [0, -0.03, 0], sway: -1 });
  // road, kerbs, pavements
  k.add(ribbon(ringPoints(0, 1.5), -3.55, 3.55, true), '#727892', { p: [0, -0.1, 0] });
  for (const s of [-1, 1]) {
    const e = ringPoints(s * 3.5, 1.5), pos = [], idx = [], n = e.length; e.forEach((p) => pos.push(p[0], -0.1, p[1], p[0], 0.0, p[1])); for (let i = 0; i < n; i++) { const a = i * 2, b = ((i + 1) % n) * 2; s > 0 ? idx.push(a, b, a + 1, b, b + 1, a + 1) : idx.push(a, a + 1, b, b, a + 1, b + 1); } const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); k.add(g, '#fff6e6');
    k.add(ribbon(ringPoints(s * 3.68, 1.5), -0.2, 0.2, true), '#fff6e6', { p: [0, 0.004, 0] }); k.add(ribbon(ringPoints(s * 4.94, 1.5), -1.06, 1.06, true), '#ecd9b6', { p: [0, 0.0, 0] });
    k.add(ribbon(ringPoints(s * 3.2, 1.5), -0.06, 0.06, true), '#c9cddc', { p: [0, -0.085, 0] });
  }
  const o = {}, q = {}; const line = (s, a, b, w, c, y) => { ringAt(s, a, o); ringAt(s, b, q); k.add(box(w, 0.012, Math.hypot(q.x - o.x, q.z - o.z)), c, { p: [(o.x + q.x) / 2, y, (o.z + q.z) / 2], r: [0, Math.atan2(q.x - o.x, q.z - o.z), 0] }); };
  const cross = PLACES0.map((p) => { const g = toWorld(p, 0, 0, 13); return nearestS(g.x, g.z); }).concat([nearestS(0, 46), nearestS(32, 0.5), nearestS(-32, 0)]);
  const isCross = (s, m) => cross.some((c) => Math.abs(((s - c + LOOP * 1.5) % LOOP) - LOOP / 2) < m);
  for (let s = 0; s < LOOP; s += 2.2) { line(s, 3.9, 6, 0.07, '#d5bf97', 0.002); line(s, -3.9, -6, 0.07, '#d5bf97', 0.002); }
  for (let s = 0; s < LOOP - 2; s += 3.2) if (!isCross(s + 0.8, 3)) { const a = ringAt(s, 0, o), b = ringAt(s + 1.6, 0, q); k.add(box(0.2, 0.012, Math.hypot(b.x - a.x, b.z - a.z)), '#ffe9a8', { p: [(a.x + b.x) / 2, -0.085, (a.z + b.z) / 2], r: [0, Math.atan2(b.x - a.x, b.z - a.z), 0] }); }
  for (const c of cross) for (let i = -3; i <= 3; i++) { ringAt(c, i * 0.98, o); k.add(box(3, 0.014, 0.52), '#fffaf0', { p: [o.x, -0.08, o.z], r: [0, Math.atan2(-o.dz, o.dx), 0] }); }
  // from every terrace to the pavement; park paths
  for (const p of PLACES0) if (p.south) for (const s of [-1, 1]) { const l = curve([[p.x + s * 11.6, 51.5], [p.x + s * 11.4, 62], [p.x + s * 10, 68.6], [p.x + s * 7.5, 69.4]], 0.8); k.add(ribbon(l, -1.1, 1.1), '#ecd9b6', { p: [0, 0.0, 0] }); }
  for (const p of PLACES0) { if (p.south) continue; const a = toWorld(p, 0, 0, 8.6), b = curbOf(a.x, a.z).point; if (Math.hypot(a.x - b.x, a.z - b.z) < 2) continue; const c = toWorld(p, 0, 0, 10.2), l = curve([[a.x, a.z], [c.x, c.z], [b.x, b.z]], 0.6); k.add(ribbon(l, -1.7, 1.7), '#d9bd84', { p: [0, -0.014, 0] }); k.add(ribbon(l, -1.5, 1.5), '#ecd9b6', { p: [0, -0.004, 0] }); }
  for (const p of PATHLINES) { k.add(ribbon(p.pts, -p.w / 2 - 0.18, p.w / 2 + 0.18), '#d9bd84', { p: [0, -0.012, 0] }); }
  for (const p of PATHLINES) { k.add(ribbon(p.pts, -p.w / 2, p.w / 2), '#f3deae', { p: [0, 0.004, 0] }); for (const e of [p.pts[0], p.pts[p.pts.length - 1]]) k.add(flat(circle(e[0], e[1], p.w / 2, 18)), '#f3deae', { p: [0, 0.004, 0] }); }
  const rnd = rng(3); for (const p of PATHLINES) p.pts.forEach((q2, i) => { if (i % 2) return; k.add(flat(circle(0, 0, 0.24, 7, 0.18)), '#e6cb94', { p: [q2[0] + (rnd() - 0.5) * p.w * 0.7, 0.008, q2[1] + (rnd() - 0.5) * p.w * 0.7], r: [0, rnd() * 3, 0] }); });
}

export function createPark(scene, ctx) {
  const { obstacles } = ctx, rnd = rng(42), V = THREE.Vector3; const block = (x, z, r) => obstacles.push({ x, z, r });
  const places = ctx.places || PLACES, hill = ctx.hill;
  const gk = new Kit(); ground(gk, hill, places);
  const k = new Kit(); k.minShadow = 0.5; // static park pieces
  const upd = [];

  // --- fountain plaza ---
  gk.add(flat(circle(0, 0, 7.5, 56)), '#d9bd84', { p: [0, 0.006, 0] }); const ringCols = ['#f7e6c0', '#efc9a0', '#f7e6c0', '#f0d3b0'];
  [7.3, 6.1, 5.2, 4.4].forEach((r, i) => gk.add(flat(circle(0, 0, r, 56)), ringCols[i], { p: [0, 0.01 + i * 0.003, 0] }));
  for (let r = 0; r < 2; r++) for (let i = 0; i < 28 - r * 6; i++) { const a = i / (28 - r * 6) * PI * 2; gk.add(box(0.06, 0.01, r ? 0.86 : 1.16), '#e2c493', { p: [Math.sin(a) * (r ? 5.65 : 6.7), 0.022, Math.cos(a) * (r ? 5.65 : 6.7)], r: [0, a, 0] }); }
  k.add(lathe([[3.6, 0], [3.7, 0.1], [3.7, 0.62], [3.86, 0.68], [3.86, 0.86], [3.76, 0.94], [3.3, 0.94], [3.22, 0.86], [3.22, 0.2]], 40), '#fff3dc', { top: WHITE }); k.add(cyl(3.25, 3.25, 0.05, 36), '#6fcbe8', { p: [0, 0.2, 0] });
  k.add(lathe([[0.01, 0], [1.05, 0], [1.05, 0.5], [0.5, 0.75], [0.42, 1.5], [0.6, 1.85], [1.9, 2.25], [2.02, 2.42], [1.9, 2.5], [0.6, 2.3], [0.01, 2.28]], 28), '#fff3dc', { top: WHITE }); k.add(lathe([[0.01, 2.2], [0.34, 2.2], [0.24, 2.9], [0.3, 3.1], [0.85, 3.3], [0.92, 3.42], [0.84, 3.46], [0.01, 3.36]], 20), '#fff3dc', { top: WHITE });
  for (let i = 0; i < 12; i++) { const a = i / 12 * PI * 2; k.add(ball(6, 4), i % 2 ? '#ffd58a' : '#9fe8ff', { p: [Math.cos(a) * 2.7, 0.66, Math.sin(a) * 2.7], s: 0.1, glow: 2 }); }
  block(0, 0, 3.9); ctx.shade(0, 0, 2.6, 2.6, 0, 0.4, 2.4); ctx.light(0, 0, 11, '#9fd4ff', 0.55); ctx.light(0, 0, 6, '#ffd9a0', 0.5);

  // --- coffee corner: a barista cart and three little tables with stools ---
  { const C = COFFEE; gk.add(flat(circle(C.x, C.z + 1.9, 6.4, 40, 4.6)), '#d9a877', { p: [0, 0.008, 0] }); gk.add(flat(circle(C.x, C.z + 1.9, 6, 40, 4.2)), '#efc99a', { p: [0, 0.012, 0] });
    C.tables.forEach((t, i) => {
      k.add(cyl(0.09, 0.09, 0.95, 8), '#59607e', { p: [t.x, 0.48, t.z] }); k.add(puck(0.5, 0.07, 0.03, 14), '#59607e', { p: [t.x, 0, t.z] }); k.add(puck(0.95, 0.13, 0.05, 22), WHITE, { p: [t.x, 0.92, t.z] });
      k.add(cyl(0.05, 0.05, 2.9, 6), WHITE, { p: [t.x, 2.4, t.z] }); for (let q = 0; q < 8; q++) k.add(new THREE.ConeGeometry(1.45, 0.55, 2, 1, true, q * PI / 4, PI / 4), q % 2 ? '#fff4df' : ['#e8815a', '#2fae9d', '#e0a21f'][i], { p: [t.x, 4, t.z] }); k.add(ball(8, 6), '#ffcf45', { p: [t.x, 4.34, t.z], s: 0.13 });
      for (const s of seatsOf(t)) { k.add(puck(0.45, 0.14, 0.05, 14), '#c9793f', { p: [s.x, 0.42, s.z] }); k.add(cyl(0.08, 0.14, 0.44, 8), '#8a5428', { p: [s.x, 0.22, s.z] }); }
      block(t.x, t.z, 0.9); ctx.shade(t.x, t.z, 1, 1, 0, 0.3, 1);
    });
    k.at(C.cart.x, 0, C.cart.z, -0.5, () => {
      k.add(rbox(3.2, 1.35, 1.5, 0.2, 2), '#2f8f6b', { p: [0, 1.05, 0] }); k.add(rbox(3.4, 0.16, 1.75, 0.06), '#e8b57a', { p: [0, 1.8, 0] });
      for (const s of [-1, 1]) { k.add(torus(0.42, 0.11, 6, 16), '#3a3556', { p: [s * 1.05, 0.45, 0.82] }); k.add(cyl(0.07, 0.07, 2.3, 6), WHITE, { p: [s * 1.5, 2.9, -0.55] }); }
      for (let i = 0; i < 7; i++) k.add(rbox(0.52, 0.12, 1.9, 0.05), i % 2 ? '#fff4df' : '#e8815a', { p: [-1.56 + i * 0.52, 4.05, 0.1], r: [0.18, 0, 0] });
      k.add(rbox(1.1, 0.85, 0.75, 0.14), '#d9dff2', { p: [-0.75, 2.3, -0.2], gloss: 0.8 }); k.add(rbox(0.8, 0.2, 0.4, 0.06), '#59607e', { p: [-0.75, 2.2, 0.28] }); k.add(ball(8, 6), '#ff5148', { p: [-0.45, 2.55, 0.2], s: 0.07, glow: 1.2 });
      for (let i = 0; i < 4; i++) k.add(cyl(0.14, 0.11, 0.3, 10), i % 2 ? WHITE : '#ffcf45', { p: [0.25 + i * 0.34, 2.03, 0.35] });
      // a giant cup on the roof says what this is
      k.add(cyl(0.62, 0.46, 0.95, 18), WHITE, { p: [0.3, 4.75, 0.1], gloss: 0.5 }); k.add(cyl(0.64, 0.6, 0.3, 18), '#e8454a', { p: [0.3, 4.8, 0.1] }); k.add(cyl(0.55, 0.55, 0.06, 18), '#6b3f22', { p: [0.3, 5.23, 0.1] }); k.add(torus(0.3, 0.1, 6, 14, PI * 1.1), WHITE, { p: [0.9, 4.75, 0.1], r: [0, 0, -PI * 0.55] });
      for (let i = 0; i < 3; i++) k.add(ball(8, 6), WHITE, { p: [0.15 + i * 0.2, 5.6 + i * 0.32, 0.1], s: 0.13 - i * 0.02, glow: 0.3, sway: 0.08 });
    });
    block(C.cart.x, C.cart.z, 1.9); ctx.shade(C.cart.x, C.cart.z, 1.8, 0.9, 0, 0.4, 1.4); ctx.light(C.x, C.z + 1, 6, '#ffc06a', 0.6); }
  if (!hill) { // the company town's own stalls and signs
  // --- the little machine (its four lamps and labels are drawn by roles.js) ---
  { const M0 = MACHINE; k.at(M0.x, 0, M0.z, 0, () => {
      k.add(rbox(3.3, 1.5, 1.4, 0.2, 2), '#8b93c9', { p: [0, 0.8, 0] }); k.add(rbox(3.5, 0.2, 1.6, 0.07), '#4f5b93', { p: [0, 0.1, 0] }); k.add(rbox(3.4, 0.16, 1.5, 0.05), '#d9dff2', { p: [0, 1.62, 0] });
      k.add(cyl(0.45, 0.2, 0.7, 12), '#ffcf45', { p: [-1, 2.05, 0], gloss: 0.6 }); k.add(tube([[-1, 2.3, 0], [-0.5, 2.9, 0], [0.5, 2.8, 0], [0.9, 1.7, 0]], 0.14, 14, 7), '#ff7a5c'); k.add(torus(0.42, 0.11, 6, 12), '#59607e', { p: [0.95, 0.9, 0.74], gloss: 0.6 }); for (let i = 0; i < 6; i++) k.add(rbox(0.16, 0.24, 0.14, 0.03), '#59607e', { p: [0.95 + Math.cos(i * PI / 3) * 0.55, 0.9 + Math.sin(i * PI / 3) * 0.55, 0.74], r: [0, 0, i * PI / 3 + PI / 2] });
      for (const s of [-1, 1]) k.add(cyl(0.07, 0.07, 3.6, 6), '#59607e', { p: [s * 1.95, 1.8, -0.4] });
    }); block(M0.x, M0.z, 2); ctx.shade(M0.x, M0.z, 1.9, 0.9, 0, 0.4, 1.2); }
  // --- the Advisor's market stall ---
  { const S0 = STALL; k.at(S0.x, 0, S0.z, 0, () => {
      k.add(rbox(3.4, 1.15, 1.2, 0.1), '#c9793f', { p: [0, 0.6, 0] }); k.add(rbox(3.7, 0.14, 1.45, 0.05), '#e8b57a', { p: [0, 1.22, 0] });
      for (const s of [-1, 1]) for (const z of [-0.6, 0.6]) k.add(cyl(0.07, 0.07, 3.1, 6), WOOD, { p: [s * 1.72, 1.55, z] });
      for (let i = 0; i < 8; i++) { const c = i % 2 ? WHITE : '#7a1fd6'; k.add(rbox(0.5, 0.1, 1.9, 0.04), c, { p: [-1.75 + i * 0.5, 3.2, 0.1], r: [0.2, 0, 0] }); k.add(cyl(0.25, 0.25, 0.07, 12), c, { p: [-1.75 + i * 0.5, 3.0, 1.04], r: [PI / 2, 0, 0], s: [1, 1, 0.8] }); }
      k.add(ball(12, 9), '#ffd23f', { p: [0, 3.95, 0], s: 0.42, glow: 1.1 }); k.add(cyl(0.2, 0.2, 0.28, 10), '#8b93ad', { p: [0, 3.55, 0] }); // a bright idea
      for (let i = 0; i < 3; i++) { k.add(box(0.55, 0.06, 0.42), ['#fff4df', '#bfe0ff', '#ffd9e8'][i], { p: [-0.9 + i * 0.9, 1.32, 0.15], r: [0, i * 0.3 - 0.3, 0] }); }
    }); block(S0.x, S0.z, 1.9); ctx.shade(S0.x, S0.z, 1.9, 0.8, 0, 0.4, 1.2); ctx.light(S0.x, S0.z + 1.5, 4, '#ffc06a', 0.5); }
  // --- the File Sorter's table with three trays ---
  { const S0 = SORTING; k.at(S0.x, 0, S0.z, 0, () => {
      k.add(rbox(5.4, 0.2, 2, 0.07), '#e8b57a', { p: [0, 1.25, 0] }); for (const s of [-1, 1]) for (const z of [-0.75, 0.75]) k.add(cyl(0.11, 0.11, 1.2, 8), '#8a5428', { p: [s * 2.4, 0.6, z] });
      ['#1a46e0', '#ffcf45', '#2fae7d'].forEach((c, i) => { const x = (i - 1) * 1.7; k.add(rbox(1.35, 0.12, 1.3, 0.04), c, { p: [x, 1.42, 0] }); for (const s of [-1, 1]) { k.add(rbox(0.12, 0.34, 1.3, 0.04), c, { p: [x + s * 0.62, 1.6, 0] }); k.add(rbox(1.35, 0.34, 0.12, 0.04), c, { p: [x, 1.6, s * 0.6] }); }
        for (let j = 0; j < 2 + i % 2; j++) k.add(box(1, 0.07, 0.8), j % 2 ? '#fff4df' : WHITE, { p: [x, 1.55 + j * 0.09, 0], r: [0, j * 0.25 - 0.2, 0] }); });
      k.add(cyl(0.07, 0.07, 3.4, 6), '#59607e', { p: [-3, 1.7, -0.6] }); k.add(rbox(1.2, 0.9, 0.14, 0.05), '#1a46e0', { p: [-3, 3.5, -0.6] }); k.add(box(0.7, 0.55, 0.04), WHITE, { p: [-3, 3.5, -0.5], glow: 0.4 });
    }); block(S0.x, S0.z, 2.2); ctx.shade(S0.x, S0.z, 2.8, 1, 0, 0.4, 1.2); ctx.light(S0.x, S0.z + 2, 6, '#ffd9a0', 0.7); }
  // --- the Agent Maker's small workshop: a hut with a door and a cog over it ---
  { const W0 = WORKSHOP; k.at(W0.x, 0, W0.z, 0, () => {
      k.add(rbox(3.6, 2.4, 2.6, 0.15), '#d8eef0', { p: [0, 1.2, 0] }); k.add(rbox(4.1, 0.35, 3.1, 0.12), '#22b8c9', { p: [0, 2.55, 0] });
      k.add(rbox(1.1, 1.7, 0.1, 0.05), '#8a5428', { p: [0, 0.85, 1.32] }); for (const s of [-1, 1]) k.add(box(0.6, 0.55, 0.05), '#bfe0ff', { p: [s * 1.2, 1.45, 1.32], glow: 0.4 });
      k.add(torus(0.42, 0.13, 6, 12), '#ffd23f', { p: [0, 3.25, 0.4], gloss: 0.6 }); for (let i = 0; i < 8; i++) k.add(rbox(0.16, 0.24, 0.16, 0.03), '#ffd23f', { p: [Math.cos(i * PI / 4) * 0.56, 3.25 + Math.sin(i * PI / 4) * 0.56, 0.4], r: [0, 0, i * PI / 4 + PI / 2] });
    }); block(W0.x, W0.z, 2.2); ctx.shade(W0.x, W0.z, 2.1, 1.5, 0, 0.4, 1.4); ctx.light(W0.x, W0.z + 2.4, 5, '#ffd9a0', 0.6); }
  // --- the Trainer's open-air classroom ---
  { const L0 = LESSON; gk.add(flat(circle(L0.x, L0.z + 2, 5.4, 36, 4.4)), '#e8c98e', { p: [0, 0.008, 0] });
    k.at(L0.x, 0, L0.z - 0.6, 0, () => { for (const s of [-1, 1]) k.add(cyl(0.09, 0.09, 4.2, 6), WOOD, { p: [s * 1.9, 2, 0] }); k.add(rbox(4.6, 2.7, 0.18, 0.07), WOOD, { p: [0, 2.9, 0.05] }); k.add(rbox(4.25, 2.35, 0.2, 0.04), '#2f6b52', { p: [0, 2.9, 0.06] }); for (let i = 0; i < 4; i++) { k.add(box(2.4 - i * 0.3, 0.12, 0.02), WHITE, { p: [0.4 - i * 0.14, 3.68 - i * 0.52, 0.18] }); k.add(box(0.22, 0.22, 0.02), '#ffd23f', { p: [-1.6, 3.68 - i * 0.52, 0.18] }); } });
    for (const [x, z, c] of [[-3.7, 1.4, '#4aa8ff'], [-3.2, 3.4, '#ffcf45'], [3.7, 1.4, '#4cc9a6'], [3.2, 3.4, '#ff8fc0']]) k.add(puck(0.7, 0.3, 0.12, 14), c, { p: [L0.x + x, 0, L0.z + z] });
    block(L0.x, L0.z - 0.6, 1.5); ctx.light(L0.x, L0.z + 2, 6.5, '#ffd9a0', 0.7); }
  ctx.light(ENTRANCE.x, ENTRANCE.z, 6, '#ffd9a0', 0.7); ctx.light(STALL.x, STALL.z + 3, 5, '#ffd9a0', 0.6);
  // a round pad in each star's own colour
  for (const [id, c] of [['gigi', '#ff1a8c'], ['fern', '#1a46e0'], ['ambrose', '#7a1fd6'], ['tam', '#e3101f']]) { const h = HOMES[id]; gk.add(flat(circle(h.x, h.z, 2.5, 36)), mix(c, '#ffffff', 0.55), { p: [0, 0.02, 0] }); gk.add(flat(circle(h.x, h.z, 2.05, 36)), '#f7e6c0', { p: [0, 0.024, 0] }); }

  // --- the welcome sign by the entrance, where the Guide waits ---
  { const E0 = ENTRANCE; const x = E0.x - 3.4, z = E0.z - 1.6; k.add(cyl(0.1, 0.13, 2.6, 8), '#59607e', { p: [x, 1.3, z] }); k.add(rbox(1.5, 1.1, 0.16, 0.08), '#ff8a1f', { p: [x, 2.75, z] }); k.add(puck(0.36, 0.06, 0.02, 18), WHITE, { p: [x, 2.75, z + 0.09], r: [PI / 2, 0, 0], glow: 0.5 }); k.add(ball(8, 6), '#2464b4', { p: [x, 2.93, z + 0.18], s: 0.07 }); k.add(rbox(0.11, 0.3, 0.05, 0.02), '#2464b4', { p: [x, 2.66, z + 0.18] }); block(x, z, 0.4); }
  } // end of the company town's own stalls

  // --- slide: ladder on the west, chute to the east, shape follows y = 1 - sin(e*PI/2) ---
  const sx0 = -17.5, sx1 = -12.9, sz = PLAY.slide.z, topY = 3.2, botY = 0.72, chute = (e) => [sx0 + (sx1 - sx0) * e, topY - (topY - botY) * Math.sin(Math.min(1, e) * PI / 2)];
  { const n = 12, pos = [], idx = [], prof = [[-0.78, 0.42], [-0.66, 0.42], [-0.6, 0.06], [-0.4, 0], [0.4, 0], [0.6, 0.06], [0.66, 0.42], [0.78, 0.42], [0.72, -0.14], [-0.72, -0.14]], m = prof.length;
    for (let i = 0; i <= n; i++) { const e = i / n * 1.08, [x, y] = chute(e), d = Math.cos(Math.min(1, e) * PI / 2) * (topY - botY) * PI / 2 / (sx1 - sx0), l = Math.hypot(1, d); for (const [w, h] of prof) pos.push(x + h * d / l, y + h / l, sz + w); }
    for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) { const a = i * m + j, b = i * m + (j + 1) % m; idx.push(a, b, a + m, b, b + m, a + m); }
    const g0 = new THREE.BufferGeometry(); g0.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g0.setIndex(idx); const g1 = g0.toNonIndexed(); g1.computeVertexNormals(); k.add(g1, '#ffcf2e', { gloss: 0.5 });
    k.add(rbox(1.5, 0.2, 1.8, 0.07), '#ff6b5e', { p: [sx0 - 0.75, topY - 0.14, sz] }); for (const x of [sx0 - 1.45, sx0 - 0.05]) for (const s of [-1, 1]) { k.add(cyl(0.1, 0.1, 5, 8), '#3f8fe8', { p: [x, 2.5, sz + s * 0.86] }); k.add(ball(8, 6), '#ffcf2e', { p: [x, 5, sz + s * 0.86], s: 0.16 }); }
    for (const s of [-1, 1]) for (const y of [3.7, 4.05]) k.add(capsule(0.05, 1.35, 2, 6), '#ffcf2e', { p: [sx0 - 0.75, y, sz + s * 0.86], r: [0, 0, PI / 2] });
    k.add(cyl(0, 1.62, 1.15, 4), '#ff6b5e', { p: [sx0 - 0.75, 5.6, sz], r: [0, PI / 4, 0], top: '#ffb09a' }); k.add(ball(8, 6), '#ffcf2e', { p: [sx0 - 0.75, 6.2, sz], s: 0.17 }); k.add(rbox(2.3, 0.14, 2.3, 0.06), WHITE, { p: [sx0 - 0.75, 5.02, sz] });
    for (const s of [-1, 1]) k.add(capsule(0.07, 3.6, 3, 7), '#ff6b5e', { p: [sx0 - 1.95, 1.75, sz + s * 0.62], r: [0, 0, -0.28] }); for (let i = 0; i < 6; i++) k.add(cyl(0.055, 0.055, 1.24, 6), WHITE, { p: [sx0 - 2.38 + i * 0.165, 0.42 + i * 0.52, sz], r: [PI / 2, 0, 0] });
    for (const s of [-1, 1]) { k.add(cyl(0.07, 0.07, 1.5, 6), '#3f8fe8', { p: [-14.8, 0.72, sz + s * 0.6] }); } k.add(rbox(2.4, 0.06, 2.4, 0.02), '#ffb0c0', { p: [-11.9, 0.0, sz], }); }
  block(-16, 10, 1.5); block(-17.9, 10, 1); block(-14.2, 10, 0.9); ctx.shade(-15.8, 10, 2.8, 0.8, 0, 0.35, 1.2);
  const slide = { x: -16, z: sz, ry: PI / 2, ladder: new V(-20.05, 0, sz), ladderTop: new V(sx0 - 1.2, topY - 0.1, sz), top: new V(sx0, topY - 0.55, sz), bottom: new V(sx1, botY - 0.55, sz), at(t, out = new V()) { const [x, y] = chute(t); return out.set(x, y - 0.55, sz); } };

  // --- seesaw ---
  const see = new THREE.Group(); see.position.set(PLAY.seesaw.x, 1.12, PLAY.seesaw.z); scene.add(see);
  { const s = new Kit(); s.add(rbox(6.7, 0.16, 0.66, 0.07), '#ff6b5e', { top: '#ff8d7a' }); s.add(rbox(3, 0.17, 0.68, 0.07), '#ffcf2e', {}); for (const d of [-1, 1]) { s.add(puck(0.5, 0.12, 0.05, 16), '#3f8fe8', { p: [d * 2.7, 0.06, 0] }); s.add(tube([[d * 2.02, 0, -0.2], [d * 2.02, 0.62, -0.24], [d * 2.02, 0.62, 0.24], [d * 2.02, 0, 0.2]], 0.055, 8, 6), WHITE); s.add(puck(0.24, 0.1, 0.04, 10), '#4b5170', { p: [d * 3.1, -0.18, 0] }); } const m = s.mesh(); see.add(m); }
  k.add(extrude('piv', (s) => { s.moveTo(-0.75, 0); s.lineTo(0.75, 0); s.lineTo(0.22, 1.1); s.lineTo(-0.22, 1.1); }, 0.9, 0.08), '#3f8fe8', { p: [-8, 0, 18] }); k.add(cyl(0.17, 0.17, 1.15, 10), '#ffcf2e', { p: [-8, 1.05, 18], r: [PI / 2, 0, 0] }); gk.add(flat(circle(-8, 18, 4.3, 32, 1.7)), '#e8c98e', { p: [0, 0.002, 0] });
  const seatObj = (parent, x, y, z, ry) => { const o = new THREE.Object3D(); o.position.set(x, y, z); o.rotation.y = ry; parent.add(o); return o; };
  const seesaw = { seats: [seatObj(see, 2.7, 0.18 - 0.55, 0, -PI / 2), seatObj(see, -2.7, 0.18 - 0.55, 0, PI / 2)], pos: new V(-8, 0, 18), angle: 0, set(a) { this.angle = a; see.rotation.z = clamp(a, -0.36, 0.36); } }; block(-8, 18, 1.2); ctx.shade(-8, 18, 2, 0.4, 0, 0.3, 1);

  // --- swings: they go east and west ---
  const swx = PLAY.swings.x, swz = PLAY.swings.z, barY = 4.4, ropeL = 3.65, swings = [];
  k.add(capsule(0.13, 4.9, 3, 8), '#ff6b5e', { p: [swx, barY, swz], r: [PI / 2, 0, 0] }); for (const s of [-1, 1]) { for (const d of [-1, 1]) k.add(capsule(0.12, 4.5, 3, 8), '#3f8fe8', { p: [swx + d * 0.8, 2.2, swz + s * 2.45], r: [0, 0, d * 0.35] }); k.add(rbox(1.7, 0.12, 0.12, 0.05), '#ffcf2e', { p: [swx, 1.9, swz + s * 2.45] }); k.add(ball(9, 7), '#ffcf2e', { p: [swx, barY, swz + s * 2.6], s: 0.22 }); block(swx, swz + s * 2.45, 0.7); }
  gk.add(flat(circle(swx, swz, 3.6, 30, 2.9)), '#e8c98e', { p: [0, 0.002, 0] });
  for (const [i, dz] of [-1.1, 1.1].entries()) { const g = new THREE.Group(); g.position.set(swx, barY, swz + dz); scene.add(g); const s = new Kit(); for (const e of [-1, 1]) s.add(cyl(0.035, 0.035, ropeL, 5), '#fff3dc', { p: [0, -ropeL / 2, e * 0.5] }); s.add(rbox(0.6, 0.12, 1.12, 0.05), i ? '#4cc9a6' : '#ffcf2e', { p: [0, -ropeL, 0] }); g.add(s.mesh()); const seat = seatObj(g, 0, -ropeL + 0.06 - 0.55, 0, PI / 2); swings.push({ seat, pos: new V(swx, 0, swz + dz), ry: PI / 2, angle: 0, set(a) { this.angle = a; g.rotation.z = clamp(a, -1.25, 1.25); } }); }

  // --- merry-go-round ---
  const car = new THREE.Group(); car.position.set(PLAY.carousel.x, 0, PLAY.carousel.z); scene.add(car); const spots = [];
  { const c = new Kit(), cols = ['#ff6b5e', '#ffcf2e', '#4cc9a6', '#3f8fe8', '#ff8fc0', '#ffcf2e', '#4cc9a6', '#3f8fe8']; c.add(puck(2.6, 0.24, 0.1, 40), WHITE, { p: [0, 0.12, 0] }); cols.forEach((col, i) => c.add(extrude('wedge8', (s) => { s.moveTo(0, 0); s.absarc(0, 0, 2.42, 0, PI / 4, false); s.lineTo(0, 0); }, 0.05, 0.005, 6), col, { p: [0, 0.37, 0], r: [-PI / 2, 0, i * PI / 4] }));
    c.add(cyl(0.16, 0.16, 2.7, 10), WHITE, { p: [0, 1.6, 0] }); c.add(ball(12, 9), '#ff6b5e', { p: [0, 3.05, 0], s: 0.34, glow: 0.8 }); c.add(torus(0.62, 0.07, 6, 20), '#ffcf2e', { p: [0, 1.35, 0], r: [PI / 2, 0, 0] });
    for (let i = 0; i < 4; i++) { const a = i * PI / 2 + PI / 4; c.at(0, 0, 0, a, () => { c.add(tube([[0.6, 0.4, 0], [0.62, 1.38, 0], [1.4, 1.42, 0], [2.3, 1.3, 0], [2.38, 0.4, 0]], 0.06, 14, 6), '#ffcf2e'); c.add(tube([[0, 2.75, 0], [1.2, 2.3, 0], [2.36, 1.35, 0]], 0.02, 8, 4), WHITE); for (let j = 0; j < 4; j++) c.add(cone(0.14, 0.3, 3), cols[(i + j) % 5], { p: [0.55 + j * 0.45, 2.42 - j * 0.22, 0], r: [PI, 0, 0], s: [1, 1, 0.3] }); }); }
    car.add(c.mesh()); for (let i = 0; i < 4; i++) { const a = i * PI / 2, r = 1.75; spots.push(seatObj(car, Math.cos(a) * r, 0.42, Math.sin(a) * r, Math.atan2(Math.sin(a), -Math.cos(a)))); } }
  block(PLAY.carousel.x, PLAY.carousel.z, 2.6); ctx.shade(PLAY.carousel.x, PLAY.carousel.z, 1.7, 1.7, 0, 0.4, 1.2); const carousel = { spots, pos: new V(-6, 0, 8), r: 2.6, set(a) { car.rotation.y = a; } };

  // --- trampoline ---
  const T = PLAY.trampoline; k.add(torus(2.1, 0.13, 8, 36), '#3f8fe8', { p: [T.x, T.y, T.z], r: [PI / 2, 0, 0] }); k.add(lathe([[1.72, -0.03], [1.72, 0.05], [2.14, 0.05], [2.14, -0.03]], 36), '#ff8fc0', { p: [T.x, T.y + 0.06, T.z] }); for (let i = 0; i < 8; i++) { const a = i / 8 * PI * 2; k.add(cyl(0.08, 0.08, T.y, 6), METAL, { p: [T.x + Math.cos(a) * 2, T.y / 2, T.z + Math.sin(a) * 2] }); k.add(box(0.5, 0.02, 0.44), WHITE, { p: [T.x + Math.cos(a) * 1.93, T.y + 0.12, T.z + Math.sin(a) * 1.93], r: [0, -a, 0] }); }
  const bedK = new Kit(); bedK.add(lathe(Array.from({ length: 8 }, (_, i) => [1.75 - i / 7 * 1.749, -1 + ((7 - i) / 7) ** 2]), 24), '#454c74', { top: '#5a63a0' }); bedK.add(lathe([[0.75, -0.8], [0.55, -0.88]], 24), '#ffcf2e', { p: [0, 0.015, 0] }); const bed = bedK.mesh({ cast: false }); bed.position.set(T.x, T.y, T.z); bed.scale.y = 0.05; scene.add(bed); ctx.shade(T.x, T.z, 1.4, 1.4, 0, 0.7, 0.9); block(T.x, T.z, 2.15);
  const trampoline = { pos: new V(T.x, T.y, T.z), r: 2.1, set(q) { bed.scale.y = 0.05 + clamp(q, -0.3, 1) * 0.5; } };

  // --- football pitch ---
  const F = PLAY.pitch; const quad = (x, z, w, d, c, y) => gk.add(box(w, 0.01, d), c, { p: [x, y, z] }); for (let i = 0; i < 9; i++) quad(F.x - F.w / 2 + 1 + i * 2, F.z, 2.02, F.d, i % 2 ? '#74c64b' : '#8bd85c', -0.006);
  for (const s of [-1, 1]) { quad(F.x, F.z + s * F.d / 2, F.w + 0.14, 0.14, WHITE, 0.004); quad(F.x + s * F.w / 2, F.z, 0.14, F.d, WHITE, 0.004); quad(F.x + s * (F.w / 2 - 2.6), F.z, 0.12, 5.6, WHITE, 0.004); for (const e of [-1, 1]) quad(F.x + s * (F.w / 2 - 1.3), F.z + e * 2.8, 2.6, 0.12, WHITE, 0.004); } quad(F.x, F.z, 0.12, F.d, WHITE, 0.004); gk.add(new THREE.RingGeometry(1.7, 1.82, 36).rotateX(-PI / 2), WHITE, { p: [F.x, 0.01, F.z] });
  const goals = []; for (const s of [-1, 1]) { const gx = F.x + s * (F.w / 2), gw = 2.1, gh = 1.75, gd = 1.15; for (const e of [-1, 1]) { k.add(capsule(0.09, gh, 3, 8), WHITE, { p: [gx, gh / 2, F.z + e * gw] }); k.add(tube([[gx, gh, F.z + e * gw], [gx + s * gd * 0.6, gh * 0.8, F.z + e * gw], [gx + s * gd, 0.05, F.z + e * gw]], 0.05, 6, 5), WHITE); block(gx + s * 0.5, F.z + e * gw, 0.45); } k.add(capsule(0.09, gw * 2, 3, 8), WHITE, { p: [gx, gh, F.z], r: [PI / 2, 0, 0] });
    for (let i = 0; i <= 10; i++) k.add(box(0.025, 1.9, 0.025), '#f4f8ff', { p: [gx + s * gd * 0.62, gh * 0.48, F.z - gw + i * gw / 5], r: [0, 0, s * 0.55] }); for (let i = 0; i < 5; i++) k.add(box(0.025, 0.025, gw * 2), '#f4f8ff', { p: [gx + s * (0.15 + i * 0.24), gh - 0.1 - i * 0.38, F.z] }); goals.push({ x: gx, z: F.z, w: gw * 2, h: gh, ry: -s * PI / 2, pos: new V(gx, 0, F.z) }); }
  const bk = new Kit(); bk.add(ball(16, 12), WHITE, { s: 0.42, gloss: 0.4 }); for (let i = 0; i < 12; i++) { const y = 1 - i / 11 * 2, r = Math.sqrt(1 - y * y), a = i * 2.4; bk.add(ball(7, 5), '#3a4166', { p: [Math.cos(a) * r * 0.36, y * 0.36, Math.sin(a) * r * 0.36], s: 0.105 }); } const fb = bk.mesh(); fb.position.set(F.x, 0.42, F.z); scene.add(fb);

  // --- dance stage ---
  const S = PLAY.stage; k.add(puck(S.r + 0.25, S.y - 0.02, 0.1, 36), '#5a4a8c', { p: [S.x, 0, S.z], top: '#7a66b8' }); for (let i = 0; i < 20; i++) { const a = i / 20 * PI * 2; k.add(ball(6, 4), FLOWERS[i % 6], { p: [S.x + Math.cos(a) * (S.r + 0.24), S.y * 0.55, S.z + Math.sin(a) * (S.r + 0.24)], s: 0.13, glow: 2 }); }
  const tiles = ['#ff8fa8', '#ffd75e', '#7fe0c0', '#8cc4ff', '#d3a6ff']; for (let i = -3; i <= 3; i++) for (let j = -3; j <= 3; j++) if (Math.hypot(i, j) < 3.4) k.add(box(0.8, 0.05, 0.8), tiles[(i * 2 + j + 20) % 5], { p: [S.x + i * 0.84, S.y - 0.02, S.z + j * 0.84], glow: 0.75 });
  k.add(tube([[S.x - 3.3, 0, S.z - 1.6], [S.x - 3, 3.4, S.z - 2.1], [S.x, 4.6, S.z - 2.4], [S.x + 3, 3.4, S.z - 2.1], [S.x + 3.3, 0, S.z - 1.6]], 0.17, 24, 7), '#ff8fc0'); for (let i = 0; i <= 14; i++) { const a = PI * (i / 14), x = Math.cos(a) * 3.05, y = 1.2 + Math.sin(a) * 3.3; k.add(ball(8, 5), FLOWERS[(i + 1) % 6], { p: [S.x + x, y, S.z - 1.95], s: 0.14, glow: 2 }); }
  for (const s of [-1, 1]) { k.add(rbox(0.95, 1.6, 0.8, 0.12), '#3a3f63', { p: [S.x + s * 3.75, 0.8, S.z - 1.2], r: [0, -s * 0.35, 0] }); for (const [y, r] of [[0.5, 0.3], [1.15, 0.2]]) k.add(cyl(r, r * 0.6, 0.12, 14), '#8f97c4', { p: [S.x + s * 3.75 - s * 0.14, y, S.z - 0.82], r: [PI / 2, 0, s * 0.35] }); block(S.x + s * 3.75, S.z - 1.2, 0.7); }
  block(S.x, S.z, 2.9); ctx.light(S.x, S.z, 7, '#ff9ae0', 0.5); ctx.light(S.x - 2, S.z + 1, 5, '#7fd0ff', 0.4);
  const stage = { spots: [[-1.6, 0.7], [0, 1.2], [1.6, 0.7], [0, -0.7]].map(([x, z]) => ({ pos: new V(S.x + x, S.y, S.z + z), ry: 0 })), pos: new V(S.x, S.y, S.z), r: S.r };

  // --- benches ---
  const benches = BENCHES.map((b, i) => { k.at(b.x, 0, b.z, b.ry, () => { const c = ['#ff8a5c', '#4cb7a0', '#5a9be8', '#ffbf3d'][i % 4]; for (let j = 0; j < 3; j++) k.add(rbox(3, 0.1, 0.24, 0.04), c, { p: [0, 0.5, -0.27 + j * 0.27], top: mix(c, WHITE, 0.2) }); for (let j = 0; j < 2; j++) k.add(rbox(3, 0.22, 0.09, 0.04), c, { p: [0, 0.82 + j * 0.28, -0.5 - j * 0.07], r: [-0.18, 0, 0] }); for (const s of [-1, 1]) { k.add(rbox(0.12, 0.5, 0.75, 0.05), '#4b5170', { p: [s * 1.25, 0.24, -0.05] }); k.add(rbox(0.1, 0.8, 0.1, 0.04), '#4b5170', { p: [s * 1.25, 0.8, -0.56], r: [-0.18, 0, 0] }); } });
    block(b.x, b.z, 0.85); ctx.shade(b.x, b.z, 1.3, 0.3, b.ry, 0.35, 0.7); const c = Math.cos(b.ry), s = Math.sin(b.ry); return { pos: new V(b.x, 0, b.z), ry: b.ry, seats: [-0.72, 0.72].map((o) => ({ pos: new V(b.x + o * c, 0, b.z - o * s), ry: b.ry })) }; });

  // --- ice-cream cart ---
  const C = PLAY.cart; k.at(C.x, 0, C.z, 0.35, () => { k.add(rbox(2.3, 1.05, 1.25, 0.18, 2), '#ffd9e6', { p: [0, 0.95, 0], top: '#fff4f8' }); k.add(rbox(2.45, 0.16, 1.4, 0.07), '#ff8fb5', { p: [0, 1.5, 0] }); for (let i = 0; i < 4; i++) k.add(rbox(0.28, 0.66, 0.05, 0.02), i % 2 ? '#ff8fb5' : '#8fe0d0', { p: [-0.82 + i * 0.55, 0.95, 0.63] }); for (const s of [-1, 1]) { k.add(puck(0.44, 0.14, 0.05, 18), '#5b5478', { p: [s * 0.7, 0.44, 0.62], r: [PI / 2, 0, 0] }); k.add(puck(0.17, 0.18, 0.04, 12), '#ffcf2e', { p: [s * 0.7, 0.44, 0.64], r: [PI / 2, 0, 0] }); }
    k.add(cyl(0.06, 0.06, 2.6, 7), WHITE, { p: [0, 2.7, -0.2] }); for (let i = 0; i < 10; i++) k.add(new THREE.ConeGeometry(1.95, 0.95, 2, 1, true, i / 10 * PI * 2, PI / 5), i % 2 ? WHITE : '#ff6b8f', { p: [0, 3.95, -0.2] }); k.add(ball(8, 6), '#ffcf2e', { p: [0, 4.48, -0.2], s: 0.13 });
    k.add(cone(0.34, 0.95, 12), '#e8a95a', { p: [0.75, 2.1, -0.1], r: [PI, 0, 0] }); k.add(ball(12, 9), '#ff9ec4', { p: [0.75, 2.72, -0.1], s: 0.4 }); k.add(ball(12, 9), '#fff3dc', { p: [0.75, 3.08, -0.1], s: 0.3 }); k.add(ball(6, 5), '#ff4d4d', { p: [0.75, 3.38, -0.1], s: 0.1 }); for (let i = 0; i < 3; i++) k.add(ball(9, 6), ['#ff9ec4', '#a5e6c8', '#ffe27a'][i], { p: [-0.75 + i * 0.42, 1.62, 0.1], s: [0.2, 0.15, 0.2] }); });
  block(C.x, C.z, 1.6); ctx.shade(C.x, C.z, 1, 0.5, 0.35, 0.4, 1); ctx.light(C.x, C.z + 1, 5, '#ffc0d8', 0.5); const cart = { queue: new V(C.x - 0.7, 0, C.z + 2.1), pos: new V(C.x, 0, C.z), ry: PI + 0.3 };

  // --- pond ---
  const P = PLAY.pond, bank = (r, wob = 0.35) => Array.from({ length: 44 }, (_, i) => { const a = i / 44 * PI * 2, q = r + Math.sin(a * 3 + 1) * wob + Math.sin(a * 5) * wob * 0.4; return [P.x + Math.cos(a) * q, P.z + Math.sin(a) * q * 0.92]; });
  gk.add(flat(bank(6)), '#efd9a2', { p: [0, 0.004, 0] }); gk.add(flat(bank(5.55)), '#cfe3a8', { p: [0, 0.008, 0] });
  for (let i = 0; i < 26; i++) { const a = i / 26 * PI * 2 + rnd() * 0.12; if (Math.abs(Math.sin(a - 0.35)) < 0.24) continue; const r = 5.75 + Math.sin(a * 3 + 1) * 0.35 + (rnd() - 0.5) * 0.3, s = 0.26 + rnd() * 0.3; k.add(ball(8, 6), mix('#b9b6c4', '#e8e2da', rnd()), { p: [P.x + Math.cos(a) * r, 0.08, P.z + Math.sin(a) * r * 0.92], s: [s, s * 0.62, s * 0.85], r: [0, rnd() * 3, 0], top: '#f6f2ec' }); }
  for (let i = 0; i < 5; i++) { const a = [0.9, 2.3, 2.7, 4.2, 5.4][i], r = 3.9 + rnd(); k.add(extrude('lily', (s) => { s.moveTo(0, 0); s.absarc(0, 0, 0.55, 0.3, 6, false); }, 0.04, 0.005, 14), '#5cc26a', { p: [P.x + Math.cos(a) * r, 0.1, P.z + Math.sin(a) * r * 0.9], r: [-PI / 2, 0, i] }); if (i % 2) for (let j = 0; j < 6; j++) k.add(ball(6, 4), '#ffb3d1', { p: [P.x + Math.cos(a) * r + Math.cos(j * 1.05) * 0.14, 0.2, P.z + Math.sin(a) * r * 0.9 + Math.sin(j * 1.05) * 0.14], s: [0.12, 0.08, 0.12] }); }
  for (let i = 0; i < 9; i++) { const a = 4.0 + i * 0.09, r = 5.3; const x = P.x + Math.cos(a) * r, z = P.z + Math.sin(a) * r * 0.92, h = 1 + rnd() * 0.7; k.add(cyl(0.03, 0.04, h, 4), '#5aa04a', { p: [x, h / 2, z], sway: (y) => y * 0.07 }); if (i % 2) k.add(capsule(0.07, 0.24, 2, 6), '#8a5a3c', { p: [x, h, z], sway: 0.07 }); }
  { // arched bridge across, along x turned a little
    k.at(P.x, 0, P.z, -0.35, () => { const n = 15, R = 6.4, arch = (x) => 0.95 * (1 - (x / R) ** 2) + 0.06; for (let i = 0; i < n; i++) { const x = -R + (i + 0.5) * 2 * R / n, sl = Math.atan(-2 * 0.95 * x / (R * R)); k.add(rbox(2 * R / n - 0.05, 0.12, 1.9, 0.04), i % 2 ? WOOD : '#e2ab70', { p: [x, arch(x), 0], r: [0, 0, sl] }); } for (const s of [-1, 1]) { k.add(tube(Array.from({ length: 9 }, (_, i) => { const x = -R + i * R / 4; return [x, arch(x) + 0.85, s * 0.95]; }), 0.08, 20, 6), '#ff7a5c'); for (let i = 0; i < 7; i++) { const x = -R + 0.3 + i * (2 * R - 0.6) / 6; k.add(cyl(0.07, 0.07, 0.95, 6), WHITE, { p: [x, arch(x) + 0.42, s * 0.95] }); } } }); }
  for (let i = 0; i < 9; i++) block(P.x + (i ? Math.cos(i * PI / 4) * 3.4 : 0), P.z + (i ? Math.sin(i * PI / 4) * 3.1 : 0), 2.2);
  const edge = [1.3, 1.8, 2.5, 3.3, 4.75, 5.3].map((a) => { const x = P.x + Math.cos(a) * 6.9, z = P.z + Math.sin(a) * 6.45; return { pos: new V(x, 0, z), x, z, y: 0, ry: Math.atan2(P.x - x, P.z - z) }; });
  const pond = { x: P.x, z: P.z, r: P.r, pos: new V(P.x, 0, P.z), edge, bridge: { a: new V(P.x - 6.4 * Math.cos(0.35), 0, P.z - 6.4 * Math.sin(0.35)), b: new V(P.x + 6.4 * Math.cos(0.35), 0, P.z + 6.4 * Math.sin(0.35)) } };

  // --- picnics ---
  const picnic = PICNICS.map((p, i) => { const c = ['#ff6b6b', '#4aa8ff', '#ffb52e'][i]; k.at(p.x, 0, p.z, i * 0.5 - 0.3, () => { k.add(rbox(3.6, 0.05, 3, 0.02), WHITE, { p: [0, 0.0, 0] }); for (let a = 0; a < 6; a++) for (let b = 0; b < 5; b++) if ((a + b) % 2) k.add(box(0.56, 0.02, 0.56), c, { p: [-1.5 + a * 0.6, 0.03, -1.2 + b * 0.6] }); k.add(rbox(0.8, 0.45, 0.55, 0.1), '#c98a4a', { p: [0, 0.26, -0.2] }); k.add(torus(0.3, 0.04, 5, 12, PI), '#8a5a3c', { p: [0, 0.45, -0.2] }); k.add(rbox(0.3, 0.05, 0.3, 0.02), '#ffe9a8', { p: [0.55, 0.07, 0.5] }); for (const [x, z, q] of [[0.5, 0.5, '#ff5f6d'], [-0.5, 0.45, '#8ed15a'], [-0.62, 0.55, '#ff9a3d']]) k.add(ball(7, 5), q, { p: [x, 0.15, z], s: 0.12 }); });
    block(p.x, p.z, 1.1); const ry = i * 0.5 - 0.3, cs = Math.cos(ry), sn = Math.sin(ry); return { x: p.x, z: p.z, pos: new V(p.x, 0, p.z), seats: [[-1.3, 0.4, 1], [1.3, 0.4, -1]].map(([x, z, d]) => ({ pos: new V(p.x + x * cs + z * sn, -0.38, p.z - x * sn + z * cs), ry: ry + d * 0.9 })) }; });

  // --- lamps: along the ring, in the park; each lays a warm pool on the light map ---
  const lamp = (x, z, ry, s = 1) => { k.at(x, 0, z, ry, () => { k.add(lathe([[0.01, 0], [0.26, 0], [0.26, 0.18], [0.12, 0.34], [0.075, 0.6], [0.06, 3.7]], 7), '#46507c'); k.add(tube([[0, 3.6, 0], [0, 4.25, 0.05], [0, 4.45, 0.5], [0, 4.25, 0.85]], 0.055, 7, 5), '#46507c'); k.add(lathe([[0.42, 0], [0.4, 0.08], [0.12, 0.4], [0.01, 0.42]], 12), '#46507c', { p: [0, 3.95, 0.86] }); k.add(ball(8, 5), '#ffe6ac', { p: [0, 3.92, 0.86], s: [0.27, 0.24, 0.27], glow: 2.2 }); }, s); block(x, z, 0.35); const lx = x + Math.sin(ry) * 0.86, lz = z + Math.cos(ry) * 0.86; ctx.light(lx, lz, 9.5, '#ffb888', 0.72); ctx.light(lx, lz, 4, '#ffe2bc', 0.42); glows.push(lx, 3.92, lz); };
  const glows = []; { const o = {}; const doors = places.map((p) => { const g = toWorld(p, 0, 0, 11); return nearestS(g.x, g.z); }); const n = 18; for (let i = 0; i < n; i++) { let s = (i + 0.5) * LOOP / n; for (const d of doors) { const e = ((s - d + LOOP * 1.5) % LOOP) - LOOP / 2; if (Math.abs(e) < 3) s = d + (e < 0 ? -3.4 : 3.4); } ringAt(s, i % 2 ? -5.55 : 5.75, o); const side = i % 2 ? 1 : -1; lamp(o.x, o.z, Math.atan2(o.dz * side, -o.dx * side)); } }
  for (const [x, z, a] of [[-5.9, -5.9, 0.8], [6, 6, -2.3], [-3.2, 27.6, 1.2], [9.8, 20.4, 0.6], [-13.4, 17.2, 0.4], [-21.6, 7.2, 1.5], [22.6, 4.8, -2.4], [-9.6, 36.4, -2.4], [2.2, -13, -1.6], [23.6, 21.6, 0.4]]) lamp(x, z, a);

  // --- plants ---
  const tk = new Kit(); tk.minShadow = 0.5;
  const tree = (x, z, s, kind) => { const r = rnd, yaw = r() * 6.28; tk.at(x, 0, z, yaw, () => {
    if (kind === 'pine') { tk.add(cyl(0.16, 0.24, 1, 7), '#9a6a44', { p: [0, 0.45, 0] }); for (let i = 0; i < 3; i++) tk.add(cone(1.35 - i * 0.33, 1.65, 10), mix('#2f8f5b', '#4fb56a', i * 0.35), { p: [0, 1.45 + i * 0.95, 0], top: '#7fd48a', sway: (y) => (i + y) * 0.035 }); }
    else if (kind === 'poplar') { tk.add(cyl(0.14, 0.2, 1, 7), '#a8774c', { p: [0, 0.45, 0] }); tk.add(ball(10, 9), '#58ad3f', { p: [0, 2.7, 0], s: [0.85, 2.05, 0.85], top: '#b4ea72', sway: (y) => y * 0.14 }); }
    else if (kind === 'palm') { tk.add(tube([[0, 0, 0], [0.18, 1.4, 0], [0.55, 2.8, 0], [1.05, 3.9, 0]], 0.17, 8, 7), '#c08a55', { sway: (y) => y * y * 0.1 }); for (let i = 0; i < 9; i++) { const a = i / 9 * PI * 2, q = i % 2 ? 0.3 : 0.62; tk.add(ball(8, 4), i % 2 ? '#4fb653' : '#6fd061', { p: [1.05 + Math.cos(a) * 0.9, 3.95 - q * 0.45, Math.sin(a) * 0.9], r: [0, -a, -q], s: [1.1, 0.09, 0.27], sway: 0.12 }); } for (let i = 0; i < 3; i++) tk.add(ball(7, 5), '#a86a3a', { p: [1.05 + Math.cos(i * 2.1) * 0.22, 3.7, Math.sin(i * 2.1) * 0.22], s: 0.17, sway: 0.1 }); }
    else { const pk = kind === 'pink', lo = pk ? '#f08fb4' : kind === 'gold' ? '#eba23a' : kind === 'lime' ? '#7cc443' : LEAF, hi = pk ? '#ffd9e8' : kind === 'gold' ? '#ffe08a' : kind === 'lime' ? '#c8f07f' : LEAF2; tk.add(cyl(0.17, 0.26, 1.7, 7), '#a8774c', { p: [0, 0.8, 0] }); for (const [a, b, c, q] of [[0, 2.5, 0, 1.25], [0.85, 2.05, 0.2, 0.82], [-0.75, 2.15, 0.35, 0.86], [0.05, 2.1, -0.8, 0.8], [0.15, 3.3, 0.1, 0.8]]) tk.add(ball(9, 6), lo, { p: [a, b, c], s: q, top: hi, cast: q > 0.81, sway: (y) => (b + y) * 0.022 }); }
  }, s); ctx.shade(x, z, 0.5 * s, 0.5 * s, 0, 0.42, 1.7 * s); };
  const taken = []; const clearSpot = (x, z, r) => {
    if (taken.some((t) => (t[0] - x) ** 2 + (t[1] - z) ** 2 < (t[2] + r) ** 2)) return false;
    if (insideRing(x, z)) { if (Math.abs(x) > 24.6 || z < -18.4 || z > 38.6) return false; if (nearPath(x, z, r + 0.5) || Math.hypot(x, z) < 9.4 + r) return false; if (obstacles.some((o) => (o.x - x) ** 2 + (o.z - z) ** 2 < (o.r + r + 0.9) ** 2)) return false;
      const zones = [[COFFEE.x, COFFEE.z, 7.5, 5.8], [STALL.x, STALL.z, 3.6, 3], [MACHINE.x, MACHINE.z, 3.6, 2.6], [LESSON.x, LESSON.z, 3.6, 3], [WORKSHOP.x, WORKSHOP.z, 3, 2.6], [ENTRANCE.x, ENTRANCE.z, 2, 2], [-16, 10, 5.2, 2.4], [-8, 18, 4.4, 2.4], [-18, 24, 4.4, 3.8], [-6, 8, 4, 4], [-14, 33, 3.8, 3.8], [16, 12, 7.8, 7.4], [13, 29, 11, 6.8], [0, 34, 5.5, 5.2], [11, -9, 3, 4]]; return !zones.some((q) => Math.abs(q[0] - x) < q[2] + r * 0.5 && Math.abs(q[1] - z) < q[3] + r * 0.5); }
    if (hill && !insideRing(x, z)) return false; const e = Math.pow(((x - ISLAND.x) / ISLAND.hx) ** 4 + ((z - ISLAND.z) / ISLAND.hz) ** 4, 0.25); if (e > 0.86) return false; const s = nearestS(x, z), o = ringAt(s, 0, {}); if (Math.hypot(o.x - x, o.z - z) < 7 + r) return false;
    for (const p of places) { const c = Math.cos(p.ry), sn = Math.sin(p.ry), dx = x - p.x, dz = z - p.z, lx = dx * c - dz * sn, lz = dx * sn + dz * c; if (Math.abs(lx) < p.w / 2 + 0.7 + r && lz > -5.4 - r && lz < 13) return false; if (POSTS[p.id]) { const q = postAt(p); if (Math.abs(lx - q.x) < 2 + r && Math.abs(lz - q.z) < 3 + r) return false; } } return true; };
  const kinds = ctx.kinds || ['round', 'round', 'lime', 'pine', 'poplar', 'pink', 'round', 'gold']; const want = ctx.mobile ? 50 : 60; let n = 0;
  const solids = []; for (let i = 0; i < 9000 && n < want; i++) { const inP = n < 26, x = inP ? (rnd() - 0.5) * 50 : (rnd() - 0.5) * 134, z = inP ? -19 + rnd() * 58 : -59 + rnd() * 138; if (!inP && (insideRing(x, z) || (z > 46 && Math.abs(x) < 46))) continue; const s = 0.85 + rnd() * 0.5, kd = kinds[(rnd() * kinds.length) | 0]; if (!clearSpot(x, z, inP ? 1.15 : 1.0)) continue; taken.push([x, z, 1.35]); tree(x, z, s, kd); solids.push([x, z]); n++; }
  for (const [x, z] of solids) if (insideRing(x, z)) block(x, z, 0.5);
  for (let i = 0; i < (hill ? 0 : 13); i++) { const a = (0.12 + i / 12 * 0.76) * PI, [ex, ez] = islandEdge(a), f = 0.915 + (i % 3) * 0.012; if (Math.abs(ex) > 8 || i % 2) tree(ex * f, ISLAND.z + (ez - ISLAND.z) * f, 0.85 + (i % 3) * 0.12, 'palm'); }
  // bushes, flower patches, mushrooms, stones
  let m = 0; for (let i = 0; i < 12000 && m < 104; i++) { const inP = m < 68, x = inP ? (rnd() - 0.5) * 50 : (rnd() - 0.5) * 112, z = inP ? -19 + rnd() * 58 : -52 + rnd() * 108; if (!inP && insideRing(x, z)) continue; if (!clearSpot(x, z, 0.55)) continue; taken.push([x, z, 0.6]); m++;
    if (m % 3 === 0) { for (let j = 0; j < 3; j++) tk.add(ball(9, 6), '#4ba54a', { p: [x + (j - 1) * 0.55, 0.3, z + (j % 2) * 0.3], s: [0.55, 0.5, 0.5], top: '#9be36c' }); ctx.shade(x, z, 0.7, 0.3, 0, 0.35, 0.7); if (inP) block(x, z, 0.8); }
    else { const c = FLOWERS[m % 6], c2 = FLOWERS[(m + 2) % 6]; for (let j = 0; j < 7; j++) { const a = j * 2.4, r = 0.18 + j * 0.11, fx = x + Math.cos(a) * r, fz = z + Math.sin(a) * r, h = 0.24 + (j % 3) * 0.07; tk.add(cyl(0.016, 0.016, h, 3, true), '#4ba54a', { p: [fx, h / 2, fz] }); tk.add(ball(5, 3), j % 3 ? c : c2, { p: [fx, h, fz], s: [0.105, 0.07, 0.105], sway: 0.025 }); if (j % 2) tk.add(ball(4, 3), '#63c34e', { p: [fx + 0.06, 0.06, fz], s: [0.14, 0.09, 0.14] }); } } }
  // hedges round the park, with gaps at the paths
  { const o = {}; for (let s = 0; s < LOOP; s += 1.9) { ringAt(s, -6.9, o); if (nearPath(o.x, o.z, 1.7)) continue; if (Math.floor(s / 1.9) % 9 > 5) continue; if (obstacles.some((q) => (q.x - o.x) ** 2 + (q.z - o.z) ** 2 < 1.6)) continue; tk.add(rbox(1.95, 0.8, 0.75, 0.26), '#48a049', { p: [o.x, 0.34, o.z], r: [0, Math.atan2(-o.dz, o.dx), 0], top: '#90da63' }); block(o.x, o.z, 0.75); if (Math.floor(s / 1.9) % 3 === 0) for (let j = 0; j < 4; j++) tk.add(ball(5, 4), FLOWERS[(j + (s | 0)) % 6], { p: [o.x + (rnd() - 0.5) * 1.2, 0.76, o.z + (rnd() - 0.5) * 0.4], s: 0.09 }); } }
  // bins, post box, hydrants, signpost, bus-stop style map board
  const bin = (x, z, c) => { k.add(puck(0.34, 0.85, 0.08, 14), c, { p: [x, 0, z] }); k.add(puck(0.38, 0.14, 0.05, 14), WHITE, { p: [x, 0.82, z] }); block(x, z, 0.4); }; bin(-9.6, -1.9, '#4cb7a0'); bin(9.3, 3, '#ff8a5c'); bin(-3.4, 22, '#5a9be8'); bin(3.2, -16.5, '#ffbf3d');
  { const o = {}; for (const [s, c, kind] of [[20, '#ff5148', 0], [84, '#ff5148', 1], [150, '#ff5148', 0], [214, '#ff5148', 1]]) { ringAt(s, 5.4, o); if (kind) { k.add(puck(0.36, 1.25, 0.12, 16), c, { p: [o.x, 0, o.z] }); k.add(ball(12, 7), c, { p: [o.x, 1.22, o.z], s: [0.38, 0.24, 0.38] }); k.add(rbox(0.34, 0.07, 0.8, 0.02), '#3a3f63', { p: [o.x, 1.0, o.z] }); } else { k.add(lathe([[0.01, 0], [0.24, 0], [0.24, 0.1], [0.17, 0.14], [0.17, 0.6], [0.22, 0.64], [0.2, 0.78], [0.08, 0.9], [0.01, 0.92]], 12), '#ffb52e', { p: [o.x, 0, o.z] }); k.add(capsule(0.08, 0.36, 2, 7), '#ffb52e', { p: [o.x, 0.45, o.z], r: [0, 0, PI / 2] }); } block(o.x, o.z, 0.4); } }

  // --- beach: parasols, towels, pier, lighthouse ---
  for (const [x, z, c, a] of hill ? [] : [[-48, 66, '#ff6b5e', 0.2], [-6, 74, '#4aa8ff', -0.3], [6, 75, '#ffcf2e', 0.3], [47, 66, '#ff8fc0', -0.2]]) k.at(x, -0.42, z, a, () => { k.add(cyl(0.06, 0.06, 2.9, 6), WHITE, { p: [0, 1.4, 0], r: [0.12, 0, 0.1] }); for (let i = 0; i < 8; i++) k.add(new THREE.ConeGeometry(1.7, 0.75, 2, 1, true, i / 8 * PI * 2, PI / 4), i % 2 ? WHITE : c, { p: [-0.14, 2.75, 0.18], r: [0.12, 0, 0.1] }); k.add(rbox(1, 0.07, 2.1, 0.03), c, { p: [1.6, 0.06, 0.2] }); k.add(rbox(0.8, 0.14, 0.4, 0.06), WHITE, { p: [1.6, 0.14, -0.55] }); k.add(ball(12, 8), c, { p: [-1.5, 0.32, 0.8], s: 0.33, top: WHITE }); });
  if (!hill) k.at(46, -0.55, 70, -0.42, () => { for (let i = 0; i < 14; i++) k.add(rbox(2.9, 0.16, 0.86, 0.05), i % 2 ? WOOD : '#e2ab70', { p: [0, 0.12, i * 0.92] }); for (let i = 0; i < 5; i++) for (const s of [-1, 1]) { k.add(cyl(0.16, 0.16, 3.2, 7), '#a56f42', { p: [s * 1.4, -0.7, i * 2.9 + 0.4] }); k.add(ball(7, 5), WHITE, { p: [s * 1.4, 0.95, i * 2.9 + 0.4], s: 0.19, glow: 1 }); } });
  if (!hill) k.at(-58, -0.35, 68, 0, () => { k.add(puck(3, 0.7, 0.25, 22), '#c9c3c9', {}); for (let i = 0; i < 5; i++) k.add(cyl(1.75 - (i + 1) * 0.16, 1.75 - i * 0.16, 2, 20), i % 2 ? '#ff5f52' : WHITE, { p: [0, 1.6 + i * 2, 0] }); k.add(puck(1.55, 0.3, 0.1, 20), '#46507c', { p: [0, 10.6, 0] }); k.add(cyl(0.8, 0.8, 1.4, 14), '#fff3c4', { p: [0, 11.6, 0], glow: 2.4 }); for (let i = 0; i < 6; i++) k.add(cyl(0.05, 0.05, 1.5, 4), '#46507c', { p: [Math.cos(i * 1.047) * 0.9, 11.6, Math.sin(i * 1.047) * 0.9] }); k.add(cone(1.35, 1.2, 18), '#ff5f52', { p: [0, 12.9, 0] }); k.add(ball(7, 5), '#ffcf2e', { p: [0, 13.6, 0], s: 0.2 }); k.add(rbox(1, 1.8, 0.3, 0.1), '#46507c', { p: [0, 1.4, 1.65] }); for (const y of [4.6, 7.6]) k.add(rbox(0.5, 0.7, 0.2, 0.08), GLASSY, { p: [0, y, 1.55 - y * 0.07], glow: -1 }); }); ctx.light(-54, 51, 8, '#ffd9a0', 0.4);

  const add = (kit, o) => { const mesh = kit.mesh(o); mesh.matrixAutoUpdate = false; mesh.updateMatrix(); scene.add(mesh); return mesh; };
  add(gk, { cast: false }); add(k, {}); add(tk, {});

  // --- lamp halos (additive sprites) and lighthouse beam ---
  const hg = new THREE.BufferGeometry(); hg.setAttribute('position', new THREE.Float32BufferAttribute(glows, 3)); const px = { value: 800 };
  const halo = new THREE.Points(hg, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uNight: U.uNight, px }, vertexShader: 'uniform float px; void main(){ vec4 m = viewMatrix * vec4(position,1.0); m.z += 0.6; gl_Position = projectionMatrix * m; gl_PointSize = 3.4 * px / -m.z; }', fragmentShader: 'uniform float uNight; void main(){ float d = length(gl_PointCoord-0.5)*2.0; float a = pow(max(0.0,1.0-d),2.4); gl_FragColor = vec4(1.0,0.78,0.42, a*uNight*0.6); }' })); halo.renderOrder = 6; scene.add(halo);

  // --- water: basin, bowls and pond surfaces, plus the falling arcs ---
  const surf = (pts, y, cx, cz, r, deep, shal) => { const g = flat(pts); const u = { uTime: U.uTime, uNight: U.uNight, c: { value: new THREE.Vector3(cx, cz, r) }, deep: { value: new THREE.Color(deep) }, shal: { value: new THREE.Color(shal) }, sky: U.uSkyC, lamp: U.uLamp, map: U.uMap, key: U.uSunC };
    const mesh = new THREE.Mesh(g, new THREE.ShaderMaterial({ uniforms: u, vertexShader: 'varying vec3 w; void main(){ vec4 p = modelMatrix*vec4(position,1.0); w = p.xyz; gl_Position = projectionMatrix*viewMatrix*p; }',
      fragmentShader: `varying vec3 w; uniform float uTime, uNight; uniform vec3 c, deep, shal, sky, key; uniform sampler2D lamp; uniform vec4 map;
      void main(){ vec2 p = w.xz - c.xy; float d = length(p) / c.z; float t = uTime;
        float rp = sin(length(p)*5.0 - t*4.0) * exp(-d*1.6); vec2 q = w.xz + 0.7*vec2(sin(w.z*0.9+t*0.3), sin(w.x*0.8-t*0.25)); float wv = sin(q.x*1.2+q.y*0.7+t*0.9)*sin(q.y*2.6-t*0.8) + 0.6*sin((q.x-q.y*1.7)*1.1-t*0.7);
        vec3 col = mix(deep, shal, smoothstep(0.25, 1.05, d + wv*0.04)); col += 0.10*smoothstep(0.75,1.0,wv) + 0.06*smoothstep(0.55,0.95,rp);
        col = mix(col, vec3(1.0), smoothstep(0.93,1.0,d+wv*0.02)*0.35);
        col *= mix(vec3(1.0), vec3(0.20,0.27,0.52), uNight); vec3 V = normalize(cameraPosition-w); col += sky*0.22*pow(1.0-V.y,2.0);
        col += texture2D(lamp,(w.xz-map.xy)/map.zw+0.5).rgb*uNight*(0.45+0.25*wv)*0.8;
        gl_FragColor = vec4(col,1.0);
        #include <colorspace_fragment>
        }` })); mesh.position.y = y; scene.add(mesh); return mesh; };
  surf(circle(0, 0, 3.3, 40), 0.72, 0, 0, 3.3, '#3fb4e2', '#8fe4f2'); surf(circle(0, 0, 1.9, 28), 2.42, 0, 0, 1.9, '#5cc4e8', '#a8ecf6'); surf(bank(5.1), 0.05, P.x, P.z, 5.2, '#2f9fd2', '#83dfe2');
  { // arcs: ribbons of water, streaks run along them
    const pos = [], uu = [], idx = []; const arc = (x0, y0, z0, x1, y1, z1, up, r0, r1, seg = 14) => { const base = pos.length / 3, S4 = 5, dx = x1 - x0, dz = z1 - z0, l = Math.hypot(dx, dz) || 1, nx = -dz / l, nz = dx / l, sd = rnd(); for (let i = 0; i <= seg; i++) { const t = i / seg, y = y0 + (y1 - y0) * t + 4 * up * t * (1 - t), r = r0 + (r1 - r0) * t; for (let j = 0; j < S4; j++) { const a = j / (S4 - 1) * PI; pos.push(x0 + dx * t + nx * Math.cos(a) * r, y + Math.sin(a) * r * 0.8, z0 + dz * t + nz * Math.cos(a) * r); uu.push(t, j / (S4 - 1), sd); } } for (let i = 0; i < seg; i++) for (let j = 0; j < S4 - 1; j++) { const a = base + i * S4 + j; idx.push(a, a + 1, a + S4, a + 1, a + S4 + 1, a + S4); } };
    for (let i = 0; i < 8; i++) { const a = i / 8 * PI * 2; arc(0, 3.5, 0, Math.cos(a) * 1.45, 2.45, Math.sin(a) * 1.45, 1.35, 0.09, 0.14); } for (let i = 0; i < 12; i++) { const a = (i + 0.5) / 12 * PI * 2; arc(Math.cos(a) * 1.85, 2.45, Math.sin(a) * 1.85, Math.cos(a) * 2.65, 0.74, Math.sin(a) * 2.65, 0.28, 0.13, 0.18, 9); arc(Math.cos(a) * 3.05, 0.8, Math.sin(a) * 3.05, Math.cos(a) * 1.3, 0.75, Math.sin(a) * 1.3, 1.15, 0.05, 0.09, 11); } arc(0.01, 3.4, 0, 0, 5.1, 0, 0, 0.16, 0.05, 6);
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('u', new THREE.Float32BufferAttribute(uu, 3)); g.setIndex(idx);
    const m2 = new THREE.Mesh(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, side: THREE.DoubleSide, uniforms: { uTime: U.uTime, uNight: U.uNight }, vertexShader: 'attribute vec3 u; varying vec3 v; void main(){ v = u; gl_Position = projectionMatrix*modelViewMatrix*vec4(position,1.0); }',
      fragmentShader: `varying vec3 v; uniform float uTime, uNight; void main(){ float s = fract(v.x*2.2 - uTime*1.7 + v.z*7.0 + 0.12*sin(v.y*9.0+v.z*30.0)); float st = smoothstep(0.0,0.35,s)*smoothstep(1.0,0.5,s); float a = 0.42 + 0.5*st; a *= smoothstep(0.0,0.05,v.x)*(1.0-0.45*v.x)*(0.5+0.5*sin(v.y*3.14159)); vec3 c = mix(vec3(0.62,0.88,1.0), vec3(1.0), st);
      vec3 gl = 0.6+0.4*cos(vec3(0.0,2.1,4.2)+uTime*0.35+v.z*1.2); c = mix(c, mix(vec3(0.35,0.5,0.9), gl, 0.7)*(0.7+0.5*st), uNight*0.85); gl_FragColor = vec4(c, a);
      #include <colorspace_fragment>
      }` })); m2.renderOrder = 7; scene.add(m2);
    const N = ctx.mobile ? 90 : 170, dp = new Float32Array(N * 3), ds = new Float32Array(N * 2); for (let i = 0; i < N; i++) { const a = rnd() * 6.28; dp.set([Math.cos(a), 0, Math.sin(a)], i * 3); ds[i * 2] = rnd(); ds[i * 2 + 1] = i % 3; } const dg = new THREE.BufferGeometry(); dg.setAttribute('position', new THREE.BufferAttribute(dp, 3)); dg.setAttribute('k', new THREE.BufferAttribute(ds, 2)); dg.boundingSphere = new THREE.Sphere(new V(0, 2, 0), 5);
    const drops = new THREE.Points(dg, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, uniforms: { uTime: U.uTime, uNight: U.uNight, px }, vertexShader: 'attribute vec2 k; uniform float uTime, px; varying float a; void main(){ float t = fract(uTime*0.95 + k.x); vec3 p; if (k.y < 0.5) { p = position*(0.1+1.5*t); p.y = 3.5 + 6.0*t - 7.2*t*t; } else if (k.y < 1.5) { p = position*(1.9+0.85*t); p.y = 2.5 + 0.9*t - 2.7*t*t; } else { p = position*(2.65+0.35*t); p.y = 0.74 + 1.9*t - 2.0*t*t; } a = 1.0-t*0.6; vec4 m = viewMatrix*vec4(p,1.0); gl_Position = projectionMatrix*m; gl_PointSize = 0.15*px/-m.z*(1.2-0.5*t); }', fragmentShader: 'uniform float uNight; varying float a; void main(){ float d = length(gl_PointCoord-0.5); if (d>0.5) discard; gl_FragColor = vec4(mix(vec3(1.0), vec3(0.65,0.78,1.0), uNight), a*0.85); }' })); drops.renderOrder = 7; scene.add(drops); }

  // --- ducks: one kit, three swimmers with a little wake; ducklings follow ---
  const dk1 = new Kit(); dk1.add(ball(12, 8), WHITE, { p: [0, 0.16, 0], s: [0.34, 0.26, 0.5], top: '#fffdf4' }); dk1.add(cone(0.18, 0.34, 8), WHITE, { p: [0, 0.34, -0.5], r: [-0.9, 0, 0] }); dk1.add(ball(10, 8), WHITE, { p: [0, 0.6, 0.34], s: 0.23 }); dk1.add(capsule(0.12, 0.2, 2, 7), WHITE, { p: [0, 0.4, 0.3] }); dk1.add(ball(8, 5), '#ff9d2e', { p: [0, 0.56, 0.6], s: [0.13, 0.05, 0.14] }); for (const s of [-1, 1]) { dk1.add(ball(5, 4), '#2a2030', { p: [s * 0.13, 0.67, 0.5], s: 0.04 }); dk1.add(ball(8, 6), '#f0ede4', { p: [s * 0.29, 0.22, -0.04], s: [0.1, 0.17, 0.32] }); }
  const yk = new Kit(); yk.add(ball(9, 7), '#ffd84a', { p: [0, 0.1, 0], s: [0.18, 0.15, 0.24] }); yk.add(ball(9, 7), '#ffe06a', { p: [0, 0.32, 0.14], s: 0.15 }); yk.add(ball(6, 4), '#ff8a2e', { p: [0, 0.3, 0.3], s: [0.07, 0.03, 0.07] }); for (const s of [-1, 1]) yk.add(ball(4, 3), '#2a2030', { p: [s * 0.08, 0.37, 0.25], s: 0.026 });
  const dg = dk1.build(), yg = yk.build(), ducks = new THREE.InstancedMesh(dg, toyInst(), 3), lings = new THREE.InstancedMesh(yg, toyInst(), 4); for (const d of [ducks, lings]) { d.castShadow = true; d.receiveShadow = true; d.frustumCulled = false; scene.add(d); }
  const dm = new THREE.Matrix4(), dqv = new THREE.Quaternion(), dev = new THREE.Euler(0, 0, 0, 'YXZ'), dpv = new V(), dsc = new V(1, 1, 1);
  const swim = (w, r, sp, off, time, i, o) => { const a = time * sp + off, rr = r + Math.sin(a * 2.3 + off) * 0.5, a2 = a + 0.02 * Math.sign(sp), r2 = r + Math.sin(a2 * 2.3 + off) * 0.5, x = P.x + Math.cos(a) * rr, z = P.z + Math.sin(a) * rr * 0.9, X = P.x + Math.cos(a2) * r2, Z = P.z + Math.sin(a2) * r2 * 0.9; dev.set(Math.sin(time * 2.1 + off) * 0.05, Math.atan2(X - x, Z - z), Math.sin(time * 3 + off) * 0.06); dpv.set(x, 0.05 + Math.sin(time * 2.4 + off) * 0.025, z); dm.compose(dpv, dqv.setFromEuler(dev), dsc); w.setMatrixAt(i, dm); };

  let lastB = new V().copy(fb.position); const ax = new V(), qr = new THREE.Quaternion();
  return {
    play: { coffee: { cart: { x: COFFEE.cart.x - 1.5, z: COFFEE.cart.z + 2.3 }, at: { x: COFFEE.cart.x, z: COFFEE.cart.z }, seats: COFFEE.tables.flatMap(seatsOf) }, slide, seesaw, swings, carousel, trampoline, pitch: { x: F.x, z: F.z, w: F.w, d: F.d, goals, ball: fb }, stage, benches, cart, pond, picnic },
    update(dt, time, night, pxv) {
      if (pxv) px.value = pxv;
      swim(ducks, 3.6, 0.16, 0, time, 0); swim(ducks, 2.6, -0.2, 2, time, 1); swim(ducks, 4.1, 0.13, 3.6, time, 2); for (let i = 0; i < 4; i++) swim(lings, 3.6, 0.16, -0.26 - i * 0.13, time, i); ducks.instanceMatrix.needsUpdate = lings.instanceMatrix.needsUpdate = true;
      // the ball rolls the way it moves, whoever moves it
      ax.subVectors(fb.position, lastB); lastB.copy(fb.position);
    },
  };
}
const GLASSY = '#7cc3ea';
let _inst; import { toyMaterial } from './build.js'; const toyInst = () => _inst || (_inst = toyMaterial());
