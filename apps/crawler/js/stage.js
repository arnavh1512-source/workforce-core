// The stage an activity is drawn on. An activity is a function that, every picture, says how the character stands and
// what is around it: nothing is kept between pictures, so it cannot leak. Props are a handful of plain shapes, made
// when first asked for and thrown away when the activity ends.
//   Units: the character is about 3.7 high, feet at y = 0, x to the right, z towards the person looking.
//   A point is [x, y, z], or 'L' / 'R' for a hand, or ['R', dx, dy, dz] next to a hand.
import * as THREE from 'three';

const PI = Math.PI;
const GEO = {
  ball: () => new THREE.SphereGeometry(1, 14, 10), box: () => new THREE.BoxGeometry(1, 1, 1),
  cyl: () => new THREE.CylinderGeometry(1, 1, 1, 10), cone: () => new THREE.ConeGeometry(1, 1, 12),
  ring: () => new THREE.TorusGeometry(1, 0.09, 6, 24), arc: () => new THREE.TorusGeometry(1, 0.11, 6, 20, PI),
  dome: () => new THREE.SphereGeometry(1, 16, 8, 0, PI * 2, 0, PI / 2), disc: () => new THREE.CircleGeometry(1, 24),
  tri: () => new THREE.CircleGeometry(1, 3),
};

function canvasTexture(w, h, paint) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; paint(c.getContext('2d'));
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

