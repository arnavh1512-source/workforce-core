// The people of the owner's town: the company town's characters, with the heroes' own hair drawn here.
import * as THREE from 'three';
import { createPerson } from '../../town/js/people.js';
import { ball, rbox, cone, torus, capsule, lathe, extrude, puck } from '../../town/js/build.js';

const PI = Math.PI;
const mix = (a, b, t) => '#' + new THREE.Color(a).lerp(new THREE.Color(b), t).getHexString();
const dark = (c, k = 0.72) => mix(c, '#1c1040', 1 - k);
const lite = (c, k = 0.35) => mix(c, '#ffffff', k);
/** A thick smooth lock, fat near the root and round at the tip, one unit long and wide. */
export const LOCK = () => lathe([[0.001, -0.52], [0.62, -0.47], [0.95, -0.3], [1, -0.1], [0.86, 0.14], [0.6, 0.33], [0.34, 0.45], [0.001, 0.52]], 12);

function hair(k, o, T) {
  const { B, HEAD, shell, onHead } = T, s0 = o.style, c = s0.colour, deep = dark(c, 0.8), top = lite(c, 0.18), h = B.head, style = s0.cut;
  k.add(shell(style === 'buzz' ? 'buzz' : 'plain'), deep, { p: [0, HEAD.cy, -0.02], s: [HEAD.x * 1.1, HEAD.y * 1.14, HEAD.z * 1.09], top: c, bone: h });
  // a pointed lock: fat end at (x,y,z), tip towards (tx,ty,tz)
  const v = new THREE.Vector3(), q = new THREE.Quaternion(), e = new THREE.Euler(), up = new THREE.Vector3(0, 1, 0);
  const lock = (a, b, r, flat = 0.5, col = c, bone = h) => {
    v.set(b[0] - a[0], b[1] - a[1], b[2] - a[2]); const len = v.length(); q.setFromUnitVectors(up, v.normalize()); e.setFromQuaternion(q);
    k.add(LOCK(), col, { p: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2], r: [e.x, e.y, e.z], s: [r, len, r * flat], bone, gloss: 0.2 });
  };
  // fringe: chunky pointed locks over the forehead
  const fringe = s0.fringe || [[-0.46, 1.9, 0.19], [-0.24, 2.02, 0.2], [0.02, 1.96, 0.21], [0.27, 2.04, 0.2], [0.48, 1.92, 0.18]];
  for (const [x, tip, r] of fringe) lock([x * 0.72, 2.45, onHead(x * 0.72, 2.3, 0.0)], [x, Math.max(2.1, tip), onHead(x, Math.max(2.1, tip), 0.075)], r, 0.5);
  // side locks framing the face
  for (const s of [-1, 1]) lock([s * 0.62, 2.22, 0.2], [s * 0.64, ['short', 'boss', 'spike', 'wind', 'tail'].includes(style) ? 1.74 : 1.28, 0.3], 0.16, 0.6);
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
    lock([-0.2, 2.52, 0.4], [0.64, 2.02, 0.56], 0.26, 0.4); lock([-0.3, 2.5, 0.42], [0.72, 1.8, 0.34], 0.2, 0.4, lite(c, 0.2));
    k.add(ball(14, 10), deep, { p: [0, 1.82, -0.3], s: [0.72, 0.62, 0.48], bone: h });
    for (const s of [-1, 1]) lock([s * 0.55, 2.1, -0.25], [s * 0.66, 1.15, -0.2], 0.24, 0.6, c, B.hair);
  } else if (style === 'short') {
    for (const [x, tx, ty] of [[-0.2, -0.56, 2.72], [0.12, 0.2, 2.86], [0.34, 0.72, 2.6]]) lock([x, 2.34, 0], [tx, ty, -0.06], 0.2, 0.6);
    for (const s of [-1, 1]) lock([s * 0.5, 1.95, -0.3], [s * 0.82, 1.55, -0.36], 0.18, 0.6);
  }
}

/** A character with the company town's body, face, shading and materials. spec.cut draws its own hair, spec.extra its own clothes.
 *  spec: {hair, cut?, style?, skin, shirt, tie, pants?, shoes?, role?, gear?, scale?} */
export function createChar(spec) {
  const own = spec.cut || spec.extra || spec.hairDraw ? { hair: spec.hairDraw || (spec.cut ? hair : null), extra: spec.extra, cut: spec.cut, streak: spec.streak, ribbon: spec.ribbon, fringe: spec.fringe, colour: spec.hair } : null;
  return createPerson({ role: spec.role || 'worker', hair: spec.style || 'short', hairColor: spec.hair, skin: spec.skin, shirt: spec.shirt, tie: spec.tie, pants: spec.pants, shoes: spec.shoes, gear: spec.gear || [], extra: spec.acc || [], accent: spec.accent, scale: spec.scale || 1, style: own });
}

export const SKINS = ['#ffe3cd', '#ffd3ac', '#e0a476', '#a96e48'];
const HAIRS = ['#3a2620', '#1f1a24', '#a8562a', '#e3b04b', '#6b4226', '#d9643a', '#c65b8a', '#46527a'];
const STYLES = ['bob', 'short', 'ponytail', 'side', 'pigtails', 'curly', 'bun', 'quiff', 'long', 'spiky', 'wavy', 'afro'];
const NAMES = ['Mio', 'Ren', 'Yuki', 'Sora', 'Nao', 'Hina', 'Kai', 'Rin', 'Aoi', 'Taro', 'Emi', 'Haru', 'Mei', 'Jun', 'Sana', 'Riku'];
/** The n-th feedback carrier, dressed in its company's colour. */
export function carrierSpec(n, color) {
  return { name: NAMES[n % NAMES.length], title: 'Feedback carrier', style: STYLES[(n * 5 + (n / 12 | 0)) % STYLES.length], hair: HAIRS[(n * 3) % HAIRS.length], skin: ['#ffd9b8', '#f3bd92', '#d99a6c', '#a86a42', '#7a4a30'][(n * 2) % 5], shirt: color, tie: n % 2 ? '#ffd23d' : '#ffffff' };
}
