// Kit: merges many small coloured shapes into one BufferGeometry, and the one
// shared "toy" material everything solid in the town is drawn with.
// Per-vertex attribute fx = (glow, sway, gloss):
//   glow  > 0 shines in its own colour at night, < 0 shines as warm window light
//   sway  metres of wind movement, gloss 0..1 highlight strength
import * as THREE from 'three';

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler();
const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _v = new THREE.Vector3(), _nm = new THREE.Matrix3();
const _c1 = new THREE.Color(), _c2 = new THREE.Color();

const cache = new Map();
function cached(key, make) {
  let g = cache.get(key);
  if (!g) { g = make(); cache.set(key, g); }
  return g;
}

/** 44 triangles that look rounded: flat face normals melt across the cut edges. */
function chamfer(X, Y, Z, r) {
  const pos = [], nor = [], idx = [], H = [X, Y, Z], id = (ax, a, b, c) => ax * 8 + (a > 0 ? 1 : 0) + (b > 0 ? 2 : 0) + (c > 0 ? 4 : 0);
  for (let ax = 0; ax < 3; ax++) for (let i = 0; i < 8; i++) { const s = [i & 1 ? 1 : -1, i & 2 ? 1 : -1, i & 4 ? 1 : -1]; for (let k = 0; k < 3; k++) { pos.push(s[k] * (H[k] - (k === ax ? 0 : r))); nor.push(k === ax ? s[k] : 0); } }
  const P = (i) => new THREE.Vector3().fromArray(pos, i * 3), tri = (a, b, c) => { const p = P(a), q = P(b), t = P(c); const out = q.clone().sub(p).cross(t.clone().sub(p)).dot(p.clone().add(q).add(t)) > 0; out ? idx.push(a, b, c) : idx.push(a, c, b); }, quad = (a, b, c, d) => { tri(a, b, c); tri(a, c, d); };
  for (const s of [-1, 1]) { quad(id(0, s, -1, -1), id(0, s, 1, -1), id(0, s, 1, 1), id(0, s, -1, 1)); quad(id(1, -1, s, -1), id(1, 1, s, -1), id(1, 1, s, 1), id(1, -1, s, 1)); quad(id(2, -1, -1, s), id(2, 1, -1, s), id(2, 1, 1, s), id(2, -1, 1, s)); }
  for (const a of [-1, 1]) for (const b of [-1, 1]) { quad(id(0, a, b, -1), id(1, a, b, -1), id(1, a, b, 1), id(0, a, b, 1)); quad(id(0, a, -1, b), id(2, a, -1, b), id(2, a, 1, b), id(0, a, 1, b)); quad(id(1, -1, a, b), id(2, -1, a, b), id(2, 1, a, b), id(1, 1, a, b)); }
  for (const a of [-1, 1]) for (const b of [-1, 1]) for (const c of [-1, 1]) tri(id(0, a, b, c), id(1, a, b, c), id(2, a, b, c));
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(idx); return g;
}

