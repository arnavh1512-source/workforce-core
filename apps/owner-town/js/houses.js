// The houses, the streets and the playground, all drawn in code with the town's Kit.
import * as THREE from 'three';
import { Kit, U, box, rbox, ball, cyl, cone, torus, capsule, dome, puck, lathe, extrude, ribbon, flat, rng, clamp } from '../../town/js/build.js';
import { toon } from './style.js';
import { HOUSE } from './layout.js';

const PI = Math.PI, WHITE = '#fffaf2', INK = '#2a1c4e', GLASS = '#bfe9ff', WOOD = '#d98c4f';
const mix = (a, b, t) => '#' + new THREE.Color(a).lerp(new THREE.Color(b), t).getHexString();
const lite = (c, t) => mix(c, '#ffffff', t), deep = (c, t) => mix(c, '#2a145c', t);
const meshOf = (k, o) => k.mesh({ material: toon, ...o });
const win = (k, x, y, z, w, h) => {
  k.add(box(w + 0.22, h + 0.22, 0.1), WHITE, { p: [x, y, z] });
  k.add(box(w, h, 0.1), GLASS, { p: [x, y, z + 0.05], glow: -1, top: '#e9fbff' });
  k.add(box(0.07, h, 0.05), WHITE, { p: [x, y, z + 0.11] });
  k.add(box(w + 0.36, 0.12, 0.22), WHITE, { p: [x, y - h / 2 - 0.12, z + 0.05] });
};
const gable = (k, w, d, h, y, color, z = 0) => k.add(extrude(`gable${w},${h}`, (s) => { s.moveTo(-w / 2, 0); s.lineTo(w / 2, 0); s.lineTo(0, h); }, d, 0.06), color, { p: [0, y, z], top: lite(color, 0.2) });
const awning = (k, w, y, z, color) => { const n = 7; for (let i = 0; i < n; i++) { const x = -w / 2 + (i + 0.5) * w / n, c = i % 2 ? WHITE : color; k.add(box(w / n + 0.01, 0.1, 1.15), c, { p: [x, y, z + 0.4], r: [0.42, 0, 0] }); k.add(cyl(w / n / 2, w / n / 2, 0.1, 10), c, { p: [x, y - 0.25, z + 0.93], r: [PI / 2, 0, 0] }); } };
const bush = (k, x, z, s = 1) => { for (const [dx, dy, r] of [[0, 0.45, 0.62], [-0.55, 0.3, 0.45], [0.55, 0.32, 0.48]]) k.add(ball(9, 7), '#3fc46a', { p: [x + dx * s, dy * s, z], s: r * s, top: '#a6f07a' }); };

