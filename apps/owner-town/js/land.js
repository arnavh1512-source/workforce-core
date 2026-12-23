// The countryside round the town, and what closes its edge: fields, gardens and orchards in small walled plots, a stream
// with little falls, cherry avenues, then forested hills and a mountain. Trees and rocks are instanced; the ground work
// is merged by side of the town, so what is out of sight costs nothing. The nearer belts make way for further streets.
import * as THREE from 'three';
import { Kit, toy, box, rbox, ball, cyl, cone, dome, torus, puck, lathe, flat, rng } from '../../town/js/build.js';
import { BACK, RIVER } from './layout.js';

const PI = Math.PI, WHITE = '#fffaf2', WOOD = '#c9864c', STONE = '#c3bacb', PATH = '#ead9bb', GRASS = '#86cf56';
const FLOWER = ['#ff6f7d', '#ffd23f', '#ffffff', '#ff9ed0', '#b98cff', '#ff9a3d'];
const STREAM = -59.5;
const CW = 13, CD = 12;

// eight faces are enough for anything the size of a flower
const OCTA = new THREE.OctahedronGeometry(1, 0), dot = () => OCTA;
function treeGeo(kind) {
  const k = new Kit();
  if (kind === 'pine') { for (let j = 0; j < 2; j++) k.add(new THREE.ConeGeometry(1.35 - j * 0.4, 2.3, 6, 1, true), '#3d8f58', { p: [0, 1.3 + j * 1.25, 0], top: '#7fd48a', sway: 0.04 * j }); }
  else if (kind === 'farTree') k.add(ball(5, 3), '#4fae48', { p: [0, 1.6, 0], s: [1.6, 1.9, 1.6], top: '#a8e66c' });
  else {
    const [c, top] = kind === 'cherry' ? ['#f08fb4', '#ffdcea'] : kind === 'gold' ? ['#f2a93a', '#ffe08a'] : ['#4fae48', '#a8e66c'];
    k.add(new THREE.CylinderGeometry(0.18, 0.3, 2, 4, 1, true), '#8a5a44', { p: [0, 0.9, 0] });
    for (const [a, b, d, r] of [[-0.35, 2.85, 0, 1.45], [0.75, 2.4, 0.15, 1.1]]) k.add(ball(5, 4), c, { p: [a, b, d], s: r, top, sway: 0.05 });
  }
  return k.build();
}
function rockGeo() { const k = new Kit(); k.add(dot(), '#a9a2bb', { p: [0, 0.3, 0], s: [1, 0.62, 0.8], top: '#d6d0e2' }); k.add(dot(), '#8f88a6', { p: [0.85, 0.18, 0.3], s: [0.5, 0.36, 0.45] }); return k.build(); }

