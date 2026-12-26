// Seasons and festivals in either town (ADR-0083). One entry: set({ season, festival, night }), plain ids
// chosen elsewhere. A season changes the weather and the plants; a festival is added on top of it. The day has
// one small thing to click in the park. An unknown id does nothing. Only what is on today is built, and all of
// it is disposed when it ends. Nothing is counted, stored or sent.
//
// A scene hands itself over as plain data (ctx), so this file knows neither town:
//   mobile
//   park    { x, z, side: { x, z } }   where the day's thing stands, and a second place beside it
//   houses  () => [{ x, z, ry, k, door: { x, z, w, h }, eave?: { x, y, z, w }, gap?: [x, w] }]   house space, front +z
//   street  [[x, z], ...]              points on the pavements
//   paths   [[x, z], ...]              points on the park paths
//   trees   [{ x, z, s, kind }]
//   edge    [[x, z], ...]              a closed line round the park, about a metre apart: festival strings hang along it
//   obstacles [{ x, z, r }]            the walkers' list; what stands here is added and taken out again
//   burst(position, kind)              the town's own sparkles
//   ownFireworks                       true where the town already has its own at night
// What idle characters do with a theme is read from api.party() (play.js). Characters are found as the scene's
// children named "person"; one with work (userData.busy) is never given anything to hold.
import * as THREE from 'three';
import { Kit, U, toy, box, rbox, ball, cyl, cone, torus, puck, lathe, rng } from './build.js';

const PI = Math.PI, TAU = PI * 2, WHITE = '#fffaf2', WOOD = '#c9864c', INK = '#4b4668', LEAF = '#4fae48', SOIL = '#8a5a44';
const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const ease = (t) => { t = clamp01(t); return t * t * (3 - 2 * t); };

/** Winter's snow lies on the town, not on what is put up for the day (a sway below 0 moves nothing; build.js). */
const clear = (k) => { for (let i = 1; i < k.fx.length; i += 3) if (!k.fx[i]) k.fx[i] = -0.25; return k; };
/** The day's thing and what belongs to it are drawn this much larger, about the park spot, to read from far off. */
const BIG = 1.4;

// ---- what one theme owns: a group, and everything to give back -------------------------------------------------
function layer(scene, ctx) {
  const group = new THREE.Group(); group.name = 'season'; scene.add(group);
  const geos = new Set(), mats = new Set(), insts = new Set(), blocks = [], ticks = [];
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(0, 0, 0, 'YXZ'), V = new THREE.Vector3(), S = new THREE.Vector3(), C = new THREE.Color();
  // the stage is the park spot, enlarged: whatever is put on it keeps the same plain coordinates
  const stage = new THREE.Group(); stage.name = 'stage'; group.add(stage);
  let on = false;
  const put = (o) => { geos.add(o.geometry); if (o.material !== toy) mats.add(o.material); if (o.isInstancedMesh) insts.add(o); (on ? stage : group).add(o); return o; };
  const L = {
    group, stage, ticks, mobile: ctx.mobile, put,
    /** A point of the stage, in the town. */
    spot: (x, z) => (on ? [ctx.park.x + (x - ctx.park.x) * BIG, ctx.park.z + (z - ctx.park.z) * BIG] : [x, z]),
    get scale() { return on ? BIG : 1; },
    /** What fn puts in belongs to the day's thing in the park. */
    staged(fn) {
      const was = on; on = true; stage.position.set(ctx.park.x * (1 - BIG), 0, ctx.park.z * (1 - BIG)); stage.scale.setScalar(BIG);
      try {
        const part = fn(), party = part.party;
        // whoever gathers round it stands further out too (never those up on a roof)
        if (party && !was) { party.spots = party.spots.map((q) => (q.y ? q : { ...q, x: L.spot(q.x, q.z)[0], z: L.spot(q.x, q.z)[1] })); if (party.orbit) party.orbit.r *= BIG; }
        return part;
      } finally { on = was; }
    },
    /** What fn puts in belongs to the town at large: drawn at its own size. */
    town(fn) { const was = on; on = false; try { return fn(); } finally { on = was; } },
    on(fn) { ticks.push(fn); },
    /** Many shapes as one mesh of the town's own material. */
    mesh(fn, { at, cast = false } = {}) { const k = new Kit(); if (!cast) k.minShadow = 99; fn(k); const m = clear(k).mesh({ cast }); if (at) m.position.set(...at); return put(m); },
    /** n copies of one shape. set(i, x, y, z, { ry, rx, rz, s, color }); s 0 hides. */
    many(n, fn, { material = toy, name } = {}) {
      const k = new Kit(); k.minShadow = 99; fn(k);
      const m = new THREE.InstancedMesh(clear(k).build(), material, Math.max(1, n)); m.count = n; m.frustumCulled = false; if (name) m.name = name;
      m.set = (i, x, y, z, o = {}) => {
        const s = o.s ?? 1; if (Array.isArray(s)) S.set(...s); else S.setScalar(s);
        m.setMatrixAt(i, M.compose(V.set(x, y, z), Q.setFromEuler(E.set(o.rx || 0, o.ry || 0, o.rz || 0)), S)); m.instanceMatrix.needsUpdate = true;
        if (o.color) { m.setColorAt(i, C.set(o.color)); m.instanceColor.needsUpdate = true; }
      };
      return put(m);
    },
    /** Takes one mesh away again, before the theme ends. */
    drop(m) { m.removeFromParent(); geos.delete(m.geometry); m.geometry.dispose(); if (m.isInstancedMesh) { insts.delete(m); m.dispose(); } },
    block(x, z, r) { const [a, b] = L.spot(x, z), o = { x: a, z: b, r: r * L.scale }; ctx.obstacles.push(o); blocks.push(o); },
    end() {
      scene.remove(group); geos.forEach((g) => g.dispose()); mats.forEach((m) => m.dispose()); insts.forEach((m) => m.dispose());
      for (const o of blocks) { const i = ctx.obstacles.indexOf(o); if (i >= 0) ctx.obstacles.splice(i, 1); }
      ticks.length = 0;
    },
  };
  return L;
}

// ---- small shapes used by more than one theme -----------------------------------------------------------------
const SHAPE = {
  flower: (k) => { for (let i = 0; i < 5; i++) { const a = i / 5 * TAU; k.add(ball(5, 3), '#ffffff', { p: [Math.cos(a) * 0.1, 0, Math.sin(a) * 0.1], s: [0.11, 0.06, 0.11] }); } k.add(ball(5, 3), '#ffd23f', { p: [0, 0.05, 0], s: 0.07 }); },
  dot: (k) => k.add(ball(6, 4), '#ffffff'),
  flake: (k) => k.add(box(1, 0.04, 0.6), '#ffffff'),
  leaf: (k) => { k.add(cone(0.17, 0.62, 4), '#4f9d3a', { p: [0, -0.31, 0], r: [PI, 0, 0], s: [1, 1, 0.3] }); },
  marigold: (k) => k.add(ball(7, 5), '#ffffff', { s: [0.2, 0.18, 0.2] }),
  pennant: (k) => k.add(cone(0.42, 0.85, 3), '#ffffff', { p: [0, -0.42, 0], r: [PI, 0, 0], s: [1, 1, 0.18], glow: 0.35 }),
  diya: (k) => { k.add(lathe([[0.01, 0], [0.13, 0.02], [0.22, 0.14], [0.17, 0.15], [0.01, 0.1]], 7), '#c4643c'); },
  // the flame shines at night
  flame: (k) => { k.add(cone(0.09, 0.3, 5), '#ffd23f', { p: [0, 0.15, 0], glow: 1.8, top: '#ff8a1f' }); k.add(ball(5, 3), '#ffe27a', { p: [0, 0.04, 0], s: [0.09, 0.08, 0.09], glow: 1.8 }); },
  bulb: (k) => k.add(ball(6, 4), '#ffffff', { s: 0.21, glow: 1.6 }),
  lantern: (k) => { k.add(cyl(0.025, 0.025, 0.4, 4), INK, { p: [0, -0.2, 0] }); k.add(ball(8, 6), '#ffffff', { p: [0, -0.72, 0], s: [0.34, 0.4, 0.34], glow: 1.1 }); for (const y of [-0.35, -1.1]) k.add(cyl(0.17, 0.17, 0.09, 8), '#caa23a', { p: [0, y, 0], gloss: 0.6 }); k.add(cone(0.06, 0.22, 5), '#caa23a', { p: [0, -1.24, 0], r: [PI, 0, 0] }); },
  kite: (k) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0.9, 0, -0.68, 0.1, 0, 0, 0.1, 0.06, 0, 0.9, 0, 0, 0.1, 0.06, 0.68, 0.1, 0, -0.68, 0.1, 0, 0, -0.75, 0, 0, 0.1, 0.06, 0, 0.1, 0.06, 0, -0.75, 0, 0.68, 0.1, 0], 3));
    g.computeVertexNormals(); k.add(g, '#ffffff', { glow: 0.25 }); g.dispose();
    for (let i = 0; i < 4; i++) k.add(box(0.24, 0.1, 0.02), '#fff4df', { p: [Math.sin(i * 1.4) * 0.16, -0.95 - i * 0.28, 0], r: [0, 0, i % 2 ? 0.5 : -0.5] });
  },
  stick: (k) => { k.add(cyl(0.04, 0.04, 0.9, 6), '#ffd23f', {}); for (const y of [-0.22, 0.05, 0.32]) k.add(cyl(0.055, 0.055, 0.1, 6), '#e0409a', { p: [0, y, 0] }); },
  glass: (k) => { k.add(cyl(0.14, 0.11, 0.38, 8), '#ffa927', { glow: 0.25, gloss: 0.8 }); k.add(cyl(0.15, 0.15, 0.05, 8), WHITE, { p: [0, 0.21, 0] }); k.add(cyl(0.022, 0.022, 0.32, 4), '#e8454a', { p: [0.06, 0.32, 0], r: [0, 0, -0.3] }); },
  umbrella: (k) => { k.add(lathe([[1.15, 0], [0.85, 0.3], [0.45, 0.48], [0.01, 0.55]], 10), '#ffffff', { gloss: 0.5 }); k.add(cyl(0.035, 0.035, 1.4, 5), INK, { p: [0, -0.2, 0] }); k.add(ball(6, 4), INK, { p: [0, 0.58, 0], s: 0.07 }); },
};

// ---- the weather in the air: one set of points moved on the graphics card -------------------------------------
function falling(L, { n, speed, sway, size, colors, shape, name, height = 40, area = [150, 140, -58] }) {
  if (L.mobile) n = Math.round(n * 0.4);
  const at = new Float32Array(n * 4), col = new Float32Array(n * 3), rnd = rng(31), c = new THREE.Color();
  for (let i = 0; i < n; i++) { at.set([rnd() * area[0] - area[0] / 2, rnd() * height, rnd() * area[1] + area[2], rnd()], i * 4); c.set(colors[i % colors.length]); col.set([c.r, c.g, c.b], i * 3); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3)); g.setAttribute('flake', new THREE.BufferAttribute(at, 4)); g.setAttribute('tint', new THREE.BufferAttribute(col, 3));
  // shape: 0 a soft flake, 1 a rain streak, 2 a turning petal or leaf
  const look = ['float d = length(q); float a = smoothstep(0.5, 0.15, d) * 0.85;',
    'float a = smoothstep(0.07, 0.02, abs(q.x + q.y * 0.12)) * smoothstep(0.5, 0.1, abs(q.y)) * 0.6;',
    'float s = sin(va), o = cos(va); vec2 r = vec2(o * q.x - s * q.y, s * q.x + o * q.y); float a = step(length(r * vec2(1.0, 1.9)), 0.48);'][shape];
  const most = ['7.0', '22.0', '11.0'][shape];
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { uTime: { value: 0 }, uNight: U.uNight },
    vertexShader: `attribute vec4 flake; attribute vec3 tint; uniform float uTime; varying vec3 vc; varying float va; void main() {
      vec3 p = flake.xyz; p.y = mod(flake.y - uTime * ${speed.toFixed(2)} * (0.7 + flake.w * 0.6), ${height.toFixed(1)}); p.x += sin(uTime * 0.6 + flake.w * 6.28) * ${sway.toFixed(2)}; p.z += cos(uTime * 0.4 + flake.w * 6.28) * ${sway.toFixed(2)};
      vc = tint; va = uTime * (1.0 + flake.w) + flake.w * 6.28; vec4 mv = modelViewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = clamp((${size.toFixed(1)} + flake.w * ${(size * 0.8).toFixed(1)}) / -mv.z, 1.5, ${most}); }`,
    fragmentShader: `uniform float uNight; varying vec3 vc; varying float va; void main() { vec2 q = gl_PointCoord - 0.5; ${look} if (a < 0.04) discard; gl_FragColor = vec4(vc * (1.0 - 0.25 * uNight), a);
      #include <colorspace_fragment>
    }`,
  });
  const points = new THREE.Points(g, material); points.frustumCulled = false; points.renderOrder = 21; points.name = name;
  L.town(() => L.put(points)); L.on((t) => { material.uniforms.uTime.value = t; });
}