/** A company's own building. Shape by n, colour given. Returns the mesh and where the name sign hangs. */
export function companyHouse(n, color, simple = false) {
  const k = new Kit(), shape = n % 8, body = lite(color, 0.16), roof = deep(color, 0.18), trim = WHITE;
  let top = 8, signY = 3.75, front = 3;
  const block = (w, h, d, y = 0, c = body) => { k.add(box(w, h, d), c, { p: [0, y + h / 2, 0], top: lite(c, 0.18) }); };
  const rows = (w, y, cols, z, ww = 1.1, hh = 1.15) => { if (simple) { k.add(box(w - 1.2, hh, 0.1), GLASS, { p: [0, y, z + 0.02], glow: -1 }); return; } for (let i = 0; i < cols; i++) win(k, (i - (cols - 1) / 2) * (w / cols), y, z, ww, hh); };
  k.add(box(9, 0.35, 7.4), '#d9cdea', { p: [0, 0.18, 0.3] });
  if (shape === 0) { block(7.6, 6.6, 5.4); gable(k, 9, 6, 3, 6.6, color); front = 2.72; rows(7.6, 5.5, 3, front); win(k, 0, 7.6, 3.05, 0.9, 0.8); k.add(box(0.8, 1.6, 0.8), roof, { p: [2.4, 8.9, -0.6] }); top = 9.6; }
  else if (shape === 1) { block(7.8, 8.6, 5.2); front = 2.62; block(8.3, 0.4, 5.7, 8.6, trim); rows(7.8, 5.6, 3, front); rows(7.8, 7.4, 3, front, 1.1, 1); k.add(cyl(1.25, 1.25, 1.6, 12), color, { p: [1.7, 10.4, -0.4], top: lite(color, 0.3) }); k.add(cone(1.45, 0.8, 12), roof, { p: [1.7, 11.6, -0.4] }); for (const s of [-0.7, 0.7]) k.add(box(0.16, 0.7, 0.16), INK, { p: [1.7 + s, 9.3, -0.4] }); top = 11.5; }
  else if (shape === 2) { k.add(cyl(3.7, 3.9, 8, 16), body, { p: [0, 4, -0.3], top: lite(body, 0.2) }); k.add(torus(3.75, 0.3, 6, 24), trim, { p: [0, 8, -0.3], r: [PI / 2, 0, 0] }); k.add(dome(18, 8), color, { p: [0, 8, -0.3], s: [3.6, 3, 3.6], top: lite(color, 0.3), gloss: 0.4 }); k.add(cyl(0.06, 0.06, 1.4, 6), INK, { p: [0, 11.6, -0.3] }); k.add(ball(10, 8), '#ffd23d', { p: [0, 12.3, -0.3], s: 0.4, glow: 0.6 }); front = 3.45; for (const s of [-1, 1]) win(k, s * 1.75, 5.7, 3.3, 1, 1.4); win(k, 0, 6, 3.52, 1, 1.5); front = 3.5; top = 12.4; signY = 3.8; }
  else if (shape === 3) { block(8.2, 6.2, 5.4); front = 2.72; for (let i = 0; i < 4; i++) k.add(extrude('saw', (s) => { s.moveTo(-1.02, 0); s.lineTo(1.02, 0); s.lineTo(-1.02, 1.7); }, 5.4, 0.05), i % 2 ? color : lite(color, 0.14), { p: [-3.06 + i * 2.04, 6.2, 0] }); rows(8.2, 5.15, 4, front, 1.05, 1.1); k.add(cyl(0.45, 0.55, 4, 10), WHITE, { p: [3.3, 8, -2] }); k.add(torus(0.48, 0.13, 6, 12), color, { p: [3.3, 9.6, -2], r: [PI / 2, 0, 0] }); top = 10; }
  else if (shape === 4) { block(7.4, 4.4, 5.2); front = 2.62; const tier = (w, y, d) => k.add(extrude(`pag${w}`, (s) => { s.moveTo(-w / 2 - 0.9, 0.2); s.quadraticCurveTo(-w / 2 + 0.3, 0.35, -w / 2 + 0.9, 1.5); s.lineTo(w / 2 - 0.9, 1.5); s.quadraticCurveTo(w / 2 - 0.3, 0.35, w / 2 + 0.9, 0.2); s.lineTo(w / 2, -0.1); s.lineTo(-w / 2, -0.1); }, d, 0.06, 8), color, { p: [0, y, 0], top: lite(color, 0.25) }); tier(7.8, 4.5, 6.2); block(5, 2.4, 4, 5.9); for (const s of [-1, 1]) win(k, s * 1.2, 7.05, 2.05, 0.9, 1); tier(5.6, 8.3, 5); k.add(ball(10, 8), '#ffd23d', { p: [0, 10.2, 0], s: 0.45 }); top = 10.4; signY = 3.6; }
  else if (shape === 5) { block(8.2, 5.4, 5.2); front = 2.62; k.add(cyl(2.7, 2.7, 8.2, 20), color, { p: [0, 5.4, 0], r: [0, 0, PI / 2], s: [0.85, 1, 0.97], top: lite(color, 0.25) }); for (const s of [-1, 1]) k.add(torus(2.6, 0.16, 6, 24, PI), trim, { p: [s * 4.12, 5.4, 0], r: [0, PI / 2, 0], s: [0.97, 0.87, 1] }); awning(k, 7.8, 2.9, front, color); k.add(puck(0.95, 0.2, 0.08, 18), trim, { p: [0, 6.6, 2.5], r: [PI / 2, 0, 0] }); k.add(ball(10, 8), '#ffd23d', { p: [0, 6.6, 2.72], s: [0.55, 0.55, 0.14] }); signY = 4.3; top = 8; }
  else if (shape === 6) { block(7.6, 5.6, 5.2); front = 2.62; gable(k, 8.4, 5.8, 1.6, 5.6, roof); k.add(box(2.8, 4.6, 2.8), body, { p: [0, 8.2, 0.2], top: lite(body, 0.2) }); k.add(cone(2.35, 2.6, 4), color, { p: [0, 11.8, 0.2], r: [0, PI / 4, 0], top: lite(color, 0.3) }); k.add(puck(0.9, 0.18, 0.06, 20), WHITE, { p: [0, 8.9, 1.6], r: [PI / 2, 0, 0] }); k.add(box(0.1, 0.62, 0.06), INK, { p: [0, 9.14, 1.82] }); k.add(box(0.48, 0.1, 0.06), INK, { p: [0.2, 8.9, 1.82] }); for (const s of [-1, 1]) win(k, s * 2.6, 4.9, front, 1, 0.9); signY = 3.5; top = 13; }
  else { block(8.2, 4.8, 5.4); front = 2.72; block(6.4, 2.4, 4.4, 4.8, lite(color, 0.4)); block(4.4, 2.2, 3.4, 7.2, color); rows(6.4, 6.1, 4, 2.22, 0.9, 1); rows(4.4, 8.4, 2, 1.72, 1, 1); for (const [w, y] of [[8.6, 4.8], [6.8, 7.2], [4.8, 9.4]]) k.add(box(w, 0.22, w * 0.68), trim, { p: [0, y + 0.08, 0] }); k.add(cyl(0.05, 0.07, 2, 6), INK, { p: [0.8, 10.5, 0] }); k.add(ball(8, 6), '#ff3f55', { p: [0.8, 11.6, 0], s: 0.22, glow: 1.4 }); signY = 3.75; top = 11.6; }
  // ground floor: door, windows, awning, plants
  k.add(box(2, 2.55, 0.12), WHITE, { p: [0, 1.55, front + 0.02] }); k.add(box(1.6, 2.3, 0.14), deep(color, 0.45), { p: [0, 1.45, front + 0.08] });
  k.add(box(0.55, 0.8, 0.08), GLASS, { p: [0, 1.95, front + 0.17], glow: -1 }); k.add(ball(6, 4), '#ffd23d', { p: [0.55, 1.35, front + 0.2], s: 0.1 });
  if (!simple && shape % 3 === 0) { k.add(box(2.3, 0.12, 0.3), INK, { p: [0, 2.85, front + 0.2] }); for (let i = -1; i <= 1; i++) k.add(box(0.68, 0.85, 0.06), i ? roof : '#fffaf2', { p: [i * 0.72, 2.38, front + 0.3], sway: 0.02 }); }
  if (!simple) {
    for (const s of [-1, 1]) win(k, s * 2.45, 1.75, front, 1.5, 1.4);
    if (shape !== 5 && shape % 2 === 1) awning(k, 7, 3.05, front, color);
    bush(k, -3.7, front + 0.6, 0.85); bush(k, 3.7, front + 0.6, 0.85);
  }
  // the sign board the name is written on
  k.add(box(7.9, 1.55, 0.3), color, { p: [0, signY, front + 0.3] }); k.add(box(7.55, 1.22, 0.1), WHITE, { p: [0, signY, front + 0.44], glow: 0.35 });
  for (const s of [-1, 1]) { k.add(ball(8, 6), '#ffd23d', { p: [s * 4.15, signY + 0.1, front + 0.55], s: 0.3, glow: 1.6 }); }
  const mesh = meshOf(k);
  mesh.scale.setScalar(HOUSE);
  return { mesh, sign: new THREE.Vector3(0, signY * HOUSE, (front + 0.55) * HOUSE), top: top * HOUSE, front };
}

