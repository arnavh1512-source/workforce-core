// The anime cast. Bodies, poses and props come from the town's people.js; the face, hair and uniform are drawn here.
import * as THREE from 'three';
import { createPerson } from '../../town/js/people.js';
import { ball, rbox, cone, torus, capsule, lathe, extrude, puck } from '../../town/js/build.js';
import { toon } from './style.js';

const PI = Math.PI;
const mix = (a, b, t) => '#' + new THREE.Color(a).lerp(new THREE.Color(b), t).getHexString();
const dark = (c, k = 0.72) => mix(c, '#1c1040', 1 - k);
const lite = (c, k = 0.35) => mix(c, '#ffffff', k);
const INK = '#241440';

function face(k, o, T) {
  const { B, HEAD, onHead } = T, h = B.head, skin = o.skin, s0 = o.style, iris = s0.eyes;
  k.add(ball(24, 16), skin, { p: [0, HEAD.cy, 0], s: [HEAD.x, HEAD.y, HEAD.z], bone: h });
  k.add(ball(14, 9), skin, { p: [0, 1.53, 0.14], s: [0.4, 0.3, 0.45], bone: h }); // small pointed chin
  for (const s of [-1, 1]) k.add(ball(8, 6), mix(skin, '#ff7a6b', 0.14), { p: [s * 0.68, 1.76, -0.02], s: [0.09, 0.14, 0.1], bone: h });
  // one flat layer of an eye, lying on the face
  const disc = (s, dx, dy, rx, ry, out, c, more = {}) => { const x = s * 0.275 + dx, y = 1.775 + dy; k.add(ball(12, 8), c, { p: [x, y, onHead(x, y, out)], r: [0, s * 0.4, 0], s: [rx, ry, 0.022], bone: B.eyes, ...more }); };
  for (const s of [-1, 1]) {
    disc(s, 0, 0, 0.158, 0.19, 0.0, '#ffffff', { glow: 0.12 });
    disc(s, -s * 0.012, -0.012, 0.118, 0.172, 0.014, lite(iris, 0.28), { top: dark(iris, 0.42), glow: 0.1 });
    disc(s, -s * 0.012, -0.004, 0.06, 0.096, 0.028, INK);
    disc(s, -0.048, 0.072, 0.047, 0.055, 0.044, '#ffffff', { glow: 0.5 });
    disc(s, 0.04, -0.088, 0.024, 0.024, 0.044, '#ffffff', { glow: 0.5 });
    // thick upper lash with a flick
    k.add(torus(0.158, 0.034, 5, 12, PI * 0.82), INK, { p: [s * 0.275, 1.8, onHead(0.275, 1.9, 0.045)], r: [-0.22, s * 0.4, PI * 0.09], s: [1.04, 1.1, 1], bone: B.eyes });
    k.add(cone(0.035, 0.13, 6), INK, { p: [s * 0.45, 1.9, onHead(0.45, 1.9, 0.035)], r: [0, s * 0.6, -s * 0.95], bone: B.eyes });
    k.add(torus(0.13, 0.036, 5, 10, PI), INK, { p: [s * 0.275, 1.745, onHead(0.275, 1.8, 0.045)], r: [-0.05, s * 0.4, 0], bone: B.arc }); // closed, happy
    k.add(ball(8, 5), '#ff7f96', { p: [s * 0.43, 1.6, onHead(0.43, 1.6, -0.006)], r: [0.22, s * 0.72, 0], s: [0.11, 0.05, 0.02], bone: h });
    k.add(capsule(0.021, 0.14, 2, 6), dark(s0.hair, 0.55), { p: [s * 0.27, 2.045, onHead(0.27, 2.045, 0.1)], r: [0.3, s * 0.36, PI / 2 - s * 0.13], bone: B.brow }); // drawn over the fringe
  }
  k.add(ball(6, 4), mix(skin, '#c8503c', 0.35), { p: [0, 1.66, onHead(0, 1.66, 0.012)], s: [0.026, 0.02, 0.02], bone: h });
  const mz = 0.605; // in front of the chin
  k.add(torus(0.082, 0.019, 5, 10, PI * 0.8), '#7a2038', { p: [0, 1.585, mz], r: [0.32, 0, PI * 1.1], bone: B.smile });
  k.add(ball(12, 8), '#8e1f3a', { p: [0, 1.53, mz - 0.012], s: [0.11, 0.095, 0.035], r: [0.3, 0, 0], bone: B.mouth });
  k.add(ball(8, 5), '#ff8b9b', { p: [0, 1.495, mz + 0.01], s: [0.068, 0.038, 0.022], r: [0.3, 0, 0], bone: B.mouth });
  if (s0.glasses) {
    for (const s of [-1, 1]) k.add(torus(0.2, 0.019, 5, 20), s0.glasses, { p: [s * 0.29, 1.77, onHead(0.29, 1.77, 0.085)], r: [0, s * 0.36, 0], s: [1.04, 0.96, 1], bone: h });
    k.add(capsule(0.016, 0.07, 2, 5), s0.glasses, { p: [0, 1.8, 0.74], r: [0, 0, PI / 2], bone: h });
  }
}