/** Soft fireworks far away behind the town, only at night; all on the graphics card. */
function fireworks(L, strength) {
  const n = L.mobile ? 250 : 500, a = new Float32Array(n * 3), b = new Float32Array(n), rnd = rng(9);
  for (let i = 0; i < n; i++) { const y = rnd() * 2 - 1, r = Math.sqrt(1 - y * y), t = rnd() * TAU; a.set([Math.cos(t) * r, y, Math.sin(t) * r], i * 3); b[i] = i % 5; }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(a, 3)); g.setAttribute('b', new THREE.BufferAttribute(b, 1));
  const material = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, fog: false, blending: THREE.AdditiveBlending, uniforms: { t: { value: 1.2 }, night: U.uNight, k: { value: strength } },
    vertexShader: `attribute float b; uniform float t, night, k; varying vec3 c; varying float al;
      void main(){ float u = fract(t * 0.2 + b * 0.21); float e = 1.0 - pow(1.0 - min(u * 2.2, 1.0), 3.0); float n = floor(t * 0.2 + b * 0.21);
        vec3 o = b < 2.5 ? vec3((b - 1.0) * 34.0 + sin(n * 12.7 + b) * 12.0, 15.0 + sin(n * 5.3 + b) * 4.0, -64.0 + cos(n * 7.9) * 6.0)
          : vec3((b - 3.5) * 164.0 + sin(n * 9.1) * 6.0, 10.0 + sin(n * 3.3 + b) * 3.0, 4.0 + cos(n * 5.7 + b) * 24.0);
        vec3 q = o + position * e * 10.0 - vec3(0.0, u * u * 6.0, 0.0);
        c = mod(b, 3.0) < 0.5 ? vec3(1.0, 0.45, 0.7) : mod(b, 3.0) < 1.5 ? vec3(1.0, 0.82, 0.3) : vec3(0.45, 0.85, 1.0); al = k * (1.0 - u) * smoothstep(0.6, 0.95, night) * step(u, 0.85);
        vec4 m = viewMatrix * vec4(q, 1.0); gl_Position = projectionMatrix * m; gl_PointSize = clamp(760.0 / -m.z, 2.5, 9.0); }`,
    fragmentShader: 'varying vec3 c; varying float al; void main(){ float d = length(gl_PointCoord - 0.5) * 2.0; if (al < 0.01) discard; gl_FragColor = vec4(c, al * smoothstep(1.0, 0.2, d)); }' });
  const p = new THREE.Points(g, material); p.frustumCulled = false; p.name = 'fireworks'; L.town(() => L.put(p)); if (!L.still) L.on((t) => { material.uniforms.t.value = t; });
}

// ---- on the houses ---------------------------------------------------------------------------------------------
/** A point of a house's own space, in the town. */
function onHouse(h, x, y, z) { const c = Math.cos(h.ry), s = Math.sin(h.ry), k = h.k || 1; return [h.x + (x * c + z * s) * k, y * k, h.z + (-x * s + z * c) * k]; }
/** Points under the front eaves, about `step` apart, leaving the name board free. */
function eavePoints(houses, step, drop) {
  const out = [];
  for (const h of houses) {
    const e = h.eave; if (!e) continue; const w = e.w - 0.8, n = Math.max(2, Math.round(w / step));
    for (let i = 0; i <= n; i++) {
      const x = (e.x || 0) - w / 2 + i * w / n; if (h.gap && Math.abs(x - h.gap[0]) < h.gap[1] / 2 + 0.45) continue;
      out.push({ p: onHouse(h, x, e.y - drop - (i % 2) * 0.18, e.z + 0.14), ry: h.ry, i, k: h.k || 1 });
    }
  }
  return out;
}
/** A swag over each door, and a short fall at both ends. */
function doorPoints(houses, per) {
  const out = [];
  for (const h of houses) {
    const d = h.door; if (!d) continue; const w = d.w + 0.5, k = h.k || 1;
    for (let i = 0; i < per; i++) { const u = i / (per - 1); out.push({ p: onHouse(h, (d.x || 0) - w / 2 + u * w, d.h + 0.42 - Math.sin(u * PI) * 0.3, d.z + 0.34), ry: h.ry, i, k }); }
    for (const side of [-1, 1]) for (let j = 0; j < (per > 6 ? 3 : 2); j++) out.push({ p: onHouse(h, (d.x || 0) + side * w / 2, d.h + 0.14 - j * 0.34, d.z + 0.34), ry: h.ry, i: j, k });
  }
  return out;
}
/** Things hung on every house; made again only when the houses themselves change (the owner's town grows). */
function onHouses(L, ctx, build) {
  let key = null, made = [], next = 0;
  const refresh = () => {
    const houses = ctx.houses(), now = houses.map((h) => `${h.x},${h.z}`).join(';'); if (now === key) return; key = now;
    made.forEach((m) => L.drop(m)); const before = L.group.children.length; L.town(() => build(houses)); made = L.group.children.slice(before);
  };
  refresh(); L.on((t) => { if (t > next) { next = t + 1; refresh(); } });
}
function garlandDoors(L, ctx, colors, leaves = false) {
  onHouses(L, ctx, (houses) => {
    const pts = doorPoints(houses, L.mobile ? 6 : 9);
    const flowers = L.many(pts.length, SHAPE.marigold, { name: 'garlands' }); pts.forEach((q, i) => flowers.set(i, ...q.p, { s: q.k * (leaves && q.i % 2 ? 0.85 : 1.25), color: colors[q.i % colors.length] }));
    if (leaves) { const l = L.many(pts.length, SHAPE.leaf); pts.forEach((q, i) => l.set(i, q.p[0], q.p[1] - 0.04, q.p[2], { ry: q.ry, s: q.i % 2 ? q.k * 1.5 : 0 })); }
  });
}
function eaveString(L, ctx, shape, step, colors, { drop = 0.3, s = 1, name = 'eaves' } = {}) {
  onHouses(L, ctx, (houses) => {
    const pts = eavePoints(houses, step * (L.mobile ? 1.5 : 1), drop); const m = L.many(pts.length, SHAPE[shape], { name });
    pts.forEach((q, i) => m.set(i, ...q.p, { ry: q.ry, s: s * q.k, color: colors[q.i % colors.length] }));
  });
}
function rangoliDoors(L, ctx) {
  onHouses(L, ctx, (houses) => {
    const list = houses.filter((h) => h.door);
    const m = L.many(list.length, (k) => {
      [[1.05, '#e0409a'], [0.82, '#ffd23f'], [0.6, '#2fae9d'], [0.36, WHITE], [0.16, '#ff7a3d']].forEach(([r, c], i) => k.add(cyl(r, r, 0.02, 16), c, { p: [0, i * 0.012, 0], glow: 0.18 }));
      for (let i = 0; i < 8; i++) { const a = i / 8 * TAU; k.add(ball(6, 4), i % 2 ? '#b98cff' : '#ff7a3d', { p: [Math.cos(a) * 1.14, 0.03, Math.sin(a) * 1.14], s: [0.2, 0.03, 0.2], glow: 0.18 }); }
    }, { name: 'rangoli' });
    list.forEach((h, i) => { const p = onHouse(h, h.door.x || 0, 0, h.door.z + 1.55); m.set(i, p[0], 0.09 * (h.k || 1), p[2], { s: 1.35 * (h.k || 1) }); });
  });
}

// ---- round the park ----------------------------------------------------------------------------------------------
/** Posts round the park with something of the day strung between them: what says "festival" from far away. */
function festoon(L, ctx, shape, colors, opt) { L.town(() => strung(L, ctx, shape, colors, opt)); }
function strung(L, ctx, shape, colors, { s = 1, every = 9, gap = 0.95, name = 'festoon' } = {}) {
  const e = ctx.edge, n = Math.max(3, Math.round(e.length / (L.mobile ? every + 4 : every))), posts = Array.from({ length: n }, (_, i) => e[Math.round(i * e.length / n) % e.length]);
  const items = [], cords = [], H = 4;
  posts.forEach((a, i) => {
    const b = posts[(i + 1) % n], dx = b[0] - a[0], dz = b[1] - a[1], len = Math.hypot(dx, dz), m = Math.max(2, Math.round(len / (gap * (L.mobile ? 1.6 : 1)))), ry = Math.atan2(-dz, dx);
    const at = (u) => [a[0] + dx * u, H - Math.sin(u * PI) * 0.9, a[1] + dz * u];
    for (let j = 1; j < m; j++) items.push({ p: at(j / m), ry, c: colors[(items.length) % colors.length] });
    for (let j = 0; j < 4; j++) { const p = at(j / 4), q = at((j + 1) / 4); cords.push({ x: (p[0] + q[0]) / 2, y: (p[1] + q[1]) / 2, z: (p[2] + q[2]) / 2, l: Math.hypot(q[0] - p[0], q[1] - p[1], q[2] - p[2]), ry, rz: Math.atan2(q[1] - p[1], Math.hypot(q[0] - p[0], q[2] - p[2])) }); }
  });
  const post = L.many(n, (k) => { k.add(cyl(0.1, 0.14, H + 0.2, 6), WHITE, { p: [0, (H + 0.2) / 2, 0] }); k.add(ball(7, 5), '#ffcf45', { p: [0, H + 0.3, 0], s: 0.22, glow: 0.8 }); });
  posts.forEach(([x, z], i) => post.set(i, x, 0, z));
  const cord = L.many(cords.length, (k) => k.add(box(1, 0.05, 0.05), INK)); cords.forEach((c, i) => cord.set(i, c.x, c.y, c.z, { ry: c.ry, rz: c.rz, s: [c.l, 1, 1] }));
  const m = L.many(items.length, SHAPE[shape], { name }); items.forEach((q, i) => m.set(i, ...q.p, { ry: q.ry, s, color: q.c }));
}

// ---- kites -----------------------------------------------------------------------------------------------------
const KITES = ['#ff5f6d', '#4aa8ff', '#ffc83d', '#8a5cff', '#12b886', '#ff8fc0'];
function strings(L, n, opacity) {
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 6), 3));
  const lines = new THREE.LineSegments(g, new THREE.LineBasicMaterial({ color: '#ffffff', transparent: true, opacity })); lines.frustumCulled = false; L.put(lines);
  return (i, from, x, y, z) => { g.attributes.position.array.set([...from, x, y, z], i * 6); g.attributes.position.needsUpdate = true; };
}
/** anchors: [[x, y, z]] where the strings are held; homes: where each kite flies. */
function kites(L, homes, anchors) { L.town(() => flying(L, homes, anchors)); }
function flying(L, homes, anchors) {
  const m = L.many(homes.length, SHAPE.kite, { name: 'kites' }), string = strings(L, homes.length, 0.55);
  const fly = (t) => homes.forEach((h, i) => {
    const x = h[0] + Math.sin(t * 0.7 + i * 2.1) * 1.4, y = h[1] + Math.sin(t * 1.1 + i) * 0.7, z = h[2] + Math.cos(t * 0.5 + i) * 0.9;
    m.set(i, x, y, z, { rz: Math.sin(t * 1.3 + i) * 0.28, rx: -0.6, s: 2.5, color: KITES[i % KITES.length] });
    string(i, anchors[i], x, y - 0.5, z);
  });
  fly(0); if (!L.still) L.on(fly);
}

// ---- shared pieces of the park ---------------------------------------------------------------------------------
function table(k, x, z, w, c = WOOD, d = 1.3) {
  k.add(rbox(w, 0.14, d, 0.05), c, { p: [x, 0.95, z] }); for (const s of [-1, 1]) for (const q of [-1, 1]) k.add(cyl(0.07, 0.07, 0.9, 6), SOIL, { p: [x + s * (w / 2 - 0.2), 0.45, z + q * (d / 2 - 0.2)] });
}
function sweets(k, x, y, z, i) {
  k.add(puck(0.36, 0.05, 0.02, 14), '#e8edf5', { p: [x, y, z], gloss: 0.8 });
  const c = ['#ffb21e', '#fff1c9', '#ff8fc0', '#8ed15a'][i % 4];
  for (const [a, b, h] of [[-0.13, 0.06, 0], [0.13, 0.06, 0], [0, -0.12, 0], [0, 0, 0.17]]) k.add(ball(7, 5), c, { p: [x + a, y + 0.14 + h, z + b], s: 0.11 });
}
const flowerBed = (k, x, z, w, d) => { k.add(rbox(w, 0.26, d, 0.1), SOIL, { p: [x, 0.13, z] }); k.add(rbox(w + 0.3, 0.16, d + 0.3, 0.07), '#e8d2ae', { p: [x, 0.08, z] }); };
/** Places in a ring, facing inwards; `from` turns the ring so the gap is where you like. */
function ringSpots(at, r, n, pose, from) { return Array.from({ length: n }, (_, i) => { const a = from + i / n * TAU, x = at.x + Math.cos(a) * r, z = at.z + Math.sin(a) * r * 0.85; return { x, z, ry: Math.atan2(at.x - x, at.z - z), pose }; }); }

