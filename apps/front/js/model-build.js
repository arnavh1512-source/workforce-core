// The model's shapes, made from the town's own geometry (apps/town/js, untouched). This runs beside the page,
// in model-worker.js, so that the page never stops while some hundred thousand triangles are put together.
import * as THREE from 'three';
import { Kit, rbox, cyl, box, ball, puck } from '../town/build.js';
import { PLACES, OUTCOME } from '../town/layout.js';
import { createBuildings } from '../town/buildings.js';
import { createPark } from '../town/park.js';
import { body as carBody, wheels, CAR_COLORS } from '../town/cars.js';

const RECT = { n: 512, size: 156, x: 0, z: 11 };
/** The roof of the house that opens starts here. */
const LID = 5.82;
/** Not a department and not part of the story: left out of the model. */
const LEFT_OUT = ['skyport'];

/** Soft shade under things (a) and the pools of the street lamps (rgb), in one small picture of the ground. */
function groundMap() {
  const { n, size, x: cx, z: cz } = RECT, d = new Float32Array(n * n * 4), px = n / size, c = new THREE.Color();
  const splat = (x, z, r, fn) => {
    const i0 = Math.max(0, Math.floor((x - r - cx) * px + n / 2)), i1 = Math.min(n - 1, Math.ceil((x + r - cx) * px + n / 2));
    const j0 = Math.max(0, Math.floor((z - r - cz) * px + n / 2)), j1 = Math.min(n - 1, Math.ceil((z + r - cz) * px + n / 2));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn((j * n + i) * 4, (i + 0.5 - n / 2) / px + cx - x, (j + 0.5 - n / 2) / px + cz - z);
  };
  return {
    light(x, z, r, color = '#ffc06a', k = 0.6) {
      c.set(color);
      splat(x, z, r, (o, dx, dz) => { const q = Math.max(0, 1 - Math.hypot(dx, dz) / r), f = q * q * (3 - 2 * q) * k; d[o] += c.r * f; d[o + 1] += c.g * f; d[o + 2] += c.b * f; });
    },
    shade(x, z, hx, hz, ry = 0, k = 0.4, soft = 1.6) {
      const co = Math.cos(ry), s = Math.sin(ry);
      splat(x, z, Math.hypot(hx, hz) + soft, (o, dx, dz) => {
        const lx = Math.abs(dx * co - dz * s) - hx, lz = Math.abs(dx * s + dz * co) - hz, q = Math.max(0, 1 - Math.hypot(Math.max(lx, 0), Math.max(lz, 0)) / soft);
        d[o + 3] = 1 - (1 - d[o + 3]) * (1 - k * q * q);
      });
    },
    bytes() {
      const u = new Uint8Array(n * n * 4);
      for (let i = 0; i < u.length; i++) u[i] = Math.min(255, (i % 4 === 3 ? d[i] : d[i] / (1 + d[i] * 0.35)) * 255);
      return u;
    },
  };
}

/** Two beach umbrellas stand in front of the hall; the model leaves them out. */
const UMBRELLAS = [[-6, 74], [6, 75]];
const clear = (geometry) => {
  const p = geometry.attributes.position.array, index = geometry.index.array.subarray(geometry.userData.only || 0), keep = [];
  for (let i = 0; i < index.length; i += 3) {
    const x = (p[index[i] * 3] + p[index[i + 1] * 3] + p[index[i + 2] * 3]) / 3, y = p[index[i] * 3 + 1], z = (p[index[i] * 3 + 2] + p[index[i + 1] * 3 + 2] + p[index[i + 2] * 3 + 2]) / 3;
    const adrift = y > 2 && ((x / 74) ** 4 + ((z - 11) / 77) ** 4) ** 0.25 > 1; // nothing floats beyond the island's edge
    if (!adrift && !(y > 0 && UMBRELLAS.some(([ux, uz]) => Math.hypot(x - ux, z - uz) < 2.6))) keep.push(index[i], index[i + 1], index[i + 2]);
  }
  geometry.index.array.set(keep, 0);
  geometry.userData.only = 0;
  return { ...geometry, attributes: geometry.attributes, index: { array: geometry.index.array.subarray(0, keep.length) }, userData: { only: 0 } };
};