export function createLand(scene, { shade }) {
  const rnd = rng(31), groups = [new THREE.Group(), new THREE.Group(), new THREE.Group()]; groups.forEach((g) => scene.add(g));
  const kits = new Map(), kit = (zone, side) => { const key = zone === 2 ? zone + side : zone; let k = kits.get(key); if (!k) { k = new Kit(); k.minShadow = 0.6; k.zone = zone; kits.set(key, k); } return k; };
  const trees = new Map(), rocks = [[], [], []];
  const tree = (zone, side, kind, x, z, s, y = 0) => { const k2 = zone === 2 && kind !== 'pine' ? 'farTree' : kind, key = zone + k2; let t = trees.get(key); if (!t) trees.set(key, (t = { zone, kind: k2, list: [] })); t.list.push([x, y, z, s]); };
  const rock = (zone, x, z, s) => rocks[zone].push([x, 0, z, s]);
  const rect = (k, x0, z0, x1, z1, y, c, o = {}) => k.add(flat([[x0, z0], [x1, z0], [x1, z1], [x0, z1]]), c, { p: [0, y, 0], cast: false, ...o });
  const sideOf = (x, z) => (Math.abs(x) > 56 ? (x < 0 ? 'w' : 'e') : z < 0 ? 'n' : 's');
  /** Which belt: 0 is given up to the second street, 1 to the third, 2 stays. */
  const zoneOf = (x, z) => (Math.abs(x) < 78 && z > -77 && z < 62 ? 0 : Math.abs(x) < 98 && z > -98 && z < 80 ? 1 : 2);

  // ---- what a plot of land can be -------------------------------------------------------------------------------------
  const wall = (k, x0, z0, x1, z1) => { const n = Math.round(Math.hypot(x1 - x0, z1 - z0) / 1.5); for (let i = 0; i < n; i++) { const u = (i + 0.5) / n; k.add(box(1.35, 0.55 + (i % 3) * 0.08, 0.6), i % 2 ? STONE : '#ada4b8', { p: [x0 + (x1 - x0) * u, 0.28, z0 + (z1 - z0) * u], r: [0, Math.atan2(-(z1 - z0), x1 - x0), 0], cast: false }); } };
  const hedge = (k, x0, z0, x1, z1) => k.add(rbox(Math.hypot(x1 - x0, z1 - z0), 0.9, 0.85, 0.3), '#3f9a48', { p: [(x0 + x1) / 2, 0.45, (z0 + z1) / 2], r: [0, Math.atan2(-(z1 - z0), x1 - x0), 0], top: '#7fd46a' });
  const fence = (k, x0, z0, x1, z1) => { const n = Math.round(Math.hypot(x1 - x0, z1 - z0) / 1.6), ry = Math.atan2(-(z1 - z0), x1 - x0); for (let i = 0; i <= n; i++) k.add(box(0.2, 0.9, 0.2), WOOD, { p: [x0 + (x1 - x0) * i / n, 0.45, z0 + (z1 - z0) * i / n], cast: false }); for (const y of [0.45, 0.75]) k.add(box(Math.hypot(x1 - x0, z1 - z0), 0.1, 0.08), WOOD, { p: [(x0 + x1) / 2, y, (z0 + z1) / 2], r: [0, ry, 0], cast: false }); };
  const edge = (k, x0, z0, x1, z1) => { const q = rnd(); if (q < 0.3) wall(k, x0, z0, x1, z1); else if (q < 0.55) hedge(k, x0, z0, x1, z1); else if (q < 0.75) fence(k, x0, z0, x1, z1); };
  const lantern = (k, x, z) => { k.add(cyl(0.1, 0.13, 2, 5), '#7a3a2a', { p: [x, 1, z] }); k.add(ball(7, 5), '#ff5a3c', { p: [x, 2.25, z], s: [0.36, 0.45, 0.36], glow: 1.4, top: '#ffd23d' }); };
  const CELLS = {
    rice(k, x, z, w, d, zone, side) { rect(k, x - w / 2, z - d / 2, x + w / 2, z + d / 2, 0.02, '#9a7a55'); rect(k, x - w / 2 + 0.6, z - d / 2 + 0.6, x + w / 2 - 0.6, z + d / 2 - 0.6, 0.035, '#8fd8e8', { glow: 0.18, gloss: 0.6 }); for (let i = 0; i < 6; i++) for (let j = 0; j < 6; j++) k.add(cone(0.3, 0.65, 3), (i + j) % 3 ? '#6fbf3a' : '#a6dc50', { p: [x - w / 2 + 1.4 + i * (w - 2.8) / 5, 0.3, z - d / 2 + 1.2 + j * (d - 2.4) / 5], cast: false, sway: 0.05 }); },
    veg(k, x, z, w, d) { rect(k, x - w / 2, z - d / 2, x + w / 2, z + d / 2, 0.02, '#a5754c'); for (let j = 0; j < 4; j++) { const zz = z - d / 2 + 1.1 + j * (d - 2.2) / 3; k.add(rbox(w - 1.4, 0.26, 0.9, 0.1), '#865a3a', { p: [x, 0.13, zz], cast: false }); for (let i = 0; i < 7; i++) k.add(dot(), j % 2 ? '#8fd65c' : '#4fae48', { p: [x - w / 2 + 1.3 + i * (w - 2.6) / 6, 0.46, zz], s: 0.44, cast: false }); if (j % 2 === 0) for (let i = 0; i < 4; i++) k.add(dot(), j % 4 ? '#ff8a3c' : '#e8453c', { p: [x - w / 2 + 2 + i * (w - 4) / 3, 0.62, zz + 0.3], s: 0.2, cast: false }); } },
    blooms(k, x, z, w, d) { const c = FLOWER[(rnd() * 6) | 0], c2 = FLOWER[(rnd() * 6) | 0]; for (let j = 0; j < 5; j++) { const zz = z - d / 2 + 1 + j * (d - 2) / 4; k.add(box(w - 1.6, 0.4, 0.95), '#4fae48', { p: [x, 0.2, zz], cast: false }); for (let i = 0; i < 8; i++) k.add(dot(), j % 2 ? c : c2, { p: [x - w / 2 + 1.2 + i * (w - 2.4) / 7, 0.48, zz + (i % 2) * 0.24 - 0.12], s: 0.38, cast: false }); } },
    orchard(k, x, z, w, d, zone, side) { for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) tree(zone, side, rnd() < 0.55 ? 'cherry' : rnd() < 0.5 ? 'gold' : 'round', x - w / 3 + i * w / 3 + rnd(), z - d / 4 + j * d / 2 + rnd(), 0.85 + rnd() * 0.25); if (rnd() < 0.6) { k.add(rbox(2, 0.16, 0.6, 0.05), WOOD, { p: [x, 0.55, z], cast: false }); for (const s of [-1, 1]) k.add(box(0.14, 0.55, 0.5), '#59607e', { p: [x + s * 0.8, 0.27, z], cast: false }); } },
    forest(k, x, z, w, d, zone, side) { for (let i = 0; i < 7; i++) tree(zone, side, i % 3 ? 'pine' : 'round', x + (rnd() - 0.5) * w, z + (rnd() - 0.5) * d, 0.8 + rnd() * 0.6); },
    meadow(k, x, z, w, d, zone, side) { const px = x + (rnd() - 0.5) * 3; k.add(flat(Array.from({ length: 16 }, (_, i) => [px + Math.cos(i / 16 * PI * 2) * 4.2, z + Math.sin(i / 16 * PI * 2) * 2.8])), '#6fd0ee', { p: [0, 0.04, 0], glow: 0.2, gloss: 0.8, cast: false }); for (let i = 0; i < 7; i++) { const a = i * 0.9; rock(zone, px + Math.cos(a) * 4.5, z + Math.sin(a) * 3.1, 0.45 + rnd() * 0.4); } for (let i = 0; i < 4; i++) k.add(puck(0.5, 0.08, 0.02, 9), '#4fae48', { p: [px - 2 + i * 1.3, 0.05, z + (i % 2) - 0.5], cast: false }); tree(zone, side, 'cherry', x - w / 2 + 1.5, z - d / 2 + 1.5, 1); tree(zone, side, 'round', x + w / 2 - 1.5, z + d / 2 - 1.5, 0.9); lantern(k, x + w / 2 - 1.5, z - d / 2 + 1.5); },
    terrace(k, x, z, w, d, zone, side) { for (let i = 0; i < 3; i++) { const h = 0.55 * (i + 1), ww = w - i * 3, dd = d - i * 3; k.add(rbox(ww, h, dd, 0.2), i % 2 ? '#b7aec4' : STONE, { p: [x, h / 2 - 0.05, z], cast: i === 2 }); rect(k, x - ww / 2 + 0.35, z - dd / 2 + 0.35, x + ww / 2 - 0.35, z + dd / 2 - 0.35, h - 0.04, ['#9be36c', '#7cc443', '#a6dc50'][i]); } tree(zone, side, rnd() < 0.5 ? 'cherry' : 'pine', x, z, 1, 1.5); for (let i = 0; i < 8; i++) k.add(dot(), FLOWER[i % 6], { p: [x - w / 2 + 1.2 + i * (w - 2.4) / 7, 0.72, z + d / 2 - 0.8], s: 0.28, cast: false }); },
  };
  const PICK = ['rice', 'orchard', 'veg', 'forest', 'blooms', 'terrace', 'orchard', 'meadow', 'rice', 'forest'];
  /** Ground that is taken by the town itself, the river or the stream. */
  const taken = (x, z) => (Math.abs(x) < 57 && z > -55 && z < 83) || Math.abs(z - RIVER.z) < CD / 2 + 2 || (Math.abs(x - STREAM) < CW / 2 + 1 && z < RIVER.z);
  let n = 0;
  for (let j = -9; j <= 10; j++) for (let i = -9; i <= 9; i++) {
    const x = i * (CW + 1.2), z = j * (CD + 1.2) + 1; if (taken(x, z)) continue;
    const zone = zoneOf(x, z), side = sideOf(x, z), k = kit(zone, side), far = Math.abs(x) > 100 || z < -98 || z > 112;
    const type = far ? (rnd() < 0.8 ? 'forest' : 'meadow') : PICK[(i * 3 + j * 7 + 200 + ((rnd() * 3) | 0)) % PICK.length];
    CELLS[type](k, x, z, CW - 1.4, CD - 1.4, zone, side); n++;
    if (!far) { edge(k, x - CW / 2, z + CD / 2, x + CW / 2, z + CD / 2); if (rnd() < 0.55) edge(k, x + CW / 2, z - CD / 2, x + CW / 2, z + CD / 2); if (rnd() < 0.45) rect(k, x - CW / 2 - 1.2, z - CD / 2 - 0.6, x - CW / 2, z + CD / 2 + 0.6, 0.03, PATH); if (rnd() < 0.2) lantern(k, x - CW / 2 - 0.6, z); }
  }
  // the strips between the town and the fields: paths, cherry avenues, benches and lanterns
  for (const s of [-1, 1]) {
    const k = kit(0, s < 0 ? 'w' : 'e'), x = s * 56.5;
    rect(k, x - 1.1, -52, x + 1.1, RIVER.z - 3, 0.05, PATH);
    for (let z = -50; z < RIVER.z - 4; z += 6.5) { tree(0, s < 0 ? 'w' : 'e', 'cherry', x + s * 1.9, z, 0.75); if ((z + 50) % 13 < 1) lantern(k, x - s * 1.7, z + 3); }
    rect(k, x - 1.1, RIVER.z + 3, x + 1.1, 84, 0.05, PATH); for (let z = RIVER.z + 6; z < 84; z += 6) tree(0, s < 0 ? 'w' : 'e', 'cherry', x + s * 2, z, 0.85);
  }
  { const k = kit(0, 's'); rect(k, -56, 82.6, 56, 85, 0.05, PATH); for (let x = -54; x <= 54; x += 7.2) { tree(0, 's', 'cherry', x, 88, 0.95); tree(0, 's', x % 2 ? 'round' : 'gold', x + 3.6, 93 + rnd() * 2, 0.8); } wall(k, -56, 85.6, -3, 85.6); wall(k, 3, 85.6, 56, 85.6); for (let x = -50; x <= 50; x += 12.5) lantern(k, x, 82); }
  // the stream: down from the hills to the river, over three little falls
  { const k = kit(2, 'w'), wx = (z) => STREAM + Math.sin(z * 0.09) * 1.6;
    for (let z = -120; z < RIVER.z - 1; z += 3) { const a = wx(z), b = wx(z + 3); k.add(flat([[a - 1.7, z], [a + 1.7, z], [b + 1.7, z + 3.05], [b - 1.7, z + 3.05]]), '#35b8f0', { p: [0, 0.06, 0], glow: 0.25, gloss: 0.8, cast: false }); if (((z + 120) / 3) % 3 === 0) { rect(k, a - 0.9, z + 0.6, a + 0.3, z + 0.8, 0.07, '#c4f1ff', { glow: 0.4 }); k.add(dot(), STONE, { p: [a - 2.2, 0.15, z], s: [0.8, 0.45, 0.6], cast: false }); k.add(dot(), STONE, { p: [a + 2.2, 0.15, z + 1.4], s: [0.7, 0.4, 0.6], cast: false }); } }
    for (const z of [-40, -6, 30]) { const x = wx(z); k.add(rbox(4.6, 0.9, 1.1, 0.3), '#8f88a6', { p: [x, 0.2, z - 0.5], cast: false }); for (let i = 0; i < 6; i++) { k.add(box(0.42, 0.1, 1.3), i % 2 ? WHITE : '#c4f1ff', { p: [x - 1.3 + i * 0.52, 0.5, z + 0.4], r: [0.5, 0, 0], glow: 0.45, cast: false }); k.add(dot(), WHITE, { p: [x - 1.3 + i * 0.52, 0.16, z + 1.15 + (i % 2) * 0.25], s: 0.3, glow: 0.3, cast: false }); } for (const s of [-1, 1]) rock(0, x + s * 2.6, z - 0.3, 1); }
    for (const z of [-18, 18]) { const x = wx(z); for (let i = 0; i < 7; i++) { const u = i / 6; k.add(box(0.75, 0.18, 2.2), i % 2 ? '#e8b57a' : '#d98c4f', { p: [x - 2.2 + u * 4.4, 0.2 + Math.sin(u * PI) * 0.45, z], cast: false }); for (const s of [-1, 1]) k.add(box(0.2, 0.7, 0.14), '#e3282f', { p: [x - 2.2 + u * 4.4, 0.6 + Math.sin(u * PI) * 0.45, z + s * 1.1], cast: false }); } } }

  for (const k of kits.values()) if (k.pos.length) { const m = k.mesh({ cast: false }); m.matrixAutoUpdate = false; groups[k.zone].add(m); }
  const geos = {}, M = new THREE.Matrix4(), Q = new THREE.Quaternion(), V = new THREE.Vector3(), S = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
  const instanced = (geo, list, cast, parent) => { const m = new THREE.InstancedMesh(geo, toy, list.length); list.forEach(([x, y, z, s], i) => m.setMatrixAt(i, M.compose(V.set(x, y, z), Q.setFromAxisAngle(UP, (x * 7 + z * 3) % 6.28), S.setScalar(s)))); m.castShadow = cast; m.receiveShadow = true; m.computeBoundingSphere(); parent.add(m); return m; };
  for (const t of trees.values()) { geos[t.kind] ||= treeGeo(t.kind); instanced(geos[t.kind], t.list, false, groups[t.zone]); }
  const stone = rockGeo(); rocks.forEach((l, i) => l.length && instanced(stone, l, false, groups[i]));

  // ---- the edge of the world: forested hills all round, and mountains with snow ---------------------------------------
  const far = new Kit(), green = ['#5aa85c', '#4f9c62', '#68b860'];
  const forested = [];
  const hill = (k, x, z, rx, h, rz, i, list) => { k.add(dome(12, 4), green[i % 3], { p: [x, -0.4, z], s: [rx, h, rz], top: '#9bdc7c', cast: false }); for (let t = 0; t < rx * rz / 11; t++) { const a = rnd() * PI * 2, r = Math.sqrt(rnd()) * 0.86; list.push([x + Math.cos(a) * r * rx, h * Math.sqrt(1 - r * r) - 0.9, z + Math.sin(a) * r * rz, 0.9 + rnd() * 0.6]); } };
  const peak = (k, x, z, r, ht) => { k.add(lathe([[r, 0], [r * 0.7, ht * 0.32], [r * 0.42, ht * 0.66], [r * 0.17, ht * 0.91], [0.01, ht]], 14), '#4c8f70', { p: [x, -0.5, z], top: '#8fa8c8', cast: false }); k.add(lathe([[r * 0.33, 0], [r * 0.19, ht * 0.11], [r * 0.08, ht * 0.19], [0.01, ht * 0.235]], 14), '#f7faff', { p: [x, ht * 0.775 - 0.5, z], glow: 0.12, cast: false }); };
  // sides and front
  for (let i = 0; i < 11; i++) { const z = -120 + i * 27; for (const s of [-1, 1]) hill(far, s * (142 + rnd() * 16), z + rnd() * 10, 17 + rnd() * 8, 7 + rnd() * 9, 17, i, forested); }
  for (let i = 0; i < 10; i++) hill(far, -130 + i * 29, 168 + rnd() * 12, 20, 8 + rnd() * 8, 16, i, forested);
  for (let i = 0; i < 7; i++) for (const s of [-1, 1]) peak(far, s * (185 + rnd() * 20), -150 + i * 52, 30 + rnd() * 10, 26 + rnd() * 18);
  const mf = far.mesh({ cast: false, receive: false }); scene.add(mf);
  instanced((geos.pine ||= treeGeo('pine')), forested, false, scene);
  // the back comes forward to stand just behind the last street in use
  const back = new THREE.Group(), bk = new Kit(), onBack = [];
  for (let i = 0; i < 15; i++) hill(bk, -156 + i * 22 + rnd() * 6, -23 - rnd() * 5, 13 + rnd() * 4, 3.4 + rnd() * 2.6, 9, i, onBack);
  for (let i = 0; i < 13; i++) hill(bk, -150 + i * 25, -40 - rnd() * 6, 18, 7 + rnd() * 6, 12, i + 1, onBack);
  peak(bk, -66, -36, 27, 25); peak(bk, -92, -47, 26, 20); peak(bk, 78, -44, 28, 22);
  for (let i = 0; i < 10; i++) peak(bk, -185 + i * 41 + rnd() * 9, -70 - rnd() * 16, 24 + rnd() * 8, 22 + rnd() * 16);
  back.add(bk.mesh({ cast: false, receive: false })); instanced((geos.pine ||= treeGeo('pine')), onBack, false, back); back.position.z = BACK[1]; scene.add(back);
  return {
    /** Makes way for the streets in use. */
    setTier(t) { groups[0].visible = t < 2; groups[1].visible = t < 3; back.position.z = BACK[Math.max(1, t)]; },
  };
}