function hair(k, o, T) {
  const { B, HEAD, shell, onHead } = T, s0 = o.style, c = s0.hair, deep = dark(c, 0.8), top = lite(c, 0.18), h = B.head, style = s0.cut;
  k.add(shell(style === 'buzz' ? 'buzz' : 'plain'), deep, { p: [0, HEAD.cy, -0.02], s: [HEAD.x * 1.1, HEAD.y * 1.14, HEAD.z * 1.09], top: c, bone: h });
  // a pointed lock: fat end at (x,y,z), tip towards (tx,ty,tz)
  const v = new THREE.Vector3(), q = new THREE.Quaternion(), e = new THREE.Euler(), up = new THREE.Vector3(0, 1, 0);
  const lock = (a, b, r, flat = 0.5, col = c, bone = h) => {
    v.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]); const len = v.length(); q.setFromUnitVectors(up, v.normalize()); e.setFromQuaternion(q);
    k.add(cone(1, 1, 7), col, { p: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], r: [e.x, e.y, e.z], s: [r, len, r * flat], bone });
  };
  // fringe: chunky pointed locks over the forehead
  const fringe = s0.fringe || [[-0.46, 1.9, 0.19], [-0.24, 2.02, 0.2], [0.02, 1.96, 0.21], [0.27, 2.04, 0.2], [0.48, 1.92, 0.18]];
  for (const [x, tip, r] of fringe) lock([x * 0.72, 2.45, onHead(x * 0.72, 2.3, 0.0)], [x, tip, onHead(x, tip, 0.075)], r, 0.42);
  // side locks framing the face
  for (const s of [-1, 1]) lock([s * 0.62, 2.22, 0.2], [s * 0.64, ['short', 'boss', 'spike', 'wind', 'tail'].includes(style) ? 1.74 : 1.28, 0.3], 0.16, 0.6);
  // the bright ring of light on top
  for (let i = -4; i <= 4; i++) { const a = i * 0.22, y = 2.4 + (i % 2) * 0.022; k.add(ball(6, 4), lite(c, 0.62), { p: [Math.sin(a) * 0.53, y, Math.cos(a) * 0.485 + 0.012], r: [-0.85, a, 0], s: [0.072, 0.026 + (i % 2 ? 0 : 0.014), 0.02], bone: h, glow: 0.15 }); }
  if (style === 'bob') {
    for (const s of [-1, 1]) { k.add(ball(12, 9), c, { p: [s * 0.58, 1.74, -0.08], s: [0.27, 0.5, 0.48], top, bone: h }); lock([s * 0.66, 1.72, 0.02], [s * 0.6, 1.24, 0.22], 0.17, 0.7); }
    k.add(ball(14, 10), deep, { p: [0, 1.8, -0.3], s: [0.72, 0.56, 0.5], bone: h });
  } else if (style === 'twin') {
    for (const s of [-1, 1]) {
      k.add(torus(0.13, 0.065, 6, 12), s0.ribbon || '#ff3f80', { p: [s * 0.72, 2.24, -0.14], r: [0, PI / 2, s * 0.5], bone: h });
      for (const sg of [-1, 1]) k.add(cone(0.14, 0.32, 6), s0.ribbon || '#ff3f80', { p: [s * 0.78 + sg * 0.12, 2.38, -0.1], r: [0, 0, sg * PI / 2 - s * 0.3], s: [1, 1, 0.45], bone: h });
      k.add(ball(12, 9), c, { p: [s * 0.95, 1.92, -0.18], s: [0.3, 0.44, 0.28], r: [0, 0, s * 0.42], top, bone: B.hair });
      lock([s * 1.02, 1.8, -0.18], [s * 1.2, 0.95, -0.05], 0.27, 0.75, c, B.hair); lock([s * 0.95, 1.76, -0.14], [s * 0.82, 1.14, 0.0], 0.18, 0.7, deep, B.hair);
    }
  } else if (style === 'spike') {
    for (const [x, y, z, tx, ty, tz, r] of [[0, 2.35, 0.2, 0.08, 3.12, 0.3, 0.24], [-0.28, 2.35, 0.1, -0.7, 2.98, 0.16, 0.23], [0.3, 2.35, 0.05, 0.82, 2.9, 0.06, 0.23], [-0.45, 2.2, -0.15, -1.12, 2.45, -0.2, 0.23], [0.45, 2.2, -0.15, 1.14, 2.4, -0.25, 0.23], [0, 2.4, -0.25, -0.18, 3.05, -0.5, 0.24], [-0.4, 1.95, -0.35, -0.98, 1.82, -0.55, 0.2], [0.4, 1.95, -0.35, 0.98, 1.8, -0.55, 0.2], [0, 2.1, -0.5, 0.15, 2.25, -1.15, 0.24]]) lock([x, y, z], [tx, ty, tz], r, 0.7, c, B.hair);
  } else if (style === 'pony') {
    k.add(torus(0.14, 0.07, 6, 12), s0.ribbon || '#ffd23d', { p: [0, 2.36, -0.56], r: [0.7, 0, 0], bone: h });
    k.add(ball(12, 9), c, { p: [0, 2.3, -0.84], s: [0.3, 0.34, 0.34], top, bone: B.hair }); lock([0, 2.3, -0.9], [0.16, 1.2, -1.12], 0.32, 0.75, c, B.hair);
  } else if (style === 'long') {
    k.add(ball(14, 10), deep, { p: [0, 1.7, -0.34], s: [0.76, 0.72, 0.44], bone: h });
    for (const x of [-0.45, -0.15, 0.15, 0.45]) lock([x, 1.7, -0.42], [x * 1.4, 0.82, -0.5], 0.26, 0.55, c, B.hair);
  } else if (style === 'boss') {
    lock([-0.25, 2.36, 0.34], [0.62, 2.34, 0.42], 0.24, 0.7); lock([-0.3, 2.46, 0.2], [0.55, 2.58, 0.1], 0.2, 0.7);
  } else if (style === 'wind') { // swept all one way by the wind, with one bright streak
    for (const [a, b, r, col] of [[[0.3, 2.36, 0.25], [-0.95, 2.62, 0.3], 0.26, c], [[0.35, 2.45, 0], [-0.85, 3.02, -0.05], 0.27, c], [[0.2, 2.48, -0.2], [-0.45, 3.12, -0.45], 0.25, c], [[0.4, 2.3, -0.3], [-0.2, 2.55, -1.15], 0.3, c], [[0.2, 2.5, 0.2], [-0.55, 2.9, 0.42], 0.15, s0.streak], [[0.45, 2.2, 0], [0.92, 2.5, -0.1], 0.2, c]]) lock(a, b, r, 0.62, col, B.hair);
    lock([0.2, 2.44, 0.45], [-0.5, 2.06, 0.66], 0.13, 0.4, s0.streak);
  } else if (style === 'tail') { // swept back and tied
    for (const x of [-0.34, 0, 0.34]) lock([x, 2.42, 0.34], [x * 1.3, 2.62, -0.62], 0.2, 0.55);
    k.add(torus(0.12, 0.06, 6, 12), '#ffd9a0', { p: [0, 2.14, -0.72], r: [0.3, 0, 0], bone: h });
    lock([0, 2.14, -0.76], [0.1, 1.2, -1.02], 0.2, 0.7, c, B.hair); lock([0, 2.14, -0.76], [-0.3, 1.45, -1.0], 0.13, 0.7, deep, B.hair);
  } else if (style === 'veil') { // smooth, one side falling over an eye
    lock([-0.1, 2.5, 0.42], [0.48, 1.52, 0.7], 0.3, 0.3); lock([-0.2, 2.46, 0.45], [0.66, 1.72, 0.55], 0.22, 0.3, lite(c, 0.2));
    k.add(ball(14, 10), deep, { p: [0, 1.82, -0.3], s: [0.72, 0.62, 0.48], bone: h });
    for (const s of [-1, 1]) lock([s * 0.55, 2.1, -0.25], [s * 0.66, 1.15, -0.2], 0.24, 0.6, c, B.hair);
  } else if (style === 'short') {
    for (const [x, tx, ty] of [[-0.2, -0.56, 2.72], [0.12, 0.2, 2.86], [0.34, 0.72, 2.6]]) lock([x, 2.34, 0], [tx, ty, -0.06], 0.2, 0.6);
    for (const s of [-1, 1]) lock([s * 0.5, 1.95, -0.3], [s * 0.82, 1.55, -0.36], 0.18, 0.6);
  }
}

