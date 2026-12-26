// The hill town. The park, streets, toys, cars, links and particles are the company town's own modules; the anime
// cel look, the river, the shrine hills, lanterns, the tram, fireworks and the houses are added here.
import * as THREE from 'three';
import { Kit, U, toy, box, rbox, ball, cyl, cone, torus, puck, dome, lathe, flat, rng } from '../../town/js/build.js';
import { RING, PATHS, LOOP, loop, curbOf, nearestS, ringPoints } from '../../town/js/layout.js';
import { createPark } from '../../town/js/park.js';
import { createCars } from '../../town/js/cars.js';
import { createEffects } from '../../town/js/effects.js';
import { createSky } from '../../town/js/sky.js';
import { createSeason, pathPoints, PARK_SPOT } from '../../town/js/season.js';
import { companyHouse, payHouse, feedHouse, dojoHouse, towerHouse, petals } from './houses.js';
import { createLand } from './land.js';
import { townPlace, PLACE_KINDS, plannedPlace } from './places.js';
import { PLOTS, BACK, OWN, OWN_SCALE, RIVER, SCALE, PLANS } from './layout.js';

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

export function createWorld(renderer, { mobile = false, calm = false, site = false } = {}) {
  // drawn exactly as the company town draws: the same renderer settings, materials, sky, lights and shadows
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.toneMapping = THREE.NeutralToneMapping; renderer.toneMappingExposure = 1; renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(32, 1.6, 1, 900), obstacles = [], map = lightMap(), rnd = rng(21), ctx = { mobile, obstacles, light: map.light, shade: map.shade, hill: true };
  const sky = createSky(scene, camera, ctx), fx = createEffects(scene, ctx), cars = createCars(scene, fx, ctx);
  const park = createPark(scene, { ...ctx, hill: { x: 230, z0: -230, z1: 230 }, places: [], kinds: ['pink', 'pink', 'round', 'lime', 'pine', 'pink', 'gold', 'round'] });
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
  for (const [x, z] of Object.values(OWN)) { rect(g, x - 9.6, z - 7.4, x + 9.6, z + 13, 0.02, '#ead9bb'); map.light(x, z + 10, 11); }
  rect(g, -52, 57, 52, 59, 0.025, '#ead9bb');
  torii(k, 0, 43.6, 0.8); map.light(0, 44, 7, '#ff9a5a', 0.7);
  for (const [a, b] of [[-28, -12], [12, 28]]) lanternRow(k, a, 57.4, b, 57.4, 6);
  lanternRow(k, -8, 42.5, -5, 42.5, 2); lanternRow(k, 5, 42.5, 8, 42.5, 2);
  for (const [kind, [x, z]] of Object.entries(PLANS)) {
    // the second plot is a small garden
    if (kind === 'garden') { const m = townPlace('garden'); m.position.set(x, 0, z); m.scale.setScalar(0.8); m.castShadow = false; scene.add(m); obstacles.push({ x, z, r: 4 }); map.shade(x, z, 4, 3, 0, 0.3); continue; }
    k.at(x, 0, z, 0, (q) => plannedPlace(q, kind)); obstacles.push({ x, z, r: 4 }); map.shade(x, z, 4, 3, 0, 0.3); map.light(x, z + 4, 7);
  }
  const add = (kit, o) => { const m = kit.mesh({ ...o }); scene.add(m); return m; };
  add(g, { cast: false }); add(k);
  const land = createLand(scene, { shade: map.shade });
  // what stands on a plot until a company takes it
  const places = PLOTS.map((p, i) => { if (p.tier > 1) return null; const m = townPlace(PLACE_KINDS[i % PLACE_KINDS.length]); m.position.set(p.x, 0, p.z); m.rotation.y = p.ry; m.scale.setScalar(SCALE[1] * 0.96); m.castShadow = false; scene.add(m); /* their shade is on the light map */ map.shade(p.x, p.z, 7, 6, p.ry, 0.3); map.light(p.x + Math.sin(p.ry) * 9, p.z + Math.cos(p.ry) * 9, 9); return m; });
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
  const own = new Kit(); for (const [key, fn] of [['pay', payHouse], ['feedback', feedHouse], ['trainer', dojoHouse], ['owner', towerHouse]]) { const [x, z] = OWN[key]; own.at(x, 0, z, 0, fn, OWN_SCALE); obstacles.push({ x: x - 4.4, z, r: 4.6 }, { x: x + 4.4, z, r: 4.6 }); map.shade(x, z, 8, 6, 0, 0.3); }
  add(own);
  // Fumi's table for letters and Tam's board
  const props = new Kit();
  { const [x, z] = OWN.feedback; props.add(box(2.6, 0.2, 1.4), '#d98c4f', { p: [x + 6.5, 1.2, z + 9] }); for (const s of [-1, 1]) props.add(box(0.18, 1.2, 1.2), '#8a5040', { p: [x + 6.5 + s * 1.1, 0.6, z + 9] }); obstacles.push({ x: x + 6.5, z: z + 9, r: 1.3 }); }
  { const [x, z] = OWN.trainer; for (const s of [-1, 1]) props.add(box(0.16, 3.4, 0.16), '#7a3a2a', { p: [x - 6.5 + s * 1.5, 1.7, z + 9] }); props.add(box(3.4, 2.4, 0.2), '#7a3a2a', { p: [x - 6.5, 2.4, z + 9] }); props.add(box(3.05, 2.05, 0.1), WHITE, { p: [x - 6.5, 2.4, z + 9.13] }); obstacles.push({ x: x - 6.5, z: z + 9, r: 1.6 }); }
  add(props);
  const envelope = (() => { const e = new Kit(); e.add(rbox(1.15, 0.16, 0.8, 0.04), WHITE); e.add(box(0.3, 0.19, 0.3), '#ff3f80', { p: [0, 0.01, 0] }); return e.build(); })();
  const stack = new THREE.InstancedMesh(envelope, toy, 12); stack.frustumCulled = false; scene.add(stack);
  const barGeo = (() => { const e = new Kit(); e.add(box(0.55, 1, 0.08), '#ffffff', { p: [0, 0.5, 0] }); return e.build(); })();
  const bars = new THREE.InstancedMesh(barGeo, toy, 3); ['#1b1533', '#ff3f80', '#12b886'].forEach((c, i) => bars.setColorAt(i, new THREE.Color(c))); bars.frustumCulled = false; scene.add(bars);
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), V = new THREE.Vector3(), ONE = new THREE.Vector3(1, 1, 1), S = new THREE.Vector3();
  function desks(count, fill) {
    const n = Math.min(12, count), [x, z] = OWN.feedback;
    for (let i = 0; i < n; i++) stack.setMatrixAt(i, M.compose(V.set(x + 6 + (i % 2), 1.4 + (i >> 1) * 0.18, z + 9), Q.setFromEuler(E.set(0, (i * 2.4 % 1 - 0.5) * 0.5, 0)), ONE));
    stack.count = n; stack.instanceMatrix.needsUpdate = true;
    const [dx, dz] = OWN.trainer; for (let i = 0; i < 3; i++) bars.setMatrixAt(i, M.compose(V.set(dx - 7.4 + i * 0.9, 1.55, dz + 9.2), Q.identity(), S.set(1, 0.25 + (i + 1) * 0.3 + fill * (0.75 - i * 0.16), 1))); bars.instanceMatrix.needsUpdate = true;
  }

  // what a season or a festival is handed: the park and the streets as they are, and whichever houses stand now
  const own4 = [['pay', 1.85, 2, 2.9], ['feedback', 2.42, 2.2, 2.9], ['trainer', 2.12, 2.4, 3], ['owner', 2.12, 2.2, 2.9]].map(([key, z, w, h]) => ({ x: OWN[key][0], z: OWN[key][1], ry: 0, k: OWN_SCALE, door: { x: 0, z, w, h } }));
  const season = createSeason(scene, { mobile, obstacles, trees: park.trees, park: PARK_SPOT, paths: pathPoints(PATHS), edge: ringPoints(-5.4, 1.1), street: [...ringPoints(4.3, 2.2), ...ringPoints(-4.3, 2.2)], burst: (at, kind) => fx.burst(at, kind), ownFireworks: true,
    houses: () => [...own4, ...[...houses.values()].map((h) => ({ x: h.p.x, z: h.p.z, ry: h.p.ry, k: h.k, door: h.door, eave: h.eave }))] });
  const todayRay = new THREE.Raycaster(), todayNdc = new THREE.Vector2(), houses = new Map(), size = new THREE.Vector2(); let designs = 0, distant = false, casters = null;
  /** How one house is drawn from here: from far off the plain version of it, and no shadow. */
  /** A closed company's house is drawn without its colours, greyed and darker. */
  const dimmed = (g) => { const out = g.clone(), c = out.getAttribute('color'); for (let i = 0; i < c.count; i++) { const v = (c.getX(i) * 0.3 + c.getY(i) * 0.6 + c.getZ(i) * 0.1) * 0.5 + 0.1; c.setXYZ(i, v * 0.96, v * 0.96, v); } const fx = out.getAttribute('fx'); if (fx) for (let i = 0; i < fx.count; i++) if (fx.getX(i) > 0) fx.setX(i, 0); return out; };
  const dress = (h) => {
    const plain = distant && h.p.tier === 1; if (plain) h.low ||= companyHouse(h.c.design, h.c.color, true).mesh.geometry; const g = plain ? h.low : h.full;
    h.mesh.geometry = h.dim ? (h.greys.get(g) || h.greys.set(g, dimmed(g)).get(g)) : g; h.mesh.castShadow = !distant && h.p.tier === 1;
  };
  const world = {
    scene, camera, sky, blobs, fx: { burst: fx.burst, jet: fx.jet }, links: fx.links, link: fx.link, obstacles, houses, loopLength: LOOP, loop, curbOf, nearestS, play: park.play,
    cars: cars.cars, freeCar: cars.freeCar, hour: 10, night: 0, // for walking round and flying over: the body of each house, a little forward because the houses are large
    buildings: Object.fromEntries(PLOTS.filter((p) => p.tier === 1).map((p, i) => ['plot' + i, { x: p.x + Math.sin(p.ry) * 0.8, z: p.z + Math.cos(p.ry) * 0.8, ry: p.ry, roof: { y: 15 } }])),
    takeCar(color) { return cars.takeCar(color); },
    setHour(h) { world.hour = ((h % 24) + 24) % 24; world.night = sky.setHour(season.night ? 22 : world.hour); season.grade(sky); },
    /** The one way in for seasons and festivals, as in the company town: `{ season, festival, night }`. */
    setSeason(ids) { season.set(ids); if (ids?.season !== undefined) falling.visible = !calm && (ids.season === null || ids.season === 'spring'); world.setHour(world.hour); }, // the blossom is for spring
    /** What idle characters may join in today (play.js). */
    get party() { return season.party(); },
    /** The day's one small thing in the park: whether a screen point is on it, and doing one step of it. */
    today: () => season.activity(),
    onToday(x, y) { todayNdc.set(x, y); todayRay.setFromCamera(todayNdc, camera); return season.hit(todayRay.ray); },
    /** A closed company: dimmed, not removed. */
    dim(id, on) { const h = houses.get(id); if (h && !!h.dim !== on) { h.dim = on; dress(h); } },
    /** A company's house on its plot. Returns how it is drawn. */
    plot(c, index) {
      let h = houses.get(c.id); const p = PLOTS[index];
      if (!h) { c.design ??= designs++; h = companyHouse(c.design, c.color, p.tier > 1); h.greys = new Map(); h.full = h.mesh.geometry; h.k = SCALE[p.tier]; h.mesh.scale.setScalar(h.k); h.pop = 1; h.c = c; scene.add(h.mesh); houses.set(c.id, h); }
      h.p = p; h.index = index; h.mesh.position.set(p.x, 0, p.z); h.mesh.rotation.y = p.ry; dress(h); return h;
    },
    unplot(c) { const h = houses.get(c.id); if (h) { scene.remove(h.mesh); h.full.dispose(); h.low?.dispose(); for (const g of h.greys.values()) g.dispose(); houses.delete(c.id); } },
    /** From far off (the whole town) everything is drawn more plainly, so that sixty houses stay cheap. */
    detail(far) {
      if (far === distant) return; distant = far;
      if (!casters) { casters = []; scene.traverse((o) => { if (o.isMesh && o.castShadow && !o.isSkinnedMesh) casters.push(o); }); const mine = new Set([...houses.values()].map((h) => h.mesh)); casters = casters.filter((o) => !mine.has(o)); }
      for (const o of casters) o.castShadow = !far; for (const h of houses.values()) dress(h);
    },
    /** The countryside makes way for the streets in use; returns where the streets end. */
    land(tier) { land.setTier(tier); return BACK[Math.max(1, tier)]; },
    /** The town's own places stand on every plot that no company's house has come up on. */
    settle() { places.forEach((m) => { if (m) m.visible = true; }); for (const h of houses.values()) if (places[h.index] && (h.pop >= 1 || h.boom)) places[h.index].visible = false; },
    update(dt, time, people, state) {
      U.uTime.value = time; sky.update(dt, time); season.update(time); renderer.getSize(size); sky.flyM.uniforms.px.value = size.y * renderer.getPixelRatio();
      park.update(dt, time, world.night, renderer.domElement.height); cars.update(dt, world.night); fx.update(dt, time, camera); moveTram(dt, people); desks(state.letters, state.fill);
    },
  };
  world.setHour(10);
  return world;
}