// ---- the day's thing to do -------------------------------------------------------------------------------------
/**
 * One small thing in the park: a few taps (or Enter), then a finished moment. apply(p, t) draws the state for
 * any p from 0 to steps. With reduced motion it stands finished already.
 */
function activity(L, ctx, { steps, apply, cue = 3.6, end = 'confetti', at = ctx.park, reach = 2.8, rest }) {
  const [px, pz] = L.spot(at.x, at.z), k = L.scale;
  let want = L.still ? steps : 0, p = want, done = L.still; const pos = new THREE.Vector3(px, 0, pz), v = new THREE.Vector3();
  const arrow = L.mesh((k) => { k.add(cone(0.42, 0.75, 8), '#ffcf2e', { r: [PI, 0, 0], glow: 0.9 }); k.add(ball(8, 6), '#ffcf2e', { p: [0, 0.72, 0], s: 0.24, glow: 0.9 }); }, { at: [at.x, cue, at.z] });
  arrow.name = 'cue'; arrow.visible = !done; apply(p, 0);
  L.on((t, dt) => {
    arrow.position.y = cue + Math.abs(Math.sin(t * 2.4)) * 0.45; arrow.rotation.y = t * 1.6;
    if (p < want) {
      p = Math.min(want, p + dt * 1.6); apply(p, t);
      if (p >= steps && !done) { done = true; ctx.burst(v.copy(pos).setY(2.6 * k), end); ctx.burst(v.copy(pos).setY(1.4 * k), 'sparkle'); }
    } else rest?.(p, t);
  });
  return {
    pos, cue: cue * k, reach: reach * k,
    get done() { return done; }, get step() { return want; }, steps,
    tap() { if (want >= steps) { ctx.burst(v.copy(pos).setY(2.4 * k), 'sparkle'); return; } want++; if (want >= steps) arrow.visible = false; ctx.burst(v.copy(pos).setY((cue - 1.2) * k), 'sparkle'); },
  };
}