/** Box with rounded edges, centred. seg 1 is cheap, 2 is smooth. */
export function rbox(w, h, d, r = 0.1, seg = 1) {
  if (seg === 1 && (r < 0.045 || Math.max(w, h, d) < 0.32)) return box(w, h, d); // too small to see the round edge
  r = Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4);
  return cached(`rb${w},${h},${d},${r},${seg}`, () => { const g = make(); g.userData.proxy = box(w - r * 0.7, h - r * 0.7, d - r * 0.7); return g; });
  function make() {
    if (seg === 1) return chamfer(w / 2, h / 2, d / 2, r);
    const n = seg * 2 + 1;
    const g = new THREE.BoxGeometry(1, 1, 1, n, n, n);
    const pos = g.attributes.position, nor = g.attributes.normal;
    const hx = w / 2 - r, hy = h / 2 - r, hz = d / 2 - r;
    const map = (u) => { // -.5...5 grid to corner sign and local -1..1
      const i = Math.round((u + 0.5) * n);
      return i <= seg ? [-1, i / seg - 1] : [1, (i - seg - 1) / seg];
    };
    for (let i = 0; i < pos.count; i++) {
      const [sx, lx] = map(pos.getX(i)), [sy, ly] = map(pos.getY(i)), [sz, lz] = map(pos.getZ(i));
      const f = (l) => Math.tan(l * Math.PI / 4);
      _v.set(f(lx), f(ly), f(lz));
      // face direction keeps full length on its own axis
      const ax = Math.abs(nor.getX(i)), ay = Math.abs(nor.getY(i)), az = Math.abs(nor.getZ(i));
      if (ax > 0.5) _v.x = Math.sign(nor.getX(i));
      if (ay > 0.5) _v.y = Math.sign(nor.getY(i));
      if (az > 0.5) _v.z = Math.sign(nor.getZ(i));
      _v.normalize();
      nor.setXYZ(i, _v.x, _v.y, _v.z);
      pos.setXYZ(i, sx * hx + _v.x * r, sy * hy + _v.y * r, sz * hz + _v.z * r);
    }
    return g;
  }
}
export function box(w, h, d) { return cached(`bx${w},${h},${d}`, () => new THREE.BoxGeometry(w, h, d)); }
export const ball = (ws = 16, hs = 10) => cached(`ba${ws},${hs}`, () => { const g = new THREE.SphereGeometry(1, ws, hs); if (ws > 7) g.userData.proxy = new THREE.SphereGeometry(0.95, 6, 4); return g; });
export const dome = (ws = 16, hs = 8, theta = Math.PI / 2) => cached(`do${ws},${hs},${theta}`, () => new THREE.SphereGeometry(1, ws, hs, 0, Math.PI * 2, 0, theta));
export const cyl = (rt, rb, h, seg = 12, open = false) => cached(`cy${rt},${rb},${h},${seg},${open}`, () => new THREE.CylinderGeometry(rt, rb, h, seg, 1, open));
export const cone = (r, h, seg = 12) => cyl(0, r, h, seg);
export const torus = (R, r, a = 6, b = 20, arc = Math.PI * 2) => cached(`to${R},${r},${a},${b},${arc}`, () => new THREE.TorusGeometry(R, r, a, b, arc));
export const capsule = (r, len, a = 4, b = 10) => cached(`ca${r},${len},${a},${b}`, () => new THREE.CapsuleGeometry(r, len, a, b));
/** Turned shape: [[radius, y], ...] from bottom to top. */
export const lathe = (pts, seg = 16) => cached(`la${pts.join('|')},${seg}`, () => new THREE.LatheGeometry(pts.map((p) => new THREE.Vector2(p[0], p[1])), seg));
/** Disc with soft rounded rims, base at y 0. */
export function puck(r, h, b = 0.08, seg = 18) {
  b = Math.min(b, h / 2, r);
  const k = b * 0.3;
  return lathe([[0, 0], [r - b, 0], [r - k, k], [r, b], [r, h - b], [r - k, h - k], [r - b, h], [0, h]], seg);
}
export function tube(points, r, seg = 12, rad = 6, closed = false) {
  return cached(`tu${points.join('|')},${r},${seg},${rad},${closed}`, () => new THREE.TubeGeometry(
    new THREE.CatmullRomCurve3(points.map((p) => new THREE.Vector3(...p)), closed), seg, r, rad, closed));
}
/** Extruded outline, centred in depth. draw(shape) draws in x,y. */
export function extrude(key, draw, depth, bevel = 0.06, curve = 6) {
  return cached(`ex${key},${depth},${bevel},${curve}`, () => {
    const s = new THREE.Shape(); draw(s);
    const g = new THREE.ExtrudeGeometry(s, { depth: Math.max(depth - bevel * 2, 0.001), bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 2, curveSegments: curve });
    g.translate(0, 0, -depth / 2 + bevel);
    return g;
  });
}
export function heartShape(s) {
  s.moveTo(0, -0.95);
  s.bezierCurveTo(-0.35, -0.6, -1.05, -0.15, -1.05, 0.38);
  s.bezierCurveTo(-1.05, 0.85, -0.7, 1, -0.5, 1);
  s.bezierCurveTo(-0.2, 1, 0, 0.78, 0, 0.58);
  s.bezierCurveTo(0, 0.78, 0.2, 1, 0.5, 1);
  s.bezierCurveTo(0.7, 1, 1.05, 0.85, 1.05, 0.38);
  s.bezierCurveTo(1.05, -0.15, 0.35, -0.6, 0, -0.95);
}
/** Flat piece on the ground from [x,z] outline points (and holes), facing up. */
export function flat(points, holes = []) {
  const v2 = (l) => l.map((p) => new THREE.Vector2(p[0], p[1]));
  const outer = v2(points), hs = holes.map(v2);
  if (THREE.ShapeUtils.isClockWise(outer)) outer.reverse();
  hs.forEach((h) => { if (!THREE.ShapeUtils.isClockWise(h)) h.reverse(); });
  const tri = THREE.ShapeUtils.triangulateShape(outer, hs);
  const all = outer.concat(...hs), pos = new Float32Array(all.length * 3), nor = new Float32Array(all.length * 3);
  all.forEach((p, i) => { pos[i * 3] = p.x; pos[i * 3 + 2] = p.y; nor[i * 3 + 1] = 1; });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  const idx = []; for (const t of tri) idx.push(t[0], t[2], t[1]);
  g.setIndex(idx);
  return g;
}
/** Flat strip along a path. pts [[x,z],...]; from/to are side offsets. */
export function ribbon(pts, from, to, closed = false) {
  const n = pts.length, pos = [], nor = [], idx = [];
  for (let i = 0; i < n; i++) {
    const a = pts[closed ? (i + n - 1) % n : Math.max(i - 1, 0)], b = pts[closed ? (i + 1) % n : Math.min(i + 1, n - 1)];
    let dx = b[0] - a[0], dz = b[1] - a[1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    pos.push(pts[i][0] + dz * from, 0, pts[i][1] - dx * from, pts[i][0] + dz * to, 0, pts[i][1] - dx * to);
    nor.push(0, 1, 0, 0, 1, 0);
  }
  const m = closed ? n : n - 1;
  for (let i = 0; i < m; i++) {
    const a = i * 2, b = ((i + 1) % n) * 2;
    if (to > from) idx.push(a, a + 1, b, a + 1, b + 1, b); else idx.push(a, b, a + 1, a + 1, b, b + 1);
  }
  // make sure it faces up
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  const p = (i) => _v.fromArray(pos, idx[i] * 3).clone();
  const A = p(0), B = p(1), C = p(2);
  if (B.sub(A).cross(C.sub(A)).y < 0) for (let i = 0; i < idx.length; i += 3) { const t = idx[i + 1]; idx[i + 1] = idx[i + 2]; idx[i + 2] = t; }
  g.setIndex(idx);
  return g;
}

export class Kit {
  constructor({ skin = false } = {}) {
    this.pos = []; this.nor = []; this.col = []; this.fx = []; this.idx = [];
    this.skin = skin; this.si = []; this.sw = [];
    this.stack = [new THREE.Matrix4()];
    this.bone = 0; this.small = []; this.only = []; this.minShadow = 0;
  }
  /** Runs fn with everything it adds moved to x,y,z and turned by ry. */
  at(x, y, z, ry, fn, scale = 1) {
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)), new THREE.Vector3(scale, scale, scale));
    this.stack.push(m.premultiply(this.stack[this.stack.length - 1]));
    fn(this); this.stack.pop();
    return this;
  }
  /**
   * o: p [x,y,z], r [x,y,z] euler, s number or [x,y,z], top second colour towards the top,
   * glow, sway (number, or fn(localY 0..1)), gloss, bone, weigh(x,y,z)->[boneA, boneB, weightB]
   */
  add(geo, color, o = {}) {
    // round shapes throw the shadow of a much simpler one
    if (geo.userData.proxy && !this.skin && !o.shadowOnly && o.cast !== false) {
      const n = this.idx.length; this.add(geo.userData.proxy, color, { ...o, shadowOnly: true });
      if (this.idx.length > n) { for (let i = n; i < this.idx.length; i++) this.only.push(this.idx[i]); this.idx.length = n; o = { ...o, cast: false }; }
    }
    const P = o.p || [0, 0, 0], R = o.r || [0, 0, 0], S = o.s === undefined ? [1, 1, 1] : typeof o.s === 'number' ? [o.s, o.s, o.s] : o.s;
    _m.compose(_p.set(...P), _q.setFromEuler(_e.set(...R)), _s.set(...S)).premultiply(this.stack[this.stack.length - 1]);
    _nm.getNormalMatrix(_m);
    const flip = _m.determinant() < 0;
    const ap = geo.attributes.position, an = geo.attributes.normal, base = this.pos.length / 3;
    _c1.set(color); if (o.top !== undefined) _c2.set(o.top);
    let y0 = 0, y1 = 1;
    if (o.top !== undefined || typeof o.sway === 'function') {
      if (!geo.boundingBox) geo.computeBoundingBox();
      y0 = geo.boundingBox.min.y; y1 = geo.boundingBox.max.y;
    }
    const glow = o.glow || 0, gloss = o.gloss || 0, bone = o.bone ?? this.bone;
    for (let i = 0; i < ap.count; i++) {
      const ly = (ap.getY(i) - y0) / (y1 - y0 || 1);
      _v.fromBufferAttribute(ap, i).applyMatrix4(_m);
      this.pos.push(_v.x, _v.y, _v.z);
      if (this.skin) {
        if (o.weigh) { const w = o.weigh(_v.x, _v.y, _v.z); this.si.push(w[0], w[1], 0, 0); this.sw.push(1 - w[2], w[2], 0, 0); }
        else { this.si.push(bone, 0, 0, 0); this.sw.push(1, 0, 0, 0); }
      }
      _v.fromBufferAttribute(an, i).applyMatrix3(_nm).normalize();
      this.nor.push(_v.x, _v.y, _v.z);
      if (o.top !== undefined) this.col.push(_c1.r + (_c2.r - _c1.r) * ly, _c1.g + (_c2.g - _c1.g) * ly, _c1.b + (_c2.b - _c1.b) * ly);
      else this.col.push(_c1.r, _c1.g, _c1.b);
      this.fx.push(glow, typeof o.sway === 'function' ? o.sway(ly) : o.sway || 0, gloss);
    }
    // small things are drawn but left out of the shadow pass
    if (!geo.boundingSphere) geo.computeBoundingSphere();
    const big = geo.boundingSphere.radius * Math.max(S[0], S[1], S[2]) * _m.getMaxScaleOnAxis() / Math.max(Math.abs(S[0]), Math.abs(S[1]), Math.abs(S[2])), list = o.cast === false || big < this.minShadow ? this.small : this.idx;
    const push = (a, b, c) => flip ? list.push(base + a, base + c, base + b) : list.push(base + a, base + b, base + c);
    if (geo.index) { const ix = geo.index; for (let i = 0; i < ix.count; i += 3) push(ix.getX(i), ix.getX(i + 1), ix.getX(i + 2)); }
    else for (let i = 0; i < ap.count; i += 3) push(i, i + 1, i + 2);
    return this;
  }
  get triangles() { return (this.idx.length + this.small.length) / 3; }
  clear() { this.idx.length = this.small.length = this.only.length = 0; }
  build() {
    const g = new THREE.BufferGeometry(), F = THREE.Float32BufferAttribute;
    g.setAttribute('position', new F(this.pos, 3));
    g.setAttribute('normal', new F(this.nor, 3));
    g.setAttribute('color', new F(this.col, 3));
    g.setAttribute('fx', new F(this.fx, 3));
    if (this.skin) {
      g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(this.si, 4));
      g.setAttribute('skinWeight', new F(this.sw, 4));
    }
    const ix = new Uint32Array(this.only.length + this.idx.length + this.small.length); ix.set(this.only); ix.set(this.idx, this.only.length); ix.set(this.small, this.only.length + this.idx.length);
    g.setIndex(new THREE.BufferAttribute(this.pos.length / 3 < 65536 ? new Uint16Array(ix) : ix, 1));
    // index order: shadow only, drawn and casting, drawn only
    g.userData.casters = this.only.length + this.idx.length; g.userData.only = this.only.length; g.setDrawRange(this.only.length, this.idx.length + this.small.length);
    g.computeBoundingSphere();
    return g;
  }
  mesh({ cast = true, receive = true, material = toy } = {}) {
    const m = new THREE.Mesh(this.build(), material);
    m.castShadow = cast; m.receiveShadow = receive;
    if (cast) shadowRange(m, 0, m.geometry.userData.casters);
    return m;
  }
}

