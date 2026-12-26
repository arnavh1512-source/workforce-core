// The film: one model, one camera, one number. `t` runs from 0 (dawn) to 7 (night), a whole number per chapter;
// everything on the stage is worked out from it, so scrolling back plays it backwards. A frame is drawn only
// when something has changed. The camera is composed for the screen it is on: the words' side stays bare paper.
import * as THREE from 'three';
import { createModel, breathe, CUT_GLSL, WAVE, WAVE_GLSL } from './model.js';
import { CHAPTERS, tint } from './palette.js';
import { loop, LOOP } from '../town/layout.js';

const ramp = (t, a, b) => { const q = Math.min(1, Math.max(0, (t - a) / (b - a))); return q * q * (3 - 2 * q); };
const lerp = (a, b, q) => a + (b - a) * q;
const V = (x, y, z) => new THREE.Vector3(x, y, z);
const FOV = 23;

// What each shot holds: the point looked at, from which way (degrees from the south) and how high, and the block
// of the model it shows: middle x and z, half width and depth, how square its corners, and how tall it stands.
const TOWN = { tile: [0, 11, 86, 89, 4] };
const BLOCK = { tile: [-44.5, -19, 11.5, 14, 8], top: 19 };
const DAWN = { at: [-2, 2, 6], az: -22, el: 21, rw: 64, rh: 27, hero: true, ...TOWN, top: 16 };
const ASK = { at: [-30, 0, 6], az: -7, el: 47, tile: [-31, 6, 26, 37, 8], top: 10 };
const WORK = { at: [-45, 7.5, -19], az: 56, el: 30, ...BLOCK };
const CHECK = { at: [-45, 6.5, -19], az: 44, el: 40, ...BLOCK };
const ANSWER = { at: [0, 2.8, 67.5], az: -19, el: 9, tile: [0, 67.5, 12.4, 8.2, 8], top: 7 };
const DEPTS = { at: [0, 0, 11], az: 0, el: 57, ...TOWN, top: 8 };
const BOSS = { at: [0, 6, -2], az: 16, el: 38, ...TOWN, top: 30 };
const NIGHT = { at: [-2, 2, 11], az: -34, el: 26, ...TOWN, top: 16 };
const KEYS = [
  [0, DAWN], [0.6, { ...DAWN, az: -18, rw: 61 }], [1, ASK], [1.66, { ...ASK, az: -4 }], [2, WORK], [2.62, { ...WORK, az: 51 }],
  [3, CHECK], [3.6, { ...CHECK, az: 39 }], [4, ANSWER], [4.62, { ...ANSWER, az: -13 }], [5, DEPTS], [5.66, { ...DEPTS, az: 4 }],
  [6, BOSS], [6.6, { ...BOSS, az: 10 }], [7, NIGHT],
];
/** Points round the edge of a block. */
function outline([cx, cz, hx, hz, n], steps = 72) {
  return Array.from({ length: steps }, (_, i) => {
    const a = i / steps * Math.PI * 2, c = Math.cos(a), s = Math.sin(a);
    return [cx + Math.sign(c) * Math.abs(c) ** (2 / n) * hx, cz + Math.sign(s) * Math.abs(s) ** (2 / n) * hz];
  });
}
/** The block's own thickness, below the ground. */
const DEEP = -2.6;
// The day: the ground behind the town and the lights on it (palette.js), sun, sky light, how far into the night.
// each ground and its lights hold while the words are read, and turn while none are
const [G0, G1, G2, G3, G4, G5, G6, G7] = CHAPTERS.map(({ bg, glow, far }) => ({ bg, glow, far }));
const NOON = { sun: '#fff1da', sunI: 2.7, sky: '#dcebff', ground: '#b5a98f', hemiI: 1.45, night: 0 };
const MORNING = { ...NOON, ...G0, sun: '#ffdfb4', sunI: 2.9 };
const DUSK = { ...G6, sun: '#ff9d6e', sunI: 1.7, sky: '#a48ae0', ground: '#4b3560', hemiI: 1.4, night: 0.55 };
const DAY = [
  [0, MORNING], [0.5, MORNING],
  ...[G1, G2, G3, G4, G5].flatMap((g, i) => [[i + 0.92, { ...NOON, ...g }], [i + 1.72, { ...NOON, ...g }]]),
  [5.94, DUSK], [6.7, DUSK], [7, { ...G7, sun: '#8fa4ea', sunI: 0.8, sky: '#5f70b4', ground: '#20223a', hemiI: 1.15, night: 1 }],
];
/** The departments in the order they light up: round the town, clockwise from the north west. */
export const ORDER = ['support', 'finance', 'sales', 'legal', 'marketing', 'reports', 'it', 'operations', 'inventory', 'frontdesk', 'procurement', 'hr', 'invoice'];
/** Where the three example sheets stand, and what is on them. */
export const EXAMPLE = [['Sample Distributors', '18,40,000', '42 days late'], ['Sample Retail', '7,25,000', '12 days late'], ['Sample Exports', '12,60,000', '27 days late']];

