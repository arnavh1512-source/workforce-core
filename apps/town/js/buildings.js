// The houses, and the Courier posts beside the departments. Each is drawn in its own space: front +z, body z -4.5..4.5, terrace z 4.5..9.
// One merged mesh per house, plus one small moving piece on most roofs.
import * as THREE from 'three';
import { Kit, toy, rbox, box, ball, dome, cyl, cone, torus, puck, capsule, lathe, tube, extrude, heartShape, rng, U, litMaterial, clamp } from './build.js';
import { PLACES, SEAT_Z, DESK_Z, deskXs, toWorld, POSTS, postAt } from './layout.js';

const PI = Math.PI, CREAM = '#fff4df', WHITE = '#ffffff', WOOD = '#d79a5e', GLASS = '#7cc3ea', GLASS2 = '#d2f0ff', LEAF = '#5db84b', LEAF2 = '#8fdc62';
const FLOWERS = ['#ff6f7d', '#ffd23f', '#ffffff', '#ff9ed0', '#ff9a3d'];
const mix = (a, b, t) => '#' + new THREE.Color(a).lerp(new THREE.Color(b), t).getHexString();
const dk = (c, t = 0.25) => mix(c, '#2a2440', t), lt = (c, t = 0.25) => mix(c, '#ffffff', t);

export function helpers(k, rnd, lights) { // also used by the owner's town
  const h = {
    /** a pane that lights up while the house is busy, in the current local space */
    lit(x, y, z, w, ht) { const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion(), new THREE.Vector3(w, ht, 1)).premultiply(k.stack[k.stack.length - 1]); lights.push(m); },
    /** window on the wall whose outside faces local direction `face` (0 front, 1 right, 2 back, 3 left) */
    on(face, x, y, off, fn) { const r = [0, PI / 2, PI, -PI / 2][face]; const c = Math.cos(r), s = Math.sin(r); k.at(x * c + off * s, y, -x * s + off * c, r, fn); },
    win(face, x, y, off, w = 1.3, ht = 1.6, { frame = WHITE, box: fb = false, round = false } = {}) {
      h.on(face, x, y, off, () => {
        const lit = rnd() < 0.78 ? -(0.65 + rnd() * 0.5) : -0.08; h.lit(0, 0, round ? 0.19 : 0.145, round ? w * 0.66 : w * 0.92, round ? w * 0.66 : ht * 0.92);
        if (round) { k.add(puck(w / 2 + 0.14, 0.16, 0.06, 18), frame, { r: [PI / 2, 0, 0], p: [0, 0, -0.04] }); k.add(cyl(w / 2, w / 2, 0.06, 18), GLASS, { r: [PI / 2, 0, 0], p: [0, 0, 0.12], glow: lit, gloss: 0.9 }); k.add(box(w, 0.08, 0.05), frame, { p: [0, 0, 0.15] }); k.add(box(0.08, w, 0.05), frame, { p: [0, 0, 0.15] }); return; }
        k.add(rbox(w + 0.28, ht + 0.28, 0.18, 0.06), frame, { cast: false }); k.add(box(w, ht, 0.05), GLASS, { p: [0, 0, 0.09], top: GLASS2, glow: lit, gloss: 0.9 });
        k.add(box(0.07, ht, 0.05), frame, { p: [0, 0, 0.115] }); k.add(box(w, 0.07, 0.05), frame, { p: [0, ht * 0.12, 0.115] });
        if (fb) h.flowerBox(0, -ht / 2 - 0.16, 0.3, w + 0.35); else k.add(box(w + 0.5, 0.13, 0.36), frame, { p: [0, -ht / 2 - 0.15, 0.1] });
      });
    },
    flowerBox(x, y, z, w) {
      k.add(rbox(w, 0.3, 0.4, 0.08), '#c9793f', { p: [x, y, z], cast: false });
      const n = Math.round(w / 0.36); for (let i = 0; i < n; i++) { const a = x - w / 2 + (i + 0.5) * w / n; k.add(ball(5, 3), LEAF, { p: [a, y + 0.2, z], s: 0.2, top: LEAF2 }); k.add(ball(4, 3), FLOWERS[(i + (rnd() * 5 | 0)) % 5], { p: [a + 0.05, y + 0.36, z + 0.08], s: 0.1 }); }
    },
    door(x, z, w = 1.9, ht = 2.9, c = '#b5563f', { arch = false, double = true } = {}) {
      const at = new THREE.Vector3(x, 0, z).applyMatrix4(k.stack[k.stack.length - 1]); h.at = { x: at.x, z: at.z, w, h: ht }; // for season.js
      k.add(rbox(w + 0.5, ht + 0.3, 0.3, 0.1), WHITE, { p: [x, ht / 2 + 0.1, z] });
      if (arch) k.add(puck(w / 2 + 0.25, 0.28, 0.08, 22), WHITE, { p: [x, ht, z - 0.14], r: [PI / 2, 0, 0] });
      if (arch) k.add(cyl(w / 2, w / 2, 0.06, 22), GLASS, { p: [x, ht, z + 0.16], r: [PI / 2, 0, 0], glow: -1, gloss: 0.8 });
      const n = double ? 2 : 1, dw = w / n - 0.04;
      for (let i = 0; i < n; i++) { const px = x + (i - (n - 1) / 2) * (w / n); k.add(rbox(dw, ht, 0.14, 0.05), c, { p: [px, ht / 2 + 0.03, z + 0.13] }); k.add(rbox(dw * 0.62, ht * 0.42, 0.06, 0.03), GLASS, { p: [px, ht * 0.68, z + 0.19], glow: -1, gloss: 0.8 }); k.add(ball(6, 5), '#ffd76a', { p: [px + (n === 2 ? (i ? -1 : 1) : 1) * dw * 0.34, ht * 0.42, z + 0.24], s: 0.09, gloss: 0.8 }); }
      k.add(rbox(w + 0.5, 0.05, 1.1, 0.02), '#d8573f', { p: [x, 0.05, z + 0.85] });
    },
    awning(x, y, z, w, d, c1, c2 = WHITE, n = 0) {
      n = n || Math.round(w / 0.62); const sw = w / n, drop = 0.55;
      for (let i = 0; i < n; i++) {
        const px = x - w / 2 + (i + 0.5) * sw, c = i % 2 ? c2 : c1, a = Math.atan2(drop, d);
        k.add(rbox(sw, 0.1, Math.hypot(d, drop), 0.03), c, { p: [px, y - drop / 2, z + d / 2], r: [a, 0, 0] });
        k.add(cyl(sw / 2, sw / 2, 0.08, 12), c, { p: [px, y - drop - 0.02, z + d], r: [PI / 2, 0, 0], s: [1, 1, 0.8] });
      }
    },
    pot(x, z, s = 1, kind = 0) {
      k.add(lathe([[0.01, 0], [0.3, 0], [0.42, 0.5], [0.46, 0.52], [0.46, 0.64], [0.36, 0.64], [0.01, 0.58]], 12), ['#e8815a', '#5aa6d8', '#fff4df', '#f2b84b'][kind % 4], { p: [x, 0, z], s });
      if (kind % 2) for (let i = 0; i < 3; i++) k.add(ball(9, 7), LEAF, { p: [x, (0.95 + i * 0.52) * s, z], s: (0.52 - i * 0.1) * s, top: LEAF2, sway: i * 0.02 });
      else { for (let i = 0; i < 5; i++) { const a = i * 1.26; k.add(ball(6, 4), LEAF, { p: [x + Math.cos(a) * 0.24 * s, 0.82 * s, z + Math.sin(a) * 0.24 * s], s: 0.3 * s, top: LEAF2, sway: 0.02 }); k.add(ball(6, 4), FLOWERS[(i + kind) % 5], { p: [x + Math.cos(a + 0.5) * 0.3 * s, 1.08 * s, z + Math.sin(a + 0.5) * 0.3 * s], s: 0.12 * s, sway: 0.03 }); } }
    },
    terrace(p, c, tile = '#e9c493') {
      const w = p.w - 0.6; k.add(rbox(w, 0.12, 5.3, 0.05), dk(tile, 0.18), { p: [0, -0.045, 6.35] });
      const n = Math.round(w / 0.75); for (let i = 0; i < n; i++) k.add(box(w / n - 0.05, 0.06, 5), i % 3 ? tile : lt(tile, 0.18), { p: [-w / 2 + (i + 0.5) * w / n, 0.0, 6.35], cast: false });
      k.add(rbox(2.4, 0.04, 4.5, 0.015), c, { p: [0, 0.03, 6.85] }); for (const s of [-1, 1]) k.add(box(0.12, 0.04, 4.4), lt(c, 0.7), { p: [s * 1, 0.035, 6.85] });
      const xs = deskXs(p.id); xs.forEach((x, i) => h.desk(x, c, 2.1, i));
      for (const s of [-1, 1]) { h.pot(s * (w / 2 - 0.5), 8.35, 0.95, s > 0 ? 1 : 2); }
    },
    desk(x, c, w = 2.1, seed = 0) {
      const y = 0.86, z = DESK_Z;
      k.add(rbox(w, 0.12, 1.12, 0.05), WOOD, { p: [x, y - 0.06, z], top: lt(WOOD, 0.25) });
      for (const s of [-1, 1]) k.add(rbox(0.14, y - 0.1, 0.9, 0.05), WHITE, { p: [x + s * (w / 2 - 0.16), (y - 0.1) / 2, z] });
      k.add(rbox(w - 0.35, 0.42, 0.06, 0.02), lt(c, 0.15), { p: [x, 0.56, z + 0.42] });
      // laptop: keyboard, open screen, a small round logo on its back
      k.add(rbox(0.74, 0.05, 0.5, 0.02), '#e6eaf4', { p: [x, y + 0.025, z - 0.2] }); k.add(box(0.6, 0.012, 0.28), '#6a7192', { p: [x, y + 0.054, z - 0.22] });
      k.add(rbox(0.76, 0.52, 0.045, 0.02), '#e6eaf4', { p: [x, y + 0.29, z + 0.13], r: [0.22, 0, 0] }); k.add(box(0.66, 0.42, 0.012), '#a9ecff', { p: [x, y + 0.295, z + 0.103], r: [0.22, 0, 0], glow: 1.1 }); k.add(cyl(0.07, 0.07, 0.02, 10), c, { p: [x, y + 0.29, z + 0.16], r: [PI / 2 + 0.22, 0, 0], glow: 0.6 });
      // mug, papers or a lamp
      const s = seed % 2 ? 1 : -1; k.add(cyl(0.09, 0.08, 0.2, 9), FLOWERS[seed % 5], { p: [x + s * 0.72, y + 0.1, z + 0.1] });
      if (seed % 3 === 0) { k.add(cyl(0.13, 0.15, 0.04, 9), dk(c, 0.1), { p: [x - s * 0.78, y + 0.02, z + 0.25] }); k.add(cyl(0.025, 0.025, 0.5, 5), dk(c, 0.1), { p: [x - s * 0.78, y + 0.25, z + 0.25] }); k.add(cone(0.18, 0.22, 10), c, { p: [x - s * 0.78, y + 0.55, z + 0.22], glow: 0.9 }); }
      else for (let i = 0; i < 3; i++) k.add(box(0.36, 0.03, 0.46), i % 2 ? WHITE : CREAM, { p: [x - s * 0.74, y + 0.02 + i * 0.03, z + 0.2], r: [0, i * 0.2 - 0.2, 0] });
      h.chair(x, c);
    },
    chair(x, c, s = 1) {
      k.add(cyl(0.42 * s, 0.38 * s, 0.14, 12), c, { p: [x, 0.49, SEAT_Z - 0.02] }); k.add(cyl(0.06, 0.06, 0.36, 6), '#59607e', { p: [x, 0.24, SEAT_Z] }); k.add(cyl(0.2, 0.34, 0.07, 8), '#59607e', { p: [x, 0.055, SEAT_Z] });
      k.add(rbox(0.74 * s, 0.52 * s, 0.12, 0.06), c, { p: [x, 0.92 + (s - 1) * 0.3, SEAT_Z - 0.5], r: [-0.12, 0, 0] }); k.add(rbox(0.1, 0.4, 0.08, 0.03), '#59607e', { p: [x, 0.6, SEAT_Z - 0.46] });
    },
    parapet(w, d, y, c, t = 0.34, ht = 0.5, z = 0) { for (const s of [-1, 1]) { k.add(rbox(w + 0.3, ht, t, 0.1), c, { p: [0, y + ht / 2 - 0.05, z + s * (d / 2 - t / 2 + 0.12)] }); k.add(rbox(t, ht, d, 0.1), c, { p: [s * (w / 2 - t / 2 + 0.12), y + ht / 2 - 0.05, z] }); } },
    ac(x, y, z) { k.add(rbox(1.3, 0.8, 1, 0.12), '#e8edf5', { p: [x, y + 0.4, z] }); k.add(puck(0.34, 0.06, 0.02, 14), '#8b93ad', { p: [x, y + 0.79, z] }); k.add(box(0.5, 0.03, 0.08), '#e8edf5', { p: [x, y + 0.87, z] }); k.add(box(0.08, 0.03, 0.5), '#e8edf5', { p: [x, y + 0.87, z] }); },
    skylight(x, y, z, w = 2, d = 1.4) { k.add(rbox(w + 0.3, 0.3, d + 0.3, 0.08), WHITE, { p: [x, y + 0.12, z] }); k.add(extrude('gable', (s) => { s.moveTo(-0.5, 0); s.lineTo(0.5, 0); s.lineTo(0, 0.35); }, 1, 0.01), GLASS, { p: [x, y + 0.26, z], s: [d, 1.4, w], r: [0, PI / 2, 0], glow: -1, gloss: 1, top: GLASS2 }); },
    garden(x, y, z, w, d) { k.add(rbox(w, 0.3, d, 0.1), WOOD, { p: [x, y + 0.13, z] }); k.add(rbox(w - 0.25, 0.3, d - 0.25, 0.1), LEAF, { p: [x, y + 0.2, z], top: LEAF2 }); for (let i = 0; i < w * d * 1.3; i++) { const a = x + (rnd() - 0.5) * (w - 0.6), b = z + (rnd() - 0.5) * (d - 0.5); k.add(ball(5, 3), i % 3 ? LEAF : FLOWERS[i % 5], { p: [a, y + 0.42, b], s: i % 3 ? 0.26 : 0.15, top: i % 3 ? LEAF2 : undefined }); } },
    gable(w, d, y, ht, c, over = 0.5) { // ridge along x
      const a = Math.atan2(ht, d / 2), l = Math.hypot(ht, d / 2) + over;
      k.add(extrude(`gab${w},${d},${ht}`, (s) => { s.moveTo(-d / 2, 0); s.lineTo(d / 2, 0); s.lineTo(0, ht); }, w - 0.1, 0.01), CREAM, { p: [0, y, 0], r: [0, PI / 2, 0] });
      for (const s of [-1, 1]) {
        const cy = y + ht - Math.sin(a) * l / 2, cz = s * Math.cos(a) * l / 2, n = Math.round(l / 0.75);
        for (let i = 0; i < n; i++) { const u = (i + 0.5) / n; k.add(rbox(w + 0.9, 0.24, l / n + 0.12, 0.09), i % 2 ? c : lt(c, 0.1), { p: [0, y + ht - Math.sin(a) * l * u + 0.14, s * Math.cos(a) * l * u], r: [s * (a + 0.09), 0, 0] }); }
      }
      k.add(capsule(0.2, w + 0.7, 3, 8), dk(c, 0.12), { p: [0, y + ht + 0.24, 0], r: [0, 0, PI / 2] });
    },
  };
  return h;
}

