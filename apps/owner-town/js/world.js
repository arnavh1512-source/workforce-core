// The hill town. The park, streets, toys, cars, links and particles are the company town's own modules; the anime
// cel look, the river, the shrine hills, lanterns, the tram, fireworks and the houses are added here.
import * as THREE from 'three';
import { Kit, U, toy, box, rbox, ball, cyl, cone, torus, puck, dome, lathe, flat, rng } from '../../town/js/build.js';
import { RING, LOOP, loop, curbOf, nearestS } from '../../town/js/layout.js';
import { createPark } from '../../town/js/park.js';
import { createCars } from '../../town/js/cars.js';
import { createEffects } from '../../town/js/effects.js';
import { createSky } from '../../town/js/sky.js';
import { companyHouse, payHouse, feedHouse, dojoHouse, towerHouse, cherry, petals } from './houses.js';
import { PLOTS, BACK, OWN, OWN_SCALE, RIVER } from './layout.js';

const PI = Math.PI, INKC = '#2a1c4e', RED = '#e3282f', STONE = '#cfc6de', WHITE = '#fffaf2';

/** Lamp light and ground shade baked into one small picture, as the company town does. */
function lightMap() {
  const N = 512, W = 190, cx = 0, cz = 6, d = new Float32Array(N * N * 4), px = N / W, c = new THREE.Color();
  const splat = (x, z, r, fn) => {
    const i0 = Math.max(0, Math.floor((x - r - cx) * px + N / 2)), i1 = Math.min(N - 1, Math.ceil((x + r - cx) * px + N / 2)), j0 = Math.max(0, Math.floor((z - r - cz) * px + N / 2)), j1 = Math.min(N - 1, Math.ceil((z + r - cz) * px + N / 2));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn((j * N + i) * 4, (i + 0.5 - N / 2) / px + cx - x, (j + 0.5 - N / 2) / px + cz - z);
  };
  return {
    light(x, z, r, color = '#ffc06a', k = 0.6) { c.set(color); splat(x, z, r, (o, dx, dz) => { const q = 1 - Math.min(1, Math.hypot(dx, dz) / r), f = q * q * (3 - 2 * q) * k; d[o] += c.r * f; d[o + 1] += c.g * f; d[o + 2] += c.b * f; }); },
    shade(x, z, hx, hz, ry = 0, k = 0.4, soft = 1.6) { const co = Math.cos(ry), s = Math.sin(ry); splat(x, z, Math.hypot(hx, hz) + soft, (o, dx, dz) => { const lx = Math.abs(dx * co - dz * s) - hx, lz = Math.abs(dx * s + dz * co) - hz, q = Math.max(0, Math.min(1, 1 - Math.hypot(Math.max(lx, 0), Math.max(lz, 0)) / soft)); d[o + 3] = 1 - (1 - d[o + 3]) * (1 - k * 0.6 * q * q); }); },
    bake() { const u = new Uint8Array(N * N * 4); for (let i = 0; i < u.length; i++) u[i] = Math.min(255, (i % 4 === 3 ? d[i] : d[i] / (1 + d[i] * 0.35)) * 255); const t = new THREE.DataTexture(u, N, N); t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true; U.uLamp.value = t; U.uMap.value.set(cx, cz, W, W); },
  };
}