const LINE = new THREE.Color('#ff3f26'), SECOND = new THREE.Color('#ffffff');

/** A line of light: a tube that is drawn up to `uP` of its length; `uWave` above zero is a pulse on its way. */
function lineMesh(cut, curves, radius, color, opacity = 1) {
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
    transparent: true, depthWrite: false, uniforms: { uP: { value: 0 }, uA: { value: opacity }, uWave: { value: -1 }, uC: { value: color.clone() }, ...cut },
    vertexShader: 'varying float u; varying vec2 w; void main(){ u = uv.x; w = (modelMatrix * vec4(position, 1.0)).xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `uniform float uP, uA, uWave, uCutN; uniform vec3 uC; uniform vec4 uCut; varying float u; varying vec2 w;
      ${CUT_GLSL}
      void main(){ if (u > uP || cutAt(w, uCut, uCutN) > 0.0) discard; float head = smoothstep(uP - 0.07, uP, u);
      float pulse = uWave < 0.0 ? 0.0 : smoothstep(0.09, 0.0, abs(u - uWave));
      gl_FragColor = vec4(mix(uC, vec3(1.0), max(head * 0.55, pulse * 0.85)), uA);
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
  g.fillStyle = '#1b2033'; g.textAlign = 'left'; g.font = '600 32px "WF Text", sans-serif'; g.fillText(name, 34, 76);
  g.fillStyle = '#5b6178'; g.font = '400 30px "WF Text", sans-serif'; g.fillText('Invoice, example', 34, 122);
  g.fillStyle = '#d9d6cf'; for (let i = 0; i < 4; i++) { g.fillRect(34, 166 + i * 40, 200 - (i % 3) * 30, 13); g.fillRect(278, 166 + i * 40, 72, 13); }
  g.fillStyle = '#5b6178'; g.fillText(late, 34, 368);
  g.fillStyle = '#5a9bee'; g.fillRect(34, 396, 316, 4);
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

  const { scene, houses, lively, G, cut, shadowCut } = await createModel();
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
    Object.assign(sh.uniforms, cut);
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vW;').replace('#include <project_vertex>', '#include <project_vertex>\nvW = (modelMatrix * vec4(transformed, 1.0)).xz;');
    // a soft shadow close round the base, and nothing thrown further
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', `#include <common>\nvarying vec2 vW; uniform vec4 uCut; uniform float uCutN;\n${CUT_GLSL}`).replace('#include <fog_fragment>', 'gl_FragColor.a *= 1.0 - smoothstep(0.0, 0.16, cutAt(vW, uCut, uCutN));\n#include <fog_fragment>');
  };
  const table = new THREE.Mesh(new THREE.PlaneGeometry(900, 900).rotateX(-Math.PI / 2), tableMaterial);
  table.position.y = DEEP; table.receiveShadow = true; scene.add(table);
  // the side of the block, where the base is cut
  const side = new THREE.Mesh(new THREE.BufferGeometry(), new THREE.MeshLambertMaterial({ color: '#c98f5a', dithering: true, side: THREE.DoubleSide }));
  side.frustumCulled = false; scene.add(side);
  let sideFor = '';
  // the sea round the whole town, with a pale edge where it ends and where it meets the sand
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
    transparent: true, uniforms: { uTime: { value: 0 }, uNight: G.uNight, uWave: G.uWave },
    vertexShader: 'varying vec2 w; void main(){ w = position.xz; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `varying vec2 w; uniform float uTime, uNight;
      ${WAVE_GLSL}
      float ring(vec2 h){ vec2 q = abs(w) / h; return pow(pow(q.x, 4.0) + pow(q.y, 4.0), 0.25); }
      void main(){
        float r = ring(vec2(86.0, 89.0)), wave = sin(w.x * 0.16 + uTime * 0.5) * 0.004 + sin(w.y * 0.21 - uTime * 0.4) * 0.004;
        float edge = fwidth(r), behind = waveAt(w + vec2(0.0, 11.0)); if (r > 1.0 + edge || behind < 0.0) discard;
        float near = 1.0 - smoothstep(0.865, 0.95, r + wave);
        vec3 c = mix(vec3(0.03, 0.36, 0.78), vec3(0.16, 0.68, 0.86), near);
        float foam = abs(r + wave * 2.0 - 0.905); c = mix(c, vec3(0.86, 0.97, 1.0), 0.55 * (1.0 - smoothstep(0.002, 0.005, foam)));
        c = mix(c, vec3(0.72, 0.93, 1.0), 0.5 * smoothstep(0.988, 0.993, r));
        c = mix(c, c * vec3(0.16, 0.2, 0.42), uNight) + vec3(1.0, 0.9, 0.7) * exp(-behind * 0.25) * 0.8;
        gl_FragColor = vec4(c, 1.0 - smoothstep(1.0, 1.0 + edge, r));
        #include <colorspace_fragment>
      }`,
  }));
  sea.position.set(0, -1.05, 11); sea.renderOrder = -1; scene.add(sea);
  // the corners of every house: it stands on the block whole or not at all
  const footprints = Object.values(houses).map((house) => {
    const { x, z, ry, w } = house.place, c = Math.cos(ry), s = Math.sin(ry);
    return { house, corners: [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => [x + (i * w / 2) * c + j * 4.5 * s, z - (i * w / 2) * s + j * 4.5 * c]) };
  });
  function block(tile) {
    cut.uCut.value.set(tile[0], tile[1], tile[2], tile[3]); cut.uCutN.value = tile[4];
    // each house is judged by its corner farthest out
    const out = ([x, z]) => (Math.abs(x - tile[0]) / tile[2]) ** tile[4] + (Math.abs(z - tile[1]) / tile[3]) ** tile[4];
    for (const { house, corners } of footprints) {
      const [x, z] = corners.reduce((a, b) => (out(b) > out(a) ? b : a));
      for (const m of house.mats) m.userData.middle.value.set(x, z, 1);
    }
    side.visible = tile[2] < 60; // the whole town has its own shore and its sea
    sea.visible = !side.visible;
    const key = tile.map((v) => v.toFixed(2)).join();
    if (!side.visible || key === sideFor) return;
    sideFor = key;
    const round = outline(tile, 144), pos = [], index = [];
    for (const [x, z] of round) pos.push(x, -0.02, z, x, DEEP, z);
    for (let i = 0; i < round.length; i++) { const a = i * 2, b = ((i + 1) % round.length) * 2; index.push(a, a + 1, b, b, a + 1, b + 1); }
    side.geometry.dispose();
    side.geometry = new THREE.BufferGeometry();
    side.geometry.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); side.geometry.setIndex(index); side.geometry.computeVertexNormals();
  }

  // ---- the question runs along the streets to one building, and the answer from it to Outcome
  const asked = street([[14, 71], [3, 57], [3, 46], [-32, 46], [-32, -19], [-39.5, -19]]);
  const answered = street([[-39.5, -16], [-30, -16], [-30, 44], [-3, 44], [-3, 61.5]]);
  const q = lineMesh(cut, [asked], 0.4, LINE), qGlow = lineMesh(cut, [asked], 1.5, LINE, 0.22), a = lineMesh(cut, [answered], 0.4, LINE), aGlow = lineMesh(cut, [answered], 1.5, LINE, 0.22);
  const ringCurve = new THREE.CatmullRomCurve3(Array.from({ length: 40 }, (_, i) => V(-47 + Math.cos(i / 40 * Math.PI * 2) * 7.6, 0.8, -19 + Math.sin(i / 40 * Math.PI * 2) * 11.6)), true);
  const ring = lineMesh(cut, [ringCurve], 0.34, SECOND), ringGlow = lineMesh(cut, [ringCurve], 1.1, SECOND, 0.2);
  const hallPlace = houses.townhall.place;
  const arcs = ORDER.map((id) => {
    const p = houses[id].place, from = V(p.x, p.h + 2, p.z), to = V(hallPlace.x, hallPlace.h + 9, hallPlace.z), mid = from.clone().lerp(to, 0.5);
    mid.y += 10 + from.distanceTo(to) * 0.22;
    return new THREE.QuadraticBezierCurve3(from, mid, to);
  });
  const boss = lineMesh(cut, arcs, 0.22, new THREE.Color('#ffd6a8'), 0.95);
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
  const state = { t: 0, w: 1, h: 1, textRight: 0, heroBottom: 0, top: 70, bottom: 58, picked: null, lift: Object.fromEntries(Object.keys(houses).map((id) => [id, 0])), dim: 0, clock: 0, hop: Object.fromEntries(Object.keys(houses).map((id) => [id, 0])), lean: 0, tip: 0, waving: null, glow: 0, hue: null, hueIn: 0, accepted: 0, decided: false, still: null };
  const bg = new THREE.Color(), glow = new THREE.Color(), far = new THREE.Color(), c1 = new THREE.Color(), c2 = new THREE.Color(), target = V(0, 0, 0), qa = new THREE.Quaternion();
  let queued = 0, lidOn = true, timer = 0, shadowsFor = '';
  const lidMeshes = inside.lid.children;

  const between = (list, t) => {
    let i = 0; while (i < list.length - 2 && list[i + 1][0] <= t) i++;
    const [t0, p0] = list[i], [t1, p1] = list[i + 1], x = Math.min(1, Math.max(0, (t - t0) / (t1 - t0)));
    return [p0, p1, x * x * x * (x * (x * 6 - 15) + 10)];
  };

  /** Fits a shot to the screen: the whole block in the part the words leave free. */
  function fit(shot) {
    const { w, h } = state, half = Math.tan(FOV * Math.PI / 360);
    if (shot.hero && state.heroBottom) {
      const y0 = state.heroBottom + h * 0.015, y1 = h * 1.12, ppu = Math.min(w / (2 * shot.rw * 0.92), (y1 - y0) / (2 * shot.rh));
      return { dist: h / (2 * half * ppu), sx: 0.04, sy: (y0 + y1) / 2 / h - 0.5 };
    }
    const az = shot.az * Math.PI / 180, el = shot.el * Math.PI / 180, pad = state.still ? Math.min(w, h) * 0.03 : 8;
    const x0 = state.textRight ? state.textRight + 18 : pad, x1 = w - pad, y0 = state.top || pad, y1 = h - (state.bottom || pad);
    const to = V(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)), right = V(Math.cos(az), 0, -Math.sin(az)), up = V().crossVectors(to, right);
    const [cx, cz, hx, hz] = shot.tile, points = [];
    for (const [x, z] of outline(shot.tile)) points.push(V(x, DEEP, z), V(x, 0, z));
    // what stands on it rises in the middle part only
    for (const i of [-1, 1]) for (const j of [-1, 1]) points.push(V(cx + i * hx * 0.62, shot.top, cz + j * hz * 0.62));
    const at = V(...shot.at);
    let dist = 1e5, box;
    for (let pass = 0; pass < 3; pass++) {
      box = [1e9, -1e9, 1e9, -1e9];
      for (const p of points) {
        const d = p.clone().sub(at), k = dist / Math.max(1, dist - d.dot(to)), u = d.dot(right) * k, q = d.dot(up) * k;
        box = [Math.min(box[0], u), Math.max(box[1], u), Math.min(box[2], q), Math.max(box[3], q)];
      }
      const ppu = Math.min((x1 - x0) / (box[1] - box[0]), (y1 - y0) / (box[3] - box[2]));
      dist = h / (2 * half * ppu);
    }
    const ppu = h / (2 * half * dist);
    return { dist, sx: ((x0 + x1) / 2 - (box[0] + box[1]) / 2 * ppu) / w - 0.5, sy: ((y0 + y1) / 2 + (box[2] + box[3]) / 2 * ppu) / h - 0.5 };
  }

  /** Between two shots: rise, travel, come down; the block in between is itself a whole, composed shot. */
  function between2(p0, p1, x) {
    const travel = Math.hypot(p1.tile[0] - p0.tile[0], p1.tile[1] - p0.tile[1]), arc = Math.sin(Math.PI * x);
    const tile = p0.tile.map((v, i) => lerp(v, p1.tile[i], x));
    tile[2] += arc * travel * 0.22; tile[3] += arc * travel * 0.22;
    return { at: p0.at.map((v, i) => lerp(v, p1.at[i], x)), az: lerp(p0.az, p1.az, x), el: lerp(p0.el, p1.el, x) + arc * Math.min(1, travel / 45) * 13, top: lerp(p0.top, p1.top, x), tile };
  }

  function pose(t) {
    const still = state.still || {};
    const [p0, p1, x] = still.shot ? [still.shot, still.shot, 0] : between(KEYS, t);
    let shot, f;
    if (p0.hero || p1.hero) {
      // from the first screen the model has moved clear before the words beside it arrive
      const y = ramp(x, 0, 0.55), f0 = fit(p0), f1 = fit(p1);
      shot = { at: p0.at.map((v, i) => lerp(v, p1.at[i], x)), az: lerp(p0.az, p1.az, x), el: lerp(p0.el, p1.el, x), tile: p0.tile.map((v, i) => lerp(v, p1.tile[i], y)) };
      f = { dist: lerp(f0.dist, f1.dist, y), sx: lerp(f0.sx, f1.sx, y), sy: lerp(f0.sy, f1.sy, y) };
    } else {
      shot = between2(p0, p1, x);
      f = fit(shot);
    }
    // the town turns a little towards the pointer
    const az = (shot.az + state.lean) * Math.PI / 180, el = (shot.el + state.tip) * Math.PI / 180;
    target.set(...shot.at);
    camera.position.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).multiplyScalar(f.dist).add(target);
    camera.lookAt(target);
    camera.aspect = state.w / state.h;
    camera.setViewOffset(state.w, state.h, -f.sx * state.w, -f.sy * state.h, state.w, state.h);
    camera.updateMatrixWorld();
    block(shot.tile);
    // shadows: of the whole town while the block is changing, of the block once it rests
    const moving = x > 0.001 && x < 0.999 && p0.tile.some((v, i) => v !== p1.tile[i]);
    const thrown = moving ? [0, 11, 1e3, 1e3, 4] : shot.tile;
    const key = thrown.map((v) => v.toFixed(1)).join();
    if (key !== shadowsFor) { shadowsFor = key; shadowCut.uCut.value.set(thrown[0], thrown[1], thrown[2], thrown[3]); shadowCut.uCutN.value = thrown[4]; renderer.shadowMap.needsUpdate = true; }
  }

  function light(t) {
    const [p0, p1, x] = between(DAY, t);
    bg.set(p0.bg).lerp(c1.set(p1.bg), x);
    glow.set(p0.glow).lerp(c1.set(p1.glow), x); far.set(p0.far).lerp(c1.set(p1.far), x);
    // the department that is picked lends the light its colour
    if (state.hue && state.hueIn > 0) glow.lerp(c1.set(state.hue), state.hueIn * ramp(t, 4.7, 4.9) * (1 - ramp(t, 5.6, 5.72)));
    sun.color.set(p0.sun).lerp(c1.set(p1.sun), x); sun.intensity = lerp(p0.sunI, p1.sunI, x);
    hemi.color.set(p0.sky).lerp(c1.set(p1.sky), x); hemi.groundColor.set(p0.ground).lerp(c2.set(p1.ground), x); hemi.intensity = lerp(p0.hemiI, p1.hemiI, x);
    G.uNight.value = lerp(p0.night, p1.night, x);
    G.uRim.value.copy(hemi.color);
    table.material.opacity = 0.13 + G.uNight.value * 0.2;
  }

  function colours(t) {
    const night = ramp(t, 6.62, 7), quiet = state.still?.white, seen = ramp(t, 4.72, 4.92) * (1 - ramp(t, 5.6, 5.8));
    // the rest of the town is quieter while one house works, and while one is picked
    G.uQuiet.value = quiet ? 0.45 : Math.max(ramp(t, 1.3, 1.6) * (1 - ramp(t, 3.6, 3.75)) * 0.3, state.dim * seen * 0.55);
    ORDER.forEach((id, i) => {
      const at = 4.8 + i * 0.033, turn = ramp(t, at, at + 0.07) * (1 - ramp(t, at + 0.07, at + 0.2));
      let v = id === 'invoice' ? ramp(t, 1.47, 1.72) * (1 - ramp(t, 3.7, 3.9)) : 0;
      if (id === state.picked) v = Math.max(v, seen);
      if (id === state.waving) v = Math.max(v, state.glow);
      if (quiet) v = 0;
      for (const m of houses[id].mats) m.userData.uTrue.value = v * (1 - night * 0.55);
      // in turn, round the town, each house takes a small hop; the picked one stands up
      houses[id].group.position.y = state.lift[id] * 2.8 + (state.still ? 0 : turn * 2.2 + state.hop[id]);
    });
    houses.townhall.group.position.y = state.still ? 0 : state.hop.townhall;
    houses.townhall.mats[0].userData.uTrue.value = quiet ? 0 : ramp(t, 5.85, 6.1) * (1 - night * 0.55);
    // the hall turns gold when the work is accepted, and only then
    houses.outcome.mats[0].userData.uTrue.value = quiet ? 0 : state.accepted * ramp(t, 3.9, 4.0) * (1 - ramp(t, 4.7, 5));
    const lit = ramp(t, 3.7, 4.05) * (1 - ramp(t, 4.66, 4.86));
    light3.forEach((m, i) => { m.material.uniforms.uA.value = lit * (0.16 + state.accepted * 0.12) * (1 - i * 0.18); m.visible = lit > 0.01; });
  }

  /** What moves by itself, by the clock and not by the scroll. Outside the base that is shown, it is not there. */
  const road = {}, ahead = {}, shown = (x, z) => { const c = cut.uCut.value; return (Math.abs(x - c.x) / c.z) ** cut.uCutN.value + (Math.abs(z - c.y) / c.w) ** cut.uCutN.value < 0.94; };
  function live(t) {
    const now = state.still ? 3 : state.clock, whole = cut.uCut.value.z > 60;
    sea.material.uniforms.uTime.value = now;
    lively.cars.forEach((car, i) => {
      const lane = i % 2 ? 1 : -1, s = (((i * LOOP / 6 + lane * now * 6.2) % LOOP) + LOOP) % LOOP;
      loop(s, lane, road); loop((s + lane * 0.8 + LOOP) % LOOP, lane, ahead);
      car.visible = shown(road.x, road.z) && !(state.still?.only);
      if (!car.visible) return;
      car.position.set(road.x, road.y ?? 0.12, road.z); car.rotation.y = Math.atan2(ahead.x - road.x, ahead.z - road.z);
    });
    const sky = whole && !state.still?.only && !(t > 4.4 && t < 6.7);
    lively.clouds.forEach((m, i) => { const [x, y, z] = m.userData.from; m.visible = sky; m.position.set(x + Math.sin(now * 0.05 + i * 1.7) * 12, y + Math.sin(now * 0.3 + i) * 0.8, z); });
    lively.balloon.visible = whole && !state.still?.only && t < 4.4 || t > 6.7 && !state.still?.only;
    lively.balloon.position.set(22 + Math.sin(now * 0.09) * 10, 23 + Math.sin(now * 0.45) * 1.4, 26 + Math.cos(now * 0.09) * 7);
    lively.balloon.rotation.y = now * 0.12;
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
  const groups = { model: () => Object.values(houses).flatMap((h) => h.group.children.filter((c) => c.isMesh && !sheets.includes(c))).concat(scene.children.filter((c) => c.isMesh && ![head, work, table, side, sea, q, qGlow, a, aGlow, ring, ringGlow, boss, ...lively.clouds, lively.balloon].includes(c))), roof: () => lidMeshes, line: () => [q, qGlow], ring: () => [ring, ringGlow], arcs: () => [boss] };
  function only(name) {
    const chosen = new Set(groups[name]());
    for (const m of [...groups.model(), ...lidMeshes]) m.material.colorWrite = chosen.has(m);
    for (const m of [q, qGlow, a, aGlow, ring, ringGlow, boss]) if (!chosen.has(m)) m.visible = false;
    for (const m of [...sheets, head, work, table, side, sea, ...light3]) m.visible = false;
    if (name === 'roof') for (const m of lidMeshes) { m.material.opacity = 1; inside.lid.visible = true; }
  }

  function draw() {
    queued = 0;
    if (!ready) return;
    const t = state.t, still = state.still;
    pose(t); light(t); colours(t); live(t); open(t); arrive(t); light2(t);
    if (still) {
      for (const m of sheets) if (still.sheets === false) m.visible = false;
      if (still.lines === false) for (const m of [q, qGlow, a, aGlow, ring, ringGlow, boss, head]) m.visible = false;
      if (still.roof === false) inside.lid.visible = false;
      if (still.roof === true) { inside.lid.position.set(0, 0, 0); inside.lid.rotation.x = 0; inside.lid.visible = true; for (const m of lidMeshes) m.material.opacity = 1; }
      if (still.only) only(still.only);
    }
    // the ground is the page's own (front.css); the town stands on it with nothing behind
    renderer.setClearColor(bg, 0);
    renderer.render(scene, camera);
    if (still?.only) for (const m of [...groups.model(), ...lidMeshes]) m.material.colorWrite = true;
    onFrame({ t, bg: `#${bg.getHexString()}`, glow: `#${glow.getHexString()}`, far: `#${far.getHexString()}`, low: 1 - ramp(t, 0.55, 0.95) });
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
    // the pictures the scene uses are sent over one at a time, then each shader is made on its own
    const textures = new Set([G.uShade.value]);
    for (const [o] of meshes) for (const m of [o.material].flat()) if (m.map) textures.add(m.map);
    for (const t of textures) { renderer.initTexture(t); await breathe(); }
    // the same shape in the same material is made ready once
    const once = new Set(), first = meshes.filter(([o]) => { const k = `${o.geometry.uuid}${[o.material].flat().map((m) => m.uuid)}`; return !o.userData.like && !once.has(k) && once.add(k); });
    for (const [o] of first) { await renderer.compileAsync(o, camera, scene); await breathe(); }
    renderer.setScissorTest(true); renderer.setScissor(0, 0, 1, 1);
    for (const [o] of meshes) o.visible = false;
    renderer.shadowMap.needsUpdate = true; // the shadow picture exists before anything reads it
    renderer.render(scene, camera);
    await settled();
    for (const [o] of first) { o.visible = true; renderer.render(scene, camera); o.visible = false; await settled(); }
    for (const [o, was] of meshes) o.visible = was;
    renderer.shadowMap.needsUpdate = true;
    renderer.render(scene, camera);
    renderer.setScissorTest(false);
    await settled();
  }

  let ready = false;
  // ---- the town by itself: about thirty pictures a second, only while it is on the screen, and not on a computer
  // that draws without a graphics card or cannot keep up
  let life = 0, last = 0, late = 0, off = soft;
  function tick(now) {
    life = 0;
    if (off || document.hidden || !ready) return;
    const gap = now - last;
    if (gap >= 31) {
      if (last && gap < 1000) { state.clock += Math.min(gap, 60) / 1000; late = gap > 70 ? late + 1 : Math.max(0, late - 0.2); if (late > 24) { off = true; return; } }
      last = now; redraw();
    }
    life = requestAnimationFrame(tick);
  }
  const wake = () => { if (!off && !life && !document.hidden) { last = 0; life = requestAnimationFrame(tick); } };
  if (!keep) document.addEventListener('visibilitychange', wake);
  /** The town is drawn onto the page by a wave of light, and each house jumps as it is reached. */
  function greet(draw) {
    if (off) return;
    const far = 210, long = draw ? 2.3 : 0;
    if (draw) gsap.fromTo(G.uWave, { value: 0 }, { value: far, duration: long, ease: 'power1.inOut', onComplete: () => { G.uWave.value = 1e4; } });
    [...ORDER, 'townhall'].forEach((id) => {
      const { x, z } = houses[id].place, way = Math.hypot(x - WAVE.x, z - WAVE.z) / far;
      // when a wave that eases in and out gets there
      const at = way < 0.5 ? Math.sqrt(way / 2) : 1 - Math.sqrt((1 - way) / 2);
      gsap.timeline({ delay: 0.12 + at * (long || 1) }).to(state.hop, { [id]: 5, duration: 0.24, ease: 'power2.out' }).to(state.hop, { [id]: 0, duration: 0.5, ease: 'bounce.out' });
    });
    wake();
  }
  const screen = (p) => ({ x: (p.x + 1) / 2 * state.w, y: (1 - p.y) / 2 * state.h });
  return {
    renderer,
    /** Call once the size is known: after it, frames are drawn. */
    /** `draw`: nothing of the town has been seen yet, so it is drawn onto the page. */
    async start(draw = false) { await warm(); draw &&= !off; if (draw) G.uWave.value = 0; ready = true; redraw(); greet(draw); },
    /** One house jumps and is lit for a moment. */
    wave(id) {
      if (state.waving !== id) { state.waving = id; state.glow = 0; }
      gsap.killTweensOf(state.hop, id);
      gsap.timeline({ onUpdate: redraw }).to(state, { glow: 1, duration: 0.2, overwrite: 'auto' }).to(state.hop, { [id]: 8, duration: 0.22, ease: 'power2.out' }, 0).to(state.hop, { [id]: 0, duration: 0.55, ease: 'bounce.out' }).to(state, { glow: 0, duration: 0.6 }, '+=0.5');
    },
    /** Where the pointer is, from -1 to 1 each way. */
    lean(x, y) { if (!off) gsap.to(state, { lean: x * 5, tip: -y * 1.6, duration: 0.9, ease: 'power2.out', overwrite: 'auto' }); },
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
      if (id) state.hue = tint(id);
      gsap.to(state, { hueIn: id ? 1 : 0, dim: id ? 1 : 0, duration: 0.2, ease: 'power2.out', overwrite: 'auto', onUpdate: redraw });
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
      cancelAnimationFrame(queued); cancelAnimationFrame(life); off = true; clearTimeout(timer);
      document.removeEventListener('visibilitychange', wake);
      gsap.killTweensOf([state, state.hop, state.lift, G.uWave]);
      canvas.removeEventListener('webglcontextlost', lost);
      scene.traverse((o) => { o.geometry?.dispose(); for (const m of [o.material].flat()) { m?.map?.dispose(); m?.dispose(); } });
      renderer.dispose();
    },
  };
}