// ---- the owner's four houses ---------------------------------------------------------------------------------------
export function payHouse(k) {
  const green = '#12b886';
  k.add(box(10.6, 0.5, 7), '#e9def5', { p: [0, 0.25, 0.2] }); k.add(box(9.8, 0.3, 6.4), WHITE, { p: [0, 0.65, 0] });
  k.add(box(8.6, 4.2, 4.6), '#fff1cf', { p: [0, 2.9, -0.5], top: WHITE });
  for (const x of [-4, -2.4, 2.4, 4]) { k.add(cyl(0.36, 0.42, 4.2, 10), WHITE, { p: [x, 2.9, 2.3] }); k.add(box(1, 0.25, 1), '#ffd23d', { p: [x, 5, 2.3] }); }
  k.add(box(10, 0.7, 6.4), green, { p: [0, 5.45, 0] }); gable(k, 10.4, 6.4, 2.6, 5.8, '#ffc62e');
  k.add(puck(1.2, 0.35, 0.12, 24), green, { p: [0, 6.8, 3.2], r: [PI / 2, 0, 0], glow: 0.4 });
  for (const [x, y, w] of [[0, 7.28, 1], [0, 6.92, 1]]) k.add(box(w, 0.17, 0.08), WHITE, { p: [x, y, 3.6], glow: 0.8 });
  k.add(torus(0.34, 0.085, 5, 10, PI), WHITE, { p: [-0.08, 7.1, 3.6], r: [0, 0, -PI / 2], glow: 0.8 }); k.add(box(0.17, 0.75, 0.08), WHITE, { p: [0.12, 6.55, 3.6], r: [0, 0, 0.7], glow: 0.8 });
  k.add(box(1.8, 2.6, 0.14), '#0a5741', { p: [0, 2.1, 1.85] }); k.add(box(0.5, 0.7, 0.08), '#ffd23d', { p: [0, 2.5, 1.95], glow: -1 });
  for (const s of [-1, 1]) for (let i = 0; i < 5; i++) k.add(puck(0.45, 0.2, 0.06, 14), i % 2 ? '#ffd23d' : '#ffc00a', { p: [s * 4.6, 0.8 + i * 0.2, 2.9], glow: 0.25 });
}
export function feedHouse(k) {
  const blue = '#22b8f0';
  k.add(box(10.6, 0.4, 7), '#e9def5', { p: [0, 0.2, 0.2] });
  k.add(box(9.4, 4.8, 5.4), blue, { p: [0, 2.6, -0.3], top: lite(blue, 0.25) }); k.add(box(9.9, 0.45, 5.9), WHITE, { p: [0, 5.15, -0.3] });
  k.add(dome(20, 9), '#9fe6ff', { p: [0, 5.3, -0.3], s: [3.5, 3.1, 2.8], top: '#ffffff', gloss: 0.6, glow: -0.6 });
  for (let i = -2; i <= 2; i++) k.add(torus(1, 0.035, 4, 20, PI), WHITE, { p: [0, 5.3, -0.3], r: [0, i * 0.5, 0], s: [3.52, 3.12, 3.52 - Math.abs(i) * 0.3] });
  // a giant letter standing on the roof
  k.add(rbox(3.4, 2.2, 0.35, 0.15), WHITE, { p: [3, 7.1, 1.2], r: [0, -0.2, 0.18] });
  for (const s of [-1, 1]) k.add(box(2.05, 0.13, 0.08), '#ff3f80', { p: [3 + s * 0.8, 7.45 + s * 0.14, 1.42], r: [0, -0.2, 0.18 - s * 0.55] });
  k.add(ball(10, 8), '#ff3f80', { p: [3.02, 7.0, 1.44], s: [0.34, 0.34, 0.12], glow: 0.5 });
  for (const s of [-1, 1]) win(k, s * 3, 2.1, 2.42, 2, 1.7);
  k.add(box(2.2, 2.8, 0.14), deep(blue, 0.5), { p: [0, 1.8, 2.42] }); awning(k, 3.4, 3.55, 2.4, '#ff3f80');
  for (const s of [-1, 1]) { bush(k, s * 4.9, 3, 0.9); }
}
export function dojoHouse(k) {
  const red = '#e3132a';
  k.add(box(11, 0.6, 7.4), '#8a5a44', { p: [0, 0.3, 0.2] }); k.add(box(4, 0.3, 1.2), '#a87255', { p: [0, 0.15, 4.2] });
  k.add(box(9, 3.9, 5), '#ffe9c7', { p: [0, 2.55, -0.4], top: WHITE });
  const roof = (w, y, d, h) => { k.add(extrude(`dojo${w}`, (s) => { s.moveTo(-w / 2 - 1.3, 0.55); s.quadraticCurveTo(-w / 2 + 0.6, 0.2, -w / 2 + 1.9, h); s.lineTo(w / 2 - 1.9, h); s.quadraticCurveTo(w / 2 - 0.6, 0.2, w / 2 + 1.3, 0.55); s.lineTo(w / 2, -0.15); s.lineTo(-w / 2, -0.15); }, d, 0.08, 10), red, { p: [0, y, -0.3], top: '#ff4a4a' }); k.add(box(w - 3.2, 0.35, d * 0.55), '#3a1c3e', { p: [0, y + h + 0.1, -0.3] }); for (const s of [-1, 1]) k.add(ball(10, 8), '#ffd23d', { p: [s * (w / 2 - 1.7), y + h + 0.35, -0.3], s: 0.34 }); };
  roof(9.6, 4.55, 6.6, 1.9); k.add(box(4.6, 1.5, 3.4), '#ffe9c7', { p: [0, 7.1, -0.4] }); k.add(puck(0.55, 0.14, 0.05, 18), WHITE, { p: [0, 7.15, 1.35], r: [PI / 2, 0, 0] }); k.add(ball(10, 8), red, { p: [0, 7.15, 1.52], s: [0.3, 0.3, 0.1] }); roof(6, 7.85, 4.8, 1.3);
  for (const x of [-4.3, -1.5, 1.5, 4.3]) k.add(box(0.36, 3.9, 0.36), '#7a3a2a', { p: [x, 2.55, 2.2] });
  for (const s of [-1, 1]) { k.add(box(2.4, 3, 0.08), WHITE, { p: [s * 2.9, 2.2, 2.12], glow: -0.8 }); for (const dx of [-0.4, 0.4]) k.add(box(0.07, 3, 0.04), '#7a3a2a', { p: [s * 2.9 + dx, 2.2, 2.18] }); for (const dy of [-0.5, 0.5]) k.add(box(2.4, 0.07, 0.04), '#7a3a2a', { p: [s * 2.9, 2.2 + dy, 2.19] }); }
  k.add(box(2.4, 3, 0.1), '#4a2440', { p: [0, 2.2, 2.12] });
  for (const s of [-1, 1]) lantern(k, s * 4.9, 3.6, 3.1);
}
export function towerHouse(k) {
  const gold = '#ffd83a', pink = '#ff3f80';
  k.add(box(9, 0.5, 7), '#e9def5', { p: [0, 0.25, 0.2] });
  k.add(cyl(2.6, 3.3, 9.4, 8), gold, { p: [0, 5.2, -0.4], r: [0, PI / 8, 0], top: '#fff08a' });
  k.add(cyl(3.2, 3.2, 0.5, 8), WHITE, { p: [0, 10, -0.4], r: [0, PI / 8, 0] });
  k.add(cyl(2.2, 2.2, 1.8, 8), '#fff3c0', { p: [0, 11.1, -0.4], r: [0, PI / 8, 0] });
  k.add(cone(3.2, 3.4, 8), pink, { p: [0, 13.6, -0.4], r: [0, PI / 8, 0], top: '#ff8ab4' });
  k.add(cyl(0.06, 0.06, 2, 6), INK, { p: [0, 16, -0.4] }); k.add(extrude('flag', (s) => { s.moveTo(0, 0); s.lineTo(1.9, -0.55); s.lineTo(0, -1.1); }, 0.1, 0.02), '#22b8f0', { p: [0.05, 17, -0.4] });
  k.add(puck(1.25, 0.25, 0.08, 24), WHITE, { p: [0, 7.6, 2.35], r: [PI / 2, 0, 0], glow: 0.5 }); k.add(box(0.14, 0.85, 0.06), INK, { p: [0, 7.95, 2.65] }); k.add(box(0.6, 0.14, 0.06), INK, { p: [0.26, 7.6, 2.65] });
  for (const s of [-1, 1]) win(k, s * 1.15, 5.2, 2.5, 0.9, 1.3);
  win(k, 0, 11.1, 1.72, 1.5, 1);
  k.add(box(2, 2.8, 0.3), INK, { p: [0, 1.9, 2.65] }); k.add(torus(1.05, 0.14, 6, 16, PI), WHITE, { p: [0, 3.3, 2.82] });
  for (const s of [-1, 1]) { bush(k, s * 3.6, 2.8, 1); }
}
function lantern(k, x, y, z) { k.add(ball(10, 8), '#ff5a3c', { p: [x, y, z], s: [0.42, 0.52, 0.42], glow: 1.3, top: '#ffd23d' }); for (const dy of [-0.55, 0.55]) k.add(cyl(0.2, 0.2, 0.12, 8), INK, { p: [x, y + dy, z] }); k.add(box(0.04, 1, 0.04), INK, { p: [x, y + 1.05, z] }); }

