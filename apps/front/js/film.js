// The film: one model, one camera, one number. `t` runs from 0 (dawn) to 7 (night), a whole number per chapter;
// everything on the stage is worked out from it, so scrolling back plays it backwards. A frame is drawn only
// when something has changed. The camera is composed for the screen it is on: the words' side stays bare paper.
import * as THREE from 'three';
import { createModel, breathe } from './model.js';

const ramp = (t, a, b) => { const q = Math.min(1, Math.max(0, (t - a) / (b - a))); return q * q * (3 - 2 * q); };
const lerp = (a, b, q) => a + (b - a) * q;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const FOV = 23;

// What each shot holds: the point looked at, from which way (degrees from the south) and how high, half the width
// and height of the subject in metres, and the distance from it at which the paper begins and ends to take over.
const DAWN = { at: [-2, 2, 6], az: -22, el: 21, rw: 64, rh: 27, hero: true, fade: [200, 260] };
const ASK = { at: [-30, 0, 14], az: -6, el: 47, rw: 40, rh: 34, fade: [44, 66] };
const WORK = { at: [-45, 7.5, -19], az: 58, el: 30, rw: 15.5, rh: 13.5, fade: [17, 27] };
const CHECK = { at: [-45, 6.5, -19], az: 44, el: 40, rw: 16.5, rh: 14.5, fade: [18, 28] };
const ANSWER = { at: [0, 2.8, 67.5], az: -19, el: 9, rw: 10.8, rh: 6, fade: [13, 28] };
const DEPTS = { at: [0, 0, 11], az: 0, el: 57, rw: 68, rh: 60, fade: [82, 98], keep: 88 };
const BOSS = { at: [0, 6, -2], az: 16, el: 38, rw: 68, rh: 48, fade: [78, 96], keep: 90 };
const NIGHT = { at: [-2, 2, 11], az: -34, el: 25, rw: 76, rh: 40, fade: [84, 102], keep: 96 };
const KEYS = [
  [0, DAWN], [0.6, { ...DAWN, az: -18, rw: 61 }], [1, ASK], [1.66, { ...ASK, rw: 37 }], [2, WORK], [2.62, { ...WORK, az: 52 }],
  [3, CHECK], [3.6, { ...CHECK, az: 38 }], [4, ANSWER], [4.62, { ...ANSWER, az: -11 }], [5, DEPTS], [5.66, { ...DEPTS, az: 4 }],
  [6, BOSS], [6.6, { ...BOSS, az: 10 }], [7, NIGHT],
];
// The day: paper colour behind the model, sun, sky light, how far into the night.
const PALE = { bg: '#e9e6e1', sun: '#fff0dc', sunI: 2.6, sky: '#dbe3f6', ground: '#ada599', hemiI: 1.6, night: 0 };
const DAY = [
  [0, { bg: '#ece5dd', sun: '#ffdcbc', sunI: 2.9, sky: '#d7dff5', ground: '#aaa097', hemiI: 1.55, night: 0 }],
  [1.2, PALE], [4, PALE], [5, { ...PALE, bg: '#e4e3e3' }], [5.72, { ...PALE, bg: '#e4e3e3' }],
  [6, { bg: '#2b3961', sun: '#ffac7d', sunI: 1.7, sky: '#8d9cd0', ground: '#453c55', hemiI: 1.45, night: 0.55 }],
  [6.62, { bg: '#2b3961', sun: '#ffac7d', sunI: 1.7, sky: '#8d9cd0', ground: '#453c55', hemiI: 1.45, night: 0.55 }],
  [7, { bg: '#121a33', sun: '#8fa4ea', sunI: 0.8, sky: '#5f70b4', ground: '#20223a', hemiI: 1.15, night: 1 }],
];
/** The departments in the order they light up: round the town, clockwise from the north west. */
export const ORDER = ['support', 'finance', 'sales', 'legal', 'marketing', 'reports', 'it', 'operations', 'inventory', 'frontdesk', 'procurement', 'hr', 'invoice'];
/** Where the three example sheets stand, and what is on them. */
export const EXAMPLE = [['Sample Cafe', '18,000', '42 days late'], ['Sample Stores', '7,500', '12 days late'], ['Sample Traders', '12,250', '27 days late']];