/** School uniform: blazer in the wearer's colour, white shirt front, pleated skirt for some. */
function uniform(k, o, T) {
  const { B } = T, s0 = o.style, c = o.shirt;
  if (o.role !== 'boss') {
    k.add(extrude('wedge', (s) => { s.moveTo(-0.17, 0.27); s.lineTo(0.17, 0.27); s.lineTo(0, -0.24); }, 0.05, 0.012), '#ffffff', { p: [0, 0.98, 0.312], r: [-0.34, 0, 0], bone: B.torso });
    for (const s of [-1, 1]) k.add(rbox(0.09, 0.4, 0.04, 0.015), lite(c, 0.45), { p: [s * 0.14, 1.0, 0.33], r: [-0.34, s * 0.3, s * -0.34], bone: B.torso });
    k.add(puck(0.055, 0.03, 0.01, 8), '#ffd23d', { p: [0.21, 0.92, 0.3], r: [PI / 2 - 0.3, 0, 0], bone: B.torso, gloss: 0.6 });
  }
  s0.extra?.(k, o, T);
  if (s0.skirt) k.add(lathe([[0.55, 0.36], [0.5, 0.46], [0.43, 0.6], [0.4, 0.7]], 16), s0.skirt, { s: [1, 1, 0.9], bone: B.hips, top: lite(s0.skirt, 0.2) });
}