// ---- the seasons: weather and plants. `own` is false on a festival day, when the park's middle is the festival's --
const SEASONS = {
  winter(L, ctx, own) {
    U.uSnow.value = 1;
    if (!L.still) falling(L, { n: 900, speed: 2.3, sway: 1.4, size: 420, colors: ['#ffffff'], shape: 0, name: 'snow' });
    const build = () => {
    const at = own ? ctx.park : ctx.park.side;
    L.mesh((k) => { // the snowman
      k.add(cyl(2.2, 2.5, 0.12, 24), '#eef3ff', { p: [0, 0.06, 0] });
      for (const [r, y] of [[1.15, 0.95], [0.82, 2.45], [0.58, 3.55]]) k.add(ball(16, 11), '#f4f7ff', { p: [0, y, 0], s: r });
      for (const s of [-1, 1]) { k.add(ball(6, 5), INK, { p: [s * 0.2, 3.75, 0.52], s: 0.08 }); k.add(cyl(0.05, 0.07, 1.4, 5), SOIL, { p: [s * 1.3, 2.75, 0], r: [0, 0, s * -0.95] }); }
      for (let i = 0; i < 3; i++) k.add(ball(6, 5), INK, { p: [0, 2.85 - i * 0.36, 0.78 + (i === 1 ? 0.04 : 0)], s: 0.09 });
      for (let i = 0; i < 5; i++) k.add(ball(5, 4), INK, { p: [-0.22 + i * 0.11, 3.33 - Math.sin(i / 4 * PI) * 0.08, 0.55], s: 0.045 });
      k.add(cyl(0.62, 0.62, 0.1, 18), '#2c3350', { p: [0, 4.02, 0] }); k.add(cyl(0.4, 0.42, 0.62, 18), '#2c3350', { p: [0, 4.36, 0] }); k.add(cyl(0.43, 0.43, 0.14, 18), '#e8454a', { p: [0, 4.14, 0] });
      if (own) k.add(rbox(0.8, 0.5, 0.8, 0.06), WOOD, { p: [2.1, 0.25, 1.1] });
    }, { at: [at.x, 0, at.z], cast: true });
    L.block(at.x, at.z, 1.5);
    const nose = L.many(1, (k) => k.add(cone(0.14, 0.75, 8), '#ff8a1f', { r: [PI / 2, 0, 0] }), { name: 'carrot' });
    const scarf = L.mesh((k) => { k.add(torus(0.56, 0.16, 6, 18), '#e8454a', { p: [0, 3.02, 0], r: [PI / 2, 0, 0] }); k.add(rbox(0.3, 0.95, 0.14, 0.05), '#e8454a', { p: [0.32, 2.5, 0.72], r: [-0.25, 0, 0.12] }); }, { at: [at.x, 0, at.z] });
    const set = (p) => { // the carrot flies from the crate to the face
      const u = ease(p), a = [2.1, 0.66, 1.1], b = [0, 3.56, 0.85];
      nose.set(0, at.x + a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u + Math.sin(u * PI) * 1.2, at.z + a[2] + (b[2] - a[2]) * u, { ry: (1 - u) * 4 });
      scarf.visible = u >= 1;
    };
    // two little walls of snowballs, and the ones that fly between them
    const forts = [[at.x - 4.2, at.z + 2.2], [at.x + 4.2, at.z + 2.2]];
    L.mesh((k) => { for (const [x, z] of forts) for (let i = 0; i < 6; i++) { const row = i < 3 ? 0 : i < 5 ? 1 : 2, col = i < 3 ? i - 1 : i < 5 ? i - 3.5 : 0; k.add(ball(8, 6), '#e9efff', { p: [x + col * 0.42, 0.24 + row * 0.34, z], s: 0.25 }); } });
    if (!L.still) { const balls = L.many(3, SHAPE.dot); L.on((t) => { for (let i = 0; i < 3; i++) { const u = (t * 0.55 + i / 3) % 1, a = forts[i % 2], b = forts[1 - i % 2]; balls.set(i, a[0] + (b[0] - a[0]) * u, 1.6 + Math.sin(u * PI) * 3, a[1] + (b[1] - a[1]) * u, { s: 0.22 }); } }); }
    const act = own ? activity(L, ctx, { steps: 1, apply: set, cue: 5.8 }) : (set(1), null);
    return { activity: act, end() { U.uSnow.value = 0; }, party: { label: 'having a snowball game', spots: forts.flatMap(([x, z], i) => [0.6, -1.1].map((dz, j) => ({ x: x + (i ? 0.9 : -0.9), z: z + dz, ry: i ? -PI / 2 : PI / 2, pose: j ? 'cheer' : 'kick' }))), say: ['Snowball!', 'Missed me!', 'Brrr!'] } };
    };
    return own ? L.staged(build) : build();
  },

  spring(L, ctx, own) {
    const rnd = rng(12), trees = ctx.trees.filter((t) => !/pine|palm|poplar/.test(t.kind));
    const per = L.mobile ? 7 : 14, bloom = L.many(trees.length * per, (k) => k.add(ball(5, 3), '#ffffff', { glow: 0.06 }), { name: 'blossom' });
    trees.forEach((t, i) => { for (let j = 0; j < per; j++) { const a = j * 2.4 + i, u = 0.1 + rnd() * 0.9, r = Math.sqrt(1 - u * u) * 1.55 * t.s; bloom.set(i * per + j, t.x + Math.cos(a) * r, (2.5 + u * 1.45) * t.s, t.z + Math.sin(a) * r, { s: (0.18 + rnd() * 0.16) * t.s, color: j % 3 ? '#ffb7d5' : '#fff0f7' }); } });
    if (!L.still) falling(L, { n: 260, speed: 0.8, sway: 2.4, size: 330, colors: ['#ffc4de', '#ffe3ef', '#ff9ec4'], shape: 2, name: 'petals', height: 16, area: [110, 100, -36] });
    // fresh flowers round the fountain plaza
    const spots = []; for (let i = 0; i < 160; i++) { const a = i / 160 * TAU; if (Math.abs(Math.sin(a * 2)) < 0.28) continue; const r = 7.9 + rnd() * 0.9; spots.push([Math.cos(a) * r, Math.sin(a) * r]); }
    const F = ['#ff6f7d', '#ffd23f', '#ffffff', '#ff9ed0', '#b98cff', '#ff9a3d'];
    const ring = L.many(spots.length, SHAPE.flower, { name: 'flowers' }); spots.forEach(([x, z], i) => ring.set(i, x, 0.2 + rnd() * 0.1, z, { s: 1.5 + rnd() * 0.5, color: F[(i / 7 | 0) % 6] }));
    let act = null;
    if (own) {
      const at = ctx.park;
      act = L.staged(() => { L.mesh((k) => { for (let i = 0; i < 3; i++) flowerBed(k, (i - 1) * 2.5, 0, 2.2, 2.4); k.add(cyl(0.34, 0.4, 0.62, 12), '#4aa8ff', { p: [4.4, 0.34, 0.5] }); k.add(cyl(0.05, 0.11, 0.8, 8), '#4aa8ff', { p: [3.95, 0.62, 0.5], r: [0, 0, 0.9] }); k.add(torus(0.26, 0.055, 6, 14, PI), '#4aa8ff', { p: [4.45, 0.68, 0.5] }); }, { at: [at.x, 0, at.z], cast: true });
      for (const s of [-2.4, 0, 2.4]) L.block(at.x + s, at.z, 1.2);
      const bed = L.many(84, SHAPE.flower, { name: 'bed' }), stem = L.many(84, (k) => k.add(cyl(0.03, 0.03, 0.5, 4), LEAF, { p: [0, -0.25, 0] }));
      const act = activity(L, ctx, { steps: 3, cue: 3.4, end: 'hearts', apply: (p) => { for (let i = 0; i < 84; i++) { const b = i / 28 | 0, j = i % 28, x = at.x + (b - 1) * 2.5 + (j % 7 - 3) * 0.28, z = at.z + ((j / 7 | 0) - 1.5) * 0.52, u = ease(p - b), y = 0.3 + u * (0.45 + (j % 3) * 0.09); bed.set(i, x, y, z, { s: 0.5 + u * 1.2, color: u > 0.3 ? F[(b * 2 + j % 2) % 6] : '#8ed15a' }); stem.set(i, x, y, z, { s: [1, 0.3 + u * 0.9, 1] }); } } });
      return { activity: act }; }).activity;
    }
    const wings = L.many(L.mobile ? 10 : 22, (k) => { for (const s of [-1, 1]) k.add(ball(6, 4), '#ffffff', { p: [s * 0.17, 0, 0], s: [0.19, 0.02, 0.15] }); k.add(box(0.05, 0.05, 0.26), INK); }, { name: 'butterflies' });
    const flit = (t) => { for (let i = 0; i < wings.count; i++) { const a = i * 2.39, cx = i < 8 ? ctx.park.x + Math.cos(a) * 3.4 : Math.cos(a) * (6 + i % 5 * 3), cz = i < 8 ? ctx.park.z + Math.sin(a) * 2 : 8 + Math.sin(a) * (6 + i % 4 * 3); wings.set(i, cx + Math.sin(t * 0.7 + i) * 1.8, 1.7 + Math.sin(t * 1.9 + i) * 0.5, cz + Math.cos(t * 0.9 + i * 1.7) * 1.8, { ry: t * 0.7 + i, s: [(0.6 + 0.4 * Math.abs(Math.sin(t * 9 + i))) * 1.4, 1.4, 1.4], color: ['#ffd23f', '#ff8fc0', '#7fd0ff', '#ffffff'][i % 4] }); } };
    flit(2); if (!L.still) L.on(flit);
    return { activity: act };
  },

  summer(L, ctx, own) {
    const stall = () => {
    const at = own ? ctx.park : ctx.park.side;
    L.mesh((k) => { // the mango stall, with its awning and two baskets of fruit
      table(k, 0, 0, 4.2, '#e8b57a', 1.6); k.add(rbox(4.3, 0.55, 0.14, 0.05), '#2f8f6b', { p: [0, 0.68, 0.8] });
      for (const s of [-1, 1]) k.add(cyl(0.08, 0.08, 3.5, 8), WHITE, { p: [s * 2.05, 1.75, -0.7] });
      for (let i = 0; i < 9; i++) { const c = i % 2 ? WHITE : '#ffa927'; k.add(rbox(0.5, 0.1, 2.1, 0.04), c, { p: [-2 + i * 0.5, 3.5, -0.1], r: [0.2, 0, 0] }); k.add(cyl(0.25, 0.25, 0.07, 10), c, { p: [-2 + i * 0.5, 3.28, 0.93], r: [PI / 2, 0, 0], s: [1, 1, 0.8] }); }
      for (const x of [-1.55, 1.55]) { k.add(lathe([[0.01, 0], [0.45, 0], [0.62, 0.34], [0.55, 0.36]], 12), '#b9783f', { p: [x, 1.02, 0.1] }); for (let i = 0; i < 9; i++) { const a = i * 2.4, r = i < 6 ? 0.34 : 0.14; k.add(ball(8, 6), '#ffb21e', { p: [x + Math.cos(a) * r, i < 6 ? 1.4 : 1.62, 0.1 + Math.sin(a) * r], s: [0.2, 0.17, 0.17], top: '#ffd54a' }); } }
    }, { at: [at.x, 0, at.z], cast: true });
    L.block(at.x, at.z, 2.3);
    const glass = L.many(3, SHAPE.glass, { name: 'juice' }), juice = (p) => { for (let i = 0; i < 3; i++) { const u = ease(p - i); glass.set(i, at.x - 0.6 + i * 0.6, 1.05 + u * 0.38, at.z + 0.4, { s: u > 0 ? 0.6 + u * 1.3 : 0 }); } };
    const act = own ? activity(L, ctx, { steps: 3, apply: juice, cue: 4.8 }) : (juice(3), null);
    return { activity: act };
    };
    const { activity: act } = own ? L.staged(stall) : stall();
    // big paper fans beside the doors
    onHouses(L, ctx, (houses) => {
      const list = houses.filter((h) => h.door), m = L.many(list.length * 2, (k) => { for (let i = 0; i < 11; i++) { const a = -1.35 + i * 0.27; k.add(box(0.2, 0.9, 0.04), i % 2 ? '#ffffff' : '#ffd9a0', { p: [Math.sin(a) * 0.45, Math.cos(a) * 0.45, i % 2 * 0.03], r: [0, 0, -a] }); } k.add(ball(6, 4), '#c9793f', { s: 0.11 }); k.add(cyl(0.04, 0.04, 0.5, 5), '#c9793f', { p: [0, -0.28, 0] }); }, { name: 'fans' });
      list.forEach((h, i) => [-1, 1].forEach((s, j) => m.set(i * 2 + j, ...onHouse(h, (h.door.x || 0) + s * (h.door.w / 2 + 0.75), 2, h.door.z + 0.3), { ry: h.ry, rz: s * -0.35, s: 1.6 * (h.k || 1), color: ['#ff8f8f', '#8fd3ff', '#ffe27a'][i % 3] })));
    });
    worn(L, ctx, SHAPE.glass, [['aRF', 0, -0.34, 0.09, 1.2]], { name: 'drinks', when: (o, b, i) => !o.userData.busy && i % 2 === 0 });
    return { activity: act, grade: (sky) => { sky.sun.intensity *= 1.14; sky.sun.color.lerp(tone.set('#ffd98a'), 0.3); sky.state.top.lerp(tone.set('#2f86f0'), 0.3); sky.state.hor.lerp(tone.set('#ffefc8'), 0.45 * (1 - sky.state.night)); } };
  },

  monsoon(L, ctx, own) {
    U.uWet.value = 1;
    const rnd = rng(5);
    // puddles on the paths and pavements, with rings where drops land
    const spots = [...ctx.paths.filter((_, i) => i % 9 === 4), ...ctx.street.filter((_, i) => i % 11 === 3)].slice(0, L.mobile ? 24 : 44).map(([x, z]) => [x + rnd() - 0.5, z + rnd() - 0.5, 0.7 + rnd() * 0.8]);
    const pm = new THREE.MeshLambertMaterial({ color: '#a9cdf0', emissive: '#41607f', transparent: true, opacity: 0.62, depthWrite: false });
    const puddle = L.many(spots.length, (k) => k.add(cyl(1, 1, 0.01, 18), '#ffffff'), { material: pm, name: 'puddles' }); spots.forEach(([x, z, r], i) => puddle.set(i, x, 0.035, z, { ry: i, s: [r * 1.25, 1, r * 0.75] }));
    const rm = new THREE.MeshBasicMaterial({ color: '#f4fbff', transparent: true, opacity: 0.75, depthWrite: false });
    const rings = L.many(spots.length * 2, (k) => k.add(torus(1, 0.05, 3, 18), '#ffffff', { r: [PI / 2, 0, 0] }), { material: rm, name: 'rings' });
    const ripple = (t) => spots.forEach(([x, z, r], i) => { for (let j = 0; j < 2; j++) { const u = (t * 0.8 + i * 0.37 + j * 0.5) % 1; rings.set(i * 2 + j, x + (j - 0.5) * r * 0.7, 0.05, z, { s: [r * u * 0.8, 1 - u, r * u * 0.55] }); } });
    ripple(0.4); if (!L.still) { L.on(ripple); falling(L, { n: 1700, speed: 24, sway: 0.1, size: 1500, colors: ['#e3f1ff'], shape: 1, name: 'rain', height: 30 }); }
    const UMB = ['#ff5f6d', '#4aa8ff', '#ffc83d', '#8a5cff', '#12b886', '#ff8fc0'];
    worn(L, ctx, SHAPE.umbrella, [['torso', 0, 2.05, 0.12, 1]], {
      name: 'umbrellas', color: (i) => UMB[i % 6],
      when: (o, b, i, dt) => { // for whoever is walking, and a moment after
        const d = Math.hypot(o.position.x - b.x, o.position.z - b.z); b.x = o.position.x; b.z = o.position.z;
        b.walking = dt && d / dt > 0.6 && d < 3 ? 1.2 : Math.max(0, b.walking - dt);
        return (L.still ? !o.userData.busy : b.walking > 0) && o.position.y < 1 && Math.hypot(o.position.x - ctx.park.x, o.position.z - ctx.park.z) > 9; // the day's thing stays in sight
      },
    });
    const act = own ? L.staged(() => { // a duckling in the rain, and an umbrella to open for it
      const at = ctx.park;
      L.mesh((k) => {
        k.add(cyl(1.7, 1.9, 0.1, 22), '#b9a58c', { p: [0, 0.05, 0] });
        k.add(ball(14, 10), '#ffd23f', { p: [0, 0.62, 0], s: [0.62, 0.5, 0.75] }); k.add(ball(12, 9), '#ffd23f', { p: [0, 1.25, 0.32], s: 0.42 }); k.add(cone(0.15, 0.34, 8), '#ff8a1f', { p: [0, 1.18, 0.8], r: [PI / 2, 0, 0] });
        for (const s of [-1, 1]) { k.add(ball(6, 5), INK, { p: [s * 0.17, 1.38, 0.66], s: 0.065 }); k.add(ball(8, 6), '#ffc02e', { p: [s * 0.55, 0.65, -0.05], s: [0.16, 0.28, 0.45] }); k.add(rbox(0.26, 0.08, 0.36, 0.03), '#ff8a1f', { p: [s * 0.24, 0.14, 0.3] }); }
      }, { at: [at.x, 0, at.z], cast: true });
      L.block(at.x, at.z, 1);
      const canopy = L.many(1, SHAPE.umbrella, { name: 'opened' });
      return { activity: activity(L, ctx, { steps: 1, cue: 4.8, end: 'hearts', apply: (p) => { const u = ease(p); canopy.set(0, at.x + 1.5 - u * 1.3, 1.25 + u * 1.75, at.z - 0.1, { rz: -0.5 * (1 - u) - 0.08 * u, s: [0.2 + u * 1.3, 1.5 - u * 0.2, 0.2 + u * 1.3], color: '#ff5f6d' }); } }) };
    }).activity : null;
    return {
      activity: act, end() { U.uWet.value = 0; },
      grade: (sky) => { const night = sky.state.night, g = tone.set('#8793a8').multiplyScalar(1 - 0.65 * night); sky.state.top.lerp(g, 0.7); sky.state.hor.lerp(g.offsetHSL(0, 0, 0.14 * (1 - night)), 0.75); sky.sun.intensity *= 0.55; sky.hemi.intensity *= 1.05; sky.hemi.color.lerp(tone.set('#c3d0e6'), 0.4); },
    };
  },

  autumn(L, ctx, own) {
    U.uAutumn.value = 1;
    const C = ['#ff8a1f', '#e8581c', '#ffc02e', '#c9481c'], rnd = rng(17);
    if (!L.still) falling(L, { n: 300, speed: 1.1, sway: 2.2, size: 430, colors: C, shape: 2, name: 'leaves', height: 14, area: [110, 100, -36] });
    const under = ctx.trees.filter((t) => !/pine|palm/.test(t.kind)), per = L.mobile ? 6 : 12;
    const lying = L.many(under.length * per, SHAPE.flake, { name: 'fallen' });
    under.forEach((t, i) => { for (let j = 0; j < per; j++) { const a = rnd() * TAU, r = (0.4 + rnd() * 2) * t.s; lying.set(i * per + j, t.x + Math.cos(a) * r, 0.06 + rnd() * 0.04, t.z + Math.sin(a) * r, { ry: rnd() * TAU, s: [0.36, 1, 0.34], color: C[(i + j) % 4] }); } });
    const raking = () => {
    const at = own ? ctx.park : ctx.park.side, N = L.mobile ? 180 : 330;
    const heap = L.many(N, (k) => k.add(cone(0.55, 1, 4), '#ffffff', { s: [1, 0.12, 0.6] }), { name: 'heap' });
    const leaves = Array.from({ length: N }, (_, i) => { // where it lies scattered, and where it lies in the heap
      const a = rnd() * TAU, r = 2.4 + rnd() * 2.6, b = rnd() * TAU, q = Math.sqrt(rnd()) * 2;
      return { from: [at.x + Math.cos(a) * r, 0.08, at.z + Math.sin(a) * r * 0.7], to: [at.x + Math.cos(b) * q, 0.1 + (1 - (q / 2) ** 2) * 1.5 * (0.65 + rnd() * 0.35), at.z + Math.sin(b) * q * 0.8], when: i % 3, ry: rnd() * TAU, tilt: rnd() - 0.5 };
    });
    const rake = (p) => leaves.forEach((q, i) => { const u = i < N * 0.3 ? 1 : ease(p - q.when); heap.set(i, q.from[0] + (q.to[0] - q.from[0]) * u, q.from[1] + (q.to[1] - q.from[1]) * u + Math.sin(u * PI) * 0.9, q.from[2] + (q.to[2] - q.from[2]) * u, { ry: q.ry + u * 2, rz: q.tilt * u, s: 0.62, color: C[i % 4] }); });
    L.mesh((k) => { k.add(cyl(0.07, 0.07, 3.2, 6), WOOD, { p: [2.9, 1.35, 0], r: [0, 0, 0.35] }); k.add(rbox(1.1, 0.14, 0.2, 0.04), '#59607e', { p: [3.45, 0.1, 0] }); for (let i = 0; i < 7; i++) k.add(box(0.06, 0.24, 0.08), '#59607e', { p: [2.98 + i * 0.16, 0.1, 0] }); }, { at: [at.x, 0, at.z], cast: true });
    L.block(at.x, at.z, 1.6);
    const act = own ? activity(L, ctx, { steps: 3, apply: rake, cue: 3.8 }) : (rake(3), null);
    return { activity: act };
    };
    const { activity: act } = own ? L.staged(raking) : raking();
    return { activity: act, end() { U.uAutumn.value = 0; } };
  },
};
const tone = new THREE.Color();