// ---- the houses ----------------------------------------------------------
const HOUSE = {
  finance(k, h, p) {
    const c = p.color, st = '#f7ecd6';
    k.add(rbox(17.6, 6.2, 7.6, 0.35, 2), st, { p: [0, 3, -0.7], top: '#fffaf0' }); k.add(rbox(18.2, 0.6, 8.2, 0.15), '#e6d6b6', { p: [0, 0.25, -0.7] });
    k.add(rbox(18.2, 0.5, 8.4, 0.16), '#fffaf0', { p: [0, 6.1, -0.7] }); k.add(rbox(17.4, 0.35, 7.6, 0.12), c, { p: [0, 6.4, -0.7], top: lt(c, 0.2) }); h.parapet(17.6, 7.8, 6.5, '#fffaf0', 0.36, 0.55, -0.7);
    // portico
    k.add(rbox(11.4, 0.7, 2.6, 0.12), '#fffaf0', { p: [0, 5.35, 3.4] });
    for (const x of [-4.9, -3, -1.75, 1.75, 3, 4.9]) { k.add(lathe([[0.01, 0], [0.5, 0], [0.5, 0.22], [0.36, 0.32], [0.38, 1.8], [0.32, 4.5], [0.48, 4.72], [0.5, 4.98], [0.01, 4.98]], 14), WHITE, { p: [x, 0, 4.1] }); }
    k.add(extrude('ped', (s) => { s.moveTo(-6, 0); s.lineTo(6, 0); s.lineTo(0, 2.3); }, 2.8, 0.12), '#fffaf0', { p: [0, 5.7, 3.35] }); k.add(extrude('ped2', (s) => { s.moveTo(-4.5, 0.25); s.lineTo(4.5, 0.25); s.lineTo(0, 1.8); }, 0.1, 0.02), c, { p: [0, 5.75, 4.78] });
    k.add(puck(0.62, 0.16, 0.06, 20), '#ffcf45', { p: [0, 6.62, 4.8], r: [PI / 2, 0, 0], gloss: 0.8, glow: 0.4 });
    for (const s of [-1, 1]) k.add(rbox(6.6, 0.24, 3, 0.08), lt(c, 0.08), { p: [s * 3.05, 6.98, 3.35], r: [0, 0, -s * 0.367] });
    h.door(0, 3.15, 2.1, 3.1, '#3f7a63', {});
    for (const x of [-7.3, 7.3]) { h.win(0, x, 3, 3.12, 1.4, 2.4, { box: true }); } for (const x of [-4.1, 4.1]) h.win(0, x, 2.7, 3.12, 1.2, 2.2);
    for (const f of [1, 3]) for (const x of [-1.6, 1.8]) h.win(f, x * (f === 1 ? 1 : 1) + (f === 1 ? 0.7 : -0.7), 3.3, 8.82, 1.4, 2.2);
    h.garden(-6.3, 6.5, -0.8, 3.2, 4.4); h.ac(6.6, 6.5, -2.6); h.skylight(5.8, 6.5, 0.6, 2.6, 1.6);
    // coin stacks around the big coin's plinth
    k.add(puck(1.9, 0.5, 0.16, 24), '#fffaf0', { p: [0, 6.5, -1.2] }); for (const [x, z, n] of [[-3, -2.6, 5], [-2.4, 0.2, 3], [2.9, -2.3, 4]]) for (let i = 0; i < n; i++) k.add(puck(0.55, 0.2, 0.07, 16), i % 2 ? '#ffc52e' : '#ffd95f', { p: [x + (i % 2) * 0.05, 6.55 + i * 0.2, z], gloss: 0.7 });
    h.terrace(p, c, '#ecd9b4');
    const r = new Kit(); r.add(puck(2, 0.5, 0.16, 32), '#ffc52e', { p: [0, 0, -0.25], r: [PI / 2, 0, 0], gloss: 1, glow: 0.55 }); for (const s of [-1, 1]) { r.add(torus(1.62, 0.09, 6, 30), '#ffe27d', { p: [0, 0, s * 0.27], glow: 0.6, gloss: 0.8 }); const g = '#b56c00', m = (l) => l.map(([x, y]) => [x * s, y, 0]); // a rupee sign, readable from both sides
      for (const y of [0.92, 0.42]) r.add(rbox(1.5, 0.24, 0.14, 0.05), g, { p: [0, y, s * 0.27] });
      r.add(tube(m([[-0.66, 0.92], [0, 0.92], [0.4, 0.68], [0.42, 0.3], [0.05, -0.02], [-0.62, -0.06]]), 0.12), g, { p: [0, 0, s * 0.27] });
      r.add(tube(m([[-0.5, -0.06], [0, -0.55], [0.5, -1.06]]), 0.12), g, { p: [0, 0, s * 0.27] }); }
    return { kit: r, at: [0, 9.2, -1.2], move: (o, t, b) => { o.rotation.y = t * (0.5 + b * 0.35); o.position.y = 9.2 + Math.sin(t * 1.7) * 0.15; } };
  },
  townhall(k, h, p) {
    const c = p.color, st = '#fff1da', br = '#e0775a', roof = '#4b6fae';
    k.add(rbox(22, 6, 8.4, 0.3, 2), br, { p: [0, 3, -0.3], top: lt(br, 0.14) }); k.add(rbox(22.4, 0.7, 8.8, 0.14), st, { p: [0, 0.3, -0.3] }); k.add(rbox(22.6, 0.45, 9, 0.14), st, { p: [0, 5.95, -0.3] }); k.add(rbox(22.2, 0.28, 8.6, 0.1), st, { p: [0, 3.35, -0.3] });
    for (const s of [-1, 1]) { // wings with mansard roofs and dormers
      const g = extrude('mans', (q) => { q.moveTo(-4.3, 0); q.lineTo(4.3, 0); q.lineTo(3, 2.1); q.lineTo(-3, 2.1); }, 7.6, 0.12); k.add(g, roof, { p: [s * 6.9, 6.2, -0.3], r: [0, PI / 2, 0], top: lt(roof, 0.2) });
      k.add(rbox(7, 0.25, 5.8, 0.1), st, { p: [s * 6.9, 8.35, -0.3] }); k.add(rbox(6.3, 0.14, 5.1, 0.06), lt(roof, 0.35), { p: [s * 6.9, 8.46, -0.3] });
      for (const x of [5.2, 8.5]) { k.add(rbox(1.5, 1.6, 1.4, 0.12), st, { p: [s * x, 7.1, 3.1] }); k.add(extrude('dorm', (q) => { q.moveTo(-1, 0); q.lineTo(1, 0); q.lineTo(0, 0.8); }, 1.8, 0.06), roof, { p: [s * x, 7.85, 3.05] }); h.win(0, s * x, 7.1, 3.82, 0.8, 0.95, {}); }
      for (const x of [3.9, 6.5, 9.1]) { h.win(0, s * x, 4.65, 3.92, 1.25, 1.35, { frame: st, box: true }); h.win(0, s * x, 1.95, 3.92, 1.25, 1.5, { frame: st }); }
      for (const z of [-2, 1.4]) { h.win(s > 0 ? 1 : 3, s > 0 ? -z : z, 4.65, 11.02, 1.3, 1.35, { frame: st }); h.win(s > 0 ? 1 : 3, s > 0 ? -z : z, 1.95, 11.02, 1.3, 1.5, { frame: st }); }
      k.add(rbox(0.9, 1.9, 0.9, 0.1), br, { p: [s * 8.9, 9, -2] }); k.add(rbox(1.1, 0.25, 1.1, 0.08), st, { p: [s * 8.9, 9.9, -2] }); h.garden(s * 6, 8.5, -0.2, 2.6, 3);
    }
    // tower
    k.add(rbox(5.2, 11.6, 5.2, 0.3, 2), br, { p: [0, 5.8, 1.6], top: lt(br, 0.18) }); for (const s of [-1, 1]) for (const z of [-0.9, 4.1]) k.add(rbox(0.6, 11.4, 0.6, 0.12), st, { p: [s * 2.45, 5.7, z] });
    k.add(rbox(6, 0.5, 6, 0.16), st, { p: [0, 11.6, 1.6] }); k.add(rbox(5.6, 0.3, 5.6, 0.1), st, { p: [0, 6.6, 1.6] });
    k.add(lathe([[3.1, 0], [3.2, 0.12], [2.2, 1.5], [1.2, 3], [0.35, 4.3], [0.01, 4.5]], 4), roof, { p: [0, 11.8, 1.6], r: [0, PI / 4, 0], s: [1.28, 1, 1.28], top: lt(roof, 0.25) });
    k.add(ball(10, 8), '#ffcf45', { p: [0, 16.4, 1.6], s: 0.34, gloss: 1, glow: 0.7 }); k.add(cyl(0.06, 0.06, 1.8, 6), WHITE, { p: [0, 17.3, 1.6] });
    for (const [f, off] of [[0, 4.22], [1, 2.62], [3, 2.62]]) h.on(f, f ? (f === 1 ? -1.6 : 1.6) : 0, 9.3, off, () => { k.add(puck(1.75, 0.2, 0.07, 28), '#ffcf45', { r: [PI / 2, 0, 0], gloss: 0.7 }); k.add(cyl(1.5, 1.5, 0.06, 28), '#fffdf4', { p: [0, 0, 0.2], r: [PI / 2, 0, 0], glow: 0.85 }); for (let i = 0; i < 12; i++) { const a = i * PI / 6; k.add(box(i % 3 ? 0.07 : 0.13, i % 3 ? 0.18 : 0.3, 0.03), '#3a3556', { p: [Math.sin(a) * 1.24, Math.cos(a) * 1.24, 0.24], r: [0, 0, -a] }); } if (f) { k.add(box(0.13, 0.85, 0.04), '#3a3556', { p: [0.3, 0.26, 0.25], r: [0, 0, -0.85] }); k.add(box(0.09, 1.15, 0.04), '#3a3556', { p: [-0.42, 0.35, 0.26], r: [0, 0, 0.9] }); } });
    h.door(0, 4.25, 2.3, 3, '#4b6fae', { arch: true }); for (const s of [-1, 1]) { k.add(cyl(0.07, 0.07, 0.8, 6), '#3a3556', { p: [s * 1.75, 2.9, 4.5] }); k.add(ball(9, 7), '#ffe2a0', { p: [s * 1.75, 3.45, 4.55], s: 0.26, glow: 1.6 }); }
    h.terrace(p, '#d8453f', '#f0dcc0');
    // the boss's big desk and the manager's
    for (const [x, col, w] of [[-3.6, '#8a4b32', 2.7], [3.6, '#2a8f8a', 2.4]]) {
      const y = 0.86, z = DESK_Z; k.add(rbox(w, 0.16, 1.25, 0.07), dk(col, 0.05), { p: [x, y - 0.07, z], top: lt(col, 0.18) }); k.add(rbox(w - 0.2, 0.7, 0.16, 0.05), col, { p: [x, 0.44, z + 0.44] }); for (const s of [-1, 1]) k.add(rbox(0.5, 0.74, 1, 0.06), dk(col, 0.1), { p: [x + s * (w / 2 - 0.35), 0.4, z] });
      k.add(rbox(1.0, 0.2, 0.1, 0.04), '#ffcf45', { p: [x, 0.52, z + 0.55], gloss: 0.8, glow: 0.4 });
      k.add(rbox(0.74, 0.05, 0.5, 0.02), '#e6eaf4', { p: [x, y + 0.035, z - 0.2] }); k.add(rbox(0.76, 0.52, 0.045, 0.02), '#e6eaf4', { p: [x, y + 0.3, z + 0.13], r: [0.22, 0, 0] }); k.add(box(0.66, 0.42, 0.012), '#a9ecff', { p: [x, y + 0.3, z + 0.103], r: [0.22, 0, 0], glow: 1.1 });
      k.add(rbox(0.3, 0.12, 0.2, 0.05), '#ff5148', { p: [x + 0.95, y + 0.07, z - 0.1] }); k.add(capsule(0.05, 0.28, 2, 6), '#ff5148', { p: [x + 0.95, y + 0.17, z - 0.1], r: [0, 0, PI / 2] });
      k.add(puck(0.17, 0.05, 0.02, 12), '#ffcf45', { p: [x - 0.95, y + 0.01, z + 0.1], gloss: 0.7 }); k.add(ball(8, 6), '#5aa6d8', { p: [x - 0.95, y + 0.28, z + 0.1], s: 0.19 });
      h.chair(x, dk(col, 0.05), 1.3);
    }
    const r = new Kit(); // flag, moved as a whole
    r.add(extrude('flag', (s) => { s.moveTo(0, 0); s.quadraticCurveTo(0.6, 0.18, 1.1, 0); s.quadraticCurveTo(1.5, -0.12, 1.9, 0.02); s.lineTo(1.9, -0.98); s.quadraticCurveTo(1.5, -1.1, 1.1, -0.98); s.quadraticCurveTo(0.6, -0.8, 0, -1); }, 0.06, 0.01), '#ff5f52', { sway: 0.05 });
    return { kit: r, at: [0.05, 18.1, 1.6], move: (o, t) => { o.rotation.y = Math.sin(t * 0.7) * 0.35 + Math.sin(t * 2.9) * 0.1; }, clock: [0, 9.3, 4.47] };
  },
  sales(k, h, p) {
    const c = p.color;
    k.add(rbox(17.6, 5.4, 8.4, 0.5, 2), '#ffe3c4', { p: [0, 2.7, -0.3], top: '#fff3e2' }); k.add(rbox(18, 0.55, 8.8, 0.14), dk(c, 0.1), { p: [0, 0.22, -0.3] });
    k.add(rbox(18, 0.7, 8.8, 0.25, 2), c, { p: [0, 5.5, -0.3], top: lt(c, 0.15) }); k.add(rbox(17, 0.2, 7.8, 0.08), '#ffd7ae', { p: [0, 5.86, -0.3] });
    for (const x of [-6.4, -3.6, 3.6, 6.4]) { k.add(rbox(2.5, 2.6, 0.2, 0.08), WHITE, { p: [x, 1.95, 3.92] }); k.add(box(2.2, 2.3, 0.06), GLASS, { p: [x, 1.95, 4.02], top: GLASS2, glow: -1.1, gloss: 1 }); h.lit(x, 1.95, 4.07, 2.1, 2.2); k.add(box(0.07, 2.3, 0.08), WHITE, { p: [x, 1.95, 4.05] }); for (let i = 0; i < 3; i++) k.add(rbox(0.4, 0.3 + i * 0.22, 0.12, 0.04), [c, '#4cc9a6', '#ffcf45'][i], { p: [x - 0.6 + i * 0.6, 1.0 + (0.3 + i * 0.22) / 2, 4.06], glow: 0.35 }); }
    h.door(0, 3.92, 2.1, 2.9, dk(c, 0.05)); h.awning(0, 4.55, 3.8, 17, 1.5, c);
    for (const f of [1, 3]) for (const x of [-2.1, 0.9]) h.win(f, x, 2.7, 8.82, 1.7, 1.9, { box: true });
    // target on an easel, facing the sky a little so it reads from above
    k.at(-4.7, 5.9, -0.4, 0.18, () => { const tilt = -0.5; for (let i = 0; i < 5; i++) k.add(puck([2.5, 2, 1.5, 1, 0.5][i], 0.16, 0.05, 30), i % 2 ? WHITE : '#ff4f4a', { p: [0, 2.35 - Math.sin(tilt) * 0.07 * i, 0.1 + 0.07 * i], r: [PI / 2 + tilt, 0, 0], glow: 0.3 }); for (const s of [-1, 1]) k.add(cyl(0.12, 0.12, 4.2, 7), WOOD, { p: [s * 1.3, 1.5, -0.8], r: [-0.45, 0, s * 0.16] }); k.add(cyl(0.12, 0.12, 3.4, 7), WOOD, { p: [0, 1.2, -1.7], r: [0.35, 0, 0] });
      k.at(0.25, 2.55, 0.5, 0, () => { k.add(cyl(0.08, 0.08, 2.2, 7), '#ffcf45', { p: [0.35, 0.85, 0.75], r: [0.75, 0, -0.3] }); for (let i = 0; i < 3; i++) k.add(rbox(0.5, 0.5, 0.05, 0.02), '#4aa8ff', { p: [0.62, 1.5, 1.35], r: [0.75, i * PI / 3, -0.3] }); }); });
    h.skylight(0.6, 5.9, -2, 2.4, 1.4); h.garden(-1, 5.9, 2.2, 3, 1.4); h.ac(7.4, 5.9, -3.2);
    h.terrace(p, c, '#f3cfa0');
    const r = new Kit(); r.add(extrude('rise', (s) => { s.moveTo(-3, -1.5); s.lineTo(-1.2, 0.5); s.lineTo(-0.1, -0.5); s.lineTo(1.75, 1.5); s.lineTo(1.05, 2.15); s.lineTo(3.3, 2.75); s.lineTo(2.9, 0.4); s.lineTo(2.3, 0.98); s.lineTo(-0.05, -1.6); s.lineTo(-1.15, -0.6); s.lineTo(-2.4, -2); }, 0.7, 0.12), '#2fc48d', { r: [-0.25, 0, 0], top: '#7bf0b4', glow: 0.5, gloss: 0.5 });
    k.add(cyl(0.14, 0.14, 2.2, 7), WHITE, { p: [3.4, 6.8, -0.8] }); k.add(cyl(0.14, 0.14, 3, 7), WHITE, { p: [5.6, 7, -0.8] });
    return { kit: r, at: [4.6, 8.6, -0.6], move: (o, t, b) => { const e = Math.sin(t * (1.4 + b * 0.5)); o.position.y = 8.6 + e * 0.22; o.rotation.z = e * 0.03; o.scale.setScalar(1 + Math.max(0, e) * 0.03 * (1 + b)); } };
  },
  invoice(k, h, p) {
    const c = p.color; // a giant filing cabinet
    k.add(rbox(17.6, 6.2, 8.4, 0.45, 2), lt(c, 0.12), { p: [0, 3.1, -0.3], top: lt(c, 0.3) }); k.add(rbox(18, 0.5, 8.8, 0.14), dk(c, 0.3), { p: [0, 0.2, -0.3] }); k.add(rbox(18, 0.45, 8.8, 0.18), WHITE, { p: [0, 6.2, -0.3] });
    for (const x of [-6, 0, 6]) { const out = x === 6 ? 0.8 : 0; k.add(rbox(5.4, 1.9, 0.4 + out, 0.12), lt(c, 0.42), { p: [x, 4.7, 4 + out / 2] }); k.add(rbox(1.7, 0.7, 0.1, 0.05), WHITE, { p: [x, 5.05, 4.23 + out] }); k.add(tube([[-0.6, 0, 0], [-0.55, 0, 0.3], [0.55, 0, 0.3], [0.6, 0, 0]], 0.1, 8, 6), '#ffcf45', { p: [x, 4.3, 4.2 + out], gloss: 0.8 }); if (out) for (let i = 0; i < 4; i++) k.add(rbox(4.6, 0.7, 0.06, 0.02), i % 2 ? '#ffd98a' : WHITE, { p: [x + (i % 2) * 0.1, 5.75, 4.1 + i * 0.17], r: [0.08, 0, 0] }); }
    for (const x of [-7, -4.3, 4.3, 7]) h.win(0, x, 2.05, 3.92, 1.5, 1.6); h.door(0, 3.92, 2, 2.7, '#ffb13d'); h.awning(0, 3.55, 3.95, 3.6, 1.1, c);
    for (const f of [1, 3]) { h.win(f, -2, 2.2, 8.82, 1.6, 1.6, { box: true }); h.win(f, 1.3, 2.2, 8.82, 1.6, 1.6, { box: true }); h.on(f, -0.3, 4.7, 8.85, () => { k.add(rbox(6, 1.7, 0.22, 0.1), lt(c, 0.42)); k.add(rbox(1.6, 0.6, 0.08, 0.04), WHITE, { p: [0, 0.3, 0.12] }); k.add(rbox(1.1, 0.16, 0.2, 0.06), '#ffcf45', { p: [0, -0.35, 0.18], gloss: 0.7 }); }); }
    h.skylight(-6, 6.4, 1.6, 2.2, 1.4); h.ac(-6.6, 6.4, -2.6); h.garden(6.8, 6.4, 1.6, 2, 2.6);
    // stamp and coins beside the paper
    k.add(puck(0.95, 0.5, 0.12, 18), '#e2483f', { p: [5.4, 6.4, -2.2] }); k.add(lathe([[0.01, 0], [0.55, 0], [0.4, 0.4], [0.25, 0.8], [0.5, 1.3], [0.55, 1.6], [0.3, 1.95], [0.01, 2]], 14), WOOD, { p: [5.4, 6.85, -2.2], gloss: 0.3 });
    h.terrace(p, c, '#d9e3ee');
    // the paper itself: a curled sheet with lines, a total and a stamp, readable from both sides
    const r = new Kit(), n = 14, W = 5.4, H = 7, pos = [], idx = [], curve = (v) => 0.32 * Math.sin(v * 2.6) + (v > 0.84 ? (v - 0.84) ** 2 * 26 : 0) + (v < 0.14 ? (0.14 - v) ** 2 * 26 : 0);
    for (let i = 0; i <= n; i++) for (const s of [-1, 1]) pos.push(s * W / 2, (i / n - 0.5) * H, curve(i / n)); for (let i = 0; i < n; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
    const m = pos.length / 3; for (let i = 0; i < m; i++) pos.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2] - 0.12); const L = idx.length; for (let i = 0; i < L; i += 3) idx.push(idx[i] + m, idx[i + 2] + m, idx[i + 1] + m); for (let i = 0; i < n; i++) for (const s of [0, 1]) { const a = i * 2 + s; s ? idx.push(a, a + m, a + 2, a + 2, a + m, a + 2 + m) : idx.push(a, a + 2, a + m, a + 2, a + 2 + m, a + m); }
    const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); r.add(g, '#fffefa', { glow: 0.35 });
    for (const s of [1, -1]) { const ln = (x, v, w, ht, col, o = 0) => r.add(box(w, ht, 0.05), col, { p: [x * s, (v - 0.5) * H, curve(v) + (s > 0 ? 0.03 + o : -0.15 - o)], glow: 0.3 });
      ln(-0.9, 0.86, 2.6, 0.55, c); ln(1.6, 0.86, 0.9, 0.55, '#ffcf45'); for (let i = 0; i < 5; i++) { ln(-0.75, 0.72 - i * 0.085, 2.9 - (i % 2) * 0.6, 0.2, '#b9c4d6'); ln(1.75, 0.72 - i * 0.085, 0.8, 0.2, '#8fa0bb'); } ln(0, 0.29, 4.4, 0.08, '#3a4a6b'); ln(1.35, 0.21, 1.6, 0.42, '#2fae7d'); r.add(torus(0.62, 0.1, 5, 18), '#ff5148', { p: [s * -1.2, (0.19 - 0.5) * H, curve(0.19) + (s > 0 ? 0.06 : -0.18)] }); r.add(box(0.75, 0.16, 0.06), '#ff5148', { p: [s * -1.2, (0.19 - 0.5) * H, curve(0.19) + (s > 0 ? 0.06 : -0.18)], r: [0, 0, 0.3] }); }
    return { kit: r, at: [0.3, 9.8, -1], ry: -0.75, tilt: -0.22, move: (o, t, b) => { o.rotation.z = Math.sin(t * 1.3) * (0.025 + b * 0.012); o.position.y = 9.8 + Math.sin(t * 2.1) * 0.06 * (1 + b); } };
  },
  hr(k, h, p) {
    const c = p.color, wall = '#ffe0e2'; // a cosy home
    k.add(rbox(16.8, 4.6, 8, 0.35, 2), wall, { p: [0, 2.3, -0.4], top: '#fff4f0' }); k.add(rbox(17.2, 0.6, 8.4, 0.16), '#c98a80', { p: [0, 0.24, -0.4] });
    k.at(0, 0, -0.4, 0, () => h.gable(16.6, 8, 4.6, 3, c, 0.7));
    // front gable with a heart window
    k.add(rbox(5.2, 5.4, 2.4, 0.25, 2), wall, { p: [0, 2.7, 3.1], top: '#fff8f4' }); k.add(extrude('hrg', (s) => { s.moveTo(-2.6, 0); s.lineTo(2.6, 0); s.lineTo(0, 2.4); }, 4.4, 0.01), wall, { p: [0, 5.3, 2.1] });
    for (const s of [-1, 1]) for (let i = 0; i < 4; i++) k.add(rbox(1.24, 0.24, 5.2, 0.09), i % 2 ? c : lt(c, 0.12), { p: [s * (0.42 + i * 0.86), 7.5 - i * 0.79, 2.3], r: [0, 0, -s * 0.75] });
    k.add(extrude('heart', heartShape, 0.3, 0.05), WHITE, { p: [0, 5.75, 4.28], s: 0.95 }); k.add(extrude('heart', heartShape, 0.3, 0.05), '#ff5f7d', { p: [0, 5.75, 4.42], s: 0.7, glow: 0.9 });
    h.door(0, 4.25, 1.9, 2.6, '#7cc6a8', { arch: true, double: false });
    for (const x of [-6.5, -4, 4, 6.5]) h.win(0, x, 2.45, 3.62, 1.4, 1.7, { box: true }); for (const f of [1, 3]) for (const x of [-2, 1.4]) h.win(f, x, 2.45, 8.42, 1.4, 1.7, { box: true }); for (const f of [1, 3]) h.win(f, f === 1 ? 0.4 : -0.4, 5.55, 8.36, 1.2, 1.2, { round: true });
    k.add(rbox(1.3, 3, 1.3, 0.14), '#d98a7a', { p: [5.4, 7.2, -2] }); k.add(rbox(1.6, 0.35, 1.6, 0.1), WHITE, { p: [5.4, 8.7, -2] });
    for (let i = -8; i <= 8; i++) if (Math.abs(i) > 1) k.add(rbox(0.2, 0.75, 0.1, 0.04), WHITE, { p: [i * 1.02, 0.4, 8.75] }); for (const s of [-1, 1]) k.add(rbox(6.4, 0.1, 0.07, 0.03), WHITE, { p: [s * 5.15, 0.5, 8.72] });
    h.terrace(p, c, '#f6d5c0');
    const r = new Kit(); r.add(extrude('heartB', heartShape, 1.1, 0.32, 10), '#ff4f72', { s: 1.7, glow: 0.38, gloss: 0.8, top: '#ff8ba2' });
    k.add(cyl(0.16, 0.2, 1.6, 8), WHITE, { p: [-3.8, 8, -0.4] });
    return { kit: r, at: [-3.8, 10.3, -0.4], ry: -0.8, move: (o, t, b) => { const q = (t * (0.85 + b * 0.25)) % 1, e = Math.exp(-q * 7) * Math.sin(q * 20) * 0.13 + Math.exp(-Math.max(0, q - 0.22) * 8) * (q > 0.22 ? 0.07 : 0); o.scale.setScalar(1 + e); o.rotation.y = -0.8 + Math.sin(t * 0.6) * 0.3; }, smoke: [5.4, 9, -2] };
  },
  frontdesk(k, h, p) {
    const c = p.color, wall = '#fff0c8';
    k.add(rbox(17.4, 5.6, 8.4, 1.3, 2), wall, { p: [0, 2.8, -0.3], top: '#fffaea' }); k.add(rbox(17.7, 0.6, 8.7, 0.28), '#c08c3a', { p: [0, 0.24, -0.3] }); k.add(rbox(18.1, 0.6, 9.1, 0.28, 2), '#f08a4b', { p: [0, 5.6, -0.3] }); k.add(rbox(16.9, 0.24, 7.9, 0.1), '#ffdcae', { p: [0, 5.92, -0.3] }); k.add(rbox(17.6, 0.24, 8.6, 0.11), '#f08a4b', { p: [0, 3.05, -0.3] });
    for (const x of [-6.6, -4.1, 4.1, 6.6]) { h.win(0, x, 1.75, 3.92, 1.4, 1.5); h.win(0, x, 4.3, 3.92, 1.4, 1.2, { box: true }); } for (const x of [-1.2, 1.2]) h.win(0, x, 4.4, 3.92, 1.1, 1.1);
    for (const f of [1, 3]) for (const x of [-2, 1.4]) { h.win(f, x, 1.75, 8.72, 1.4, 1.4); h.win(f, x, 4.3, 8.72, 1.4, 1.2, { box: true }); }
    h.door(0, 3.92, 2.4, 2.7, '#d8573f'); // porch canopy on posts
    k.add(rbox(4.6, 0.36, 2.6, 0.16, 2), '#f08a4b', { p: [0, 3.35, 5] }); k.add(rbox(4.7, 0.16, 2.7, 0.07), WHITE, { p: [0, 3.2, 5] }); for (const s of [-1, 1]) { k.add(cyl(0.12, 0.12, 3.1, 8), '#ffcf45', { p: [s * 2, 1.55, 6.05], gloss: 0.7 }); } for (let i = 0; i < 7; i++) k.add(ball(6, 5), '#fff0b8', { p: [-1.95 + i * 0.65, 3.12, 6.36], s: 0.12, glow: 1.6 });
    for (const [x, col] of [[-6.8, '#ff6b5e'], [-5.5, '#4aa8ff'], [5.5, '#4cc9a6'], [6.8, '#ff8fc0']]) { k.add(cyl(0.06, 0.06, 2.4, 6), WHITE, { p: [x, 7.1, 3.2] }); k.add(extrude('pen', (s) => { s.moveTo(0, 0); s.lineTo(1.1, -0.35); s.lineTo(0, -0.7); }, 0.06, 0.01), col, { p: [x + 0.05, 8.25, 3.2], sway: 0.06 }); }
    k.add(puck(3.2, 0.5, 0.18, 30), '#8a5a3c', { p: [0, 5.95, -0.8] }); k.add(puck(2.75, 0.3, 0.12, 30), '#ffcf45', { p: [0, 6.4, -0.8], gloss: 0.8, glow: 0.3 }); h.garden(-6.4, 6, -1.8, 2.6, 3); h.ac(6.6, 6, -2.4); h.skylight(6, 6, 0.6, 2, 1.3);
    h.terrace(p, '#f08a4b', '#efd29c');
    const r = new Kit(); r.add(dome(30, 10, PI / 2), '#ffc52e', { s: [2.35, 2.1, 2.35], top: '#ffe88f', gloss: 1, glow: 0.45 }); r.add(torus(2.32, 0.16, 7, 32), '#e9a51c', { p: [0, 0.08, 0], r: [PI / 2, 0, 0], gloss: 0.8, glow: 0.3 }); r.add(cyl(0.16, 0.16, 0.5, 8), '#e9a51c', { p: [0, 2.25, 0] }); r.add(ball(12, 9), '#ffdf70', { p: [0, 2.6, 0], s: [0.42, 0.34, 0.42], gloss: 1, glow: 0.5 });
    return { kit: r, at: [0, 6.7, -0.8], move: (o, t, b) => { const q = (t * (0.16 + b * 0.07)) % 1, e = Math.exp(-q * 9) * Math.sin(q * 90); o.rotation.z = e * 0.1; o.rotation.x = e * 0.04; o.position.y = 6.7 + Math.abs(e) * 0.12; } };
  },
  marketing(k, h, p) {
    const c = p.color, wall = '#f1d9fb';
    k.add(rbox(10.6, 5.8, 8.4, 0.6, 2), wall, { p: [-3.4, 2.9, -0.3], top: '#fdf3ff' }); k.add(rbox(7.6, 4.4, 8.4, 0.6, 2), '#ffcfe2', { p: [5, 2.2, -0.3], top: '#ffeaf3' }); k.add(rbox(18, 0.5, 8.8, 0.14), dk(c, 0.2), { p: [0, 0.2, -0.3] });
    k.add(rbox(11, 0.5, 8.8, 0.2, 2), c, { p: [-3.4, 5.8, -0.3], top: lt(c, 0.15) }); k.add(rbox(10, 0.2, 7.8, 0.08), lt(c, 0.6), { p: [-3.4, 6.04, -0.3] }); k.add(rbox(8, 0.5, 8.8, 0.2, 2), '#ff7fae', { p: [5.1, 4.4, -0.3] }); k.add(rbox(7, 0.2, 7.8, 0.08), '#ffe0ec', { p: [5.1, 4.64, -0.3] });
    for (const [x, y] of [[-7, 4.3], [-4.6, 4.3], [-2.2, 4.3]]) h.win(0, x, y, 3.92, 1.2, 1.2, { round: true }); for (const x of [-7.1, -4.4]) h.win(0, x, 1.8, 3.92, 1.8, 1.6); for (const x of [4, 6.9]) h.win(0, x, 2.1, 3.92, 1.8, 1.9, { box: true });
    for (const x of [-2, 1.4]) { h.win(3, x, 2, 8.72, 1.6, 1.7, { box: true }); h.win(1, x, 2.1, 8.82, 1.6, 1.8, { box: true }); h.win(3, x, 4.4, 8.72, 1.2, 1.2, { round: true }); }
    h.door(0, 3.92, 2, 2.8, '#ffb13d'); h.awning(0, 3.7, 3.95, 3.4, 1.1, c, '#ffd23f');
    // colour splashes on the wall, a billboard on the low roof
    for (const [x, y, s, col] of [[-8.1, 3, 0.5, '#ffd23f'], [1.4, 4.8, 0.42, '#4cc9a6'], [-0.2, 5.0, 0.3, '#ff7fae'], [8.2, 3.4, 0.4, '#4aa8ff']]) k.add(ball(10, 6), col, { p: [x, y, 3.93], s: [s, s * 0.9, 0.08] });
    k.at(5.2, 4.7, -1.2, 0.0, () => { for (const s of [-1, 1]) k.add(cyl(0.12, 0.12, 1.2, 6), '#5b5478', { p: [s * 1.8, 0.6, 0] }); k.add(rbox(6, 2.9, 0.3, 0.12, 2), WHITE, { p: [0, 2.5, 0] }); k.add(box(5.6, 2.5, 0.06), '#59c8f2', { p: [0, 2.5, 0.15], top: '#b8f0ff', glow: 0.8 }); k.add(ball(16, 8), '#ffd23f', { p: [1.5, 2.8, 0.18], s: [0.7, 0.7, 0.06], glow: 1 }); k.add(extrude('hill', (s) => { s.moveTo(-2.75, 0); s.quadraticCurveTo(-1.4, 1.5, -0.2, 0.35); s.quadraticCurveTo(1.2, 1.4, 2.75, 0); }, 0.06, 0.005), '#5fcf6a', { p: [0, 1.28, 0.2], glow: 0.7 }); k.add(extrude('star5', (s) => { for (let i = 0; i < 10; i++) { const a = i * PI / 5, r = i % 2 ? 0.28 : 0.62; s[i ? 'lineTo' : 'moveTo'](Math.sin(a) * r, Math.cos(a) * r); } }, 0.1, 0.02), '#ff7fae', { p: [-1.4, 2.9, 0.22], glow: 1 }); });
    h.garden(5.2, 4.7, 2, 4.6, 1.6); h.ac(-7.2, 6.1, -3); h.skylight(-6.6, 6.1, 2, 2, 1.2);
    k.add(puck(1.5, 0.5, 0.16, 20), WHITE, { p: [-2.9, 6.1, -0.6] }); k.add(cyl(0.3, 0.4, 1.4, 10), '#5b5478', { p: [-2.9, 7, -0.6] });
    h.terrace(p, c, '#ecd6ee');
    const r = new Kit(); // horn along +z
    r.add(lathe([[0.55, -1.6], [0.62, -1.5], [0.7, -0.2], [1.05, 1], [1.75, 2.3], [2.25, 2.9], [2.32, 3.02], [2.2, 3.05], [1.6, 2.3], [0.9, 0.9], [0.01, 0.4]], 28), WHITE, { r: [PI / 2, 0, 0], gloss: 0.4 }); r.add(lathe([[0.73, -0.2], [1.08, 1], [1.4, 1.65]], 28), '#ff5f8f', { r: [PI / 2, 0, 0], gloss: 0.5, glow: 0.4 }); r.add(torus(2.27, 0.12, 6, 28), '#ff5f8f', { p: [0, 0, 3], glow: 0.7 }); r.add(ball(12, 8), '#ffd23f', { p: [0, 0, 1.1], s: [0.5, 0.5, 0.8], glow: 0.7 }); r.add(rbox(1.2, 1.2, 1, 0.3, 2), '#ff5f8f', { p: [0, 0, -1.8] }); r.add(tube([[0, -0.6, -1.4], [0, -1.5, -1.2], [0, -1.6, -0.3], [0, -0.75, 0]], 0.16, 10, 7), '#5b5478');
    for (let i = 0; i < 3; i++) r.add(torus(1 + i * 0.75, 0.12, 5, 16, PI * 0.5), '#ffd23f', { p: [0, 0, 3.4 + i * 0.75], r: [0, -PI / 2, -PI * 0.25], s: 1, glow: 1 });
    return { kit: r, at: [-2.9, 9.1, -0.6], ry: 0.95, tilt: -0.3, move: (o, t, b) => { const q = Math.sin(t * 9) * Math.max(0, Math.sin(t * 0.8)); o.rotation.y = 0.95 + Math.sin(t * 0.45) * 0.35; o.scale.setScalar(1 + q * 0.025 * (1 + b)); } };
  },
  reports(k, h, p) {
    const c = p.color, wall = '#d6f1f3';
    k.add(rbox(17.6, 5.2, 8.4, 0.5, 2), wall, { p: [0, 2.6, -0.3], top: '#f0fcfc' }); k.add(rbox(18, 0.5, 8.8, 0.14), dk(c, 0.3), { p: [0, 0.2, -0.3] }); k.add(rbox(18, 0.6, 8.8, 0.24, 2), c, { p: [0, 5.3, -0.3], top: lt(c, 0.15) }); k.add(rbox(17, 0.2, 7.8, 0.08), lt(c, 0.62), { p: [0, 5.6, -0.3] });
    // ribbon windows
    for (const y of [1.75, 3.85]) for (const s of [-1, 1]) { k.add(rbox(6.9, 1.4, 0.2, 0.1), WHITE, { p: [s * 5.05, y, 3.92] }); for (let i = 0; i < 4; i++) k.add(box(1.52, 1.12, 0.06), GLASS, { p: [s * 5.05 - 2.5 + i * 1.66, y, 4.02], top: GLASS2, glow: (i + (y > 2 ? 1 : 0) + (s > 0 ? 1 : 0)) % 4 ? -1 : -0.15, gloss: 1 }); for (let i = 0; i < 4; i++) h.lit(s * 5.05 - 2.5 + i * 1.66, y, 4.07, 1.4, 1.0); }
    for (const f of [1, 3]) for (const y of [1.75, 3.85]) h.on(f, -0.3, y, 8.82, () => { k.add(rbox(6.6, 1.4, 0.2, 0.1), WHITE); for (let i = 0; i < 4; i++) k.add(box(1.45, 1.12, 0.06), GLASS, { p: [-2.4 + i * 1.6, 0, 0.1], top: GLASS2, glow: (i + y) % 3 < 0.8 ? -0.12 : -1, gloss: 1 }); });
    h.door(0, 3.92, 2, 2.8, '#ff9a3d'); k.add(rbox(3.2, 0.3, 1.5, 0.12), c, { p: [0, 3.3, 4.7] });
    // roof: a chart board with axis and grid, bars stand on it (moving piece), a pie and a magnifier
    k.add(rbox(10.6, 0.3, 4.6, 0.1), WHITE, { p: [-2.3, 5.8, -1.4] }); for (let i = 0; i < 4; i++) k.add(box(10, 0.04, 0.08), '#bfe0e6', { p: [-2.3, 5.97, -3 + i * 1.05] }); k.add(rbox(10.4, 0.24, 0.24, 0.08), dk(c, 0.3), { p: [-2.3, 6.05, 0.7] }); k.add(rbox(0.24, 5.4, 0.24, 0.08), dk(c, 0.3), { p: [-7.4, 8.5, -1.4] });
    k.at(5.8, 5.7, -1, 0, () => { const seg = (a0, a1, col, r = 1.6, dy = 0) => k.add(extrude(`pie${a0},${a1}`, (s) => { s.moveTo(0, 0); s.absarc(0, 0, r, a0, a1, false); s.lineTo(0, 0); }, 0.6, 0.04, 14), col, { p: [Math.cos((a0 + a1) / 2) * dy, 0.4, -Math.sin((a0 + a1) / 2) * dy], r: [-PI / 2, 0, 0], glow: 0.4 }); seg(0, 2.2, '#ff7a5c'); seg(2.2, 4.3, '#ffcf45'); seg(4.3, 6.283, '#3f86e0', 1.6, 0.35); });
    h.garden(5.6, 5.7, 2.4, 4.6, 1.4); h.skylight(-5.6, 5.7, 2.3, 2.2, 1.1); h.ac(-1.6, 5.7, 2.4);
    h.terrace(p, c, '#dcead9');
    const cols = ['#ff7a5c', '#ffb13d', '#ffd84a', '#6fd06a', '#2fb8c8'];
    const r = new Kit(); cols.forEach((col, i) => { r.add(rbox(1.35, 1, 1.9, 0.14, 2), col, { p: [-4 + i * 2, (1.3 + i * 0.85) / 2, 0], s: [1, 1.3 + i * 0.85, 1], top: lt(col, 0.35), glow: 0.42, gloss: 0.5 }); }); r.add(tube([[-4, 2, 0], [-2, 3, 0], [0, 3.6, 0], [2, 4.8, 0], [4, 5.5, 0]], 0.12, 20, 6), '#3a3f63', {}); cols.forEach((col, i) => r.add(ball(9, 7), WHITE, { p: [-4 + i * 2, [2, 3, 3.6, 4.8, 5.5][i], 0], s: 0.26, glow: 1 }));
    return { kit: r, at: [-2.2, 5.95, -1.4], move: (o, t, b) => { o.scale.y = 1 + Math.sin(t * (1.2 + b * 0.5)) * 0.05 * (1 + b * 0.5); } };
  },
  skyport(k, h, p) {
    const c = p.color, wall = '#dfeaf8';
    // barrel hangar on the right, garage and pad on the left, tower between
    k.at(3.6, 0, -0.3, 0, () => {
      k.add(extrude('barrel', (s) => { s.moveTo(-5.2, 0); s.lineTo(-5.2, 2.4); s.absarc(0, 2.4, 5.2, PI, 0, true); s.lineTo(5.2, 0); }, 8.4, 0.12, 12), wall, { s: [1, 0.8, 1] });
      for (let i = 0; i < 6; i++) k.add(torus(5.28, 0.2, 5, 22, PI), i % 2 ? WHITE : c, { p: [0, 1.92, -3.7 + i * 1.5], s: [1, 0.8, 2.6] });
      k.add(extrude('barrel2', (s) => { s.moveTo(-3.6, 0); s.lineTo(-3.6, 1.8); s.absarc(0, 1.8, 3.6, PI, 0, true); s.lineTo(3.6, 0); }, 0.3, 0.05, 12), '#45507a', { p: [0, 0, 4.15], s: [1, 0.86, 1], glow: -0.8 });
      // gliders hanging in the opening
      for (const [x, y, col] of [[-1.5, 3.2, '#ff6b5e'], [1.6, 2.3, '#ffd34d']]) for (const s of [-1, 1]) k.add(extrude('wing' + s, (q) => { q.moveTo(0, 0.6); q.lineTo(s * 1.5, -0.35); q.quadraticCurveTo(s * 0.7, -0.05, 0, -0.45); }, 0.1, 0.02), s > 0 ? col : WHITE, { p: [x, y, 4.42], r: [0, s * 0.12, 0], glow: 0.4 });
    });
    k.add(rbox(8.4, 4, 8.4, 0.35, 2), wall, { p: [-4.9, 2, -0.3], top: '#f6faff' }); k.add(rbox(8.8, 0.45, 8.8, 0.18, 2), WHITE, { p: [-4.9, 4.05, -0.3] }); k.add(rbox(18, 0.5, 8.8, 0.14), dk(c, 0.3), { p: [0, 0.2, -0.3] });
    k.add(rbox(3.6, 2.9, 0.2, 0.1), WHITE, { p: [-6.6, 1.65, 3.92] }); for (let i = 0; i < 5; i++) k.add(rbox(3.3, 0.5, 0.12, 0.05), i % 2 ? '#ffb13d' : '#ffc566', { p: [-6.6, 0.5 + i * 0.54, 4.02] });
    for (const x of [-2, 1.4]) h.win(3, x, 2.2, 9.12, 1.5, 1.5, { box: true });
    // landing pad on the flat roof
    k.add(puck(3.3, 0.3, 0.1, 34), '#59607e', { p: [-5.1, 4.25, -0.4] }); k.add(torus(2.75, 0.14, 5, 34), '#ffcf45', { p: [-5.1, 4.55, -0.4], r: [PI / 2, 0, 0], s: [1, 1, 0.4], glow: 0.9 }); for (const s of [-1, 1]) k.add(box(0.5, 0.05, 2.4), WHITE, { p: [-5.1 + s * 0.8, 4.57, -0.4], glow: 0.5 }); k.add(box(1.4, 0.05, 0.5), WHITE, { p: [-5.1, 4.57, -0.4], glow: 0.5 }); for (let i = 0; i < 10; i++) { const a = i / 10 * PI * 2; k.add(ball(6, 4), i % 2 ? '#7df0ff' : '#ff6b5e', { p: [-5.1 + Math.cos(a) * 3.08, 4.6, -0.4 + Math.sin(a) * 3.08], s: 0.13, glow: 2 }); }
    // control tower
    k.add(cyl(0.95, 1.25, 8, 14), WHITE, { p: [-0.9, 4, 1.7] }); for (const y of [2.8, 5.4]) k.add(cyl(1.14 - y * 0.02, 1.16 - y * 0.02, 0.6, 14), '#ff6b5e', { p: [-0.9, y, 1.7] }); k.add(lathe([[0.9, 0], [1.9, 0.6], [2.1, 1.7], [1.7, 1.75], [0.01, 1.8]], 16), GLASS, { p: [-0.9, 7.8, 1.7], glow: -1.1, gloss: 1, top: GLASS2 }); k.add(puck(2.2, 0.3, 0.1, 20), WHITE, { p: [-0.9, 9.5, 1.7] }); k.add(torus(1.25, 0.16, 5, 18), WHITE, { p: [-0.9, 8.0, 1.7], r: [PI / 2, 0, 0] }); k.add(dome(16, 6, PI / 2), '#ff6b5e', { p: [-0.9, 9.75, 1.7], s: [1.2, 0.7, 1.2] }); k.add(cyl(0.05, 0.05, 1.6, 5), '#59607e', { p: [-0.9, 11.1, 1.7] }); k.add(ball(7, 5), '#ff4438', { p: [-0.9, 11.95, 1.7], s: 0.16, glow: 2 });
    h.door(-0.9, 3.2 + 0.2, 1.4, 2.4, '#ff6b5e', { double: false });
    // jetpack rack beside the door
    for (let i = 0; i < 2; i++) { const x = 0.9 + i * 0.95; k.add(rbox(0.8, 0.08, 0.4, 0.03), '#59607e', { p: [x, 0.7, 4.75] }); for (const s of [-1, 1]) { k.add(capsule(0.15, 0.5, 3, 8), i ? '#4aa8ff' : '#ff6b5e', { p: [x + s * 0.17, 1.2, 4.75], gloss: 0.6 }); k.add(cone(0.12, 0.2, 8), '#59607e', { p: [x + s * 0.17, 0.82, 4.75] }); } }
    h.terrace(p, c, '#d8dde8');
    k.add(cyl(0.09, 0.12, 5, 7), WHITE, { p: [-8.2, 6.6, -3.6] });
    const r = new Kit(); for (let i = 0; i < 5; i++) r.add(cyl(0.48 - i * 0.055, 0.54 - i * 0.055, 0.62, 12), i % 2 ? WHITE : '#ff7a3d', { p: [0, -0.02 * i, 0.4 + i * 0.6], r: [PI / 2, 0, 0], sway: i * 0.03, glow: 0.35 }); r.add(torus(0.56, 0.06, 5, 14), '#59607e', { p: [0, 0, 0.1] });
    return { kit: r, at: [-8.2, 8.9, -3.6], ry: 1.2, tilt: 0.16, move: (o, t) => { o.rotation.y = 1.2 + Math.sin(t * 0.5) * 0.5 + Math.sin(t * 1.9) * 0.08; o.rotation.x = 0.16 + Math.sin(t * 2.3) * 0.08; } };
  },
  support(k, h, p) { // a round help desk with two low wings and a giant headset
    const c = p.color, wall = '#eaf7d6';
    for (const s of [-1, 1]) { k.add(rbox(6.4, 4.2, 7.4, 1, 2), wall, { p: [s * 5.2, 2.1, -0.6], top: '#f8fdee' }); k.add(rbox(6.8, 0.5, 7.8, 0.22, 2), c, { p: [s * 5.2, 4.3, -0.6], top: lt(c, 0.2) }); for (const x of [3.9, 6.6]) h.win(0, s * x, 2.2, 3.12, 1.7, 1.8, { box: true }); }
    k.add(rbox(17, 0.5, 8.2, 0.16), dk(c, 0.25), { p: [0, 0.2, -0.6] });
    k.add(cyl(3.9, 3.9, 6.4, 26), '#fbfff4', { p: [0, 3.2, 0.3] }); k.add(puck(4.2, 0.55, 0.2, 30), c, { p: [0, 6.2, 0.3] }); k.add(dome(24, 8, PI / 2), lt(c, 0.12), { p: [0, 6.7, 0.3], s: [3.5, 1.7, 3.5], top: lt(c, 0.4) }); k.add(puck(4.05, 0.3, 0.12, 30), c, { p: [0, 3.5, 0.3] });
    for (const a of [-0.62, 0.62]) { k.at(0, 0, 0.3, a, () => { k.add(rbox(1.3, 1.5, 0.18, 0.08), WHITE, { p: [0, 1.9, 3.9] }); k.add(box(1.06, 1.26, 0.06), GLASS, { p: [0, 1.9, 4.0], top: GLASS2, glow: -1, gloss: 0.9 }); h.lit(0, 1.9, 4.04, 1.0, 1.2); }); }
    for (const a of [-0.55, 0, 0.55]) k.at(0, 0, 0.3, a, () => { k.add(puck(0.62, 0.16, 0.05, 18), WHITE, { p: [0, 4.85, 3.82], r: [PI / 2, 0, 0] }); k.add(cyl(0.46, 0.46, 0.06, 18), GLASS, { p: [0, 4.85, 4.02], r: [PI / 2, 0, 0], glow: -1, gloss: 0.9 }); h.lit(0, 4.85, 4.08, 0.66, 0.66); });
    h.door(0, 4.1, 2, 2.7, '#ffb13d', {});
    for (const f of [1, 3]) for (const x of [-1.8, 1.6]) h.win(f, x, 2.2, 8.42, 1.5, 1.6, { box: true });
    h.garden(-5.6, 4.5, -0.8, 3.4, 3.4); h.skylight(5.6, 4.5, 0.4, 2.4, 1.6); h.ac(5.8, 4.5, -2.8);
    h.terrace(p, c, '#e6e6c2');
    const r = new Kit(); // the headset
    r.add(torus(2.5, 0.28, 8, 30, PI), '#2f3550', { gloss: 0.6 }); r.add(torus(2.5, 0.34, 8, 14, PI * 0.36), c, { r: [0, 0, PI * 0.32], glow: 0.3 });
    for (const s of [-1, 1]) { r.add(puck(1.05, 0.75, 0.3, 22), c, { p: [s * 2.9, -0.1, 0], r: [0, 0, s * PI / 2], glow: 0.35, gloss: 0.7 }); r.add(puck(0.85, 0.35, 0.15, 20), '#2f3550', { p: [s * 2.3, -0.1, 0], r: [0, 0, s * PI / 2] }); }
    r.add(tube([[-2.9, -0.7, 0.2], [-2.6, -1.7, 1], [-1.4, -2, 1.5], [-0.4, -1.9, 1.6]], 0.14, 12, 7), '#2f3550'); r.add(ball(10, 8), '#ff6b5e', { p: [-0.25, -1.9, 1.6], s: [0.45, 0.32, 0.32], glow: 0.6 });
    return { kit: r, at: [0, 10.2, 0.3], move: (o, t, b) => { o.rotation.y = Math.sin(t * 0.6) * 0.4; o.rotation.z = Math.sin(t * 2.2) * 0.05 * (1 + b); o.position.y = 10.2 + Math.sin(t * 1.6) * 0.14; } };
  },
  legal(k, h, p) { // a tall old stone house with two turrets and the scales on top
    const c = p.color, st = '#efe3d6';
    k.add(rbox(12, 6.4, 8, 0.2, 2), st, { p: [0, 3.2, -0.6], top: '#fbf4ea' }); k.add(rbox(16.6, 0.6, 8.4, 0.16), '#b9a797', { p: [0, 0.24, -0.6] });
    for (const s of [-1, 1]) { k.add(cyl(2.1, 2.2, 7.6, 16), st, { p: [s * 6.2, 3.8, 0.4] }); k.add(puck(2.4, 0.4, 0.14, 18), '#fffaf0', { p: [s * 6.2, 7.5, 0.4] }); k.add(cone(2.5, 3, 16), c, { p: [s * 6.2, 9.4, 0.4], top: lt(c, 0.25) }); k.add(ball(9, 7), '#ffcf45', { p: [s * 6.2, 11.05, 0.4], s: 0.26, gloss: 0.9, glow: 0.5 }); for (const y of [2.1, 4.9]) { h.win(0, s * 6.2, y, 2.55, 0.9, 1.5, { frame: '#fffaf0' }); } }
    k.add(rbox(12.4, 0.45, 8.4, 0.14), '#fffaf0', { p: [0, 6.45, -0.6] });
    k.at(0, 0, -0.6, 0, () => h.gable(11.4, 8, 6.55, 2.3, c, 0.45));
    for (const x of [-3.9, -1.9, 1.9, 3.9]) { k.add(lathe([[0.01, 0], [0.36, 0], [0.36, 0.2], [0.26, 0.3], [0.24, 3.6], [0.36, 3.8], [0.01, 3.8]], 10), WHITE, { p: [x, 0, 3.75] }); }
    k.add(rbox(9, 0.5, 1.3, 0.1), '#fffaf0', { p: [0, 4.05, 3.7] });
    for (const x of [-2.9, 2.9]) h.win(0, x, 2.1, 3.42, 1.3, 2.1, { frame: '#fffaf0' }); for (const x of [-2.9, 0, 2.9]) h.win(0, x, 5.35, 3.42, 1.1, 1.3, { frame: '#fffaf0' });
    h.door(0, 3.42, 1.9, 2.9, '#6b2b48', { arch: true });
    for (const f of [1, 3]) h.win(f, f === 1 ? 2.3 : -2.3, 4.4, 8.2, 1, 1.5, { frame: '#fffaf0' });
    h.terrace(p, c, '#e4d3c4');
    k.add(cyl(0.2, 0.3, 2.2, 8), '#c99a2e', { p: [0, 9.9, -0.6], gloss: 0.8 });
    const r = new Kit(); // the scales
    r.add(capsule(0.17, 5.6, 3, 8), '#ffc52e', { r: [0, 0, PI / 2], gloss: 0.9, glow: 0.4 }); r.add(ball(12, 9), '#ffdf70', { s: 0.42, gloss: 1, glow: 0.5 }); r.add(cone(0.26, 0.6, 8), '#ffc52e', { p: [0, 0.6, 0], glow: 0.4 });
    for (const s of [-1, 1]) { for (const d of [-1, 0, 1]) r.add(tube([[s * 2.9, 0, 0], [s * 2.9 + d * 0.95, -2, d === 0 ? 0.8 : -0.2]], 0.045, 1, 5), '#e9a51c'); r.add(lathe([[0.01, -0.45], [0.7, -0.35], [1.15, 0], [1.2, 0.08], [1.05, 0.08], [0.01, -0.2]], 20), '#ffc52e', { p: [s * 2.9, -2, 0], gloss: 0.9, glow: 0.4 }); }
    return { kit: r, at: [0, 11.2, -0.6], move: (o, t) => { o.rotation.z = Math.sin(t * 0.9) * 0.09; o.rotation.y = Math.sin(t * 0.35) * 0.25; } };
  },
  it(k, h, p) { // stacked modern boxes, server lights and a big dish
    const c = p.color, wall = '#d9dff2';
    k.add(rbox(17.4, 3.6, 8.4, 0.25, 2), wall, { p: [0, 1.8, -0.3], top: '#eef1fb' }); k.add(rbox(18, 0.45, 8.8, 0.12), '#2f3550', { p: [0, 0.2, -0.3] }); k.add(rbox(17.9, 0.4, 8.9, 0.12), c, { p: [0, 3.75, -0.3] });
    k.add(rbox(9.6, 3.2, 6.4, 0.25, 2), c, { p: [-3.1, 5.5, -0.9], top: lt(c, 0.25) }); k.add(rbox(10, 0.35, 6.8, 0.1), WHITE, { p: [-3.1, 7.2, -0.9] });
    for (let i = 0; i < 5; i++) { const x = -6.7 + i * 1.8; k.add(box(1.45, 1.9, 0.08), GLASS, { p: [x, 5.5, 2.34], top: GLASS2, glow: -1, gloss: 1 }); h.lit(x, 5.5, 2.4, 1.3, 1.75); }
    for (const x of [-6.8, -4.4, 4.4, 6.8]) { k.add(box(2, 2.2, 0.08), GLASS, { p: [x, 1.95, 3.92], top: GLASS2, glow: -1, gloss: 1 }); k.add(box(0.07, 2.2, 0.1), WHITE, { p: [x, 1.95, 3.95] }); h.lit(x, 1.95, 3.98, 1.8, 2); }
    h.door(0, 3.92, 2, 2.6, '#38b6c8', {});
    for (const f of [1, 3]) h.on(f, -0.3, 1.9, 8.72, () => { k.add(rbox(5.6, 2.2, 0.2, 0.08), '#2f3550'); for (let i = 0; i < 4; i++) for (let j = 0; j < 5; j++) k.add(box(0.7, 0.14, 0.06), '#59607e', { p: [-1.95 + i * 1.3, -0.8 + j * 0.4, 0.12] }); for (let i = 0; i < 4; i++) for (let j = 0; j < 5; j++) k.add(box(0.12, 0.1, 0.06), (i + j) % 3 ? '#7dffb0' : '#ffd23f', { p: [-1.68 + i * 1.3, -0.8 + j * 0.4, 0.16], glow: 1.4 }); });
    k.add(cyl(0.09, 0.14, 4.2, 7), '#59607e', { p: [-6.6, 9.4, -2.6] }); for (const y of [10.2, 11.1]) k.add(torus(0.5 - (y - 10.2) * 0.18, 0.05, 5, 16), '#59607e', { p: [-6.6, y, -2.6], r: [PI / 2, 0, 0] }); k.add(ball(8, 6), '#ff4438', { p: [-6.6, 11.6, -2.6], s: 0.22, glow: 2 });
    h.skylight(-1.6, 7.3, -0.6, 2.4, 1.6); h.ac(-4.4, 7.3, -0.6); h.garden(6.4, 3.9, 2, 2.8, 1.6); h.ac(7, 3.9, -2.8);
    k.add(puck(1.4, 0.4, 0.12, 18), WHITE, { p: [4.6, 3.95, -1.4] }); k.add(cyl(0.3, 0.45, 2, 9), '#59607e', { p: [4.6, 5.2, -1.4] });
    h.terrace(p, c, '#d3d8ea');
    const r = new Kit(); // dish facing +z and up
    r.add(lathe([[0.01, -0.35], [1.1, -0.15], [2, 0.3], [2.55, 0.95], [2.7, 1], [2.45, 1.05], [1.9, 0.55], [1, 0.12], [0.01, -0.05]], 28), WHITE, { gloss: 0.5 }); r.add(torus(2.62, 0.12, 6, 30), c, { p: [0, 1, 0], r: [PI / 2, 0, 0], glow: 0.4 });
    r.add(tube([[0, 0, 0], [0, 1.7, 0]], 0.09, 1, 6), '#59607e'); r.add(ball(10, 8), '#ff6b5e', { p: [0, 1.75, 0], s: 0.34, glow: 1 }); r.add(puck(0.9, 0.15, 0.05, 16), c, { p: [0, -0.3, 0], glow: 0.3 });
    return { kit: r, at: [4.6, 6.6, -1.4], tilt: 0.72, move: (o, t, b) => { o.rotation.y = Math.sin(t * (0.3 + b * 0.1)) * 0.9; o.rotation.x = 0.72 + Math.sin(t * 0.7) * 0.08; } };
  },
  procurement(k, h, p) { // a warehouse with a saw-tooth roof, crates and a little crane
    const c = p.color, wall = '#f6e2bf';
    k.add(rbox(14.6, 4.8, 8.4, 0.2, 2), wall, { p: [-1.5, 2.4, -0.3], top: '#fcf0d8' }); k.add(rbox(15, 0.5, 8.8, 0.12), dk(c, 0.3), { p: [-1.5, 0.22, -0.3] }); k.add(rbox(15, 0.4, 8.8, 0.12), c, { p: [-1.5, 4.85, -0.3] });
    for (let i = 0; i < 3; i++) { const x = -6.4 + i * 4.9; k.add(extrude('saw', (s) => { s.moveTo(-2.4, 0); s.lineTo(2.4, 0); s.lineTo(-2.4, 2.5); }, 8, 0.06), c, { p: [x, 5.05, -0.3], top: lt(c, 0.3) }); k.add(box(0.1, 1.8, 7.2), GLASS, { p: [x - 2.45, 6.1, -0.3], glow: -1, gloss: 1, top: GLASS2 }); }
    for (const x of [-6.2, 3.2]) { h.win(0, x, 2.3, 3.92, 1.6, 1.6, { box: true }); }
    for (const x of [-3, 0.1]) { k.add(rbox(2.7, 3.1, 0.2, 0.08), WHITE, { p: [x, 1.65, 3.92] }); for (let i = 0; i < 6; i++) k.add(rbox(2.4, 0.4, 0.12, 0.04), i % 2 ? '#8b93ad' : '#a7aec6', { p: [x, 0.4 + i * 0.44, 4.02] }); k.add(box(2.5, 0.22, 0.1), '#ffcf45', { p: [x, 3.3, 4.04] }); }
    for (const x of [-7, -3.6, -0.2]) h.win(0, x, 4.1, 3.92, 0.9, 0.7); 
    for (const f of [3]) for (const x of [-2, 1.4]) h.win(f, x, 2.4, 8.92, 1.6, 1.6, { box: true });
    const crate = (x, y, z, s, ry = 0) => k.at(x, y, z, ry, () => { k.add(rbox(s, s, s, 0.05), '#d9a25c', { p: [0, s / 2, 0] }); for (const q of [-1, 1]) { k.add(box(s * 1.02, s * 0.12, s * 1.02), '#a5713a', { p: [0, s / 2 + q * s * 0.38, 0] }); } k.add(box(s * 0.14, s * 0.9, s * 1.03), '#a5713a', { p: [0, s / 2, 0], r: [0, 0, 0.7] }); });
    crate(6.9, 0, 0.6, 1.9, 0.2); crate(6.7, 0, -2, 1.9, -0.1); crate(7, 1.9, -0.5, 1.6, 0.5); crate(7.3, 0, 2.9, 1.2, -0.3);
    k.add(cyl(0.22, 0.3, 9.6, 8), '#ffcf45', { p: [7.6, 4.8, -3.4] }); k.add(rbox(0.3, 0.3, 4.4, 0.08), '#ffcf45', { p: [7.6, 9.5, -1.4] }); k.add(rbox(1, 0.8, 1, 0.1), '#59607e', { p: [7.6, 9.2, -3.6] });
    h.terrace(p, c, '#e8cfa4');
    const r = new Kit(); // the parcel on the crane hook
    r.add(cyl(0.05, 0.05, 2.6, 5), '#3a3556', { p: [0, -1.3, 0] }); r.add(torus(0.2, 0.07, 5, 10, PI * 1.5), '#59607e', { p: [0, -2.65, 0] });
    for (const s of [-1, 1]) r.add(tube([[0, -2.8, 0], [s * 0.95, -3.45, 0]], 0.035, 1, 5), '#3a3556');
    r.add(rbox(2.2, 1.8, 2, 0.12), '#e3ad66', { p: [0, -4.3, 0], glow: 0.25 }); r.add(box(2.26, 0.3, 2.06), '#fff0c8', { p: [0, -4.3, 0], glow: 0.3 }); r.add(box(0.34, 1.86, 2.06), '#fff0c8', { p: [0, -4.3, 0], glow: 0.3 });
    return { kit: r, at: [7.6, 9.4, 0.6], move: (o, t, b) => { o.rotation.z = Math.sin(t * 1.1) * 0.08 * (1 + b * 0.5); o.rotation.x = Math.sin(t * 0.83) * 0.05; } };
  },
  inventory(k, h, p) { // a stockroom: open racking full of boxes between two round silos, a barcode on top
    const c = p.color, wall = '#d9f2ec', boxes = ['#d9a25c', '#e3ad66', '#c98f52', '#f2c27a'];
    for (const s of [-1, 1]) { k.add(cyl(2.3, 2.3, 7.4, 18), wall, { p: [s * 6.5, 3.7, -0.6], top: '#f2fffb' }); for (const y of [1.4, 4, 6.6]) k.add(torus(2.33, 0.14, 5, 26), c, { p: [s * 6.5, y, -0.6], r: [PI / 2, 0, 0] }); k.add(dome(20, 7, PI / 2), c, { p: [s * 6.5, 7.4, -0.6], s: [2.45, 1.5, 2.45], top: lt(c, 0.3) }); k.add(ball(8, 6), '#ffcf45', { p: [s * 6.5, 9, -0.6], s: 0.24, glow: 0.6 }); h.win(0, s * 6.5, 2.6, 1.8, 0.9, 1.3, {}); }
    k.add(rbox(9.4, 5, 6, 0.2, 2), wall, { p: [0, 2.5, -1.5] }); k.add(rbox(17.4, 0.5, 8.4, 0.14), dk(c, 0.3), { p: [0, 0.22, -0.4] });
    k.add(rbox(9.8, 0.45, 7.8, 0.14), c, { p: [0, 5.2, -0.6], top: lt(c, 0.2) });
    for (const x of [-4.6, -1.55, 1.55, 4.6]) k.add(rbox(0.22, 5, 0.22, 0.05), '#ff9a3d', { p: [x, 2.5, 3.1] });
    for (const y of [1.7, 3.4]) k.add(rbox(9.4, 0.18, 1.7, 0.05), '#ff9a3d', { p: [0, y, 2.35] });
    for (let row = 0; row < 3; row++) for (let i = 0; i < 9; i++) { const x = -4.1 + i * 1.02, y = [0.5, 1.8, 3.5][row]; if (row === 0 && Math.abs(x) < 1.3) continue; if ((i * 7 + row * 3) % 9 === 4) continue; const sz = 0.62 + ((i + row) % 3) * 0.14; k.add(rbox(0.86, sz, 0.9, 0.05), boxes[(i + row * 2) % 4], { p: [x, y + sz / 2, 2.35] }); k.add(box(0.3, 0.18, 0.03), '#ffffff', { p: [x, y + sz / 2, 2.82] }); }
    h.door(0, 1.6, 1.8, 1.55, '#38b6c8', { double: false });
    for (const x of [-3, 3]) h.lit(x, 4.45, 3.0, 2.6, 0.55);
    for (const f of [1, 3]) h.win(f, -0.3, 2.6, 8.85, 1.4, 1.5, { box: true });
    h.terrace(p, c, '#cfe8dd');
    for (const x of [-3.4, -1.4, 1.4, 3.4]) k.add(cyl(0.1, 0.1, 0.9, 6), '#59607e', { p: [x, 5.8, 0.6] });
    k.add(rbox(8, 3.2, 0.35, 0.14, 2), '#2f3550', { p: [0, 7.8, 0.6] }); k.add(rbox(7.5, 2.75, 0.1, 0.05), WHITE, { p: [0, 7.8, 0.8], glow: 0.3 });
    { let x = -3.3; const w = [0.14, 0.3, 0.1, 0.22, 0.1, 0.36, 0.14, 0.1, 0.28, 0.12, 0.3, 0.1, 0.2, 0.14, 0.34, 0.1, 0.22, 0.12]; for (let i = 0; x < 3.25; i++) { const d = w[i % w.length]; k.add(box(d, 1.9, 0.06), '#2a2c3d', { p: [x + d / 2, 7.95, 0.88] }); x += d + 0.17; } for (let i = 0; i < 9; i++) k.add(box(0.2, 0.3, 0.05), '#2a2c3d', { p: [-2.4 + i * 0.6, 6.65, 0.87] }); }
    const r = new Kit(); // the scanner's red line
    r.add(rbox(0.14, 2.6, 0.08, 0.03), '#ff3b3b', { glow: 1.6 }); r.add(rbox(0.5, 0.3, 0.3, 0.08), '#2f3550', { p: [0, 1.5, 0] }); r.add(ball(8, 6), '#ff3b3b', { p: [0, 1.5, 0.18], s: 0.11, glow: 2 });
    return { kit: r, at: [0, 7.9, 1.02], move: (o, t, b) => { o.position.x = Math.sin(t * (1.1 + b * 0.4)) * 3.4; } };
  },
  operations(k, h, p) { // the control room: a low block with a lookout, a giant checklist and turning cogs
    const c = p.color, wall = '#e4e9f0';
    k.add(rbox(17.4, 4.2, 8.4, 0.9, 2), wall, { p: [0, 2.1, -0.3], top: '#f4f7fb' }); k.add(rbox(17.8, 0.5, 8.8, 0.18), dk(c, 0.3), { p: [0, 0.22, -0.3] }); k.add(rbox(17.9, 0.55, 8.9, 0.24, 2), c, { p: [0, 4.4, -0.3], top: lt(c, 0.2) });
    for (let i = 0; i < 17; i++) k.add(box(0.55, 0.3, 0.05), i % 2 ? '#2a2c3d' : '#ffcf45', { p: [-8 + i, 4.4, 4.19], r: [0, 0, -0.5] });
    for (const x of [-6.8, -4.6, 4.6, 6.8]) h.win(0, x, 2.3, 3.92, 1.6, 1.7, {});
    h.door(0, 3.92, 2.2, 2.7, '#ff8a3c', {});
    for (const f of [1, 3]) for (const x of [-2, 1.4]) h.win(f, x, 2.3, 8.72, 1.5, 1.5, {});
    // the lookout
    k.add(cyl(2.5, 2.9, 2.6, 8), c, { p: [4.8, 5.9, -0.8] }); k.add(cyl(2.75, 2.45, 1.2, 8), GLASS, { p: [4.8, 7.8, -0.8], glow: -1.1, gloss: 1, top: GLASS2 }); k.add(cyl(3, 3, 0.4, 8), WHITE, { p: [4.8, 8.6, -0.8] }); k.add(dome(16, 5, PI / 2), '#ff8a3c', { p: [4.8, 8.75, -0.8], s: [1.4, 0.8, 1.4] });
    // the checklist, ticked line by line
    k.at(-4.2, 4.6, -0.6, 0.12, () => { for (const s of [-1, 1]) k.add(cyl(0.14, 0.14, 1.2, 6), '#59607e', { p: [s * 1.6, 0.5, 0] }); k.add(rbox(4.6, 5, 0.3, 0.14, 2), '#a9662f', { p: [0, 3.3, 0], r: [-0.12, 0, 0] }); k.add(rbox(4.1, 4.4, 0.1, 0.05), WHITE, { p: [0, 3.25, 0.2], r: [-0.12, 0, 0], glow: 0.3 }); k.add(rbox(1.4, 0.5, 0.4, 0.14), '#59607e', { p: [0, 5.75, -0.28] });
      for (let i = 0; i < 4; i++) { const y = 4.65 - i * 0.95, z = 0.29 - (y - 3.3) * 0.12; k.add(rbox(0.6, 0.6, 0.06, 0.04), i < 3 ? '#2fae7d' : '#d5dbe8', { p: [-1.35, y, z], glow: i < 3 ? 0.4 : 0 }); if (i < 3) { k.add(box(0.14, 0.3, 0.05), WHITE, { p: [-1.47, y - 0.05, z + 0.05], r: [0, 0, 0.7] }); k.add(box(0.14, 0.46, 0.05), WHITE, { p: [-1.25, y + 0.02, z + 0.05], r: [0, 0, -0.6] }); } k.add(box(2.1 - (i % 2) * 0.4, 0.22, 0.05), '#8fa0bb', { p: [0.45 - (i % 2) * 0.2, y, z] }); } });
    h.garden(0.6, 4.7, 1.8, 3, 1.6); h.ac(1, 4.7, -2.8);
    h.terrace(p, c, '#d9dee6');
    const cog = (r, col, teeth) => { const q = new Kit(); q.add(torus(r, r * 0.22, 8, 24), col, { gloss: 0.6, glow: 0.25 }); for (let i = 0; i < teeth; i++) { const a = i / teeth * PI * 2; q.add(rbox(r * 0.3, r * 0.34, r * 0.4, 0.06), col, { p: [Math.cos(a) * r * 1.3, Math.sin(a) * r * 1.3, 0], r: [0, 0, a + PI / 2], glow: 0.25 }); } for (let i = 0; i < 3; i++) q.add(rbox(r * 1.9, r * 0.16, r * 0.16, 0.04), col, { r: [0, 0, i * PI / 3] }); q.add(ball(10, 8), '#2f3550', { s: r * 0.24 }); return q; };
    const r = cog(1.35, '#ffb13d', 9);
    k.add(cyl(0.14, 0.14, 2.6, 7), '#59607e', { p: [0.8, 5.9, 1.4] });
    return { kit: r, at: [0.8, 7.5, 1.4], move: (o, t, b) => { o.rotation.z = t * (0.6 + b * 0.5); } };
  },
};
// where the name boards hang: [x, y, z, width, face 0 front 1 right 3 left, tilt]
const SIGNS = {
  finance: [[0, 5.35, 4.78, 6.4, 0]], townhall: [[0, 6.62, 4.5, 5.2, 0]], sales: [[0, 5.55, 4.2, 6.6, 0]],
  invoice: [[0, 6.95, 4.1, 6.4, 0], [-0.3, 6.95, 8.7, 6, 3]], hr: [[0, 3.95, 4.55, 3.4, 0], [-0.4, 4.35, 8.6, 4, 3]],
  frontdesk: [[0, 5.65, 4.35, 7, 0], [-0.3, 6.2, 8.8, 6, 3]], marketing: [[-3.4, 5.9, 4.25, 7, 0], [0.3, 4.75, 8.9, 6, 1]],
  reports: [[0, 5.35, 4.25, 6.6, 0], [0.3, 5.75, 8.8, 6, 1]], skyport: [[-4.9, 4.2, 4.25, 6, 0], [0.3, 3.4, 8.95, 6, 1]],
  support: [[0, 6.35, 4.55, 6, 0]], legal: [[0, 4.3, 4.55, 6.2, 0]], it: [[0, 3.6, 4.4, 5.2, 0]], procurement: [[-1.5, 5.3, 4.25, 8, 0]], inventory: [[0, 5.3, 3.5, 6.6, 0]], operations: [[0, 3.75, 4.3, 6.6, 0]],
};