function lantern(k, x, y, z, s = 1) { k.add(ball(9, 7), '#ff5a3c', { p: [x, y, z], s: [0.5 * s, 0.62 * s, 0.5 * s], glow: 1.4, top: '#ffd23d' }); for (const dy of [-0.66, 0.66]) k.add(cyl(0.24, 0.24, 0.14, 7), INKC, { p: [x, y + dy * s, z], s }); }
/** A post-and-rope string of paper lanterns. */
function lanternRow(k, x0, z0, x1, z1, n) {
  for (const [x, z] of [[x0, z0], [x1, z1]]) k.add(cyl(0.14, 0.18, 4.6, 6), '#8a3a34', { p: [x, 2.3, z] });
  const dx = x1 - x0, dz = z1 - z0; k.add(box(Math.hypot(dx, dz), 0.07, 0.07), INKC, { p: [(x0 + x1) / 2, 4.45, (z0 + z1) / 2], r: [0, Math.atan2(-dz, dx), 0] });
  for (let i = 0; i < n; i++) { const t = (i + 0.5) / n; lantern(k, x0 + dx * t, 3.75 - Math.sin(t * PI) * 0.35, z0 + dz * t, 0.8); }
}
function torii(k, x, z, s = 1, ry = 0) {
  k.at(x, 0, z, ry, () => {
    for (const q of [-1, 1]) { k.add(cyl(0.42, 0.5, 7.4, 10), RED, { p: [q * 3.3, 3.7, 0] }); k.add(cyl(0.62, 0.7, 0.6, 10), INKC, { p: [q * 3.3, 0.3, 0] }); }
    k.add(rbox(10.2, 0.7, 0.9, 0.12), INKC, { p: [0, 7.75, 0] }); k.add(rbox(9.2, 0.6, 0.7, 0.1), RED, { p: [0, 7.15, 0] });
    for (const q of [-1, 1]) k.add(rbox(1.2, 0.55, 0.92, 0.1), INKC, { p: [q * 5.2, 8.05, 0], r: [0, 0, q * 0.22] });
    k.add(rbox(8.2, 0.45, 0.5, 0.08), RED, { p: [0, 5.7, 0] }); k.add(rbox(0.9, 1.3, 0.4, 0.08), '#ffd23d', { p: [0, 6.45, 0] });
  }, s);
}
/** A round green hill with stone steps up to a small shrine and its red gate. */
function shrineHill(k, x, z, rnd, face) {
  k.add(lathe([[13.5, 0], [12, 1.1], [10.2, 2.6], [8, 4], [6.2, 4.7], [0.01, 4.85]], 36), '#63b84f', { p: [x, 0, z], top: '#a0e47a' });
  for (let i = 0; i < 16; i++) { const a = i * 2.4, r = 8.6 + (i % 3) * 1.3; k.add(ball(9, 7), i % 4 ? '#4fae48' : '#f08fb4', { p: [x + Math.cos(a) * r, 4.6 - (r - 6) * 0.55, z + Math.sin(a) * r], s: 0.7 + (i % 3) * 0.2, top: i % 4 ? '#97df66' : '#ffdcea', sway: 0.04 }); }
  for (let i = 0; i < 14; i++) { const t = i / 13; k.add(box(3.4, 0.36, 0.85), STONE, { p: [x + face * (12.8 - t * 6.6) * 0.45, 0.2 + t * 4.7, z + 12.6 - t * 6.8], r: [0, face * 0.4, 0] }); }
  torii(k, x + face * 2.5, z + 5.2, 0.62, face * 0.4);
  k.add(box(5, 2.6, 3.6), '#fff1cf', { p: [x - face, 6.1, z - 1.5] }); k.add(box(1.4, 2, 0.2), '#7a3a2a', { p: [x - face, 5.8, z + 0.35] });
  k.add(cone(4.6, 2.2, 4), '#3f4f9e', { p: [x - face, 8.5, z - 1.5], r: [0, PI / 4, 0], top: '#6a7ad0' }); k.add(cone(2.4, 1.6, 4), '#3f4f9e', { p: [x - face, 10, z - 1.5], r: [0, PI / 4, 0] }); k.add(ball(8, 6), '#ffd23d', { p: [x - face, 10.9, z - 1.5], s: 0.45 });
  for (const q of [-1, 1]) { k.add(cyl(0.3, 0.4, 1.6, 7), STONE, { p: [x + q * 3.8, 5.6, z + 2.5] }); k.add(box(0.9, 0.7, 0.9), '#ffe6ac', { p: [x + q * 3.8, 6.7, z + 2.5], glow: 1.3 }); k.add(cone(0.9, 0.6, 4), STONE, { p: [x + q * 3.8, 7.35, z + 2.5], r: [0, PI / 4, 0] }); }
  for (const [dx, dz, s] of [[-9, 2, 1.1], [9, -1, 1.25], [-4, -8, 1], [5, -7, 0.9]]) k.at(x + dx, 1.4, z + dz, 0, () => cherry(k, 0, 0, s, rnd));
}
/** Old tiled-roof houses and little modern ones that fill the edges of the town. */
function cottage(k, x, z, ry, i) {
  k.at(x, 0, z, ry, () => {
    const wall = ['#fff1cf', '#ffd9e4', '#d9ecff', '#fffaf2'][i % 4], roof = ['#3f4f9e', '#b8403a', '#2f7d74', '#5a3f8e'][(i + (i >> 2)) % 4];
    k.add(box(6, 3.4, 4.6), wall, { p: [0, 1.7, 0] });
    if (i % 3) { for (const s of [-1, 1]) { k.add(box(7, 0.3, 3.1), roof, { p: [0, 4.2, s * 1.25], r: [s * 0.55, 0, 0] }); for (let j = -3; j <= 3; j++) k.add(box(0.16, 0.14, 3.1), WHITE, { p: [j, 4.37, s * 1.25], r: [s * 0.55, 0, 0] }); } k.add(box(7.2, 0.35, 0.45), INKC, { p: [0, 5.05, 0] }); }
    else { k.add(box(6.4, 0.4, 5), roof, { p: [0, 3.6, 0] }); k.add(box(3.4, 2, 3), wall, { p: [-0.9, 4.8, 0] }); k.add(box(3.8, 0.3, 3.4), roof, { p: [-0.9, 5.95, 0] }); }
    for (const s of [-1, 1]) k.add(box(1.2, 1.1, 0.12), '#bfe9ff', { p: [s * 1.7, 1.9, 2.32], glow: -1 }); k.add(box(1.1, 2, 0.14), '#7a4a3a', { p: [0, 1, 2.33] });
  });
}

