// The houses, the streets and the playground, all drawn in code with the town's Kit.
import * as THREE from 'three';
import { Kit, U, box, rbox, ball, cyl, cone, torus, capsule, dome, puck, lathe, extrude, ribbon, flat, rng, clamp } from '../../town/js/build.js';
import { toon } from './style.js';
import { PITCH_X, PITCH_Z, HOUSE } from './layout.js';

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
function bench(k, x, z, ry) { k.at(x, 0, z, ry, () => { k.add(box(2.6, 0.18, 0.8), WOOD, { p: [0, 0.62, 0] }); k.add(box(2.6, 0.5, 0.14), WOOD, { p: [0, 1.15, -0.4], r: [-0.12, 0, 0] }); for (const s of [-1, 1]) k.add(box(0.14, 0.62, 0.7), INK, { p: [s * 1.1, 0.31, 0] }); }); }
function lamp(k, x, z) { k.add(cyl(0.08, 0.12, 3.6, 6), '#43356e', { p: [x, 1.8, z] }); k.add(ball(10, 8), '#fff0bd', { p: [x, 3.85, z], s: 0.36, glow: 1.8 }); k.add(cone(0.42, 0.3, 8), '#43356e', { p: [x, 4.28, z] }); }

/** Where the ground ends at the back and the painted sky begins. */
export const backEdge = (L, rows) => L.rowZ - (rows - 1) * PITCH_Z - 10;
/** Warm pools of light on the ground at night, baked once into a small picture the toon material reads. */
function bakeLamps(lights) {
  const N = 256, W = 200, cx = 0, cz = -30, d = new Uint8Array(N * N * 4);
  for (const [x, z, r] of lights) {
    const k = N / W, i0 = Math.max(0, Math.floor((x - r - cx) * k + N / 2)), i1 = Math.min(N - 1, Math.ceil((x + r - cx) * k + N / 2)), j0 = Math.max(0, Math.floor((z - r - cz) * k + N / 2)), j1 = Math.min(N - 1, Math.ceil((z + r - cz) * k + N / 2));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const q = 1 - Math.min(1, Math.hypot((i + 0.5 - N / 2) / k + cx - x, (j + 0.5 - N / 2) / k + cz - z) / r), f = q * q * (3 - 2 * q) * 150, o = (j * N + i) * 4;
      d[o] = Math.min(255, d[o] + f); d[o + 1] = Math.min(255, d[o + 1] + f * 0.62); d[o + 2] = Math.min(255, d[o + 2] + f * 0.3);
    }
  }
  const t = new THREE.DataTexture(d, N, N); t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true;
  if (U.uLamp.value) U.uLamp.value.dispose();
  U.uLamp.value = t; U.uMap.value.set(cx, cz, W, W);
}
/** Ground, streets, trees and everything that does not move. rows = rows of company plots. */
export function scenery(L, rows) {
  const k = new Kit(), rnd = rng(11), flatK = new Kit(), lights = [];
  const back = backEdge(L, rows), half = Math.max(L.half + 4, L.cols * PITCH_X / 2 + 4);
  const rect = (kit, x0, z0, x1, z1, y, c, o = {}) => kit.add(flat([[x0, z0], [x1, z0], [x1, z1], [x0, z1]]), c, { p: [0, y, 0], cast: false, ...o });
  rect(flatK, -1400, back, 1400, 600, 0, '#63d36a', { sway: -1 });
  const front = L.points[0][2] + 6;
  // roads and pavements
  const road = (z, w) => { rect(flatK, -260, z - w / 2 - 1.1, 260, z + w / 2 + 1.1, 0.02, '#ece2f8'); rect(flatK, -260, z - w / 2, 260, z + w / 2, 0.035, '#6b6597'); for (let x = -half - 40; x < half + 40; x += 4.2) rect(flatK, x, z - 0.14, x + 2.1, z + 0.14, 0.05, '#ffe45c'); };
  road(0, 4.6);
  for (let x of [-L.half / 2, L.half / 2]) for (let i = -2; i <= 2; i++) rect(flatK, x - 1.6, i * 0.9 - 0.28, x + 1.6, i * 0.9 + 0.28, 0.06, WHITE);
  for (let r = 1; r < rows; r++) rect(flatK, -half, L.rowZ - r * PITCH_Z + 4.6, half, L.rowZ - r * PITCH_Z + 7.4, 0.03, '#ece2f8');
  // plaza and playground floor
  for (const [x, z] of Object.values(L.civic)) rect(flatK, x - 6, z - 4, x + 6, z + 6.4, 0.03, '#ffe6b8');
  const f = L.play.fountain; k.add(puck(6.2, 0.06, 0.02, 40), '#ffe9c2', { p: [f[0], 0.0, f[1]], cast: false });
  k.add(torus(6.2, 0.16, 4, 48), '#ff9fc4', { p: [f[0], 0.07, f[1]], r: [PI / 2, 0, 0], cast: false });
  rect(flatK, f[0] - 1.5, 3.4, f[0] + 1.5, f[1], 0.04, '#ffe6b8');
  rect(flatK, -L.half, L.front - 0.6, L.half, L.front + 1.8, 0.033, '#ffe6b8');
  for (const [x, z] of L.trees) cherry(k, x, z, 0.9 + rnd() * 0.25, rnd);
  // trees round the town
  for (let z = -8; z > back + 3; z -= 9) for (const s of [-1, 1]) farCherry(k, s * (half + 1 + rnd() * 3), z, 1 + rnd() * 0.3);
  for (let x = -half - 6; x <= half + 6; x += 8.5) farCherry(k, x + rnd() * 3, back + 1.5 + rnd() * 1.5, 0.95 + rnd() * 0.35);
  for (const s of [-1, 1]) for (let z = -2; z < front; z += 11) if (z > 3) farCherry(k, s * (half + 3 + rnd() * 4), z, 1 + rnd() * 0.3);
  for (let x = -half; x <= half; x += 13) { lamp(k, x, 3.6); lamp(k, x + 6, -3.6); lights.push([x, 3.6, 7], [x + 6, -3.6, 7]); }
  for (const [x, z] of Object.values(L.civic)) lights.push([x, z + 4.5, 9]);
  lights.push([f[0], f[1], 11]);
  for (let r = 0; r < rows; r++) for (let c = 0; c < L.cols; c++) lights.push([(c - (L.cols - 1) / 2) * PITCH_X + (L.cols % 2 ? 0 : 0), L.rowZ - r * PITCH_Z + 4.5, 7]);
  for (const s of [-1, 1]) lights.push([s * (L.roam + 1), L.front + 2.4, 8]);
  // flowers in clumps
  const FL = ['#ff5f8f', '#ffe14d', '#ffffff', '#b98cff', '#ff9a3d'];
  for (let i = 0; i < 90; i++) { const x = (rnd() - 0.5) * half * 2.2, z = 4 + rnd() * (front - 6); if (z < 4 || Math.hypot(x - f[0], z - f[1]) < 7.5) continue; const c = FL[i % 5]; for (let j = 0; j < 4; j++) { const dx = (rnd() - 0.5) * 1.6, dz = (rnd() - 0.5) * 1.2; k.add(puck(0.2, 0.07, 0.02, 6), c, { p: [x + dx, 0.16, z + dz], cast: false }); k.add(puck(0.08, 0.06, 0.02, 5), '#ffd23d', { p: [x + dx, 0.22, z + dz], cast: false }); } }
  // benches round the fountain, bunting over the plaza
  for (const [dx, dz, ry] of [[-7.4, 1.5, PI / 2], [7.4, 1.5, -PI / 2], [0, 7.6, PI]]) bench(k, f[0] + dx, f[1] + dz, ry);
  for (const s of [-1, 1]) { const x0 = s * (L.roam + 1), z = L.front + 2.4; k.add(cyl(0.09, 0.09, 4.4, 6), '#43356e', { p: [x0, 2.2, z] }); lantern(k, x0, 3.4, z + 0.5); }
  bakeLamps(lights);
  const g = new THREE.Group(); const ground = meshOf(flatK, { cast: false }); ground.material = toon; g.add(ground, meshOf(k)); return g;
}