// ---- things the characters hold or wear ------------------------------------------------------------------------
const bonesOf = new WeakMap(), PEOPLE = 96;
/** Instances that ride on a bone of each chosen character. parts: [[bone, x, y, z, size]] */
function worn(L, ctx, shape, parts, opt) { L.town(() => wear(L, ctx, shape, parts, opt)); }
function wear(L, ctx, shape, parts, { name, when, color, scale }) {
  const m = L.many(PEOPLE * parts.length, shape, { name }), M = new THREE.Matrix4(), T = new THREE.Matrix4(), S = new THREE.Vector3(), Q = new THREE.Quaternion(), V = new THREE.Vector3(), C = new THREE.Color();
  const place = (t, dt) => {
    let n = 0, i = -1;
    for (const o of ctx.scene.children) {
      if (o.name !== 'person' || !o.visible || o.position.y < -50) continue;
      let b = bonesOf.get(o);
      if (!b) { b = { x: o.position.x, z: o.position.z, walking: 0 }; for (const n2 of ['head', 'torso', 'aLF', 'aRF']) b[n2] = o.getObjectByName(n2); bonesOf.set(o, b); }
      i++;
      if (!b.torso || n + parts.length > m.instanceMatrix.count || !when(o, b, i, dt)) continue;
      parts.forEach(([bone, x, y, z, s], j) => {
        b[bone].updateWorldMatrix(true, false);
        m.setMatrixAt(n, M.multiplyMatrices(b[bone].matrixWorld, T.compose(V.set(x, y, z), Q, S.setScalar(s * (scale ? scale(i, j, t) : 1)))));
        if (color) m.setColorAt(n, C.set(color(i, j))); n++;
      });
    }
    m.count = n; m.instanceMatrix.needsUpdate = true; if (m.instanceColor) m.instanceColor.needsUpdate = true;
  };
  place(0, 0); L.on(place);
}
/** Coloured marks on everyone's clothes after Holi play; they fade, and fresh ones come with each throw. */
function holiMarks(L, ctx) {
  const P = ['#ff3f8e', '#ffc21a', '#25c46b', '#2f9bff', '#9b4dff']; let fresh = 0, now = 0;
  worn(L, ctx, SHAPE.dot, [['torso', 0.14, 0.3, 0.31, 0.12], ['torso', -0.17, 0.08, 0.3, 0.1], ['torso', 0.3, 0.4, 0.08, 0.12], ['torso', -0.12, 0.3, -0.31, 0.14], ['head', -0.3, 0.55, 0.4, 0.07]], {
    name: 'marks', color: (i, j) => P[(i + j) % 5], when: () => true,
    scale: (i, j, t) => { now = t; return L.still ? 1 : 1 - 0.75 * clamp01((t - fresh - j * 6) / 70); },
  });
  return () => { fresh = now; };
}