const flatPoly = (k, pts, y, c, o = {}) => k.add(flat(pts), c, { p: [0, y, 0], cast: false, ...o });
const rect = (k, x0, z0, x1, z1, y, c, o) => flatPoly(k, [[x0, z0], [x1, z0], [x1, z1], [x0, z1]], y, c, o);

/** Fireworks drawn entirely on the graphics card: three bursts that repeat, only at night. */
function fireworks() {
  const N = 270, a = new Float32Array(N * 3), s = new Float32Array(N), rnd = rng(9);
  for (let i = 0; i < N; i++) { const y = rnd() * 2 - 1, r = Math.sqrt(1 - y * y), t = rnd() * 6.283; a.set([Math.cos(t) * r, y, Math.sin(t) * r], i * 3); s[i] = i % 3; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(a, 3)); g.setAttribute('b', new THREE.BufferAttribute(s, 1));
  const p = new THREE.Points(g, new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { t: U.uTime, night: U.uNight, px: { value: 700 } },
    vertexShader: `attribute float b; uniform float t, night, px; varying vec3 c; varying float al;
      void main(){ float u = fract(t * 0.22 + b * 0.333); float e = 1.0 - pow(1.0 - min(u * 2.2, 1.0), 3.0); float n = floor(t * 0.22 + b * 0.333);
        vec3 o = vec3(sin(n * 12.7 + b * 2.1) * 62.0, 22.0 + sin(n * 5.3 + b) * 5.0, -44.0 + cos(n * 7.9) * 12.0);
        vec3 q = o + position * e * 11.0 - vec3(0.0, u * u * 7.0, 0.0);
        c = b < 0.5 ? vec3(1.0, 0.45, 0.7) : b < 1.5 ? vec3(1.0, 0.85, 0.35) : vec3(0.45, 0.85, 1.0); al = (1.0 - u) * smoothstep(0.6, 0.95, night) * step(u, 0.8);
        vec4 m = viewMatrix * vec4(q, 1.0); gl_Position = projectionMatrix * m; gl_PointSize = 1.1 * px / -m.z; }`,
    fragmentShader: 'varying vec3 c; varying float al; void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; gl_FragColor = vec4(c, al * smoothstep(1.0, 0.2, d)); }' }));
  p.frustumCulled = false; return p;
}