/**
 * For every vertex, the middle of the separate piece it belongs to, so that where the model's base is cut, a tree
 * or a lamp goes or stays whole.
 */
function anchored(data) {
  const n = data.position.length / 3, up = new Int32Array(n).map((_, i) => i);
  const find = (i) => { while (up[i] !== i) i = up[i] = up[up[i]]; return i; };
  for (let i = 0; i < data.index.length; i += 3) for (let k = 1; k < 3; k++) up[find(data.index[i + k])] = find(data.index[i]);
  const sum = new Map();
  for (let i = 0; i < n; i++) {
    const r = find(i), s = sum.get(r) || sum.set(r, [0, 0, 0, 1e9]).get(r);
    s[0] += data.position[i * 3]; s[1] += data.position[i * 3 + 2]; s[2]++; s[3] = Math.min(s[3], data.position[i * 3 + 1]);
  }
  for (const s of sum.values()) { s[0] /= s[2]; s[1] /= s[2]; s[2] = 1; }
  // what hangs in the air (a lamp's head, the top of a tree) goes with the nearest thing that stands under it
  const cells = new Map(), cell = (x, z) => `${Math.floor(x / 3)},${Math.floor(z / 3)}`;
  for (const s of sum.values()) if (s[3] < 0.8) { const k = cell(s[0], s[1]); cells.get(k)?.push(s) ?? cells.set(k, [s]); }
  const near = (s) => [-3, 0, 3].flatMap((dx) => [-3, 0, 3].flatMap((dz) => cells.get(cell(s[0] + dx, s[1] + dz)) || []));
  for (const s of sum.values()) if (s[3] >= 0.8) {
    let best = null, far = 9;
    for (const g of near(s)) { const d = (g[0] - s[0]) ** 2 + (g[1] - s[1]) ** 2; if (d < far) { far = d; best = g; } }
    if (best) { s[4] = best[0]; s[5] = best[1]; }
  }
  data.anchor = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { const s = sum.get(find(i)); data.anchor[i * 3] = s[4] ?? s[0]; data.anchor[i * 3 + 1] = s[5] ?? s[1]; data.anchor[i * 3 + 2] = 1; }
  return data;
}

/** Only the vertices a part uses, packed, so that it can be handed over without copying. */
function part(geometry, pick) {
  const from = geometry.userData.only || 0;
  let index = geometry.index.array.subarray(from); // the town's own shadow stand-ins are left out
  if (pick) {
    const y = geometry.attributes.position.array, keep = [];
    for (let i = 0; i < index.length; i += 3) if (pick(Math.min(y[index[i] * 3 + 1], y[index[i + 1] * 3 + 1], y[index[i + 2] * 3 + 1]))) keep.push(index[i], index[i + 1], index[i + 2]);
    index = keep;
  }
  const names = ['position', 'normal', 'color', 'fx'], source = names.map((n) => geometry.attributes[n].array);
  const map = new Int32Array(geometry.attributes.position.count).fill(-1), out = new Uint32Array(index.length), used = [];
  for (let i = 0; i < index.length; i++) {
    const v = index[i];
    if (map[v] < 0) { map[v] = used.length; used.push(v); }
    out[i] = map[v];
  }
  const data = { index: out };
  names.forEach((name, k) => {
    const to = new Float32Array(used.length * 3), a = source[k];
    for (let i = 0; i < used.length; i++) { const v = used[i] * 3; to[i * 3] = a[v]; to[i * 3 + 1] = a[v + 1]; to[i * 3 + 2] = a[v + 2]; }
    data[name] = to;
  });
  return data;
}