/** spec: {hair, cut, eyes, skin, shirt, tie, skirt?, glasses?, ribbon?, fringe?, role?, gear?, scale?} */
export function createChar(spec) {
  const style = { ...spec, material: toon, headScale: 1.17, draw(k, o, T) { face(k, o, T); hair(k, o, T); uniform(k, o, T); } };
  const p = createPerson({ role: spec.role || 'worker', hair: 'short', hairColor: spec.hair, skin: spec.skin, shirt: spec.shirt, tie: spec.tie, pants: spec.pants || '#2c2a5e', shoes: spec.shoes || '#3a2440', gear: spec.gear || [], accent: spec.accent || '#ffd23d', scale: spec.scale || 1, style });
  return p;
}

export const SKINS = ['#ffe3cd', '#ffd3ac', '#e0a476', '#a96e48'];
const HAIRS = ['#ff6fae', '#7a55ff', '#22c58a', '#3b2a66', '#ff9a2e', '#46c0ff', '#b8503a', '#f4f0ff', '#2a2438', '#ff5f6d'];
const EYES = ['#2f9bff', '#ff4f9c', '#12b886', '#8a5cff', '#e07a10', '#d9355a'];
const CUTS = ['twin', 'short', 'bob', 'spike', 'pony', 'long'];
const NAMES = ['Mio', 'Ren', 'Yuki', 'Sora', 'Nao', 'Hina', 'Kai', 'Rin', 'Aoi', 'Taro', 'Emi', 'Haru', 'Mei', 'Jun', 'Sana', 'Riku'];
/** The n-th feedback carrier, dressed in its company's colour. */
export function carrierSpec(n, color) {
  const cut = CUTS[(n * 5 + (n / 6 | 0)) % 6], girl = cut === 'twin' || cut === 'bob' || cut === 'long' || cut === 'pony';
  return { name: NAMES[n % NAMES.length], title: 'Feedback carrier', hair: HAIRS[(n * 3) % HAIRS.length], cut, eyes: EYES[(n * 5 + 2) % EYES.length], skin: SKINS[[0, 1, 0, 2, 1, 3][n % 6]], shirt: color, tie: n % 2 ? '#ffd23d' : '#ffffff', skirt: girl ? '#3a2f7a' : null, scale: 1.04, ribbon: color };
}