export function createWorld(renderer, { mobile = false, calm = false } = {}) {
  // drawn exactly as the company town draws: the same renderer settings, materials, sky, lights and shadows
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.toneMapping = THREE.NeutralToneMapping; renderer.toneMappingExposure = 1; renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(32, 1.6, 1, 900), obstacles = [], map = lightMap(), rnd = rng(21), ctx = { mobile, obstacles, light: map.light, shade: map.shade, hill: true };
  const sky = createSky(scene, camera, ctx), fx = createEffects(scene, ctx), cars = createCars(scene, fx, ctx);
  const park = createPark(scene, { ...ctx, hill: { x: 230, z0: BACK[1], z1: 230 }, places: [], kinds: ['pink', 'pink', 'round', 'lime', 'pine', 'pink', 'gold', 'round'] });
  // soft spots under people who are too far away for a real shadow
  const spot = (() => { const n = 64, d = new Uint8Array(n * n * 4); for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const q = Math.max(0, 1 - Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2) / (n / 2)); d[(y * n + x) * 4 + 3] = Math.min(1, q * 1.8) * 140; } const t = new THREE.DataTexture(d, n, n); t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true; return t; })();
  const blobs = new THREE.InstancedMesh(new THREE.PlaneGeometry(1.7, 1.7).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: spot, transparent: true, depthWrite: false }), 96); blobs.count = 0; blobs.frustumCulled = false; blobs.renderOrder = 1; scene.add(blobs);

  // ---- the hill town round the park ----------------------------------------------------------------------------------
  const k = new Kit(), g = new Kit(); k.minShadow = 0.5;
  { const R = RIVER, z0 = R.z - R.w / 2, z1 = R.z + R.w / 2; rect(g, -230, z0 - 0.7, 230, z1 + 0.7, 0.03, STONE); rect(g, -230, z0, 230, z1, 0.045, '#35b8f0', { glow: 0.25, gloss: 0.8 });
    for (let i = 0; i < 150; i++) { const x = -110 + rnd() * 220, z = z0 + 0.5 + rnd() * (R.w - 1); rect(g, x, z, x + 0.7 + rnd() * 1.6, z + 0.14, 0.055, '#c4f1ff', { glow: 0.4 }); }
    for (let x = -110; x < 110; x += 2.6) for (const z of [z0 - 0.5, z1 + 0.5]) if (!R.bridges.some((b) => Math.abs(b - x) < 3)) k.add(ball(6, 4), '#b6acca', { p: [x + rnd(), 0.15, z], s: [0.75, 0.4, 0.55], cast: false });
    for (const bx of R.bridges) { for (let i = 0; i < 9; i++) { const u = i / 8, z = z0 - 1 + u * (R.w + 2); k.add(box(3.8, 0.22, (R.w + 2) / 8 + 0.06), i % 2 ? '#e8b57a' : '#d98c4f', { p: [bx, 0.06 + Math.sin(u * PI) * 0.16, z], cast: false }); for (const s of [-1, 1]) { k.add(box(0.16, 0.16, 0.66), RED, { p: [bx + s * 2, 1 + Math.sin(u * PI) * 0.5, z] }); if (i % 2 === 0) { k.add(box(0.22, 1, 0.22), RED, { p: [bx + s * 2, 0.55 + Math.sin(u * PI) * 0.45, z] }); k.add(ball(6, 4), '#ffd23d', { p: [bx + s * 2, 1.25 + Math.sin(u * PI) * 0.45, z], s: 0.17 }); } } } map.light(bx, R.z, 5, '#ffc06a', 0.6); }
    // nobody wades: the river is crossed at the bridges
    for (let x = -44; x <= 44; x += 1.5) if (!R.bridges.some((b) => Math.abs(b - x) < 2.6)) obstacles.push({ x, z: R.z, r: 1.3 });
  }
  // stone paving under the owner's houses and along the back of them
  for (const [x, z] of Object.values(OWN)) { rect(g, x - 8, z - 6.2, x + 8, z + 11, 0.02, '#e6def4'); map.light(x, z + 8, 10); }
  rect(g, -44, 56.8, 44, 58.6, 0.025, '#e6def4');
  torii(k, 0, 43.6, 0.8); map.light(0, 44, 7, '#ff9a5a', 0.7);
  for (const [a, b] of [[-28, -12], [12, 28]]) lanternRow(k, a, 56.2, b, 56.2, 6);
  for (const x of [-20, 20]) lanternRow(k, x - 3.4, 75, x + 3.4, 75, 3);
  lanternRow(k, -8, 42.5, -5, 42.5, 2); lanternRow(k, 5, 42.5, 8, 42.5, 2);
  shrineHill(k, -62, 66, rnd, 1); shrineHill(k, 62, 66, rnd, -1);
  { let i = 0; for (const [x, z, ry] of [[-50, 80, 0.2], [-40, 82, 0], [40, 82, 0], [50, 79, -0.2], [-47, 58, 0.1], [47, 58, -0.1], [-20, 86, 0], [0, 87, 0], [20, 86, 0], [-62, 46, PI / 2], [62, 46, -PI / 2], [-64, 30, PI / 2], [64, 30, -PI / 2]]) cottage(k, x, z, ry, i++); }
  for (const [x, z] of [[-44, 72], [44, 72], [-55, 52], [55, 52], [-76, 60], [76, 60], [-30, 90], [30, 90], [-68, 82], [68, 82]]) cherry(k, x, z, 1 + rnd() * 0.25, rnd);
  { // the open lawns: trees, bushes and flowers, as thick as round the company town
    const clear = (x, z) => !PLOTS.some((p) => Math.abs(x - p.x) < 8 && Math.abs(z - p.z) < 8) && !(Math.abs(x) < 42 && z > -38 && z < 77) && !(Math.abs(z - RIVER.z) < 4) && !(Math.abs(Math.abs(x) - 62) < 14 && Math.abs(z - 66) < 15);
    for (let i = 0, n = 0; i < 900 && n < 70; i++) { const x = (rnd() - 0.5) * 210, z = -44 + rnd() * 140; if (!clear(x, z)) continue; n++; map.shade(x, z, 0.6, 0.6, 0, 0.4, 1.8);
      if (n % 4 === 0) { k.add(cyl(0.16, 0.24, 1, 7), '#9a6a44', { p: [x, 0.45, z] }); for (let j = 0; j < 3; j++) k.add(cone(1.35 - j * 0.33, 1.65, 12), '#3d9a5c', { p: [x, 1.45 + j * 0.95, z], top: '#7fd48a', sway: 0.03 * j }); }
      else if (n % 4 === 1) cherry(g.pos.length < 0 ? g : k, x, z, 0.8 + rnd() * 0.3, rnd, true);
      else { const lo = n % 3 ? '#4fae48' : '#7cc443', hi = n % 3 ? '#97df66' : '#c8f07f'; k.add(cyl(0.17, 0.26, 1.7, 7), '#a8774c', { p: [x, 0.8, z] }); for (const [a, b, c, q] of [[0, 2.5, 0, 1.25], [0.85, 2.05, 0.2, 0.82], [-0.75, 2.15, 0.35, 0.86], [0.15, 3.3, 0.1, 0.8]]) k.add(ball(11, 9), lo, { p: [x + a, b, z + c], s: q, top: hi, sway: 0.05 }); } }
    for (let i = 0, n = 0; i < 2000 && n < 90; i++) { const x = (rnd() - 0.5) * 190, z = -40 + rnd() * 134; if (!clear(x, z)) continue; n++;
      if (n % 2) for (let j = 0; j < 3; j++) k.add(ball(9, 6), '#4ba54a', { p: [x + (j - 1) * 0.55, 0.3, z + (j % 2) * 0.3], s: [0.55, 0.5, 0.5], top: '#9be36c' });
      else for (let j = 0; j < 6; j++) { const a = j * 2.4, r = 0.2 + j * 0.13; g.add(ball(5, 3), ['#ff6f7d', '#ffd23f', '#ffffff', '#ff9ed0', '#b98cff'][(n + (j % 2)) % 5], { p: [x + Math.cos(a) * r, 0.22, z + Math.sin(a) * r], s: [0.15, 0.12, 0.15] }); } }
  }
  const add = (kit, o) => { const m = kit.mesh({ ...o }); scene.add(m); return m; };
  add(g, { cast: false }); add(k);
  // extra land for the second and third streets
  const strips = [2, 3].map((t) => { const q = new Kit(); rect(q, -230, BACK[t], 230, BACK[t - 1], -0.03, '#86cf56', { sway: -1 }); const trees = new Kit(); for (let x = -92; x <= 92; x += 9) cherry(trees, x + rnd() * 3, BACK[t] + 2.5, 0.9, rnd); const gr = new THREE.Group(); gr.add(q.mesh({ cast: false }), trees.mesh({ cast: false })); gr.visible = false; scene.add(gr); return gr; });
  // trees along the far edge, when the first street is the last
  const edge = (() => { const t = new Kit(); for (let x = -92; x <= 92; x += 8) cherry(t, x + rnd() * 3, BACK[1] + 2, 0.85 + rnd() * 0.3, rnd); const m = t.mesh({ cast: false }); scene.add(m); return m; })();
  // mountains all round, far enough for the haze to soften them
  { const m = new Kit(), rm = rng(5);
    const peak = (x, z, r, ht) => { m.add(lathe([[r, 0], [r * 0.72, ht * 0.3], [r * 0.42, ht * 0.66], [r * 0.16, ht * 0.92], [0.01, ht]], 14), '#4f9c6a', { p: [x, -0.5, z], top: '#8fb6c8', cast: false }); if (ht > 30) m.add(lathe([[r * 0.25, 0], [r * 0.16, ht * 0.08], [r * 0.07, ht * 0.15], [0.01, ht * 0.175]], 14), '#f4f7ff', { p: [x, ht * 0.83 - 0.5, z], cast: false }); };
    for (let i = 0; i < 13; i++) peak(-210 + i * 35 + rm() * 14, -138 - rm() * 34, 30 + rm() * 18, 22 + rm() * 24);
    for (let i = 0; i < 16; i++) m.add(dome(20, 8), '#5fb560', { p: [-190 + i * 26 + rm() * 10, -0.5, -108 - rm() * 12], s: [20 + rm() * 10, 6 + rm() * 6, 14], top: '#93d977', cast: false });
    for (const s of [-1, 1]) for (let i = 0; i < 6; i++) peak(s * (168 + rm() * 30), -110 + i * 52, 30 + rm() * 14, 18 + rm() * 14);
    const mesh = m.mesh({ cast: false, receive: false }); scene.add(mesh); }
  const falling = petals(mobile); falling.visible = !calm; scene.add(falling);
  const bursts = fireworks(); bursts.visible = !calm; scene.add(bursts);
  map.bake();

  // ---- the little red tram, going round the outer lane -----------------------------------------------------------------
  const tramCar = (nose) => { const t = new Kit(); t.add(rbox(2.5, 2.1, 5.2, 0.35, 2), '#ff4a52', { p: [0, 1.75, 0], top: '#ff7a6a' }); t.add(rbox(2.6, 0.55, 5.3, 0.1), WHITE, { p: [0, 1.25, 0] }); t.add(rbox(2.3, 0.4, 4.9, 0.18), WHITE, { p: [0, 3, 0] }); for (const z of [-1.6, 0, 1.6]) t.add(box(2.56, 0.85, 1.1), '#bfe9ff', { p: [0, 2.25, z], glow: -1 }); for (const s of [-1, 1]) for (const z of [-1.6, 1.6]) t.add(cyl(0.42, 0.42, 0.25, 10), INKC, { p: [s * 1.05, 0.45, z], r: [0, 0, PI / 2] }); if (nose) { t.add(box(1.9, 0.9, 0.12), '#bfe9ff', { p: [0, 2.3, 2.62], glow: -1 }); for (const s of [-1, 1]) t.add(ball(8, 6), '#fff6cf', { p: [s * 0.8, 1.55, 2.62], s: [0.22, 0.22, 0.12], glow: 1.8 }); } t.add(box(0.1, 1, 0.1), INKC, { p: [0, 3.6, -0.6], r: [0.5, 0, 0] }); return t.mesh({}); };
  const tramCars = [tramCar(true), tramCar(false)]; tramCars.forEach((m) => scene.add(m));
  const rails = new Kit(); { const n = Math.round(LOOP / 2), p = {}, q = {}; for (let i = 0; i < n; i++) { loop(i / n * LOOP, 1, p); loop((i + 1) / n * LOOP, 1, q); const len = Math.hypot(q.x - p.x, q.z - p.z), ry = Math.atan2(q.x - p.x, q.z - p.z); for (const s of [-0.8, 0.8]) rails.add(box(0.14, 0.03, len + 0.1), '#d9d4f2', { p: [(p.x + q.x) / 2 + Math.cos(ry) * s, -0.072, (p.z + q.z) / 2 - Math.sin(ry) * s], r: [0, ry, 0], cast: false }); } }
  add(rails, { cast: false });
  const tram = { s: 0, v: 0, at: {} };
  function moveTram(dt, people) {
    loop(tram.s, 1, tram.at); const ax = tram.at.x, az = tram.at.z, sx = Math.sin(tram.at.ry), cz = Math.cos(tram.at.ry); let want = 7;
    for (const a of people) { if (a.mode !== 'ground') continue; const dx = a.pos.x - ax, dz = a.pos.z - az, f = dx * sx + dz * cz; if (f > 1.5 && f < 8 && Math.abs(dx * cz - dz * sx) < 1.9) want = 0; }
    tram.held = want ? 0 : (tram.held || 0) + dt; if (tram.held > 6) want = 1.5;
    tram.v += Math.max(-12 * dt, Math.min(4 * dt, want - tram.v));
    // the direction the company town drives this lane
    loop(tram.s + 1, 1, tram.at); const dir = 1;
    tram.s = (tram.s + tram.v * dt * dir + LOOP) % LOOP;
    tramCars.forEach((m, i) => { const p = loop((tram.s - i * 5.8 + LOOP) % LOOP, 1, tram.at); m.position.set(p.x, -0.1, p.z); m.rotation.y = p.ry; });
  }

  // ---- houses ----------------------------------------------------------------------------------------------------------
  const own = new Kit(); for (const [key, fn] of [['pay', payHouse], ['feedback', feedHouse], ['trainer', dojoHouse], ['owner', towerHouse]]) { const [x, z] = OWN[key]; own.at(x, 0, z, 0, fn, OWN_SCALE); obstacles.push({ x: x - 3.6, z, r: 3.6 }, { x: x + 3.6, z, r: 3.6 }); }
  add(own);
  // Fumi's table for letters and Tam's board
  const props = new Kit();
  { const [x, z] = OWN.feedback; props.add(box(2.6, 0.2, 1.4), '#d98c4f', { p: [x + 5, 1.2, z + 7] }); for (const s of [-1, 1]) props.add(box(0.18, 1.2, 1.2), '#8a5040', { p: [x + 5 + s * 1.1, 0.6, z + 7] }); obstacles.push({ x: x + 5, z: z + 7, r: 1.2 }); }
  { const [x, z] = OWN.trainer; for (const s of [-1, 1]) props.add(box(0.16, 3.4, 0.16), '#7a3a2a', { p: [x - 5 + s * 1.5, 1.7, z + 6] }); props.add(box(3.4, 2.4, 0.2), '#7a3a2a', { p: [x - 5, 2.4, z + 6] }); props.add(box(3.05, 2.05, 0.1), WHITE, { p: [x - 5, 2.4, z + 6.13] }); obstacles.push({ x: x - 5, z: z + 6, r: 1.6 }); }
  add(props);
  const envelope = (() => { const e = new Kit(); e.add(rbox(1.15, 0.16, 0.8, 0.04), WHITE); e.add(box(0.3, 0.19, 0.3), '#ff3f80', { p: [0, 0.01, 0] }); return e.build(); })();
  const stack = new THREE.InstancedMesh(envelope, toy, 12); stack.frustumCulled = false; scene.add(stack);
  const barGeo = (() => { const e = new Kit(); e.add(box(0.55, 1, 0.08), '#ffffff', { p: [0, 0.5, 0] }); return e.build(); })();
  const bars = ['#1b1533', '#ff3f80', '#12b886'].map((c) => { const q = barGeo.clone(), col = q.attributes.color, v = new THREE.Color(c); for (let i = 0; i < col.count; i++) col.setXYZ(i, v.r, v.g, v.b); const m = new THREE.Mesh(q, toy); scene.add(m); return m; });
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), V = new THREE.Vector3(), ONE = new THREE.Vector3(1, 1, 1);
  function desks(count, fill) {
    const n = Math.min(12, count), [x, z] = OWN.feedback;
    for (let i = 0; i < n; i++) stack.setMatrixAt(i, M.compose(V.set(x + 4.5 + (i % 2), 1.4 + (i >> 1) * 0.18, z + 7), Q.setFromEuler(E.set(0, (i * 2.4 % 1 - 0.5) * 0.5, 0)), ONE));
    stack.count = n; stack.instanceMatrix.needsUpdate = true;
    const [dx, dz] = OWN.trainer; bars.forEach((b, i) => { b.position.set(dx - 5.9 + i * 0.9, 1.55, dz + 6.2); b.scale.y = 0.25 + (i + 1) * 0.3 + fill * (0.75 - i * 0.16); });
  }

  const houses = new Map(), size = new THREE.Vector2(); let designs = 0;
  const world = {
    scene, camera, sky, blobs, fx: { burst: fx.burst, jet: fx.jet }, links: fx.links, link: fx.link, obstacles, houses, loopLength: LOOP, loop, curbOf, nearestS, play: park.play,
    cars: cars.cars, freeCar: cars.freeCar, hour: 10, night: 0, buildings: Object.fromEntries(PLOTS.filter((p) => p.tier === 1).map((p, i) => ['plot' + i, { x: p.x, z: p.z, ry: p.ry, roof: { y: 9 } }])),
    takeCar(color) { return cars.takeCar(color); },
    setHour(h) { world.hour = ((h % 24) + 24) % 24; world.night = sky.setHour(world.hour); },
    /** A company's house on its plot. Returns how it is drawn. */
    plot(c, index) {
      let h = houses.get(c.id); const p = PLOTS[index];
      if (!h) { c.design ??= designs++; h = companyHouse(c.design, c.color, p.tier > 1); h.mesh.castShadow = p.tier === 1; h.pop = 1; h.c = c; scene.add(h.mesh); houses.set(c.id, h); }
      h.p = p; h.mesh.position.set(p.x, 0, p.z); h.mesh.rotation.y = p.ry; return h;
    },
    unplot(c) { const h = houses.get(c.id); if (h) { scene.remove(h.mesh); h.mesh.geometry.dispose(); houses.delete(c.id); } },
    /** Shows as much land as the streets in use need; returns where the ground ends. */
    land(tier) { strips[0].visible = tier > 1; strips[1].visible = tier > 2; edge.visible = tier < 2; return BACK[Math.max(1, tier)]; },
    update(dt, time, people, state) {
      U.uTime.value = time; sky.update(dt, time); renderer.getSize(size); sky.flyM.uniforms.px.value = size.y * renderer.getPixelRatio();
      park.update(dt, time, world.night, renderer.domElement.height); cars.update(dt, world.night); fx.update(dt, time, camera); moveTram(dt, people); desks(state.letters, state.fill);
    },
  };
  world.setHour(10);
  return world;
}