const INK_BLUE = new THREE.Color('#3f5bd0'), SECOND = new THREE.Color('#6e8cf0');

/** A line of light: a tube that is drawn up to `uP` of its length; `uWave` above zero is a pulse on its way. */
function lineMesh(G, curves, radius, color, opacity = 1) {
  const parts = curves.map((c) => new THREE.TubeGeometry(c, Math.max(24, Math.round(c.getLength() * 1.2)), radius, 7));
  const pos = [], uv = [], index = [];
  for (const g of parts) {
    const base = pos.length / 3;
    pos.push(...g.attributes.position.array); uv.push(...g.attributes.uv.array);
    for (const i of g.index.array) index.push(base + i);
    g.dispose();
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(index);
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { uP: { value: 0 }, uA: { value: opacity }, uWave: { value: -1 }, uC: { value: color.clone() }, uFocus: G.uFocus },
    vertexShader: 'varying float u; varying vec2 w; void main(){ u = uv.x; w = (modelMatrix * vec4(position, 1.0)).xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform float uP, uA, uWave; uniform vec3 uC; uniform vec4 uFocus; varying float u; varying vec2 w;
      void main(){ if (u > uP) discard; float head = smoothstep(uP - 0.07, uP, u);
      float pulse = uWave < 0.0 ? 0.0 : smoothstep(0.09, 0.0, abs(u - uWave));
      gl_FragColor = vec4(mix(uC, vec3(1.0), max(head * 0.55, pulse * 0.85)), uA * (1.0 - smoothstep(uFocus.z, uFocus.w, length(w - uFocus.xy))));
      #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(g, m); mesh.renderOrder = 4; mesh.frustumCulled = false; mesh.visible = false;
  return mesh;
}
/** Straight streets with rounded corners through [x, z] points, just above the ground. */
function street(points, y = 0.7, r = 4) {
  const path = new THREE.CurvePath(), p = points.map(([x, z]) => V(x, y, z));
  let from = p[0];
  for (let i = 1; i < p.length - 1; i++) {
    const a = p[i].clone().add(p[i - 1].clone().sub(p[i]).setLength(r)), b = p[i].clone().add(p[i + 1].clone().sub(p[i]).setLength(r));
    path.add(new THREE.LineCurve3(from, a)); path.add(new THREE.QuadraticBezierCurve3(a, p[i], b)); from = b;
  }
  path.add(new THREE.LineCurve3(from, p[p.length - 1]));
  return path;
}

/** A canvas as a texture, painted now and again when the typefaces have arrived. */
function paper(width, height, paint) {
  const c = document.createElement('canvas'); c.width = width; c.height = height;
  const g = c.getContext('2d'), tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  const draw = () => { paint(g); tex.needsUpdate = true; };
  draw();
  Promise.all([document.fonts.load('600 40px "WF Text"'), document.fonts.load('400 30px "WF Text"'), document.fonts.load('500 54px "WF Display"')]).then(draw, () => {});
  return tex;
}
const sheetTexture = (name, amount, late) => paper(384, 512, (g) => {
  g.fillStyle = '#fbfaf7'; g.fillRect(0, 0, 384, 512);
  g.fillStyle = '#1b2033'; g.textAlign = 'left'; g.font = '600 40px "WF Text", sans-serif'; g.fillText(name, 34, 76);
  g.fillStyle = '#5b6178'; g.font = '400 30px "WF Text", sans-serif'; g.fillText('Invoice, example', 34, 122);
  g.fillStyle = '#d9d6cf'; for (let i = 0; i < 4; i++) { g.fillRect(34, 166 + i * 40, 200 - (i % 3) * 30, 13); g.fillRect(278, 166 + i * 40, 72, 13); }
  g.fillStyle = '#5b6178'; g.fillText(late, 34, 368);
  g.fillStyle = '#3f5bd0'; g.fillRect(34, 396, 316, 4);
  g.fillStyle = '#1b2033'; g.font = '500 54px "WF Display", sans-serif'; g.textAlign = 'right'; g.fillText(`₹${amount}`, 350, 460);
});

/** Light falling through the open roof: a soft-edged sheet of warm air. */
function shaft(top, bottom, depth) {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-top, 1, 0, top, 1, 0, bottom, 0, 0, -bottom, 0, 0], 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute([0, 1, 1, 1, 1, 0, 0, 0], 2)); g.setIndex([0, 2, 1, 0, 3, 2]);
  const m = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, uniforms: { uA: { value: 0 } },
    vertexShader: 'varying vec2 v; void main(){ v = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform float uA; varying vec2 v;
      void main(){ float a = uA * smoothstep(0.0, 0.35, v.x) * smoothstep(1.0, 0.65, v.x) * mix(0.35, 1.0, v.y) * smoothstep(0.0, 0.12, v.y);
      a += (fract(sin(dot(gl_FragCoord.xy, vec2(12.9898, 78.233))) * 43758.5453) - 0.5) / 255.0;
      gl_FragColor = vec4(1.0, 0.72, 0.36, max(a, 0.0)); }`,
  });
  const mesh = new THREE.Mesh(g, m); mesh.position.z = depth; mesh.renderOrder = 6;
  return mesh;
}

export async function createFilm(canvas, { gsap, keep = false, pixelRatio = Math.min(devicePixelRatio || 1, 1.5), onFrame = () => {} } = {}) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance', preserveDrawingBuffer: keep });
  renderer.setPixelRatio(pixelRatio);
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.shadowMap.autoUpdate = false; renderer.shadowMap.needsUpdate = true;
  renderer.toneMapping = THREE.NeutralToneMapping; renderer.outputColorSpace = THREE.SRGBColorSpace;

  const { scene, houses, G } = await createModel();
  await breathe();
  const camera = new THREE.PerspectiveCamera(FOV, 1, 4, 3000);

  const hemi = new THREE.HemisphereLight('#fff', '#999', 1.7), sun = new THREE.DirectionalLight('#fff', 2.3);
  sun.position.set(-0.66, 0.46, 0.52).normalize().multiplyScalar(220); sun.target.position.set(0, 0, 11); sun.position.add(sun.target.position);
  // the shadows are worked out once, so they can be fine
  const info = renderer.getContext().getExtension('WEBGL_debug_renderer_info');
  const soft = !keep && /swiftshader|llvmpipe|software/i.test(info ? renderer.getContext().getParameter(info.UNMASKED_RENDERER_WEBGL) : '');
  const map = !soft && renderer.capabilities.maxTextureSize >= 4096 ? 4096 : 2048;
  sun.castShadow = true; sun.shadow.mapSize.set(map, map); sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.42; sun.shadow.radius = 5;
  const sc = sun.shadow.camera; sc.left = -108; sc.right = 108; sc.top = 96; sc.bottom = -96; sc.near = 40; sc.far = 420;
  scene.add(hemi, sun, sun.target);
  // the table the model stands on: only the shadow of it is seen, the paper behind shows through
  const tableMaterial = new THREE.ShadowMaterial({ opacity: 0.13 });
  tableMaterial.onBeforeCompile = (sh) => {
    sh.uniforms.uFocus = G.uFocus;
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vW;').replace('#include <project_vertex>', '#include <project_vertex>\nvW = (modelMatrix * vec4(transformed, 1.0)).xz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vW; uniform vec4 uFocus;').replace('#include <dithering_fragment>', 'gl_FragColor.a *= 1.0 - smoothstep(uFocus.z, uFocus.w, length(vW - uFocus.xy));\n#include <dithering_fragment>');
  };
  const table = new THREE.Mesh(new THREE.PlaneGeometry(900, 900).rotateX(-Math.PI / 2), tableMaterial);
  table.position.y = -3.4; table.receiveShadow = true; scene.add(table);

  // ---- the question runs along the streets to one building, and the answer from it to Outcome
  const asked = street([[14, 71], [3, 57], [3, 46], [-32, 46], [-32, -19], [-39.5, -19]]);
  const answered = street([[-39.5, -16], [-30, -16], [-30, 44], [-3, 44], [-3, 61.5]]);
  const q = lineMesh(G, [asked], 0.55, INK_BLUE), qGlow = lineMesh(G, [asked], 1.5, INK_BLUE, 0.16), a = lineMesh(G, [answered], 0.55, INK_BLUE), aGlow = lineMesh(G, [answered], 1.5, INK_BLUE, 0.16);
  const ringCurve = new THREE.CatmullRomCurve3(Array.from({ length: 40 }, (_, i) => V(-47 + Math.cos(i / 40 * Math.PI * 2) * 7.6, 0.8, -19 + Math.sin(i / 40 * Math.PI * 2) * 11.6)), true);
  const ring = lineMesh(G, [ringCurve], 0.34, SECOND), ringGlow = lineMesh(G, [ringCurve], 1.1, SECOND, 0.2);
  const hallPlace = houses.townhall.place;
  const arcs = ORDER.map((id) => {
    const p = houses[id].place, from = V(p.x, p.h + 2, p.z), to = V(hallPlace.x, hallPlace.h + 9, hallPlace.z), mid = from.clone().lerp(to, 0.5);
    mid.y += 10 + from.distanceTo(to) * 0.22;
    return new THREE.QuadraticBezierCurve3(from, mid, to);
  });
  const boss = lineMesh(G, arcs, 0.22, new THREE.Color('#ffd6a8'), 0.95);
  scene.add(q, qGlow, a, aGlow, ring, ringGlow, boss);
  const head = new THREE.Mesh(new THREE.SphereGeometry(1.15, 16, 12), new THREE.MeshBasicMaterial({ color: '#dbe3ff', toneMapped: false })); head.visible = false; scene.add(head);

  await breathe();
  // ---- the files that come up out of the house that opens
  const inside = houses.invoice;
  const sheetPlane = new THREE.PlaneGeometry(4.6, 6.1);
  const sheets = [[...EXAMPLE[0], -6.2, 13.4], [...EXAMPLE[1], 0, 15.2], [...EXAMPLE[2], 6.2, 13]].map(([name, amount, late, x, y]) => {
    const m = new THREE.Mesh(sheetPlane, new THREE.MeshBasicMaterial({ map: sheetTexture(name, amount, late), transparent: true, side: THREE.DoubleSide, toneMapped: false }));
    m.userData = { x, y }; m.visible = false; m.renderOrder = 5; inside.group.add(m);
    return m;
  });

  // ---- the finished work, one sheet: it arrives at the hall, lies on the table, rises, and becomes the card
  const card = { aspect: 0.82, width: 4.6 };
  const work = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.MeshBasicMaterial({ color: '#fbfaf7', side: THREE.DoubleSide, toneMapped: false, transparent: true }));
  work.visible = false; work.castShadow = false; scene.add(work);
  const onTable = V(0, 1.86, 67.8), lifted = V(0, 0, 0), leaves = V(-39.5, 8, -19), over = V(-22, 30, 30);
  const flat = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, 0, 0.14));
  // light through the open roof, on the hall's long table
  const light3 = [shaft(1.3, 2.9, -0.6), shaft(1.1, 2.4, 0.4), shaft(0.8, 1.8, 1.3)];
  const beam = new THREE.Group(); beam.position.set(houses.outcome.place.x, 1.8, houses.outcome.place.z); beam.scale.set(1, 4.6, 1); beam.add(...light3); scene.add(beam);
  light3.forEach((m, i) => { m.rotation.y = (i - 1) * 0.22; });

  await breathe();
  // ---- state
  const state = { t: 0, w: 1, h: 1, textRight: 0, heroBottom: 0, top: 70, bottom: 58, picked: null, lift: Object.fromEntries(Object.keys(houses).map((id) => [id, 0])), dim: 0, accepted: 0, decided: false, still: null };
  const bg = new THREE.Color(), c1 = new THREE.Color(), c2 = new THREE.Color(), target = V(0, 0, 0), qa = new THREE.Quaternion(), rgb = {};
  let queued = 0, lidOn = true, timer = 0;
  const lidMeshes = inside.lid.children;

  const between = (list, t) => {
    let i = 0; while (i < list.length - 2 && list[i + 1][0] <= t) i++;
    const [t0, p0] = list[i], [t1, p1] = list[i + 1], x = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
    return [p0, p1, x * x * x * (x * (x * 6 - 15) + 10)];
  };

  /** Fits a shot to the screen: the subject in the part the words leave free, the paper taking over before the words. */
  function fit(shot) {
    const { w, h } = state;
    let x0 = state.textRight ? state.textRight + 16 : 0, x1 = w - (state.textRight ? 4 : 0), y0 = state.top, y1 = h - state.bottom, cx, ppu;
    if (shot.hero && state.heroBottom) {
      y0 = state.heroBottom + h * 0.015; y1 = h * 1.12;
      ppu = Math.min(w / (2 * shot.rw * 0.92), (y1 - y0) / (2 * shot.rh)); cx = w * 0.54;
    } else {
      ppu = Math.min((x1 - x0) / (2 * shot.rw), (y1 - y0) / (2 * shot.rh)); cx = (x0 + x1) / 2;
    }
    const room = state.textRight && !shot.hero ? (cx - state.textRight) / ppu : Infinity;
    const free = state.still?.fade === 'edge' ? Math.min(cx, (y1 - y0) / 2 / Math.sin(shot.el * Math.PI / 180)) / ppu * 1.02 : Infinity;
    // a whole-town shot keeps its far houses even where the island comes near the words
    const end = Math.max(Math.min(shot.fade[1], room, free), Math.min(shot.keep || 0, free)), start = Math.min(shot.fade[0], end * (shot.keep ? 0.86 : 0.72));
    return { dist: h / (2 * Math.tan(FOV * Math.PI / 360) * ppu), sx: cx / w - 0.5, sy: (y0 + y1) / 2 / h - 0.5, start, end };
  }

  function pose(t) {
    const still = state.still || {};
    const [p0, p1, x] = still.shot ? [still.shot, still.shot, 0] : between(KEYS, t);
    const f0 = fit(p0), f1 = fit(p1);
    const dist = lerp(f0.dist, f1.dist, x);
    const az = lerp(p0.az, p1.az, x) * Math.PI / 180, el = lerp(p0.el, p1.el, x) * Math.PI / 180;
    target.set(lerp(p0.at[0], p1.at[0], x), lerp(p0.at[1], p1.at[1], x), lerp(p0.at[2], p1.at[2], x));
    camera.position.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).multiplyScalar(dist).add(target);
    camera.lookAt(target);
    camera.aspect = state.w / state.h;
    camera.setViewOffset(state.w, state.h, -lerp(f0.sx, f1.sx, x) * state.w, -lerp(f0.sy, f1.sy, x) * state.h, state.w, state.h);
    camera.updateMatrixWorld();
    // on the way between two places the whole town between them is there to be seen
    const open = Math.sin(Math.PI * x) * Math.hypot(p1.at[0] - p0.at[0], p1.at[2] - p0.at[2]) * 0.9;
    G.uFocus.value.set(target.x, target.z, lerp(f0.start, f1.start, x) + open, lerp(f0.end, f1.end, x) + open + 0.01);
  }

  function light(t) {
    const [p0, p1, x] = between(DAY, t);
    bg.set(p0.bg).lerp(c1.set(p1.bg), x); bg.getRGB(rgb, THREE.SRGBColorSpace); G.uPaper.value.set(rgb.r, rgb.g, rgb.b);
    sun.color.set(p0.sun).lerp(c1.set(p1.sun), x); sun.intensity = lerp(p0.sunI, p1.sunI, x);
    hemi.color.set(p0.sky).lerp(c1.set(p1.sky), x); hemi.groundColor.set(p0.ground).lerp(c2.set(p1.ground), x); hemi.intensity = lerp(p0.hemiI, p1.hemiI, x);
    G.uNight.value = lerp(p0.night, p1.night, x);
    G.uRim.value.copy(hemi.color);
    table.material.opacity = 0.13 + G.uNight.value * 0.2;
  }

  function colours(t) {
    const all = ramp(t, 4.72, 4.92), night = ramp(t, 6.62, 7), white = state.still?.white;
    ORDER.forEach((id, i) => {
      const at = 4.8 + i * 0.033;
      let v = id === 'invoice' ? ramp(t, 1.47, 1.72) : ramp(t, at, at + 0.14);
      v *= 1 - night * 0.55;
      if (id !== state.picked) v *= 1 - state.dim * all * 0.88;
      if (white) v = 0;
      for (const m of houses[id].mats) m.userData.uTrue.value = v;
      houses[id].group.position.y = state.lift[id] * 2.8;
    });
    houses.townhall.mats[0].userData.uTrue.value = white ? 0 : ramp(t, 5.85, 6.1) * (1 - night * 0.55) * (1 - state.dim * 0.88);
    // the hall takes colour when the work is accepted, and only then
    houses.outcome.mats[0].userData.uTrue.value = white ? 0 : state.accepted * ramp(t, 3.9, 4.0) * (1 - ramp(t, 4.7, 5) * 0.5) * (1 - state.dim);
    const lit = ramp(t, 3.7, 4.05) * (1 - ramp(t, 4.66, 4.86));
    light3.forEach((m, i) => { m.material.uniforms.uA.value = lit * (0.16 + state.accepted * 0.12) * (1 - i * 0.18); m.visible = lit > 0.01; });
  }

  function open(t) {
    const lid = ramp(t, 2.02, 2.24) * (1 - ramp(t, 3.58, 3.76));
    // the roof comes off, rises and is gone, so that nothing stands between the eye and the files
    inside.lid.position.set(0, lid * 8, -lid * 6);
    inside.lid.rotation.x = -lid * 0.22;
    inside.lid.visible = lid < 0.99;
    for (const m of lidMeshes) m.material.opacity = 1 - ramp(lid, 0.45, 0.99);
    // the shadows are worked out again only when the roof leaves or comes back
    if (lidOn !== lid < 0.04) { lidOn = lid < 0.04; for (const m of lidMeshes) m.castShadow = lidOn; renderer.shadowMap.needsUpdate = true; }
    qa.copy(inside.group.quaternion).invert().multiply(camera.quaternion);
    sheets.forEach((m, i) => {
      const up = ramp(t, 2.1 + i * 0.035, 2.34 + i * 0.035), gone = ramp(t, 3.5 + i * 0.02, 3.68 + i * 0.02), v = up * (1 - gone);
      m.visible = v > 0.01;
      m.material.opacity = Math.min(1, v * 1.6);
      m.position.set(m.userData.x * (0.25 + 0.75 * up), lerp(2.5, m.userData.y, up) - gone * 9, 2.2);
      m.scale.setScalar(0.35 + 0.65 * v);
      m.quaternion.copy(qa);
    });
  }

  function arrive(t) {
    const fly = ramp(t, 3.7, 4.02), settle = ramp(t, 4.0, 4.1), rise = ramp(t, 4.14, 4.3);
    const size = card.width;
    if (rise > 0) {
      // off the table and up to the eye, between the columns
      lifted.copy(target).lerp(camera.position, 0.4);
      work.position.copy(onTable).lerp(lifted, rise);
      work.quaternion.copy(flat).slerp(camera.quaternion, rise);
    } else {
      const above = V(onTable.x, onTable.y + 2.4, onTable.z), m = 1 - fly;
      work.position.set(0, 0, 0).addScaledVector(leaves, m * m).addScaledVector(over, 2 * m * fly).addScaledVector(above, fly * fly).lerp(onTable, settle);
      work.quaternion.copy(camera.quaternion).slerp(flat, ramp(fly, 0.55, 1));
    }
    const s = lerp(0.6, 1, fly);
    work.scale.set(size * s, size / card.aspect * s, 1);
    work.visible = t > 3.72 && t < 4.3;
  }

  function light2(t) {
    const draw = (meshes, p, fade) => meshes.forEach((m) => { m.visible = p > 0.001 && fade > 0.01; m.material.uniforms.uP.value = p; m.material.uniforms.uA.value = (m.userData.a ??= m.material.uniforms.uA.value) * fade; });
    draw([q, qGlow], ramp(t, 1.22, 1.5), 1 - ramp(t, 2.3, 2.6));
    draw([a, aGlow], ramp(t, 3.66, 4.02), 1 - ramp(t, 4.66, 4.86));
    draw([ring, ringGlow], ramp(t, 2.96, 3.42), 1 - ramp(t, 3.56, 3.72));
    draw([boss], ramp(t, 5.98, 6.42), 1 - ramp(t, 6.64, 6.96) * 0.75);
    // while the work waits for a yes, the line is alive; decided, it goes still
    const waiting = !state.decided && !state.still && t > 3.98 && t < 4.66;
    a.material.uniforms.uWave.value = waiting ? (performance.now() / 2200) % 1.2 : -1;
    if (waiting && !timer) timer = setTimeout(() => { timer = 0; redraw(); }, 40);
    const [curve, p] = t < 2.5 ? [asked, ramp(t, 1.22, 1.5)] : t < 4.6 && t > 3.6 ? [answered, ramp(t, 3.66, 4.02)] : [null, 0];
    head.visible = !!curve && p > 0.01 && p < 0.999;
    if (head.visible) head.position.copy(curve.getPointAt(p));
  }

  /** For the layered pictures: draws one kind of thing alone, everything else only hiding what is behind it. */
  const groups = { model: () => Object.values(houses).flatMap((h) => h.group.children.filter((c) => c.isMesh && !sheets.includes(c))).concat(scene.children.filter((c) => c.isMesh && ![head, work, table, q, qGlow, a, aGlow, ring, ringGlow, boss].includes(c))), roof: () => lidMeshes, line: () => [q, qGlow], ring: () => [ring, ringGlow], arcs: () => [boss] };
  function only(name) {
    const chosen = new Set(groups[name]());
    for (const m of [...groups.model(), ...lidMeshes]) m.material.colorWrite = chosen.has(m);
    for (const m of [q, qGlow, a, aGlow, ring, ringGlow, boss]) if (!chosen.has(m)) m.visible = false;
    for (const m of [...sheets, head, work, table, ...light3]) m.visible = false;
    if (name === 'roof') for (const m of lidMeshes) { m.material.opacity = 1; inside.lid.visible = true; }
  }

  function draw() {
    queued = 0;
    if (!ready) return;
    const t = state.t, still = state.still;
    pose(t); light(t); colours(t); open(t); arrive(t); light2(t);
    if (still) {
      for (const m of sheets) if (still.sheets === false) m.visible = false;
      if (still.lines === false) for (const m of [q, qGlow, a, aGlow, ring, ringGlow, boss, head]) m.visible = false;
      if (still.roof === false) inside.lid.visible = false;
      if (still.roof === true) { inside.lid.position.set(0, 0, 0); inside.lid.rotation.x = 0; inside.lid.visible = true; for (const m of lidMeshes) m.material.opacity = 1; }
      if (still.only) only(still.only);
    }
    renderer.setClearColor(bg, still?.clear ? 0 : 1);
    renderer.render(scene, camera);
    if (still?.only) for (const m of [...groups.model(), ...lidMeshes]) m.material.colorWrite = true;
    onFrame({ t, bg: `#${bg.getHexString()}` });
  }
  const redraw = () => { queued ||= requestAnimationFrame(draw); };

  const raycaster = new THREE.Raycaster(), ndc = new THREE.Vector2(), v = V(0, 0, 0);
  const lost = (e) => { e.preventDefault(); canvas.dispatchEvent(new CustomEvent('film-lost', { bubbles: true })); };
  canvas.addEventListener('webglcontextlost', lost);
  // every shader is made ready before the first frame, so that none is made in the middle of a scroll
  // Made ready in small turns, before anything is seen: each thing's shader and shape on its own, drawn into
  // one corner pixel, then the shadows; between turns the page waits for the graphics card without stopping.
  const gl = renderer.getContext();
  const settled = () => new Promise((done) => {
    const fence = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const look = () => (gl.clientWaitSync(fence, 0, 0) === gl.TIMEOUT_EXPIRED ? setTimeout(look, 12) : (gl.deleteSync(fence), done()));
    setTimeout(look, 0);
  });
  async function warm() {
    const meshes = [];
    scene.traverse((o) => { if (o.isMesh) meshes.push([o, o.visible]); });
    pose(0); light(0);
    renderer.setScissorTest(true); renderer.setScissor(0, 0, 1, 1);
    for (const [o] of meshes) o.visible = false;
    renderer.shadowMap.needsUpdate = true; // the shadow picture exists before anything reads it
    renderer.render(scene, camera);
    await settled();
    for (const [o] of meshes) { o.visible = true; renderer.render(scene, camera); o.visible = false; await settled(); }
    for (const [o, was] of meshes) o.visible = was;
    renderer.shadowMap.needsUpdate = true;
    renderer.render(scene, camera);
    renderer.setScissorTest(false);
    await settled();
  }

  let ready = false;
  const screen = (p) => ({ x: (p.x + 1) / 2 * state.w, y: (1 - p.y) / 2 * state.h });
  return {
    renderer,
    /** Call once the size is known: after it, frames are drawn. */
    async start() { await warm(); ready = true; redraw(); },
    get t() { return state.t; },
    set(t) { if (Math.abs(t - state.t) < 0.0004) return; state.t = t; redraw(); },
    /** For the pictures: one exact frame, drawn now. */
    frame(t, still = {}) { ready = true; state.t = t; state.still = still; state.accepted = still.accepted ? 1 : 0; state.textRight = 0; state.heroBottom = still.heroBottom || 0; state.top = still.top ?? 0; state.bottom = still.bottom ?? 0; renderer.shadowMap.needsUpdate = true; draw(); },
    resize(width, height) { state.w = Math.max(1, width); state.h = Math.max(1, height); renderer.setSize(width, height, false); redraw(); },
    /** Where the words are, so that the model is composed beside and below them. */
    layout(at) { Object.assign(state, at); redraw(); },
    /** The finished work's sheet: the card's own picture and shape. */
    setCard(canvasOfCard) {
      const tex = new THREE.CanvasTexture(canvasOfCard); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
      work.material.map?.dispose(); work.material.map = tex; work.material.color.set('#ffffff'); work.material.needsUpdate = true;
      card.aspect = canvasOfCard.width / canvasOfCard.height;
      redraw();
    },
    /** The four corners of that sheet on the screen: top left, top right, bottom right, bottom left. */
    sheetQuad() {
      work.updateMatrixWorld();
      return [[-0.5, 0.5], [0.5, 0.5], [0.5, -0.5], [-0.5, -0.5]].map(([x, y]) => screen(work.localToWorld(v.set(x, y, 0)).project(camera)));
    },
    decide(yes) {
      state.decided = true;
      gsap.to(state, { accepted: yes ? 1 : 0, duration: 0.7, ease: 'power2.out', overwrite: 'auto', onUpdate: redraw });
      redraw();
    },
    select(id) {
      state.picked = id;
      for (const k of Object.keys(state.lift)) gsap.to(state.lift, { [k]: k === id ? 1 : 0, duration: 0.28, ease: 'power3.out', overwrite: 'auto', onUpdate: redraw });
      gsap.to(state, { dim: id ? 1 : 0, duration: 0.2, ease: 'power2.out', overwrite: 'auto', onUpdate: redraw });
    },
    /** The department under a point of the canvas, or null. */
    pick(x, y) {
      const r = canvas.getBoundingClientRect();
      ndc.set((x - r.left) / r.width * 2 - 1, -(y - r.top) / r.height * 2 + 1);
      raycaster.setFromCamera(ndc, camera);
      const hit = raycaster.intersectObjects(ORDER.map((id) => houses[id].group), true)[0];
      return hit?.object.userData.id || null;
    },
    /** Where the amount on example sheet `i` is on the screen, in the canvas's own pixels. */
    sheetPoint(i) {
      const m = sheets[i];
      v.set(0.6, -2.2, 0).multiplyScalar(m.scale.x).applyQuaternion(m.quaternion).add(m.position);
      inside.group.updateMatrixWorld(); inside.group.localToWorld(v).project(camera);
      return screen(v);
    },
    stats: () => ({ calls: renderer.info.render.calls, triangles: renderer.info.render.triangles, programs: renderer.info.programs.length }),
    dispose() {
      cancelAnimationFrame(queued); clearTimeout(timer);
      canvas.removeEventListener('webglcontextlost', lost);
      scene.traverse((o) => { o.geometry?.dispose(); for (const m of [o.material].flat()) { m?.map?.dispose(); m?.dispose(); } });
      renderer.dispose();
    },
  };
}