/** The Outcome hall: a plinth with steps, a colonnade, a tall back wall, a roof open to the sky, and one long table. */
function hall() {
  const k = new Kit(), W = 17, D = 8.4, H = 5.2;
  const stone = '#e9e2d0', white = '#ffffff', wood = '#c9b291';
  for (let i = 0; i < 3; i++) k.add(rbox(W + 2.4 - i * 0.8, 0.2, D + 2.4 - i * 0.8, 0.05), i === 2 ? white : stone, { p: [0, 0.1 + i * 0.2, 0] });
  const column = (x, z) => {
    k.add(rbox(0.66, 0.2, 0.66, 0.05), white, { p: [x, 0.7, z] });
    k.add(cyl(0.2, 0.25, H - 0.5, 20), white, { p: [x, 0.8 + (H - 0.5) / 2, z] });
    k.add(cyl(0.34, 0.22, 0.18, 20), white, { p: [x, H + 0.39, z] });
    k.add(rbox(0.72, 0.16, 0.72, 0.04), white, { p: [x, H + 0.55, z] });
  };
  for (let i = 0; i < 6; i++) { const x = (i / 5 - 0.5) * (W - 1); column(x, D / 2 - 0.4); }
  for (const s of [-1, 1]) for (const z of [0.6, -1.7]) column(s * (W / 2 - 0.5), z);
  // the back wall, with tall openings
  for (let i = 0; i < 9; i++) k.add(rbox(1.25, H, 0.4, 0.06), '#cfc4ae', { p: [(i - 4) * 1.95, 0.6 + H / 2, -D / 2 + 0.35] });
  k.add(rbox(W - 0.2, 0.6, 0.5, 0.08), white, { p: [0, H + 0.34, -D / 2 + 0.35] });
  // the roof, open over the table
  for (const s of [-1, 1]) {
    k.add(rbox(W + 0.6, 0.45, 1.9, 0.1), '#d8cfbd', { p: [0, H + 0.86, s * (D / 2 - 0.75)] });
    k.add(rbox(3.6, 0.45, D - 3.3, 0.1), '#d8cfbd', { p: [s * (W / 2 - 1.5), H + 0.86, 0] });
  }
  // the long table and its two benches
  k.add(rbox(9.6, 0.2, 2.5, 0.07), wood, { p: [0, 1.72, 0.3] });
  for (const s of [-1, 1]) for (const z of [-0.6, 0.9]) k.add(rbox(0.28, 1.05, 0.22, 0.05), wood, { p: [s * 4.2, 1.14, z + 0.15] });
  for (const z of [-1.7, 2.3]) { k.add(rbox(8.4, 0.14, 0.6, 0.05), stone, { p: [0, 1.12, z] }); for (const s of [-1, 0, 1]) k.add(box(0.3, 0.5, 0.45), stone, { p: [s * 3.6, 0.83, z] }); }
  // things on the table, and two lamps beside the steps
  for (const [x, n] of [[-3.6, 5], [3.5, 3]]) for (let i = 0; i < n; i++) k.add(box(0.95, 0.08, 1.25), i % 2 ? white : stone, { p: [x + (i % 2) * 0.06, 1.87 + i * 0.08, 0.3] });
  for (const s of [-1, 1]) { k.add(puck(0.5, 0.25, 0.08, 18), stone, { p: [s * 9.6, 0, D / 2] }); k.add(cyl(0.07, 0.09, 2.6, 10), stone, { p: [s * 9.6, 1.5, D / 2] }); k.add(ball(14, 10), '#fff6e2', { p: [s * 9.6, 3, D / 2], s: 0.34, glow: -1 }); }
  return part(k.build());
}

/** The cabinets inside the house that opens. */
function cabinets() {
  const k = new Kit();
  k.add(rbox(16.8, 0.3, 7.6, 0.05), '#e9e2d0', { p: [0, 0.75, -0.3] });
  for (let row = 0; row < 2; row++) for (let i = 0; i < 9; i++) {
    const x = (i - 4) * 1.75, z = -2.6 + row * 2.9, h = 2.2 + ((i + row) % 3) * 0.35;
    k.add(rbox(1.45, h, 1.5, 0.08), '#fff6e2', { p: [x, 0.9 + h / 2, z] });
    for (let d = 0; d < 3; d++) k.add(rbox(0.8, 0.14, 0.1, 0.03), '#8a8a9a', { p: [x, 1.3 + d * 0.65, z + 0.8] });
  }
  return part(k.build());
}

