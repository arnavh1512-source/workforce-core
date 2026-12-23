// Who plays the owner's roles. These four are our own characters, drawn and named here. A skin (skins.js) may offer
// another look for a role; it must give the same things back: name, title, color, create() and two moves.
import * as THREE from 'three';
import { createChar } from './chars.js';
import { createSlime } from './slime.js';
import { ball, rbox, box, cyl, cone, torus, lathe, capsule } from '../../town/js/build.js';
import { toy } from '../../town/js/build.js';

const PI = Math.PI;
const bell = (u) => Math.sin(Math.min(1, Math.max(0, u)) * Math.PI);
const HAND = 0.39;

// ---- outfits, drawn on the shared bodies ---------------------------------------------------------------------------------
const jacket = (k, o, T) => { // short white training jacket with crimson edges over shirt and tie, wrapped hands
  const { B } = T, RED = '#c4123f';
  for (const s of [-1, 1]) {
    k.add(rbox(0.22, 0.56, 0.16, 0.07), '#fffaf2', { p: [s * 0.27, 0.99, 0.24], r: [-0.2, s * 0.45, s * -0.12], bone: B.torso });
    k.add(rbox(0.07, 0.6, 0.1, 0.02), RED, { p: [s * 0.16, 1.0, 0.33], r: [-0.3, s * 0.3, s * -0.16], bone: B.torso });
    k.add(ball(10, 8), '#fffaf2', { p: [s * 0.37, 1.1, 0], s: [0.21, 0.17, 0.21], bone: B.torso });
    for (let i = 0; i < 3; i++) k.add(cyl(0.135, 0.135, 0.055, 9), i === 1 ? RED : '#f4ead9', { p: [s * HAND, 0.51 + i * 0.075, 0.02], bone: s > 0 ? B.aLF : B.aRF });
  }
  k.add(lathe([[0.425, 0.66], [0.44, 0.74], [0.425, 0.8]], 16), RED, { s: [1, 1, 0.88], bone: B.torso });
};
const coat = (k, o, T) => { // long slate coat lined in sun yellow, and a slim glowing practice sword
  const { B } = T, C = '#4f6384', SUN = '#ffc93d';
  k.add(lathe([[0.62, 0.12], [0.52, 0.38], [0.43, 0.6], [0.425, 0.72]], 18), C, { s: [1, 1, 0.9], bone: B.hips, top: '#62779c' });
  k.add(lathe([[0.63, 0.1], [0.625, 0.16]], 18), SUN, { s: [1, 1, 0.9], bone: B.hips });
  for (const s of [-1, 1]) { k.add(rbox(0.2, 0.5, 0.14, 0.06), C, { p: [s * 0.3, 0.98, 0.22], r: [-0.2, s * 0.45, 0], bone: B.torso }); k.add(rbox(0.06, 0.5, 0.08, 0.02), SUN, { p: [s * 0.19, 1.0, 0.33], r: [-0.3, s * 0.3, s * -0.2], bone: B.torso }); k.add(ball(10, 8), C, { p: [s * 0.37, 1.09, 0], s: [0.2, 0.18, 0.22], bone: B.torso }); }
  // the practice sword is worn across the back, clear of body and arms
  k.add(rbox(0.11, 1.15, 0.05, 0.02), '#d9f6ff', { p: [0.02, 0.74, -0.52], r: [0, 0, -0.85], bone: B.torso, glow: 1.2 }); k.add(torus(0.11, 0.032, 5, 10), SUN, { p: [0.47, 1.14, -0.52], r: [PI / 2, 0, 0.72], bone: B.torso }); k.add(cyl(0.05, 0.05, 0.32, 7), '#6b3a2a', { p: [0.6, 1.25, -0.52], r: [0, 0, -0.85], bone: B.torso });
};
const cloak = (k, o, T) => { // midnight cloak with a high collar, constellations inside, gloves
  const { B } = T, N = '#1d1a4a', IN = '#3b2a80';
  // the cloak hangs behind the back in soft folds and never comes round through the body or the arms
  for (let i = -3; i <= 3; i++) { const a = i * 0.34, sx = Math.sin(a), cz = -Math.cos(a); k.add(capsule(0.1, 0.88, 3, 8), Math.abs(i) % 2 ? IN : N, { p: [sx * 0.53, 0.68, cz * 0.53], r: [-cz * -0.2, -a, sx * 0.2], s: [1.25, 1, 0.45], bone: B.torso }); }
  k.add(torus(0.3, 0.09, 6, 16), N, { p: [0, 1.17, -0.02], r: [PI / 2, 0, 0], s: [1.15, 1, 1], bone: B.torso });
  for (let i = 0; i < 12; i++) { const a = (i % 6 - 2.5) * 0.34; k.add(ball(5, 3), i % 3 ? '#ffffff' : '#ffe27a', { p: [Math.sin(a) * (0.66 - (i % 3) * 0.04), 0.38 + (i >> 1) * 0.11, -Math.cos(a) * (0.66 - (i % 3) * 0.04)], s: 0.03, bone: B.torso, glow: 1.6 }); }
  for (const s of [-1, 1]) { k.add(rbox(0.3, 0.62, 0.07, 0.03), N, { p: [s * 0.45, 1.3, -0.22], r: [-0.2, s * 0.75, s * -0.5], bone: B.torso }); k.add(rbox(0.2, 0.44, 0.04, 0.02), IN, { p: [s * 0.42, 1.3, -0.17], r: [-0.2, s * 0.75, s * -0.5], bone: B.torso }); k.add(ball(9, 7), '#2a2440', { p: [s * HAND, 0.46, 0.02], s: [0.135, 0.145, 0.145], bone: s > 0 ? B.aLF : B.aRF }); }
  k.add(ball(8, 6), '#ffe27a', { p: [0, 1.19, 0.25], s: 0.07, bone: B.torso, glow: 1 });
};