export function cherry(k, x, z, s, rnd) {
  k.add(cyl(0.28, 0.48, 3, 8), '#8a5040', { p: [x, 1.5 * s, z], s, r: [0, 0, (rnd() - 0.5) * 0.2] });
  for (const a of [-1, 1]) k.add(cyl(0.12, 0.2, 1.8, 6), '#8a5040', { p: [x + a * 0.7 * s, 3.1 * s, z], r: [0, 0, -a * 0.75], s });
  for (const [dx, dy, dz, r] of [[0, 4.9, 0, 1.75], [-1.55, 4.1, 0.2, 1.3], [1.55, 4.2, -0.1, 1.35], [-0.6, 4.2, 1, 1.15], [0.8, 4.6, 0.9, 1], [-0.2, 4.1, -1.1, 1.2]])
    k.add(ball(10, 8), '#ff82b4', { p: [x + dx * s, dy * s, z + dz * s], s: r * s, top: '#ffd3e6', sway: 0.07 });
}
/** A cheaper cherry tree for the edges of town. */
function farCherry(k, x, z, s) { k.add(cyl(0.28, 0.48, 3, 6), '#8a5040', { p: [x, 1.5 * s, z], s }); for (const [dx, dy, dz, r] of [[0, 4.6, 0, 1.9], [-1.4, 4, 0.4, 1.35], [1.4, 4.1, 0.3, 1.4]]) k.add(ball(7, 5), '#ff82b4', { p: [x + dx * s, dy * s, z + dz * s], s: r * s, top: '#ffd3e6', sway: 0.07 }); }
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