function signAtlas() {
  const c = document.createElement('canvas'); c.width = 1024; c.height = 160 * PLACES.length; const g = c.getContext('2d'), t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  const paint = () => { PLACES.forEach((p, i) => { const y = i * 160; g.fillStyle = '#fffaf0'; g.fillRect(0, y, 1024, 160); g.fillStyle = p.color; g.fillRect(0, y, 1024, 160); g.fillStyle = '#fffaf0'; g.beginPath(); g.roundRect(12, y + 12, 1000, 136, 46); g.fill(); g.fillStyle = mix(p.color, '#241a3a', 0.35); g.textAlign = 'center'; g.textBaseline = 'middle'; g.font = '700 112px Fredoka, "Baloo 2", "Trebuchet MS", sans-serif'; g.fillText(p.name, 512, y + 86, 940); }); t.needsUpdate = true; };
  paint(); try { document.fonts?.load('700 112px Fredoka').then(paint, () => {}); } catch { /* fallback font stays */ }
  return t;
}

/** A little parcel hut with a flag, its shelf facing the same way as the house. Drawn in the house's space. */
function post(k, x, z, c) {
  k.at(x, 0, z, 0, () => {
    k.add(rbox(2.1, 0.14, 2.3, 0.05), '#d9bd84', { p: [0, 0.06, 0] });
    k.add(rbox(1.8, 2.1, 0.16, 0.05), '#fff4df', { p: [0, 1.15, -0.75] }); for (const s of [-1, 1]) k.add(rbox(0.16, 2.1, 1.5, 0.05), '#fff4df', { p: [s * 0.86, 1.15, -0.05] });
    k.add(rbox(1.66, 0.1, 1.2, 0.03), WOOD, { p: [0, 1.25, -0.12] }); k.add(rbox(1.66, 0.1, 1.3, 0.03), WOOD, { p: [0, 0.5, -0.05] });
    k.add(extrude('postroof', (s) => { s.moveTo(-1.2, 0); s.lineTo(1.2, 0); s.lineTo(0, 0.85); }, 2.1, 0.06), c, { p: [0, 2.2, -0.05], top: lt(c, 0.25) });
    k.add(rbox(1.1, 0.3, 0.1, 0.04), WHITE, { p: [0, 2.42, 1.02], glow: 0.3 }); k.add(box(0.34, 0.2, 0.04), '#c9793f', { p: [0, 2.43, 1.09] });
    k.add(cyl(0.05, 0.05, 2.2, 6), '#59607e', { p: [-0.86, 3.3, -0.05] }); k.add(extrude('postflag', (s) => { s.moveTo(0, 0); s.lineTo(0.95, -0.28); s.lineTo(0, -0.58); }, 0.05, 0.01), c, { p: [-0.83, 4.36, -0.05], sway: 0.06, glow: 0.25 });
  });
}
const PARCELS = 6; // shown per shelf
const PARCEL_COLORS = { new: '#d9a25c', accepted: '#57c08a', returned: '#ff6b5e' };
function parcelGeometry() { const k = new Kit(); k.add(rbox(0.46, 0.4, 0.42, 0.04), '#ffffff', { p: [0, 0.2, 0] }); k.add(box(0.1, 0.41, 0.43), '#fff6dc', { p: [0, 0.2, 0] }); k.add(box(0.47, 0.41, 0.08), '#fff6dc', { p: [0, 0.2, 0] }); return k.build(); }