// ---- the festivals, each on top of the day's season ------------------------------------------------------------
const FESTIVALS = {
  newyear(L, ctx) {
    const at = ctx.park, F = ['#ff5f6d', '#ffc83d', '#4cc9a6', '#4aa8ff', '#ff8fc0'];
    // streamers: little pennants on strings between poles
    const poles = [[-8, -3], [8, -3], [8, 6], [-8, 6]].map(([x, z]) => [at.x + x, at.z + z]);
    L.mesh((k) => { for (const [x, z] of poles) { k.add(cyl(0.1, 0.13, 5.4, 8), WHITE, { p: [x, 2.7, z] }); k.add(ball(8, 6), '#ffcf45', { p: [x, 5.5, z], s: 0.22, glow: 0.8 }); } });
    for (const [x, z] of poles) L.block(x, z, 0.3);
    const flags = L.many(4 * 14, (k) => k.add(cone(0.28, 0.66, 3), '#ffffff', { r: [PI, 0, 0], s: [1, 1, 0.2], glow: 0.35 }), { name: 'streamers' });
    for (let s = 0; s < 4; s++) { const a = poles[s], b = poles[(s + 1) % 4]; for (let i = 0; i < 14; i++) { const u = (i + 0.5) / 14; flags.set(s * 14 + i, a[0] + (b[0] - a[0]) * u, 5 - Math.sin(u * PI) * 0.9, a[1] + (b[1] - a[1]) * u, { ry: Math.atan2(-(b[1] - a[1]), b[0] - a[0]), color: F[i % 5] }); } }
    eaveString(L, ctx, 'bulb', 1.2, F);
    festoon(L, ctx, 'pennant', F, { gap: 1.1 });
    if (!L.still) falling(L, { n: 220, speed: 1.2, sway: 1.6, size: 300, colors: F, shape: 2, name: 'confetti', height: 18, area: [60, 60, -12] });
    if (!ctx.ownFireworks) fireworks(L, 1);
    L.mesh((k) => { table(k, 0, 0, 2.2, '#8a5cff'); k.add(cone(0.55, 1.1, 14), '#ffcf45', { p: [0, 1.55, 0], r: [PI, 0, 0], gloss: 0.6 }); k.add(torus(0.55, 0.08, 6, 18), '#e8454a', { p: [0, 2.1, 0], r: [PI / 2, 0, 0] }); }, { at: [at.x, 0, at.z], cast: true });
    L.block(at.x, at.z, 1.3);
    const N = 70, pop = L.many(N, SHAPE.flake, { name: 'popped' }), rnd = rng(8), dirs = Array.from({ length: N }, () => [rnd() * TAU, 1 + rnd() * 3.6, rnd()]);
    return { activity: activity(L, ctx, { steps: 1, cue: 4.4, apply: (p) => dirs.forEach(([a, r, h], i) => { const u = ease(p), y = 2.2 * (1 - u) + u * 0.08 + Math.sin(u * PI) * (3 + h * 3); pop.set(i, at.x + Math.cos(a) * r * u, y, at.z + Math.sin(a) * r * u, { ry: a + u * 8, rz: (1 - u) * a, s: u > 0.02 ? [0.36, 1, 0.32] : 0, color: F[i % 5] }); }) }) };
  },

  uttarayan: (L, ctx) => { festoon(L, ctx, 'pennant', KITES, { gap: 1.2 }); return kiteDay(L, ctx, 20, true); },

  republic(L, ctx) {
    calmBeds(L, ctx);
    kites(L, [[-18, 12, 8], [11, 13, -2], [-4, 14, -10], [17, 11, 24], [-13, 11, 27], [3, 13, 6]], [[-18, 1.2, 20], [11, 1.2, 10], [-4, 1.2, 2], [17, 1.2, 36], [-13, 1.2, 37], [3, 1.2, 16]]);
    festoon(L, ctx, 'pennant', CALM, { gap: 1.1 });
    const at = ctx.park;
    L.mesh((k) => { flowerBed(k, 0, 0, 6.4, 1.8); k.add(cyl(0.3, 0.36, 0.55, 12), '#4aa8ff', { p: [4.1, 0.3, 0.4] }); k.add(cyl(0.05, 0.1, 0.7, 8), '#4aa8ff', { p: [3.7, 0.55, 0.4], r: [0, 0, 0.9] }); }, { at: [at.x, 0, at.z], cast: true });
    for (const s of [-2, 0, 2]) L.block(at.x + s, at.z, 1);
    const plant = L.many(3, (k) => { k.add(cyl(0.07, 0.1, 1.2, 6), SOIL, { p: [0, 0.6, 0] }); for (const [x, y, z, r] of [[0, 1.35, 0, 0.42], [-0.3, 1.05, 0.05, 0.27], [0.3, 0.95, -0.05, 0.27]]) k.add(ball(10, 8), LEAF, { p: [x, y, z], s: [r, r * 0.8, r], top: '#a8e66c' }); }, { name: 'saplings' });
    return { activity: activity(L, ctx, { steps: 3, cue: 3.8, end: 'sparkle', apply: (p) => { for (let i = 0; i < 3; i++) plant.set(i, at.x + (i - 1) * 2, 0.2, at.z, { s: 1.8 * ease(p - i) }); } }) };
  },

  independence(L, ctx) { calmBeds(L, ctx); festoon(L, ctx, 'pennant', CALM, { gap: 1.1 }); return kiteDay(L, ctx, 12, false); },

  holi(L, ctx) {
    const at = ctx.park, P = ['#ff3f8e', '#ffc21a', '#25c46b', '#2f9bff', '#9b4dff'], rnd = rng(6);
    festoon(L, ctx, 'pennant', P, { gap: 1.1 });
    // splashes of colour all over the park and its pavements
    L.town(() => {
      const spots = [...Array.from({ length: 90 }, () => { const a = rnd() * TAU, r = 3 + Math.sqrt(rnd()) * 16; return [at.x + Math.cos(a) * r, at.z - 9 + Math.sin(a) * r * 1.3]; }), ...ctx.street.filter((_, i) => i % 3 === 0), ...ctx.paths.filter((_, i) => i % 4 === 0)];
      const splash = L.many(spots.length, (k) => { k.add(cyl(1, 1, 0.01, 8, true), '#ffffff'); k.add(cyl(0.01, 1, 0.002, 8, true), '#ffffff'); for (let i = 0; i < 3; i++) { const a = i * 2.2; k.add(cyl(0.01, 0.3, 0.004, 6, true), '#ffffff', { p: [Math.cos(a) * 1.35, 0, Math.sin(a) * 1.35] }); } }, { name: 'splashes' });
      if (L.mobile) splash.count = Math.ceil(spots.length * 0.6);
      spots.forEach(([x, z], i) => splash.set(i, x, 0.05 + (i % 5) * 0.003, z, { s: [0.45 + rnd() * 0.75, 1, 0.4 + rnd() * 0.6], ry: rnd() * TAU, color: P[i % 5] }));
    });
    L.mesh((k) => { table(k, 0, 0, 4.6, '#fff4df'); P.forEach((c, i) => { const x = -1.7 + i * 0.85; k.add(lathe([[0.01, 0], [0.22, 0], [0.36, 0.2], [0.3, 0.22]], 12), '#c4643c', { p: [x, 1.02, 0] }); k.add(cone(0.29, 0.34, 10), c, { p: [x, 1.38, 0], glow: 0.15 }); }); }, { at: [at.x, 0, at.z], cast: true });
    L.block(at.x, at.z, 2.3);
    // soft puffs of powder: four on their own, and three that are thrown
    const each = L.mobile ? 14 : 30, puffs = [[-6, 2.5], [6, 3], [-2, 6], [3.5, -3.5], [-2.6, 0], [0.4, -0.6], [2.6, 0.2]];
    const dust = L.many(puffs.length * each, (k) => k.add(ball(6, 4), '#ffffff', { glow: 0.3 }), { material: new THREE.MeshLambertMaterial({ vertexColors: true, transparent: true, opacity: 0.72, depthWrite: false }), name: 'powder' });
    const bits = Array.from({ length: each }, () => [rnd() * TAU, rnd(), rnd()]);
    const cloud = (n, u, y = 0.6) => bits.forEach(([a, r, h], i) => dust.set(n * each + i, at.x + puffs[n][0] + Math.cos(a) * r * 2.4 * u, y + h * 2.2 * u + u * 0.8, at.z + puffs[n][1] + Math.sin(a) * r * 2.4 * u, { s: u <= 0 || u >= 1 ? 0 : (0.25 + 0.36 * h) * Math.sin(u * PI), color: P[n % 5] }));
    const ambient = (t) => { for (let n = 0; n < 4; n++) cloud(n, L.still ? 0.55 : clamp01(((t * 0.3 + n * 0.27) % 1) * 1.6)); };
    for (let n = 4; n < 7; n++) cloud(n, 0); ambient(0); if (!L.still) L.on(ambient);
    const freshen = holiMarks(L, ctx);
    let last = 0;
    const act = activity(L, ctx, { steps: 3, cue: 4, apply: (p) => { for (let i = 0; i < 3; i++) cloud(4 + i, L.still ? 0.55 : clamp01(p - i), 1.3); if (Math.ceil(p) > last) { last = Math.ceil(p); freshen(); } } });
    return { activity: act, party: { label: 'playing with colours', spots: ringSpots(at, 5, 6, 'cheer', 0.4), say: ['Happy Holi!', 'Got you!', 'So colourful!'] } };
  },

  ugadi(L, ctx) { garlandDoors(L, ctx, ['#ffb21e', '#ffffff', '#ffd23f'], true); festoon(L, ctx, 'leaf', ['#ffffff'], { s: 1.7, gap: 0.6 }); return arch(L, ctx, true, ['#ffffff', '#ffb21e']); },
  dussehra(L, ctx) {
    garlandDoors(L, ctx, ['#ff9a1f', '#ffc21a']);
    eaveString(L, ctx, 'marigold', 0.5, ['#ff9a1f', '#ff9a1f', '#ffd23f'], { drop: 0.25 });
    festoon(L, ctx, 'marigold', ['#ff9a1f', '#ff9a1f', '#ffc21a'], { s: 1.6, gap: 0.6 });
    return arch(L, ctx, false, ['#ff9a1f', '#ffc21a']);
  },

  eidfitr: (L, ctx) => eid(L, ctx, false),
  eidadha: (L, ctx) => eid(L, ctx, true),

  rakhi(L, ctx) {
    const at = ctx.park, C = ['#e8454a', '#ffc21a', '#e0409a', '#2fae9d', '#8a5cff', '#ff8a3c'];
    L.mesh((k) => { // the thread stall, and a post in front of it to tie on
      table(k, 0, -0.6, 4.6, '#fff4df', 1.4);
      for (const s of [-1, 1]) k.add(cyl(0.08, 0.08, 3.4, 8), WOOD, { p: [s * 2.25, 1.7, -1.1] });
      k.add(rbox(4.8, 0.16, 0.16, 0.05), WOOD, { p: [0, 3.35, -1.1] }); k.add(rbox(4.8, 0.14, 0.14, 0.05), WOOD, { p: [0, 2.45, -1.1] });
      for (let r = 0; r < 2; r++) for (let i = 0; i < 9; i++) { const x = -1.85 + i * 0.46, y = 2.9 - r * 0.9, c = C[(i + r * 3) % 6]; k.add(cyl(0.025, 0.025, 0.7, 4), c, { p: [x, y, -1.1] }); k.add(puck(0.17, 0.08, 0.03, 10), c, { p: [x, y - 0.05, -1.04], r: [PI / 2, 0, 0] }); k.add(ball(6, 4), '#fff0b8', { p: [x, y - 0.05, -0.94], s: 0.07, glow: 0.5 }); }
      for (let i = 0; i < 4; i++) sweets(k, -1.5 + i, 1.03, -0.45, i);
      k.add(cyl(0.14, 0.17, 2.3, 10), '#e8b57a', { p: [0, 1.15, 1.2] }); k.add(puck(0.55, 0.16, 0.06, 16), '#c9793f', { p: [0, 0, 1.2] });
    }, { at: [at.x, 0, at.z], cast: true });
    L.block(at.x - 1.2, at.z - 0.6, 1.3); L.block(at.x + 1.2, at.z - 0.6, 1.3); L.block(at.x, at.z + 1.2, 0.6);
    const tied = L.many(3, (k) => { k.add(torus(0.21, 0.06, 6, 18), '#ffffff', { r: [PI / 2, 0, 0] }); k.add(puck(0.2, 0.09, 0.03, 12), '#ffffff', { p: [0, 0, 0.24], r: [PI / 2, 0, 0] }); k.add(ball(7, 5), '#fff0b8', { p: [0, 0, 0.36], s: 0.09, glow: 0.6 }); }, { name: 'threads' });
    eaveString(L, ctx, 'marigold', 1.1, C, { drop: 0.25 });
    festoon(L, ctx, 'marigold', C, { s: 1.6, gap: 0.75 });
    return { activity: activity(L, ctx, { steps: 3, cue: 4.6, end: 'hearts', at: { x: at.x, z: at.z + 1.2 }, apply: (p) => { for (let i = 0; i < 3; i++) { const u = ease(p - i); tied.set(i, at.x, 1.1 + i * 0.44 + (1 - u) * 1.2, at.z + 1.2, { s: u > 0 ? 1.25 : 0, ry: (1 - u) * 6, color: C[i * 2] }); } } }) };
  },

  onam(L, ctx) {
    const at = ctx.park, rnd = rng(4);
    // the flower carpet: rings of petals; the first two lie ready, each tap adds one
    const rings = [[0, '#ffc21a'], [0.75, '#ffffff'], [1.45, '#e8454a'], [2.15, '#ff8a1f'], [2.85, '#8a3fb8'], [3.55, '#3f9d4a']];
    const list = [];
    rings.forEach(([r, c], ring) => {
      const n = r ? Math.round(r * TAU / (L.mobile ? 0.34 : 0.25)) : 24;
      for (let j = 0; j < (r ? n * 3 : n); j++) { const a = (r ? Math.floor(j / 3) : j) / n * TAU + rnd() * 0.06, q = r ? r + ((j % 3) - 1) * 0.21 : Math.sqrt(rnd()) * 0.42; list.push({ ring, c, x: at.x + Math.cos(a) * q, z: at.z + Math.sin(a) * q }); }
    });
    const petals = L.many(list.length, (k) => k.add(ball(6, 3), '#ffffff', { s: [1, 0.35, 1], glow: 0.12 }), { name: 'carpet' });
    const draw = (p) => list.forEach((q, i) => { const u = q.ring < 2 ? 1 : ease(p - (q.ring - 2)); petals.set(i, q.x, 0.08 + (1 - u) * 2.2, q.z, { s: u > 0 ? 0.18 : 0, color: q.c }); });
    L.mesh((k) => { k.add(puck(0.42, 0.14, 0.05, 14), '#caa23a', { gloss: 0.8 }); k.add(cyl(0.09, 0.13, 0.8, 8), '#caa23a', { p: [0, 0.5, 0], gloss: 0.8 }); k.add(puck(0.3, 0.12, 0.04, 12), '#caa23a', { p: [0, 0.9, 0], gloss: 0.8 }); k.add(cone(0.11, 0.36, 8), '#ffd23f', { p: [0, 1.24, 0], glow: 1.6 }); }, { at: [at.x, 0, at.z], cast: true });
    L.block(at.x, at.z, 0.5);
    garlandDoors(L, ctx, ['#ffc21a', '#ffffff', '#ff8a1f']);
    festoon(L, ctx, 'marigold', ['#ffc21a', '#ffffff', '#ff8a1f'], { s: 1.6, gap: 0.65 });
    return { activity: activity(L, ctx, { steps: 4, cue: 3.4, apply: draw }), party: { label: 'admiring the flower carpet', spots: ringSpots(at, 5.4, 5, 'idle', 0.9), say: ['So pretty!', 'One more ring?', 'Happy Onam!'] } };
  },

  janmashtami(L, ctx) {
    const at = ctx.park, C = ['#ffc21a', '#ff8a1f', '#ffffff', '#e0409a'];
    L.mesh((k) => { // a frame with three hanging pots
      for (const s of [-1, 1]) { k.add(cyl(0.14, 0.18, 4.8, 8), WOOD, { p: [s * 3.2, 2.4, 0] }); k.add(puck(0.5, 0.3, 0.08, 14), '#e8815a', { p: [s * 3.2, 0, 0] }); }
      k.add(rbox(6.9, 0.24, 0.26, 0.08), WOOD, { p: [0, 4.8, 0] });
      for (const x of [-1.9, 0, 1.9]) { const y = x ? 3.15 : 2.45; k.add(cyl(0.03, 0.03, 4.8 - y - 0.45, 5), '#e8b57a', { p: [x, (4.8 + y + 0.45) / 2, 0] }); k.add(lathe([[0.01, -0.52], [0.36, -0.46], [0.6, -0.1], [0.55, 0.24], [0.3, 0.42], [0.38, 0.55], [0.3, 0.56]], 16), '#c4643c', { p: [x, y, 0], gloss: 0.35 }); k.add(torus(0.53, 0.035, 5, 20), WHITE, { p: [x, y + 0.2, 0], r: [PI / 2, 0, 0] }); k.add(ball(10, 6), '#fff7e2', { p: [x, y + 0.56, 0], s: [0.26, 0.14, 0.26] }); }
      for (let i = 0; i <= 26; i++) { const u = i / 26; k.add(ball(6, 5), C[i % 2], { p: [-3.2 + u * 6.4, 4.66 - Math.abs(Math.sin(u * PI * 3)) * 0.4, 0.18], s: 0.15 }); }
    }, { at: [at.x, 0, at.z], cast: true });
    L.block(at.x - 3.2, at.z, 0.6); L.block(at.x + 3.2, at.z, 0.6);
    const N = 30, garland = L.many(N, SHAPE.marigold, { name: 'potgarland' });
    const draw = (p) => { for (let i = 0; i < N; i++) { const u = ease((p - (i / 10 | 0)) * 2 - (i % 10) / 10), a = i / N * TAU; garland.set(i, at.x + Math.cos(a) * 0.68, 2.62 - Math.abs(Math.sin(a * 3)) * 0.34, at.z + Math.sin(a) * 0.68, { s: u * 1.05, color: C[i % 4] }); } };
    garlandDoors(L, ctx, ['#ffc21a', '#ff8a1f'], true);
    festoon(L, ctx, 'marigold', ['#ffffff', '#ffc21a', '#ff8a1f'], { s: 1.6, gap: 0.65 });
    return { activity: activity(L, ctx, { steps: 3, cue: 6, apply: draw }) };
  },

  ganesh(L, ctx) {
    const at = ctx.park, C = ['#ff8a1f', '#ffc21a', '#ffffff', '#e8454a'];
    L.mesh((k) => { // flowers and a great plate for modaks, nothing else
      k.add(puck(1.9, 0.9, 0.12, 22), '#b8513f'); k.add(puck(1.7, 0.1, 0.04, 22), '#fff4df', { p: [0, 0.9, 0] }); k.add(puck(1.25, 0.09, 0.03, 22), '#caa23a', { p: [0, 1, 0], gloss: 0.8 });
      for (let i = 0; i < 34; i++) { const a = i / 34 * TAU; k.add(ball(6, 5), C[i % 2], { p: [Math.cos(a) * 1.86, 0.82 - (i % 4 === 2 ? 0.16 : 0), Math.sin(a) * 1.86], s: 0.19 }); }
      for (const s of [-1, 1]) { k.add(lathe([[0.01, 0], [0.34, 0], [0.55, 0.5], [0.42, 0.85], [0.5, 1]], 14), '#caa23a', { p: [s * 2.8, 0, 0], gloss: 0.8 }); for (let i = 0; i < 12; i++) { const a = i * 2.4, r = i < 8 ? 0.4 : 0.18; k.add(ball(7, 5), C[i % 4], { p: [s * 2.8 + Math.cos(a) * r, i < 8 ? 1.12 : 1.38, Math.sin(a) * r], s: 0.22 }); } }
    }, { at: [at.x, 0, at.z], cast: true });
    L.block(at.x, at.z, 1.9); L.block(at.x - 2.8, at.z, 0.7); L.block(at.x + 2.8, at.z, 0.7);
    const spots = [[-0.62, 0, -0.1], [0, 0, -0.5], [0.62, 0, -0.1], [-0.35, 0, 0.55], [0.35, 0, 0.55], [-0.3, 0.45, -0.05], [0.3, 0.45, -0.05], [0, 0.45, 0.3], [0, 0.9, 0.05]];
    const modak = L.many(spots.length, (k) => k.add(lathe([[0.01, 0], [0.24, 0.02], [0.33, 0.17], [0.26, 0.32], [0.1, 0.45], [0.01, 0.58]], 12), '#fff0c9', { top: '#ffffff' }), { name: 'modaks' });
    const draw = (p) => spots.forEach(([x, y, z], i) => { const u = i < 4 ? 1 : ease(p - (i - 4)); modak.set(i, at.x + x, 1.09 + y + (1 - u) * 1.6, at.z + z, { s: u > 0 ? 1.15 : 0 }); });
    garlandDoors(L, ctx, ['#ff8a1f', '#ffc21a', '#ffffff']);
    festoon(L, ctx, 'marigold', ['#e8454a', '#ff8a1f', '#ffffff'], { s: 1.6, gap: 0.65 });
    return { activity: activity(L, ctx, { steps: 5, cue: 4, apply: draw }) };
  },

  navratri(L, ctx) {
    const at = ctx.park, R = 4.6, C = ['#e0409a', '#ffc21a', '#2fae9d', '#8a5cff', '#ff8a1f'];
    L.mesh((k) => { // the garba ground, and a drum in the middle
      [[R + 1.5, '#e8b57a'], [R + 0.9, '#fff0d0'], [2.2, '#ffd9a0']].forEach(([r, c], i) => k.add(cyl(r, r, 0.02, 40), c, { p: [0, 0.03 + i * 0.012, 0] }));
      k.add(rbox(1.5, 0.2, 1, 0.06), WOOD, { p: [0, 0.55, 0] }); for (const s of [-1, 1]) k.add(cyl(0.07, 0.07, 0.55, 6), WOOD, { p: [s * 0.55, 0.28, 0] });
      k.add(cyl(0.6, 0.6, 1.5, 16), '#e8454a', { p: [0, 1.25, 0], r: [0, 0, PI / 2] }); for (const s of [-1, 1]) { k.add(torus(0.6, 0.08, 6, 20), '#ffc21a', { p: [s * 0.75, 1.25, 0], r: [0, PI / 2, 0] }); k.add(cyl(0.54, 0.54, 0.05, 16), '#fff0d0', { p: [s * 0.77, 1.25, 0], r: [0, 0, PI / 2] }); }
    }, { at: [at.x, 0, at.z], cast: true });
    L.block(at.x, at.z, 1.2);
    const n = 16, posts = Array.from({ length: n }, (_, i) => [at.x + Math.cos(i / n * TAU) * (R + 1.5), at.z + Math.sin(i / n * TAU) * (R + 1.5)]);
    const lamps = L.many(n, SHAPE.diya, { name: 'ringlamps' }), flames = L.many(n, SHAPE.flame), sticks = L.many(n, SHAPE.stick, { name: 'standing' });
    posts.forEach(([x, z], i) => { lamps.set(i, x, 0.04, z, { s: 1.5 }); sticks.set(i, x, 0.9, z, { rz: i % 4 === 1 ? 0.5 : -0.5, s: i % 2 ? 1.3 : 0 }); });
    const act = activity(L, ctx, { steps: 3, cue: 4, apply: (p) => posts.forEach(([x, z], i) => flames.set(i, x, 0.22, z, { s: 2.2 * ease((p - (i % 8 < 3 ? 0 : i % 8 < 6 ? 1 : 2)) * 1.4) })) });
    // whoever has nothing to do dances with sticks
    worn(L, ctx, SHAPE.stick, [['aLF', 0, -0.36, 0.06, 1], ['aRF', 0, -0.36, 0.06, 1]], { name: 'dandiya', when: (o) => o.userData.holds === 'sticks' });
    eaveString(L, ctx, 'bulb', 1, C);
    festoon(L, ctx, 'pennant', C, { gap: 1 });
    return { activity: act, party: { label: 'dancing garba', holds: 'sticks', orbit: { x: at.x, z: at.z, r: R, speed: 0.3 }, spots: ringSpots(at, R, 8, 'dance', 0), say: ['Round we go!', 'Clap, clap!', 'Again!'] } };
  },

  diwali(L, ctx) {
    const at = ctx.park;
    onHouses(L, ctx, (houses) => { // rows of lamps under the eaves and along the terrace fronts
      const all = eavePoints(houses, L.mobile ? 1.5 : 0.95, 0.2).map((q) => ({ p: q.p, k: q.k }));
      for (const h of houses) { if (!h.door) continue; const w = h.eave ? h.eave.w - 1.6 : h.door.w + 3; for (let x = -w / 2; x <= w / 2; x += 1.35) if (Math.abs(x) > 1.6) all.push({ p: onHouse(h, x + (h.eave?.x || 0), 0.09, h.eave ? 8.85 : h.door.z + 3), k: h.k || 1 }); }
      const d = L.many(all.length, SHAPE.diya, { name: 'diyas' }), f = L.many(all.length, SHAPE.flame);
      all.forEach((q, i) => { d.set(i, ...q.p, { s: 1.5 * q.k }); f.set(i, q.p[0], q.p[1] + 0.18 * q.k, q.p[2], { s: 1.9 * q.k }); });
    });
    rangoliDoors(L, ctx);
    festoon(L, ctx, 'bulb', ['#ffd23f', '#ffa93a'], { s: 1.2, gap: 0.8 });
    if (!ctx.ownFireworks) fireworks(L, 0.75);
    // the street: lamps wait along it, and light one after another from the first one you light
    const street = ctx.street.filter((_, i) => i % (L.mobile ? 3 : 2) === 0).sort((a, b) => Math.hypot(a[0] - at.x, a[1] - at.z) - Math.hypot(b[0] - at.x, b[1] - at.z));
    const [sd, sf] = L.town(() => [L.many(street.length, SHAPE.diya, { name: 'streetlamps' }), L.many(street.length, SHAPE.flame, { name: 'streetflames' })]);
    L.town(() => street.forEach(([x, z], i) => sd.set(i, x, 0.04, z, { s: 2 })));
    L.mesh((k) => { // one great lamp among flower petals, with small ones waiting round it
      k.add(cyl(2.3, 2.3, 0.04, 28), '#ffd9a0', { p: [0, 0.04, 0] }); for (let i = 0; i < 28; i++) { const a = i / 28 * TAU; k.add(ball(6, 4), i % 2 ? '#ffc21a' : '#ff5f8f', { p: [Math.cos(a) * 2.15, 0.12, Math.sin(a) * 2.15], s: [0.2, 0.1, 0.2] }); }
      k.add(lathe([[0.01, 0], [0.55, 0], [0.42, 0.28], [0.01, 0.3]], 16), '#caa23a', { gloss: 0.7 }); k.add(lathe([[0.01, 0.2], [0.5, 0.25], [1.35, 0.78], [1.45, 0.95], [1.15, 0.9], [0.01, 0.72]], 24), '#d9703f', { gloss: 0.3 });
      for (let i = 0; i < 16; i++) { const a = i / 16 * TAU; k.add(ball(5, 4), '#fff4df', { p: [Math.cos(a) * 1.22, 0.74, Math.sin(a) * 1.22], s: 0.075 }); }
    }, { at: [at.x, 0, at.z], cast: true });
    L.block(at.x, at.z, 2);
    const small = L.many(8, SHAPE.diya), smallFlames = L.many(8, SHAPE.flame);
    for (let i = 0; i < 8; i++) { const a = i / 8 * TAU + 0.4, x = at.x + Math.cos(a) * 1.75, z = at.z + Math.sin(a) * 1.75; small.set(i, x, 0.08, z, { s: 1.4 }); smallFlames.set(i, x, 0.26, z, { s: 1.4 }); }
    const big = L.many(1, SHAPE.flame, { name: 'bigflame' });
    const draw = (p, t) => { big.set(0, at.x, 0.84, at.z + 0.35, { s: 6 * ease(p * 3) * (L.still ? 1 : 1 + Math.sin(t * 9) * 0.05) }); const front = (p - 0.2) / 0.8; street.forEach(([x, z], i) => sf.set(i, x, 0.28, z, { s: 2.6 * ease((front * (street.length + 30) - i) / 30) })); };
    return { activity: activity(L, ctx, { steps: 1, cue: 4.4, apply: draw }), party: { label: 'enjoying the lamps', spots: ringSpots(at, 3.6, 5, 'idle', 0.8), say: ['So bright!', 'Sweets, anyone?', 'Happy Diwali!'] } };
  },

  gurunanak(L, ctx) {
    const at = ctx.park, rows = [-2.6, 0, 2.6];
    L.mesh((k) => { // long mats for a meal where everyone sits together
      for (const z of rows) { k.add(rbox(10.4, 0.08, 1.25, 0.03), '#d9573f', { p: [0, 0.05, z] }); for (const s of [-0.5, 0.5]) k.add(rbox(10.4, 0.09, 0.14, 0.03), '#ffc21a', { p: [0, 0.055, z + s] }); }
      k.add(lathe([[0.01, 0], [0.55, 0], [0.75, 0.7], [0.8, 0.75], [0.65, 0.76]], 14), '#caa23a', { p: [6.2, 0, -1], gloss: 0.8 }); k.add(cyl(0.68, 0.68, 0.06, 14), '#fff1c9', { p: [6.2, 0.72, -1] });
    }, { at: [at.x, 0, at.z] });
    const plate = L.many(24, (k) => { k.add(puck(0.4, 0.05, 0.02, 14), '#e8edf5', { gloss: 0.8 }); k.add(ball(7, 4), '#f2c27a', { p: [-0.14, 0.06, 0], s: [0.16, 0.05, 0.16] }); k.add(ball(7, 4), '#fff7e2', { p: [0.15, 0.07, 0.07], s: [0.13, 0.08, 0.13] }); k.add(ball(7, 4), '#8ed15a', { p: [0.1, 0.06, -0.16], s: [0.09, 0.05, 0.09] }); }, { name: 'meal' });
    const draw = (p) => { for (let i = 0; i < 24; i++) { const r = i / 8 | 0, u = ease((p - r) * 1.6 - (i % 8) * 0.07); plate.set(i, at.x - 4.4 + (i % 8) * 1.26, 0.12 + (1 - u) * 1.4, at.z + rows[r], { s: u > 0 ? 1.1 : 0 }); } };
    eaveString(L, ctx, 'bulb', 0.9, ['#ffd23f', '#fff0b8']);
    festoon(L, ctx, 'bulb', ['#ffd23f', '#fff0b8'], { s: 1.2, gap: 0.8 });
    const posts = [[-6.2, -4], [6.2, -4], [-6.2, 4], [6.2, 4]].map(([x, z]) => [at.x + x, at.z + z]);
    L.mesh((k) => { for (const [x, z] of posts) k.add(cyl(0.08, 0.12, 1.5, 7), '#caa23a', { p: [x, 0.75, z], gloss: 0.7 }); });
    const d = L.many(4, SHAPE.diya), f = L.many(4, SHAPE.flame); posts.forEach(([x, z], i) => { d.set(i, x, 1.5, z, { s: 2 }); f.set(i, x, 1.8, z, { s: 2 }); });
    return { activity: activity(L, ctx, { steps: 3, cue: 4, end: 'hearts', apply: draw }), party: { label: 'sharing a meal', spots: [-1.3, 1.3].flatMap((z, j) => [-3.1, -0.6, 1.9].map((x) => ({ x: at.x + x, z: at.z + z, ry: j ? PI : 0, pose: 'eat' }))), say: ['Please, sit with us.', 'Warm and good.', 'Happy Gurpurab!'] } };
  },

  christmas(L, ctx) {
    const at = ctx.park, C = ['#ff4a52', '#ffd23f', '#4aa8ff', '#ff8fc0', '#ffffff'];
    const tiers = [[3.1, 1.2, 2.6], [2.45, 2.7, 2.3], [1.85, 4.1, 2], [1.25, 5.4, 1.7]];
    L.mesh((k) => {
      k.add(cyl(0.45, 0.55, 1.2, 10), SOIL, { p: [0, 0.6, 0] });
      for (const [r, y, h] of tiers) k.add(cone(r, h, 14), '#1f7a4c', { p: [0, y + h / 2, 0], top: '#46b86a' });
      tiers.forEach(([r, y, h], ti) => { for (let i = 0; i < 7; i++) { const a = i / 7 * TAU + y; k.add(ball(8, 6), C[(i + ti) % 4], { p: [Math.cos(a) * r * 0.78, y + h * 0.24, Math.sin(a) * r * 0.78], s: 0.19, gloss: 0.9, glow: 0.3 }); } });
      for (const [x, z, s, i] of [[-2.6, 2, 1, 0], [2.7, 1.7, 0.85, 1], [1.4, 3, 0.65, 2], [-1.2, 3.1, 0.75, 3]]) { k.add(rbox(1.2 * s, 0.9 * s, 1.2 * s, 0.06), C[i], { p: [x, 0.45 * s, z] }); k.add(box(1.24 * s, 0.94 * s, 0.2 * s), WHITE, { p: [x, 0.45 * s, z] }); k.add(torus(0.2 * s, 0.07 * s, 5, 10), WHITE, { p: [x, 0.98 * s, z] }); }
    }, { at: [at.x, 0, at.z], cast: true });
    L.block(at.x, at.z, 2.8);
    const lights = [];
    tiers.forEach(([r, y, h], ti) => { for (let i = 0; i < 14 - ti * 2; i++) { const a = i / (14 - ti * 2) * TAU + ti * 0.4; lights.push([at.x + Math.cos(a) * r * 0.93, y + h * 0.09 + (i % 2) * 0.2, at.z + Math.sin(a) * r * 0.93, C[(i + ti) % 5]]); } });
    const fairy = L.many(lights.length, SHAPE.bulb, { name: 'treelights' });
    const star = L.many(1, (k) => { for (let i = 0; i < 5; i++) { const a = i / 5 * TAU; k.add(cone(0.24, 0.8, 4), '#ffd23f', { p: [Math.sin(a) * 0.42, Math.cos(a) * 0.42, 0], r: [0, 0, -a], glow: 1.5 }); } k.add(ball(10, 8), '#ffd23f', { s: [0.36, 0.36, 0.18], glow: 1.5 }); }, { name: 'star' });
    const draw = (p) => { const u = ease(p); star.set(0, at.x + 3.4 * (1 - u), 0.6 + u * 6.9 + Math.sin(u * PI) * 1.2, at.z + 2.6 * (1 - u), { ry: (1 - u) * 6, s: 1.05 }); lights.forEach(([x, y, z, c], i) => fairy.set(i, x, y, z, { s: u >= 1 ? 1 : 0.6, color: u >= 1 ? c : '#cfd6e6' })); };
    eaveString(L, ctx, 'bulb', 0.8, C);
    festoon(L, ctx, 'bulb', C, { s: 1.3, gap: 0.9 });
    garlandDoors(L, ctx, ['#2f8f4f', '#2f8f4f', '#e8454a']);
    return { activity: activity(L, ctx, { steps: 1, cue: 9.2, apply: draw }), party: { label: 'singing by the tree', spots: ringSpots(at, 4.9, 6, 'cheer', 1.1), say: ['Merry Christmas!', 'La la la!', 'For you!'] } };
  },
};