/** The town's own cars, painted, on their wheels. */
function cars() {
  const c = new THREE.Color(), wheel = part(wheels());
  /** Several parts as one, each moved to its place. */
  const joined = (list) => {
    const out = { index: [] }; let from = 0;
    for (const name of ['position', 'normal', 'color', 'fx']) out[name] = [];
    for (const [p, [x, y, z]] of list) {
      for (let i = 0; i < p.position.length; i += 3) out.position.push(p.position[i] + x, p.position[i + 1] + y, p.position[i + 2] + z);
      for (const name of ['normal', 'color', 'fx']) for (const v of p[name]) out[name].push(v);
      for (const i of p.index) out.index.push(i + from);
      from += p.position.length / 3;
    }
    return Object.fromEntries(Object.entries(out).map(([name, v]) => [name, name === 'index' ? new Uint32Array(v) : new Float32Array(v)]));
  };
  return ['beetle', 'roadster', 'jeep', 'pickup', 'beetle', 'roadster'].map((kind, i) => {
    const g = carBody(kind), colour = g.attributes.color.array;
    c.set(CAR_COLORS[i]);
    for (const [from, to] of g.userData.paint) for (let v = from; v < to; v++) { colour[v * 3] *= c.r; colour[v * 3 + 1] *= c.g; colour[v * 3 + 2] *= c.b; }
    return joined([[part(g), [0, 0, 0]], [wheel, [0, 0.32, 1.25]], [wheel, [0, 0.32, -1.25]]]);
  });
}

function cloud() {
  const k = new Kit();
  for (const [x, y, z, a, b, c] of [[0, 0, 0, 5, 3.2, 4], [4.6, -0.5, 0.6, 3.8, 2.5, 3.2], [-4.8, -0.6, 0.3, 4, 2.5, 3.4], [8, -1.1, 0, 2.5, 1.6, 2.3], [-8.2, -1.2, -0.3, 2.6, 1.6, 2.3], [1.8, 1.3, -0.8, 3.2, 2.4, 2.8]]) k.add(ball(16, 10), '#ffffff', { p: [x, y, z], s: [a, b, c] });
  return part(k.build());
}
function balloon() {
  const k = new Kit(), gores = ['#ff5f4e', '#fff3dc', '#ffc42e', '#2fbf98', '#fff3dc', '#3f9bff'];
  const shape = [[0.35, -4.2], [1.4, -3.2], [2.9, -1.2], [3.45, 0.8], [3, 2.5], [1.6, 3.6], [0.01, 4]].map(([x, y]) => new THREE.Vector2(x, y));
  for (let i = 0; i < 12; i++) k.add(new THREE.LatheGeometry(shape, 3, i / 6 * Math.PI, Math.PI / 6), gores[i % 6], { p: [0, 7.5, 0] });
  k.add(rbox(1.7, 1.2, 1.7, 0.25, 2), '#b9783f', { p: [0, 0.4, 0] });
  for (const x of [-1, 1]) for (const z of [-1, 1]) k.add(cyl(0.05, 0.05, 2.6, 5), '#8a5428', { p: [x * 0.6, 2.2, z * 0.6] });
  return part(k.build());
}

export function buildShapes() {
  const map = groundMap(), ctx = { mobile: false, obstacles: [], light: map.light, shade: map.shade };

  // the park: ground, streets, trees, benches and lamps, as they stand in the town
  const made = [];
  createPark({ add: (...o) => made.push(...o) }, ctx);
  const still = made.filter((m) => m.isMesh && !m.isInstancedMesh && m.matrixAutoUpdate === false).slice(0, 3);
  const park = still.map((m, i) => ({ ...(i ? anchored(part(clear(m.geometry))) : part(m.geometry)), at: m.position.toArray() }));

  // the houses, one by one, so that one can take its colour
  const town = new THREE.Scene();
  createBuildings(town, ctx);
  const houses = PLACES.filter((p) => !LEFT_OUT.includes(p.id)).map((place) => {
    const g = town.getObjectByName(place.id).geometry;
    const { id, x, z, ry, w, h, color } = place;
    return { place: { id, x, z, ry, w, h, color }, body: part(g, id === 'invoice' ? (y) => y <= LID : null), lid: id === 'invoice' ? part(g, (y) => y > LID) : null };
  });

  map.shade(OUTCOME.x, OUTCOME.z, 9, 5, 0, 0.55, 2.6);
  return { park, houses, hall: { place: { id: 'outcome', x: OUTCOME.x, z: OUTCOME.z, ry: 0, w: 17, h: 6, color: '#ffb52e' }, body: hall() }, cabinets: cabinets(), cars: cars(), cloud: cloud(), balloon: balloon(), shade: map.bytes(), rect: [RECT.x, RECT.z, RECT.size, RECT.size] };
}