/** The playground: still parts in one mesh, moving parts each their own. */
export function playground(L) {
  const k = new Kit(), g = new THREE.Group(), P = L.play, anim = [], spots = [];
  const own = (fn) => { const kk = new Kit(); fn(kk); const m = meshOf(kk); g.add(m); return m; };
  const spot = (kind, x, z, ry, pose, y = 0, move) => spots.push({ kind, x, y, z, ry, pose, move, by: null, lane: { x, z } });
  if (P.slide) { const [x, z] = P.slide;
    for (let i = 0; i < 7; i++) k.add(box(1.4, 0.16, 0.34), '#ffd23d', { p: [x - 3.4 + i * 0.3, 0.35 + i * 0.52, z], r: [0, PI / 2, 0] });
    for (const s of [-1, 1]) k.add(box(0.16, 4.6, 0.16), '#2f9bff', { p: [x - 2.5, 2, z + s * 0.75], r: [0, 0, -0.52] });
    k.add(box(2, 0.25, 1.9), '#ff5f8f', { p: [x - 0.6, 3.7, z] }); for (const sx of [-1.5, 0.3]) for (const sz of [-0.85, 0.85]) { k.add(box(0.18, 5.4, 0.18), '#2f9bff', { p: [x + sx, 2.7, z + sz] }); } k.at(x - 0.6, 0, z, 0, () => gable(k, 2.6, 2.2, 1, 5.4, '#ff5f8f'));
    k.add(box(4.9, 0.18, 1.5), '#22c8f0', { p: [x + 2.4, 2.08, z], r: [0, 0, -0.66] }); for (const s of [-1, 1]) k.add(box(4.9, 0.35, 0.16), '#ff5f8f', { p: [x + 2.45, 2.3, z + s * 0.78], r: [0, 0, -0.66] }); k.add(box(1, 0.18, 1.5), '#22c8f0', { p: [x + 4.8, 0.48, z] });
    spot('slide', x - 0.6, z, PI / 2, 'slide', 3.3, (t, out) => { const c = (t * 0.22) % 1; if (c < 0.45) { const u = c / 0.45; out.set(x - 3.8 + u * 3.1, u * 3.4, z); return 'climb'; } if (c < 0.6) { out.set(x - 0.7 + (c - 0.45) * 6, 3.35, z); return 'cheer'; } if (c < 0.8) { const u = ((c - 0.6) / 0.2) ** 2; out.set(x + 0.2 + u * 4.6, 3.3 - u * 3.1, z); return 'slide'; } const u = (c - 0.8) / 0.2; out.set(x + 4.8 - u * 8.6, 0, z + Math.sin(u * PI) * 2.4); return 'run'; });
  }
  if (P.swings) { const [x, z] = P.swings;
    for (const s of [-1, 1]) for (const d of [-1, 1]) k.add(box(0.24, 5.6, 0.24), '#ff5f8f', { p: [x + s * 3.4, 2.6, z + d * 0.95], r: [-d * 0.34, 0, 0] });
    k.add(cyl(0.16, 0.16, 7.2, 8), '#ffd23d', { p: [x, 5.25, z], r: [0, 0, PI / 2] });
    [-1.6, 1.6].forEach((dx, i) => {
      const m = own((q) => { for (const s of [-1, 1]) q.add(box(0.07, 3.9, 0.07), '#8b86b0', { p: [s * 0.6, -1.95, 0] }); q.add(box(1.5, 0.18, 0.62), '#2f9bff', { p: [0, -3.95, 0] }); }); m.position.set(x + dx, 5.2, z);
      const phase = i * 1.7; anim.push((t) => { m.rotation.x = Math.sin(t * 1.9 + phase) * 0.55; });
      spot('swing', x + dx, z, 0, 'swing', 1.25, (t, out) => { const a = Math.sin(t * 1.9 + phase) * 0.55; out.set(x + dx, 5.2 - Math.cos(a) * 3.9 - 0.45, z - Math.sin(a) * 3.9); return 'swing'; });
    });
  }
  if (P.seesaw) { const [x, z] = P.seesaw; k.add(cone(0.7, 1, 4), '#8a5cff', { p: [x, 0.5, z], r: [0, PI / 4, 0] });
    const m = own((q) => { q.add(box(6.4, 0.24, 0.75), '#ffd23d', { p: [0, 0, 0] }); for (const s of [-1, 1]) { q.add(box(0.6, 0.14, 0.7), '#ff5f8f', { p: [s * 2.8, 0.18, 0] }); q.add(torus(0.28, 0.07, 5, 10, PI), '#2f9bff', { p: [s * 2.2, 0.2, 0], r: [0, PI / 2, 0] }); } }); m.position.set(x, 1.05, z);
    const a = (t) => Math.sin(t * 2.3) * 0.24; anim.push((t) => { m.rotation.z = a(t); });
    for (const s of [-1, 1]) spot('seesaw', x + s * 2.8, z, -s * PI / 2, 'seesaw', 0.7, (t, out) => { out.set(x + s * 2.8, 1.05 + Math.sin(a(t)) * s * 2.8 - 0.35, z); return 'seesaw'; });
  }
  if (P.carousel) { const [x, z] = P.carousel;
    const m = own((q) => { q.add(puck(2.9, 0.35, 0.1, 24), '#ff9f1c', { p: [0, 0.25, 0] }); for (let i = 0; i < 6; i++) { const a = i / 6 * PI * 2; q.add(cyl(0.08, 0.08, 1.5, 6), WHITE, { p: [Math.sin(a) * 2.4, 1.3, Math.cos(a) * 2.4] }); q.add(torus(2.4, 0.08, 4, 8, PI / 3), i % 2 ? '#2f9bff' : '#ff5f8f', { p: [0, 2.05, 0], r: [PI / 2, 0, a] }); } q.add(cyl(0.2, 0.2, 3, 8), '#ffd23d', { p: [0, 1.8, 0] }); q.add(cone(1.1, 0.9, 12), '#ff5f8f', { p: [0, 3.6, 0] }); q.add(ball(8, 6), '#ffd23d', { p: [0, 4.2, 0], s: 0.25 }); }); m.position.set(x, 0, z);
    anim.push((t) => { m.rotation.y = t * 0.9; });
    for (const o of [0, PI]) spot('carousel', x, z + 1.8, 0, 'spin', 0.55, (t, out) => { const a = t * 0.9 + o; out.set(x + Math.sin(a) * 1.7, 0.6, z + Math.cos(a) * 1.7); return { pose: 'spin', ry: a }; });
  }
  if (P.trampoline) { const [x, z] = P.trampoline; k.add(torus(2.1, 0.24, 6, 28), '#2f9bff', { p: [x, 0.95, z], r: [PI / 2, 0, 0] }); for (let i = 0; i < 6; i++) { const a = i / 6 * PI * 2; k.add(cyl(0.1, 0.1, 0.95, 6), '#43356e', { p: [x + Math.sin(a) * 2.1, 0.48, z + Math.cos(a) * 2.1] }); } k.add(puck(1.95, 0.1, 0.03, 24), '#3a2a66', { p: [x, 0.85, z] });
    spot('trampoline', x, z, 0, 'jump', 0.95, (t, out) => { const c = (t * 0.75) % 1; out.set(x, 0.95 + Math.sin(c * PI) * 3.4, z); return 'jump'; });
  }
  if (P.pitch) { const [x, z] = P.pitch; k.add(flat([[x - 7, z - 4.6], [x + 7, z - 4.6], [x + 7, z + 4.6], [x - 7, z + 4.6]]), '#3fbf5c', { p: [0, 0.045, 0], cast: false });
    for (const [w, d, dx, dz] of [[14, 0.14, 0, -4.6], [14, 0.14, 0, 4.6], [0.14, 9.2, -7, 0], [0.14, 9.2, 7, 0], [0.14, 9.2, 0, 0]]) k.add(box(w, 0.04, d), WHITE, { p: [x + dx, 0.07, z + dz], cast: false }); k.add(torus(1.4, 0.07, 3, 24), WHITE, { p: [x, 0.08, z], r: [PI / 2, 0, 0], cast: false });
    for (const s of [-1, 1]) { for (const d of [-1.6, 1.6]) k.add(cyl(0.1, 0.1, 2.2, 6), WHITE, { p: [x + s * 7, 1.1, z + d] }); k.add(cyl(0.1, 0.1, 3.2, 6), WHITE, { p: [x + s * 7, 2.2, z], r: [PI / 2, 0, 0] }); }
    const b = own((q) => { q.add(ball(12, 9), WHITE, { p: [0, 0, 0], s: 0.48 }); for (let i = 0; i < 6; i++) { const v = [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]][i]; q.add(ball(6, 4), INK, { p: [v[0] * 0.42, v[1] * 0.42, v[2] * 0.42], s: 0.14 }); } });
    const at = (t, out) => { const c = (t * 0.36) % 2, u = c < 1 ? c : 2 - c; return out.set(x - 3.6 + u * 7.2, 0.5 + Math.abs(Math.sin(u * PI * 2)) * 1.1, z + Math.sin(t * 0.5) * 1.4); };
    anim.push((t) => { at(t, b.position); b.rotation.set(t * 3, t * 2, 0); });
    for (const s of [-1, 1]) spot('football', x + s * 4.6, z, -s * PI / 2, 'kick', 0, (t, out) => { const c = (t * 0.36) % 2, near = s < 0 ? (c < 0.14 || c > 1.86) : Math.abs(c - 1) < 0.14; out.set(x + s * 4.6, 0, z + Math.sin(t * 0.5) * 1.4); return near ? 'kick' : 'idle'; });
  }
  if (P.sand) { const [x, z] = P.sand; k.add(box(5.4, 0.3, 4), WOOD, { p: [x, 0.15, z] }); k.add(box(4.9, 0.1, 3.5), '#ffe29a', { p: [x, 0.32, z] }); k.add(cyl(0.7, 0.9, 0.9, 10), '#ffd477', { p: [x - 1.2, 0.8, z] }); for (const [dx, dz] of [[-0.45, -0.45], [0.45, -0.45], [-0.45, 0.45], [0.45, 0.45]]) k.add(cyl(0.24, 0.26, 0.6, 7), '#ffd477', { p: [x - 1.2 + dx, 1.4, z + dz] }); k.add(cone(0.4, 0.5, 8), '#ff5f8f', { p: [x - 1.2, 1.6, z] }); k.add(cyl(0.4, 0.3, 0.6, 10), '#2f9bff', { p: [x + 1.6, 0.62, z + 0.8] });
    spot('sand', x + 0.6, z, -PI / 2, 'sit', 0.0); spot('sand2', x + 1.6, z - 0.9, -PI * 0.7, 'think', 0.3); }
  if (P.cart) { const [x, z] = P.cart; k.add(rbox(3, 1.5, 1.5, 0.2), '#ff5f8f', { p: [x, 1.25, z] }); k.add(box(3.2, 0.16, 1.7), WHITE, { p: [x, 2.05, z] }); for (const s of [-1, 1]) { k.add(torus(0.48, 0.12, 6, 14), INK, { p: [x + s * 1.05, 0.55, z + 0.85] }); k.add(box(0.12, 1.9, 0.12), WHITE, { p: [x + s * 1.45, 3, z] }); }
    k.at(x, 0, 0, 0, () => awning(k, 3.5, 4.1, z - 0.35, '#12b886')); k.at(x, 0, z, 0, () => { k.add(cyl(0.28, 0.2, 0.55, 10), WHITE, { p: [-0.7, 2.4, 0.3] }); k.add(rbox(0.8, 0.7, 0.6, 0.1), '#8b86b0', { p: [0.55, 2.5, 0] }); }); k.add(puck(0.5, 0.1, 0.04, 16), WHITE, { p: [x, 1.3, z + 0.78], r: [PI / 2, 0, 0] }); k.add(ball(8, 6), '#8a5040', { p: [x, 1.3, z + 0.9], s: [0.3, 0.26, 0.08] });
    spot('coffee', x - 2.3, z + 0.4, PI / 2, 'eat'); spot('coffee2', x + 2.3, z + 0.4, -PI / 2, 'talk'); }
  { const [x, z] = P.fountain;
    k.add(lathe([[0.1, 0], [3, 0], [3.2, 0.7], [2.9, 0.85], [2.7, 0.55], [0.1, 0.55]], 28), WHITE, { p: [x, 0, z] });
    k.add(puck(2.72, 0.12, 0.02, 28), '#4fd0ff', { p: [x, 0.52, z], glow: 0.35, gloss: 0.8 });
    k.add(cyl(0.3, 0.45, 2.2, 10), WHITE, { p: [x, 1.6, z] }); k.add(lathe([[0.1, 0], [1.3, 0.35], [1.25, 0.5], [0.1, 0.35]], 20), '#ff9fc4', { p: [x, 2.6, z] }); k.add(ball(10, 8), '#ffd23d', { p: [x, 3.35, z], s: 0.34 });
    const N = 90, drops = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(0.07), new THREE.MeshBasicMaterial({ color: '#e2f8ff' }), N); drops.frustumCulled = false; g.add(drops);
    const M = drops.instanceMatrix.array; anim.push((t) => { for (let i = 0; i < N; i++) { const u = (t * 0.85 + i / N * 7.3) % 1, a = (i % 10) / 10 * PI * 2, r = 0.2 + u * 2.3, o = i * 16, s = 1 - u * 0.5; M.fill(0, o, o + 16); M[o] = s; M[o + 5] = s * 1.7; M[o + 10] = s; M[o + 15] = 1; M[o + 12] = x + Math.sin(a) * r; M[o + 13] = 3.2 + u * 3.4 - u * u * 6; M[o + 14] = z + Math.cos(a) * r; } drops.instanceMatrix.needsUpdate = true; });
    spot('fountain', x - 4.2, z + 2.2, PI * 0.7, 'dance'); spot('fountain2', x + 4.2, z + 2.2, -PI * 0.7, 'cheer'); spot('fountain3', x - 4.4, z - 2, PI * 0.35, 'talk'); spot('fountain4', x + 4.4, z - 2, -PI * 0.35, 'wave');
  }
  g.add(meshOf(k));
  return { group: g, spots, update(t) { for (const f of anim) f(t); } };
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