/** Kites over the park. With `roofs`, people stand on the roofs holding the strings. */
function kiteDay(L, ctx, n, roofs) {
  if (L.mobile) n = Math.ceil(n * 0.6);
  const rnd = rng(3);
  // on each near roof, clear of the name board
  const stand = !roofs ? [] : ctx.houses().filter((h) => h.eave).map((h) => {
    const e = h.eave, over = h.gap && Math.abs((e.x || 0) - h.gap[0]) < 3, p = onHouse(h, (e.x || 0) + (over ? Math.min(h.gap[1] / 2 + 1.6, e.w / 2 - 0.8) : 0), e.y + 0.05, e.z - 0.9);
    return { x: p[0], y: p[1], z: p[2], ry: h.ry, pose: 'wave' };
  }).sort((a, b) => Math.hypot(a.x, a.z - 8) - Math.hypot(b.x, b.z - 8)).slice(0, 7);
  const homes = Array.from({ length: n }, (_, i) => [-21 + (i % 7) * 7 + rnd() * 3, 9 + rnd() * 5, -10 + (i / 7 | 0) * 15 + rnd() * 9]);
  const anchors = homes.map((h) => [h[0] + (rnd() - 0.5) * 4, 1.2, h[2] + 8 + rnd() * 3]);
  // those on a roof fly theirs towards the park
  stand.slice(0, n).forEach((s, i) => { homes[i] = [s.x * 0.55, s.y + 5 + (i % 3), s.z * 0.5 + 8]; anchors[i] = [s.x, s.y + 2, s.z]; });
  kites(L, homes, anchors);
  const at = ctx.park;
  L.mesh((k) => { k.add(puck(0.9, 0.12, 0.05, 18), '#e8b57a'); for (const s of [-1, 1]) k.add(rbox(0.14, 1.1, 0.14, 0.04), WOOD, { p: [s * 0.55, 0.62, 0] }); k.add(cyl(0.32, 0.32, 0.8, 14), '#e8454a', { p: [0, 1.05, 0], r: [0, 0, PI / 2] }); for (const s of [-1, 1]) k.add(cyl(0.42, 0.42, 0.08, 14), '#ffc21a', { p: [s * 0.42, 1.05, 0], r: [0, 0, PI / 2] }); }, { at: [at.x, 0, at.z], cast: true });
  L.block(at.x, at.z, 0.9);
  const mine = L.many(1, SHAPE.kite, { name: 'yourkite' }), string = strings(L, 1, 1);
  const draw = (p, t) => {
    const u = ease(p), w = L.still ? 0 : u, x = at.x + 2.6 - 1.2 * u + Math.sin(t * 0.8) * 1.2 * w, y = 0.9 + u * 5.2 + Math.sin(t * 1.2) * 0.4 * w, z = at.z + 0.6 - u * 3;
    mine.set(0, x, y, z, { rz: -0.5 * (1 - u) + Math.sin(t * 1.4) * 0.2 * w, rx: -0.55, s: 2.3, color: '#ff3f8e' }); string(0, [at.x, 1.1, at.z], x, y - 0.6, z);
  };
  const act = activity(L, ctx, { steps: 1, cue: 3.6, apply: draw, rest: (p, t) => { if (p >= 1 && !L.still) draw(p, t); } });
  return { activity: act, party: stand.length ? { label: 'flying a kite from the roof', spots: stand, say: ['Higher!', 'Look at mine!', 'Pull, pull!'] } : null };
}