function busyTexture() {
  const c = document.createElement('canvas'); c.width = 256; c.height = 96; const g = c.getContext('2d'), t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
  const paint = () => { g.clearRect(0, 0, 256, 96); g.fillStyle = '#2c2a3b'; g.beginPath(); g.roundRect(2, 2, 252, 92, 46); g.fill(); g.fillStyle = '#ffd23f'; g.beginPath(); g.arc(48, 48, 18, 0, 7); g.fill(); g.fillStyle = '#fffaf0'; g.textAlign = 'left'; g.textBaseline = 'middle'; g.font = '700 56px Fredoka, "Baloo 2", "Trebuchet MS", sans-serif'; g.fillText('Busy', 86, 52); t.needsUpdate = true; };
  paint(); try { document.fonts?.load('700 56px Fredoka').then(paint, () => {}); } catch { /* fallback font stays */ }
  return t;
}

export function createBuildings(scene, ctx) {
  const moving = [], pos = [], uv = [], idx = [], nor = [], v = new THREE.Vector3(), busy = {}; let clock = null; const smokes = [];
  const posts = {}, postKit = new Kit(); postKit.minShadow = 0.4;
  const doors = {}, fronts = {}; // where the doors and the name boards are, for season.js
  const panes = [], paneAt = {}, signAt = {}, bodies = {}, boards = {}, closed = new Set();
  PLACES.forEach((p, pi) => {
    const k = new Kit(); k.minShadow = 0.9; const lights = [], rnd = rng(pi * 31 + 5), h = helpers(k, rnd, lights), piece = HOUSE[p.id](k, h, p); doors[p.id] = h.at; { const [x, , , w] = SIGNS[p.id][0]; fronts[p.id] = [x, w]; }
    // name boards
    const firstBoard = pos.length;
    for (const [x, y, z, w, f] of SIGNS[p.id]) {
      const ht = w * 0.17, tilt = -0.22;
      h.on(f, x, y, z, () => { k.add(rbox(w + 0.3, ht + 0.3, 0.24, 0.1, 2), p.color, { r: [tilt, 0, 0], glow: 0.25 }); });
      const r = [0, PI / 2, PI, -PI / 2][f], cr = Math.cos(r), sr = Math.sin(r), base = pos.length / 3;
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const ly = sy * ht / 2, lx = x + sx * w / 2, lz = z + 0.135 * Math.cos(tilt) + ly * Math.sin(tilt), yy = y + ly * Math.cos(tilt) - 0.135 * Math.sin(tilt); toWorld(p, lx * cr + lz * sr, yy, -lx * sr + lz * cr, v); pos.push(v.x, v.y, v.z); toWorld({ x: 0, z: 0, ry: p.ry }, sr, 0, cr, v); nor.push(v.x, 0.2, v.z); uv.push(sx < 0 ? 0 : 1, 1 - (pi + (sy < 0 ? 1 : 0)) / PLACES.length); }
      idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
    boards[p.id] = [firstBoard, pos.length];
    // each house has its own material, so its windows glow at night only while someone works there
    const material = litMaterial(), m = k.mesh({ material }); m.position.set(p.x, 0, p.z); m.rotation.y = p.ry; m.updateMatrixWorld(); m.matrixAutoUpdate = false; m.name = p.id; scene.add(m); bodies[p.id] = material;
    paneAt[p.id] = [panes.length, lights.length]; for (const l of lights) panes.push(l.premultiply(m.matrixWorld));
    { const [x, y, z] = SIGNS[p.id][0]; signAt[p.id] = { pos: toWorld(p, x, y + 2.3, z + 0.8), ry: p.ry }; }
    if (piece) {
      const g = new THREE.Group(); g.position.copy(m.position); g.rotation.y = p.ry; const o = piece.kit.mesh({ cast: !!piece.clock || p.id === 'finance' || p.id === 'hr' }); o.position.set(...piece.at); o.rotation.set(piece.tilt || 0, piece.ry || 0, 0, 'YXZ'); g.add(o); scene.add(g); moving.push({ o, move: piece.move, id: p.id, material });
      if (piece.clock) { const hk = new Kit(); hk.add(rbox(0.16, 0.95, 0.06, 0.02), '#3a3556', { p: [0, 0.38, 0] }); const mk = new Kit(); mk.add(rbox(0.11, 1.35, 0.06, 0.02), '#3a3556', { p: [0, 0.55, 0.05] }); mk.add(ball(8, 6), '#ff5f52', { p: [0, 0, 0.06], s: [0.14, 0.14, 0.08] }); clock = { h: hk.mesh({ cast: false }), m: mk.mesh({ cast: false }) }; for (const q of [clock.h, clock.m]) { q.position.set(...piece.clock); g.add(q); } }
      if (piece.smoke) smokes.push(toWorld(p, ...piece.smoke));
    }
    if (POSTS[p.id]) {
      const q = postAt(p); postKit.at(p.x, 0, p.z, p.ry, () => post(postKit, q.x, q.z, p.color));
      posts[p.id] = { id: p.id, ry: p.ry, stand: toWorld(p, q.x, 0, q.z + 2.3), slot: (i) => toWorld(p, q.x + (i % 3 - 1) * 0.5, i < 3 ? 1.3 : 0.55, q.z + (i < 3 ? 0.2 : 0.35)), states: [] };
      const c = toWorld(p, q.x, 0, q.z - 0.1); ctx.obstacles.push({ x: c.x, z: c.z, r: 1.15 }); ctx.shade(c.x, c.z, 1, 1, 0, 0.45, 1);
    }
    ctx.shade(p.x, p.z, p.ry ? 4.5 : p.w / 2, p.ry ? p.w / 2 : 4.5, 0, 0.55, 2.4);
    toWorld(p, 0, 0, 6.8, v); ctx.light(v.x, v.z, 5.5, '#ffc06a', 0.5); for (const x of deskXs(p.id)) { toWorld(p, x, 0, 6.6, v); ctx.light(v.x, v.z, 3.8, '#ffcf8a', 0.42); toWorld(p, x, 0, DESK_Z, v); ctx.shade(v.x, v.z, p.ry ? 0.4 : 0.9, p.ry ? 0.9 : 0.4, 0, 0.35, 0.8); ctx.obstacles.push({ x: v.x, z: v.z, r: 0.5 }); }
    busy[p.id] = 0;
  });
  const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); sg.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); sg.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); sg.setIndex(idx);
  const tex = signAtlas(), sm = new THREE.MeshLambertMaterial({ map: tex, emissiveMap: tex, emissive: '#ffffff', emissiveIntensity: 0 }), signs = new THREE.Mesh(sg, sm); signs.receiveShadow = true; scene.add(signs);
  scene.add(postKit.mesh());

  // one instanced mesh each for: lit windows of busy houses, their "Busy" signs, and the parcels on the shelves
  const HIDE = new THREE.Matrix4().makeScale(0, 0, 0), M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(0, 0, 0, 'YXZ'), S = new THREE.Vector3(), tint = new THREE.Color();
  const lamps = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: '#ffd873', transparent: true, opacity: 0.82, depthWrite: false, toneMapped: false }), panes.length);
  const flags = new THREE.InstancedMesh(new THREE.PlaneGeometry(2.7, 1.02), new THREE.MeshBasicMaterial({ map: busyTexture(), transparent: true, toneMapped: false, depthTest: false, depthWrite: false }), PLACES.length);
  const parcels = new THREE.InstancedMesh(parcelGeometry(), toy, PLACES.length * PARCELS);
  for (let i = 0; i < panes.length; i++) lamps.setMatrixAt(i, HIDE); for (let i = 0; i < PLACES.length; i++) flags.setMatrixAt(i, HIDE); for (let i = 0; i < parcels.count; i++) { parcels.setMatrixAt(i, HIDE); parcels.setColorAt(i, tint.set('#ffffff')); }
  lamps.frustumCulled = flags.frustumCulled = parcels.frustumCulled = false; lamps.renderOrder = 2; flags.renderOrder = 9; parcels.castShadow = false; scene.add(lamps, flags, parcels);
  const shown = {};
  function showBusy(id, on) {
    if (shown[id] === on) return; shown[id] = on; const [from, n] = paneAt[id];
    for (let i = from; i < from + n; i++) lamps.setMatrixAt(i, on ? panes[i] : HIDE); lamps.instanceMatrix.needsUpdate = true;
  }
  const allPos = sg.attributes.position, asBuilt = allPos.array.slice();
  const cur = {}; return {
    /** A house this person may not open (ADR-0083): grey, its name taken down, never lit. */
    setClosed(id, on) {
      if (!bodies[id] || closed.has(id) === on) return; on ? closed.add(id) : closed.delete(id);
      bodies[id].color.set(on ? '#8d8a99' : '#ffffff');
      const [from, to] = boards[id]; for (let i = from; i < to; i++) allPos.array[i] = on ? asBuilt[from + (i - from) % 3] : asBuilt[i]; allPos.needsUpdate = true;
      if (on) showBusy(id, false);
    },
    doors, fronts, smokes, posts, setBusy(id, n) { if (closed.has(id)) n = 0; busy[id] = n; showBusy(id, n > 0); },
    /** what lies on a shelf: a list of 'new' | 'accepted' | 'returned' */
    setParcels(id, states) {
      const post_ = posts[id], at = PLACES.findIndex((p) => p.id === id); if (!post_) return; post_.states = states.slice(0, PARCELS);
      for (let i = 0; i < PARCELS; i++) { const k = at * PARCELS + i, s = post_.states[i]; if (s) { M.compose(post_.slot(i), Q.setFromEuler(E.set(0, post_.ry + (i % 3 - 1) * 0.18, 0)), S.set(1, 1, 1)); parcels.setColorAt(k, tint.set(PARCEL_COLORS[s] || PARCEL_COLORS.new)); } else M.copy(HIDE); parcels.setMatrixAt(k, M); }
      parcels.instanceMatrix.needsUpdate = true; parcels.instanceColor.needsUpdate = true;
    },
    update(dt, time, night, hour, camera) {
      for (const m of moving) { cur[m.id] = (cur[m.id] || 0) + (Math.min(busy[m.id] || 0, 3) - (cur[m.id] || 0)) * Math.min(1, dt * 2); m.t = (m.t || 0) + dt * (1 + cur[m.id] * 0.3); m.move(m.o, m.t, 0); const u = m.material.userData.lit; u.value += ((closed.has(m.id) ? 0 : busy[m.id] ? 1.35 : 0.12 + 0.6 * U.uSnow.value) - u.value) * Math.min(1, dt * 3); }
      lamps.material.opacity = 0.62 + night * 0.3 + Math.sin(time * 2.4) * 0.05;
      PLACES.forEach((p, i) => { const s = signAt[p.id]; if (busy[p.id]) { const k = clamp(camera.position.distanceTo(s.pos) / 75, 0.75, 2); M.compose(v.copy(s.pos).setY(s.pos.y + Math.sin(time * 2.2 + i) * 0.1), camera.quaternion, S.set(k, k, 1)); } else M.copy(HIDE); flags.setMatrixAt(i, M); }); flags.instanceMatrix.needsUpdate = true;
      if (clock) { clock.m.rotation.z = -(hour % 1) * PI * 2; clock.h.rotation.z = -(hour % 12) / 12 * PI * 2; }
      sm.emissiveIntensity = 0.12 + night * 0.62;
    },
  };
}