/** fx: herofx.js. burst(x, y, z, kind). flash(actor): speed lines. */
export function makeHeroes({ fx, burst, flash }) {
  const at = (a) => a.pos;
  const forward = (a) => [Math.sin(a.ry), Math.cos(a.ry)];
  const person = (spec) => () => createChar(spec);
  const hero = (h) => ({ ...h, create: h.create || person(h.spec) });
  return {
    owner: hero({ name: 'Ryo', title: 'You, the owner', color: '#e0214f',
      spec: { name: 'Ryo', hair: '#0f7f8c', streak: '#7ff6e0', cut: 'wind', skin: '#ffd3ac', shirt: '#24305e', tie: '#e0214f', pants: '#24305e', extra: jacket, scale: 1.62, fringe: [[-0.4, 2.16, 0.18], [-0.1, 2.2, 0.19], [0.22, 2.13, 0.2], [0.46, 2.1, 0.17]] },
      moves: {
        one: { name: 'Power up', seconds: 3.6, pose: 'cheer', start: (a) => flash(a), frame: (a, u, dt) => { const k = Math.min(1, u * 4) * Math.min(1, (1 - u) * 4); fx.aura(at(a), '#ffc21a', k, a.act.t); fx.aura(at(a), '#ff5a3c', k * 0.6, a.act.t + 0.4); fx.stones(at(a), k, a.act.t); if (Math.random() < dt * 5) burst(a.pos.x, 4.5, a.pos.z, 'sparkle'); } },
        two: { name: 'Victory hop', seconds: 2.4, pose: 'jump', start: (a) => burst(a.pos.x, 4.5, a.pos.z, 'confetti'), frame: (a, u) => fx.aura(at(a), '#3ff0d8', bell(u) * 0.55, a.act.t) },
      } }),
    trainer: hero({ name: 'Kaito', title: 'Trainer, your second', color: '#3f5c8c',
      spec: { name: 'Kaito', hair: '#b8622e', cut: 'tail', skin: '#ffe3cd', shirt: '#eef2ff', tie: '#ffc93d', pants: '#2c3350', extra: coat, scale: 1.45, fringe: [[-0.45, 2.02, 0.18], [-0.16, 2.2, 0.18], [0.3, 2.22, 0.18], [0.5, 1.98, 0.15]] },
      moves: {
        one: { name: 'Quick step', seconds: 2, pose: 'run', frame: (a, u) => { const [x, z] = forward(a); fx.ghosts(at(a), x, z, '#7fb8ff', bell(u)); } },
        two: { name: 'Clean slash', seconds: 1.6, pose: 'wave', frame: (a, u) => { fx.slash(at(a), a.ry, Math.min(1, u * 1.5)); if (u > 0.35 && u < 0.4) burst(a.pos.x, 3.2, a.pos.z, 'sparkle'); } },
      } }),
    feedback: hero({ name: 'Noct', title: 'Feedback Agent', color: '#5a3aa8',
      spec: { name: 'Noct', hair: '#b9a8f0', cut: 'veil', skin: '#ffe3cd', shirt: '#efeaff', tie: '#7a3fe0', pants: '#1d1a4a', shoes: '#1d1a4a', extra: cloak, scale: 1.42, fringe: [[-0.46, 2.14, 0.17], [-0.2, 2.24, 0.17], [0.05, 2.2, 0.18]] },
      moves: {
        one: { name: 'Finger snap', seconds: 1.4, pose: 'wave', frame: (a, u) => { if (u > 0.3 && !a.act.done) { a.act.done = true; burst(a.pos.x, 4, a.pos.z, 'sparkle'); } fx.swirl(at(a), u * 0.9, a.act.t); } },
        two: { name: 'Shadow bow', seconds: 2.6, pose: 'think', frame: (a, u) => fx.swirl(at(a), u, a.act.t) },
      } }),
    pay: hero({ name: 'Kin', title: 'Payments keeper', color: '#d99a00',
      spec: { name: 'Kin', hair: '#ffcb1f', cut: 'twin', skin: '#ffe3cd', shirt: '#108a60', tie: '#ffd23d', skirt: '#0a5741', ribbon: '#0fae78', scale: 1.4 },
      moves: {
        one: { name: 'Coin shower', seconds: 2.2, pose: 'dance', frame: (a, u, dt) => { if (Math.random() < dt * 9) burst(a.pos.x, 4.5, a.pos.z, 'sparkle'); fx.aura(at(a), '#ffd23d', bell(u) * 0.4, a.act.t); } },
        two: { name: 'Stamp it paid', seconds: 1.6, pose: 'cheer', start: (a) => burst(a.pos.x, 4, a.pos.z, 'confetti') },
      } }),
    companion: hero({ name: 'Mochi', title: 'Your companion', color: '#23a878',
      create: () => createSlime({ material: toy, size: 1.35 }),
      moves: {
        one: { name: 'Big bounce', seconds: 2, pose: 'jump', frame: (a, u, dt) => { if (Math.random() < dt * 4) burst(a.pos.x, 2.5, a.pos.z, 'sparkle'); } },
        two: { name: 'Wobble', seconds: 1.5, pose: 'startled' },
      } }),
  };
}