const CALM = ['#ffffff', '#b9a6ff', '#ffe58a', '#9fd4ff'];
/** Beds of flowers in quiet colours round the fountain plaza. */
function calmBeds(L, ctx) { L.town(() => beds(L, ctx)); }
function beds(L, ctx) {
  const beds = [0.62, 2.52, 3.76, 5.66].map((a) => [Math.cos(a) * 10.5, Math.sin(a) * 10.5, -a + PI / 2]);
  L.mesh((k) => { for (const [x, z, ry] of beds) k.at(x, 0, z, ry, () => flowerBed(k, 0, 0, 3.4, 1.3)); });
  const C = CALM, m = L.many(beds.length * 24, SHAPE.flower, { name: 'calmflowers' });
  beds.forEach(([x, z, ry], b) => { for (let i = 0; i < 24; i++) { const u = (i % 8 - 3.5) * 0.4, v = ((i / 8 | 0) - 1) * 0.36; m.set(b * 24 + i, x + u * Math.cos(ry) + v * Math.sin(ry), 0.45 + (i % 3) * 0.05, z - u * Math.sin(ry) + v * Math.cos(ry), { s: 1.35, color: C[((i / 8 | 0) + b) % 4] }); } });
  for (const [x, z] of beds) L.block(x, z, 1.3);
}

/** A garland arch in the park: each tap strings one third of it. */
function arch(L, ctx, leaves, colors) {
  const at = ctx.park, W = 5.6, H = 4.6;
  L.mesh((k) => {
    for (const s of [-1, 1]) { k.add(cyl(0.14, 0.17, H, 8), WOOD, { p: [s * W / 2, H / 2, 0] }); k.add(puck(0.45, 0.55, 0.08, 12), '#e8815a', { p: [s * W / 2, 0, 0] }); for (let i = 0; i < 12; i++) k.add(ball(6, 5), colors[i % colors.length], { p: [s * W / 2, 0.8 + i * 0.3, 0.2], s: 0.15 }); }
    k.add(rbox(W + 0.5, 0.24, 0.3, 0.08), WOOD, { p: [0, H, 0] });
    table(k, W / 2 + 1.5, 0, 1.3, WOOD, 1); // what is still to be strung
    for (let i = 0; i < 9; i++) { const a = i * 2.4; if (leaves) k.add(cone(0.14, 0.5, 4), '#4f9d3a', { p: [W / 2 + 1.5 + Math.cos(a) * 0.3, 1.1, Math.sin(a) * 0.25], r: [PI / 2, a, 0], s: [1, 1, 0.3] }); else k.add(ball(7, 5), colors[i % colors.length], { p: [W / 2 + 1.5 + Math.cos(a) * 0.32, 1.14 + (i > 5 ? 0.16 : 0), Math.sin(a) * 0.25], s: 0.15 }); }
  }, { at: [at.x, 0, at.z], cast: true });
  L.block(at.x - W / 2, at.z, 0.6); L.block(at.x + W / 2, at.z, 0.6); L.block(at.x + W / 2 + 1.5, at.z, 0.9);
  const N = 36, flowers = L.many(N, SHAPE.marigold, { name: 'archgarland' }), hung = L.many(N, SHAPE.leaf, { name: 'archleaves' });
  const draw = (p) => { for (let i = 0; i < N; i++) { const u = (i + 0.5) / N, x = at.x - W / 2 + u * W, y = H - 0.15 - Math.abs(Math.sin(u * PI * 3)) * 0.75, show = ease(p * N / 3 - i); flowers.set(i, x, y, at.z + 0.24, { s: show * (leaves ? 1 : 1.35), color: colors[i % colors.length] }); hung.set(i, x, y - 0.08, at.z + 0.2, { s: leaves && i % 2 ? show * 1.35 : 0 }); } };
  return { activity: activity(L, ctx, { steps: 3, cue: 6.2, apply: draw }) };
}

/** Both Eids: lanterns under the eaves and a long shared table. One lights its lanterns, the other shares sweets. */
function eid(L, ctx, sharing) {
  const at = ctx.park, C = ['#2fae9d', '#ffc21a', '#8a5cff', '#e8815a'];
  eaveString(L, ctx, 'lantern', 2.1, C, { drop: 0.05, s: 1.05, name: 'lanterns' });
  festoon(L, ctx, 'lantern', C, { gap: 2.4, s: 1.05 });
  L.mesh((k) => {
    table(k, 0, 0, 7.4, '#fff4df', 1.7); k.add(rbox(7.6, 0.06, 0.8, 0.02), '#2fae9d', { p: [0, 1.04, 0] });
    for (const s of [-1, 1]) { k.add(rbox(7, 0.14, 0.55, 0.05), WOOD, { p: [0, 0.55, s * 1.5] }); for (const x of [-3, 3]) k.add(rbox(0.16, 0.5, 0.4, 0.04), SOIL, { p: [x, 0.26, s * 1.5] }); }
    if (!sharing) for (let i = 0; i < 6; i++) sweets(k, -3 + i * 1.2, 1.08, 0.3, i);
    for (const s of [-1, 1]) k.add(cyl(0.08, 0.12, 4.4, 8), '#caa23a', { p: [s * 4.6, 2.2, -0.6], gloss: 0.7 });
    k.add(box(9.2, 0.07, 0.07), INK, { p: [0, 4.4, -0.6] });
  }, { at: [at.x, 0, at.z], cast: true });
  for (const x of [-2.6, 0, 2.6]) L.block(at.x + x, at.z, 1.3);
  const row = L.many(5, SHAPE.lantern, { name: 'tablelanterns' });
  let apply;
  if (sharing) {
    for (let i = 0; i < 5; i++) row.set(i, at.x - 3.2 + i * 1.6, 4.38, at.z - 0.6, { s: 1.25, color: C[i % 4] });
    const plates = L.many(6, (k) => sweets(k, 0, 0, 0, 0), { name: 'sweets' });
    apply = (p) => { for (let i = 0; i < 6; i++) { const u = ease(p - (i / 2 | 0)); plates.set(i, at.x - 3 + i * 1.2, 1.08 + (1 - u) * 1.6, at.z + 0.2, { s: u > 0 ? 1.15 : 0 }); } };
  } else apply = (p) => { for (let i = 0; i < 5; i++) { const u = ease(p * 5 / 3 - i); row.set(i, at.x - 3.2 + i * 1.6, 4.38, at.z - 0.6, { s: 1.25, color: u > 0.5 ? C[i % 4] : '#8d89a6' }); } };
  return { activity: activity(L, ctx, { steps: 3, cue: 6, end: 'hearts', apply }), party: { label: 'sharing sweets', spots: [-1, 1].flatMap((s) => [-2.2, 0, 2.2].map((x) => ({ x: at.x + x, z: at.z + s * 2.3, ry: s > 0 ? PI : 0, pose: 'eat' }))), say: ['Eid Mubarak!', 'Have a sweet.', 'So good!'] } };
}

// ---- what a scene that has the company town's park hands over ----------------------------------------------------
/** Where the day's thing stands in that park, and a second place beside it. */
export const PARK_SPOT = { x: 0.3, z: 19, side: { x: -3.5, z: 39 } };
/** Footpaths ([{ p: [[x, z], ...] }]) as points, about one and a half metres apart. */
export const pathPoints = (paths) => paths.flatMap(({ p }) => p.slice(1).flatMap((b, i) => { const a = p[i], n = Math.max(1, Math.round(Math.hypot(b[0] - a[0], b[1] - a[1]) / 1.6)); return Array.from({ length: n }, (_, j) => [a[0] + (b[0] - a[0]) * j / n, a[1] + (b[1] - a[1]) * j / n]); }));

// ---- the one way in --------------------------------------------------------------------------------------------
export const SEASON_IDS = Object.keys(SEASONS);
export const FESTIVAL_IDS = Object.keys(FESTIVALS);

export function createSeason(scene, ctx) {
  const c = { ...ctx, scene }, point = new THREE.Vector3();
  let season = null, festival = null, parts = [], L = null, last = null, main = null;
  const take = () => { for (const p of parts) p.end?.(); parts = []; L?.end(); L = main = null; };
  const api = {
    night: false,
    set(ids = {}) {
      if (typeof ids.night === 'boolean') api.night = ids.night;
      let s = season, f = festival;
      if (ids.season === null || Object.hasOwn(SEASONS, ids.season ?? '')) s = ids.season;
      if (ids.festival === null || Object.hasOwn(FESTIVALS, ids.festival ?? '')) f = ids.festival;
      if (s === season && f === festival) return;
      season = s; festival = f; take();
      if (!s && !f) return;
      L = layer(scene, c); L.still = still(); last = null;
      if (s) parts.push(main = SEASONS[s](L, c, !f));
      if (f) parts.push(main = L.staged(() => FESTIVALS[f](L, c)));
      api.update(0);
    },
    update(time) {
      if (!L) return; const dt = last === null ? 0 : Math.max(0, Math.min(0.1, time - last)); last = time;
      for (const fn of L.ticks) fn(time, dt);
    },
    /** Called by the world after it has set the hour, so that the sky can be greyer or warmer. */
    grade(sky) { for (const p of parts) p.grade?.(sky); },
    /** What idle characters may join in; nothing when less movement is asked. */
    party: () => (L && !L.still ? main?.party || null : null),
    /** The thing to do today: { pos, cue, done, step, steps, tap() }, or null. */
    activity: () => main?.activity || null,
    /** Whether a ray from the camera meets the day's thing. */
    hit(ray) {
      const a = main?.activity; if (!a) return false;
      for (let y = 0.8; y <= a.cue + 0.8; y += 1) if (ray.distanceSqToPoint(point.set(a.pos.x, y, a.pos.z)) < (y > a.cue - 1 ? 1.4 : a.reach) ** 2) return true;
      return false;
    },
  };
  return api;
}