/** The shapes. begin() before a picture, end() after it, clear() when the activity is over. */
export function createShapes(scene) {
  const group = new THREE.Group(); scene.add(group);
  const geos = {}, mats = new Map(), texts = new Map(), pools = new Map(), used = new Map();
  let soft = null;
  const geo = (k) => (geos[k] ||= GEO[k]());
  const mat = (color, op, flat) => {
    const o = Math.round(Math.min(1, Math.max(0, op)) * 10) / 10, key = `${color}/${o}/${flat}`;
    let m = mats.get(key);
    if (!m) { const Kind = flat ? THREE.MeshBasicMaterial : THREE.MeshLambertMaterial; m = new Kind({ color, transparent: o < 1, opacity: o, side: THREE.DoubleSide, depthWrite: o >= 1 }); if (flat) m.toneMapped = false; mats.set(key, m); }
    return m;
  };
  function next(type, make) {
    let list = pools.get(type); if (!list) pools.set(type, list = []);
    const i = used.get(type) || 0; used.set(type, i + 1);
    if (!list[i]) { list[i] = make(); group.add(list[i]); }
    list[i].visible = true; return list[i];
  }
  const mesh = (kind, color, op, flat) => { const m = next(kind, () => new THREE.Mesh(geo(kind))); m.material = mat(color, op, flat); m.rotation.set(0, 0, 0); m.renderOrder = op < 1 ? 2 : 0; return m; };
  function sprite(map, opacity) {
    const s = next('sprite', () => new THREE.Sprite(new THREE.SpriteMaterial({ transparent: true, depthWrite: false, toneMapped: false })));
    if (s.material.map !== map) { s.material.map = map; s.material.needsUpdate = true; }
    s.material.color.set('#ffffff'); s.material.opacity = opacity; s.material.rotation = 0; s.renderOrder = 4; return s;
  }
  const A = new THREE.Vector3(), B = new THREE.Vector3(), UP = new THREE.Vector3(0, 1, 0);
  return {
    begin() { used.clear(); for (const l of pools.values()) for (const m of l) m.visible = false; },
    /** A shape at p, sized s (number or [x, y, z]), turned r (number about z, or [x, y, z]). */
    put(kind, p, s, color, r = 0, op = 1, flat = false) {
      if (op <= 0.03) return;
      const m = mesh(kind, color, op, flat); m.position.set(p[0], p[1], p[2]);
      if (typeof s === 'number') m.scale.setScalar(Math.max(0.001, s)); else m.scale.set(Math.max(0.001, s[0]), Math.max(0.001, s[1]), Math.max(0.001, s[2]));
      if (typeof r === 'number') m.rotation.z = r; else m.rotation.set(r[0], r[1], r[2]);
    },
    /** A rod or a string from a to b. */
    line(a, b, w, color, op = 1) {
      if (op <= 0.03) return;
      A.set(a[0], a[1], a[2]); B.set(b[0], b[1], b[2]); const m = mesh('cyl', color, op, false), len = A.distanceTo(B);
      m.position.copy(A).add(B).multiplyScalar(0.5); m.scale.set(w, Math.max(0.001, len), w); m.quaternion.setFromUnitVectors(UP, B.sub(A).normalize());
    },
    /** A soft patch of light or smoke. */
    glow(p, sx, sy, color, op, r = 0) {
      if (op <= 0.02) return;
      soft ||= canvasTexture(64, 64, (g) => { const q = g.createRadialGradient(32, 32, 1, 32, 32, 32); q.addColorStop(0, 'rgba(255,255,255,1)'); q.addColorStop(0.45, 'rgba(255,255,255,.62)'); q.addColorStop(1, 'rgba(255,255,255,0)'); g.fillStyle = q; g.fillRect(0, 0, 64, 64); });
      const s = sprite(soft, Math.min(1, op)); s.material.color.set(color); s.position.set(p[0], p[1], p[2]); s.scale.set(Math.max(0.001, sx), Math.max(0.001, sy), 1); s.material.rotation = r;
    },
    /** A small sign: a note, a z, an exclamation mark, a star. */
    text(p, str, size, color, op = 1) {
      if (op <= 0.02) return;
      const key = `${str}/${color}`;
      let t = texts.get(key);
      const wide = Math.max(1, str.length / 2);
      if (!t) { t = canvasTexture(Math.ceil(96 * wide), 96, (g) => { g.font = '800 66px "Segoe UI Symbol", "Segoe UI", system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineJoin = 'round'; g.lineWidth = 12; g.strokeStyle = 'rgba(30,25,55,.75)'; g.strokeText(str, 48 * wide, 50); g.fillStyle = color; g.fillText(str, 48 * wide, 50); }); texts.set(key, t); }
      const s = sprite(t, Math.min(1, op)); s.position.set(p[0], p[1], p[2]); s.scale.set(size * wide, size, 1);
    },
    /** Throws every shape, colour and picture away. */
    clear() {
      for (const l of pools.values()) for (const m of l) { m.removeFromParent(); if (m.isSprite) m.material.dispose(); }
      pools.clear(); used.clear();
      for (const m of mats.values()) m.dispose(); mats.clear();
      for (const t of texts.values()) t.dispose(); texts.clear();
      soft?.dispose(); soft = null;
      for (const k in geos) { geos[k].dispose(); delete geos[k]; }
    },
    get count() { let n = 0; for (const l of pools.values()) n += l.length; return n; },
  };
}

/** What one character is told for one picture. */
export function helper() {
  const s = {
    reset() {
      s.base = 'idle'; s.speed = 1.4; s.arm = [null, null]; s.leg = [null, null]; s.ch = {}; s.ops = []; s.held = null; s.gaze = undefined;
      s.body = { x: 0, y: 0, z: 0, rz: 0, ry: null, sq: 1, sw: 1, pivot: 1.6, show: true };
    },
    pose(name, speed) { s.base = name; if (speed !== undefined) s.speed = speed; },
    /** Hands in pose units: rest is about (±.56, .6, .1), beside the head about y 1.7. null leaves a hand alone. */
    arms(l, r) { if (l !== undefined) s.arm[0] = l; if (r !== undefined) s.arm[1] = r; },
    legs(l, r) { if (l !== undefined) s.leg[0] = l; if (r !== undefined) s.leg[1] = r; },
    set(o) { Object.assign(s.ch, o); },
    move(o) { Object.assign(s.body, o); },
    /** One of the town's own props: cup, ice, phone, file, parcel. */
    hold(name) { s.held = name; },
    ball(p, r, color, op) { s.ops.push(['put', 'ball', p, r, color, 0, op]); },
    egg(p, size, color, rot, op) { s.ops.push(['put', 'ball', p, size, color, rot, op]); },
    box(p, size, color, rot, op) { s.ops.push(['put', 'box', p, size, color, rot, op]); },
    cyl(p, r, h, color, rot, op) { s.ops.push(['put', 'cyl', p, [r, h, r], color, rot, op]); },
    cone(p, r, h, color, rot, op) { s.ops.push(['put', 'cone', p, [r, h, r], color, rot, op]); },
    ring(p, r, color, rot, op) { s.ops.push(['put', 'ring', p, r, color, rot, op]); },
    arc(p, r, color, rot, op) { s.ops.push(['put', 'arc', p, r, color, rot, op]); },
    dome(p, size, color, rot, op) { s.ops.push(['put', 'dome', p, size, color, rot, op]); },
    disc(p, r, color, op, rot) { s.ops.push(['put', 'disc', p, r, color, rot, op, true]); },
    tri(p, size, color, rot, op) { s.ops.push(['put', 'tri', p, size, color, rot, op, true]); },
    line(a, b, w, color, op) { s.ops.push(['line', a, b, w, color, op]); },
    glow(p, sx, sy, color, op, rot) { s.ops.push(['glow', p, sx, sy, color, op, rot]); },
    text(p, str, size, color, op) { s.ops.push(['text', p, str, size, color, op]); },
  };
  s.reset();
  return s;
}

/** Turns the points of one character's shapes into places on the stage, then draws them. */
export function flush(shapes, s, hand, x0) {
  const at = (p) => {
    if (typeof p === 'string') return hand(p, [0, 0, 0]);
    if (typeof p[0] === 'string') return hand(p[0], [p[1] || 0, p[2] || 0, p[3] || 0]);
    return [p[0] + x0, p[1], p[2] ?? 1];
  };
  for (const [kind, ...a] of s.ops) {
    if (kind === 'put') { const [k, p, size, color, rot, op, flat] = a; shapes.put(k, at(p), size, color, rot, op, flat); }
    else if (kind === 'line') { const [p, q, w, color, op] = a; shapes.line(at(p), at(q), w, color, op); }
    else if (kind === 'glow') { const [p, sx, sy, color, op, rot] = a; shapes.glow(at(p), sx, sy, color, op, rot); }
    else { const [p, str, size, color, op] = a; shapes.text(at(p), str, size, color, op); }
  }
}