/** The shadow pass draws only this part of the mesh's index. */
export function shadowRange(mesh, start, count) {
  let s0 = 0, c0 = Infinity;
  mesh.onBeforeShadow = (r, o, c, sc, g) => { s0 = g.drawRange.start; c0 = g.drawRange.count; g.setDrawRange(start, count); };
  mesh.onAfterShadow = (r, o, c, sc, g) => { g.setDrawRange(s0, c0); };
}

/** Shared by every toy material; the world moves them with the time of day. */
const blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1); blank.needsUpdate = true;
export const U = {
  uTime: { value: 0 }, uNight: { value: 0 }, uLamp: { value: blank }, uMap: { value: new THREE.Vector4(0, 11, 156, 156) },
  uSunV: { value: new THREE.Vector3(0, 1, 0) }, uSunC: { value: new THREE.Color(1, 1, 1) }, uSkyC: { value: new THREE.Color(0.5, 0.7, 1) },
  uWarm: { value: new THREE.Color('#ffc163') },
  uSnow: { value: 0 }, // winter: snow lies on what faces up (season.js)
  uWet: { value: 0 }, uAutumn: { value: 0 }, // wet streets in the monsoon; warmer leaves in autumn (season.js)
};
export function toyMaterial(params = {}, fill = 0, lit = null) {
  const m = new THREE.MeshLambertMaterial({ vertexColors: true, ...params });
  m.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, U); if (lit) sh.uniforms.uLit = lit;
    sh.vertexShader = sh.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec3 fx; varying vec3 vFx; varying vec3 vWP; uniform float uTime;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vFx = fx;
        if (fx.y > 0.0) { vec3 wq = (modelMatrix * vec4(position, 1.0)).xyz;
          float g = 0.6 + 0.4 * sin(uTime * 0.37 + wq.x * 0.05);
          transformed.x += fx.y * g * sin(uTime * 1.5 + wq.x * 0.31 + wq.z * 0.27);
          transformed.z += fx.y * g * 0.6 * sin(uTime * 1.15 + wq.x * 0.23 - wq.z * 0.3); }`)
      .replace('#include <project_vertex>', `#include <project_vertex>
        vec4 wq2 = vec4(transformed, 1.0);
        #ifdef USE_INSTANCING
          wq2 = instanceMatrix * wq2;
        #endif
        vWP = (modelMatrix * wq2).xyz;`);
    sh.fragmentShader = sh.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vFx; varying vec3 vWP; uniform float uNight; uniform sampler2D uLamp; uniform vec4 uMap;
        uniform vec3 uSunV; uniform vec3 uSunC; uniform vec3 uSkyC; uniform vec3 uWarm; uniform float uSnow; uniform float uWet; uniform float uAutumn;${lit ? ' uniform float uLit;' : ''}`)
      .replace('#include <emissivemap_fragment>', `
        vec3 tV = normalize(vViewPosition);
        vec3 tW = inverseTransformDirection(normal, viewMatrix);
        vec4 lm = texture2D(uLamp, (vWP.xz - uMap.xy) / uMap.zw + 0.5);
        float hy = max(vWP.y, 0.0);
        #ifndef USE_SKINNING
        if (uSnow > 0.0 && vFx.x >= 0.0 && (vFx.y > -0.1 || vFx.y < -0.5)) { // on roofs and tree tops, and thinly on the grass; never on the characters
        #else
        if (false) {
        #endif
          float lies = smoothstep(0.3, 0.7, tW.y) * smoothstep(3.1, 3.5, vWP.y);
          if (vFx.y < -0.5) lies = 0.6 + 0.2 * sin(vWP.x * 0.33) * sin(vWP.z * 0.29);
          diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.86, 0.9, 0.98), uSnow * lies); }
        if (uAutumn > 0.0 && vFx.x >= 0.0 && vFx.y > 0.001 && vWP.y > 0.9 && diffuseColor.g > diffuseColor.r * 1.25 && diffuseColor.g > diffuseColor.b * 1.6) {
          float n = sin(vWP.x * 0.29 + sin(vWP.z * 0.23) * 2.0) + sin(vWP.z * 0.31); // leaves on trees and bushes turn
          vec3 turned = n > 0.5 ? vec3(0.95, 0.56, 0.05) : n > -0.6 ? vec3(0.87, 0.23, 0.015) : vec3(0.6, 0.09, 0.02);
          diffuseColor.rgb = mix(diffuseColor.rgb, turned * (0.45 + diffuseColor.g), uAutumn * 0.92); }
        float wet = uWet * smoothstep(0.7, 0.95, tW.y) * (1.0 - smoothstep(0.25, 0.6, vWP.y)); // the ground is dark and shines
        if (wet > 0.0) diffuseColor.rgb *= 1.0 - (vFx.y < -0.5 ? 0.14 : 0.3) * wet;
        diffuseColor.rgb *= 1.0 - lm.a * exp(-hy * 1.5) * (1.0 - 0.6 * uNight);
        totalEmissiveRadiance += diffuseColor.rgb * lm.rgb * uNight * exp(-hy * 0.2) * (0.72 + 0.28 * tW.y) * 1.8;
        // at night, ground between the lamps turns a soft blue-violet instead of muddy grey-brown
        float dusk = uNight * exp(-hy * 2.5) * (1.0 - smoothstep(0.02, 0.5, dot(lm.rgb, vec3(0.33))));
        float sandy = smoothstep(0.0, 0.12, diffuseColor.r - diffuseColor.g) * smoothstep(0.0, 0.2, diffuseColor.r - diffuseColor.b);
        diffuseColor.rgb = mix(diffuseColor.rgb, dot(diffuseColor.rgb, vec3(0.33)) * vec3(0.86, 0.82, 1.22), dusk * sandy * 0.75);
        totalEmissiveRadiance += vec3(0.006, 0.004, 0.026) * dusk * (0.4 + 0.6 * sandy);
        float fr = 1.0 - saturate(dot(normal, tV));
        if (wet > 0.0) totalEmissiveRadiance += uSkyC * wet * (vFx.y < -0.5 ? 0.02 : 0.09 + 0.05 * sin(vWP.x * 0.9 + sin(vWP.z * 0.7) * 2.0));
        totalEmissiveRadiance += (diffuseColor.rgb * 0.8 + 0.1) * uSkyC * fr * fr * fr * 0.42 * (0.55 + 0.45 * tW.y);
        if (vFx.y < -0.5) { vec2 g2 = vWP.xz; // grass: soft patches
          float n = sin(g2.x * 0.21 + sin(g2.y * 0.17) * 2.0) * sin(g2.y * 0.24 + sin(g2.x * 0.13) * 2.2) + 0.5 * sin(g2.x * 0.7 + g2.y * 0.4) * sin(g2.y * 0.83 - g2.x * 0.3);
          diffuseColor.rgb *= 1.0 + 0.085 * smoothstep(-0.25, 0.25, n) - 0.03; }
        totalEmissiveRadiance += diffuseColor.rgb * mix(vec3(1.0), uSkyC, 0.4) * ${fill.toFixed(3)} * (1.0 - 0.35 * uNight);
        if (vFx.z > 0.0) {
          vec3 hv = normalize(uSunV + tV);
          totalEmissiveRadiance += uSunC * vFx.z * pow(saturate(dot(normal, hv)), 60.0) * 0.55
            + uSkyC * vFx.z * fr * fr * 0.3;
        }
        if (vFx.x > 0.0) totalEmissiveRadiance += vColor.rgb * vFx.x * uNight * 1.5;
        else if (vFx.x < 0.0) { diffuseColor.rgb *= 1.0 - 0.7 * uNight; totalEmissiveRadiance += uWarm * -vFx.x * uNight * 1.25${lit ? ' * uLit' : ''}; }`);
  };
  m.customProgramCacheKey = () => 'toy' + fill + (lit ? 'lit' : '');
  return m;
}
export const toy = toyMaterial();
/** The same look, with its own dial for how bright the windows are at night (userData.lit). */
export function litMaterial() { const lit = { value: 0.12 }, m = toyMaterial({}, 0, lit); m.userData.lit = lit; return m; }

/** Small seeded random so the town looks the same every time. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
export const clamp = (v, a, b) => v < a ? a : v > b ? b : v;
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
