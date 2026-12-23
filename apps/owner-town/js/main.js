// Start-up, the town itself, the frame loop and the pointer.
import * as THREE from 'three';
import { U, Kit, rbox, box } from '../../town/js/build.js';
import { createEffects } from '../../town/js/effects.js';
import { createCars } from '../../town/js/cars.js';
import { toy } from '../../town/js/build.js';
import { peopleDetail } from '../../town/js/people.js';
import { createInk, createSky, toon } from './style.js';
import { createChar } from './chars.js';
import { companyHouse, scenery, backEdge, playground, petals, payHouse, feedHouse, dojoHouse, towerHouse } from './town.js';
import { layoutFor, plotOf, rowShift, HOUSE, PITCH_Z } from './layout.js';
import { createRig } from './camera.js';
import { createSim } from './sim.js';
import { createUI } from './ui.js';

const query = new URLSearchParams(location.search), canvas = document.getElementById('view'), hello = document.getElementById('hello'), head = document.getElementById('head');
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches, mobile = matchMedia('(pointer: coarse)').matches || innerWidth < 700;

function boot() {
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' }); }
  catch { hello.textContent = 'This browser cannot draw 3D pictures (WebGL is off). Another browser or device should work.'; return; }
  let ratio = Math.min(devicePixelRatio || 1, mobile ? 1.5 : 2); renderer.setPixelRatio(ratio); renderer.setSize(innerWidth, innerHeight, false);
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(30, innerWidth / innerHeight, 2, 1400);
  const sky = createSky(scene, { mobile }), ink = createInk(renderer), rig = createRig(camera), fx = createEffects(scene, { mobile }), cars = createCars(scene, fx, { mobile });
  const fallingPetals = petals(mobile); fallingPetals.visible = !calm; scene.add(fallingPetals);
  let L = layoutFor(innerWidth / innerHeight, innerWidth), ground = null, play = null, civic = null, builtRows = 0, sim = null, ui = null, refit = true, time = 0, shake = 0, flash = 0;
  const houses = new Map(), at = new THREE.Vector3();
  const drop = (o) => { if (!o) return; scene.remove(o); o.traverse((m) => { if (m.isMesh && m.geometry.attributes.fx) m.geometry.dispose(); }); };

  // ---- the parts that depend on the plan ------------------------------------------------------------------------------------
  function buildGround(rows) { const key = rows * 100 + L.cols; if (key === builtRows) return; builtRows = key; drop(ground); ground = scenery(L, rows); scene.add(ground); }
  function buildPlan() {
    drop(play?.group); drop(civic); builtRows = 0;
    play = playground(L); play.update(0); scene.add(play.group);
    const k = new Kit(); for (const [key, fn] of [['pay', payHouse], ['feed', feedHouse], ['dojo', dojoHouse], ['tower', towerHouse]]) { const [x, z] = L.civic[key]; k.at(x, 0, z, 0, fn); }
    // Fumi's desk for letters and Tam's board
    { const [x, z] = L.civic.feed; k.add(box(2.6, 0.2, 1.4), '#d98c4f', { p: [x + 3.6, 1.2, z + 4.6] }); for (const s of [-1, 1]) k.add(box(0.18, 1.2, 1.2), '#8a5040', { p: [x + 3.6 + s * 1.1, 0.6, z + 4.6] }); }
    { const [x, z] = L.civic.dojo; for (const s of [-1, 1]) k.add(box(0.16, 3.4, 0.16), '#7a3a2a', { p: [x - 3.4 + s * 1.5, 1.7, z + 3.7] }); k.add(box(3.4, 2.4, 0.2), '#7a3a2a', { p: [x - 3.4, 2.4, z + 3.7] }); k.add(box(3.05, 2.05, 0.1), '#fffaf2', { p: [x - 3.4, 2.4, z + 3.83] }); }
    civic = k.mesh({ material: toon }); scene.add(civic);
  }
  buildPlan();

  // letters stacked on Fumi's desk, bars filling on Tam's board
  const envelope = (() => { const k = new Kit(); k.add(rbox(1.15, 0.16, 0.8, 0.04), '#fffaf2'); k.add(box(0.3, 0.19, 0.3), '#ff3f80', { p: [0, 0.01, 0] }); return k.build(); })();
  const stack = new THREE.InstancedMesh(envelope, toon, 12); stack.frustumCulled = false; scene.add(stack);
  const barGeo = (() => { const k = new Kit(); k.add(box(0.55, 1, 0.08), '#ffffff', { p: [0, 0.5, 0] }); return k.build(); })();
  const bars = ['#1b1533', '#ff3f80', '#12b886'].map((c) => { const g = barGeo.clone(), col = g.attributes.color, q = new THREE.Color(c); for (let i = 0; i < col.count; i++) col.setXYZ(i, q.r, q.g, q.b); const m = new THREE.Mesh(g, toon); scene.add(m); return m; });
  const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), E = new THREE.Euler(), V = new THREE.Vector3(), ONE = new THREE.Vector3(1, 1, 1);
  function props() {
    const d = sim.desk, n = Math.min(12, d.queue.length + d.checked.length), [fx0, fz] = L.civic.feed;
    for (let i = 0; i < n; i++) { const col = i % 2; stack.setMatrixAt(i, M.compose(V.set(fx0 + 3.1 + col, 1.4 + (i >> 1) * 0.18, fz + 4.6), Q.setFromEuler(E.set(0, (i * 2.4 % 1 - 0.5) * 0.5, 0)), ONE)); }
    stack.count = n; stack.instanceMatrix.needsUpdate = true;
    const [dx, dz] = L.civic.dojo, f = sim.dojo.fill; bars.forEach((b, i) => { b.position.set(dx - 4.3 + i * 0.9, 1.55, dz + 3.9); b.scale.y = 0.25 + (i + 1) * 0.3 + f * (0.75 - i * 0.16); });
  }

  // ---- company houses --------------------------------------------------------------------------------------------------------------
  const simpleNow = () => sim.companies.length > 20;
  function makeHouse(c) { const h = companyHouse(c.design, c.color, simpleNow()); h.simple = simpleNow(); h.mesh.castShadow = !h.simple; h.pop = 1; h.c = c; scene.add(h.mesh); houses.set(c.id, h); c.front = h.front; return h; }
  let designs = 0;
  const van = [];
  const hooks = {
    cap: mobile ? 10 : 16,
    plot(c, i) {
      if (c.design === undefined) c.design = designs++;
      const p = plotOf(L, i); c.x = p.x + rowShift(L, sim.companies.length); c.z = p.z; sim.world.shift = rowShift(L, sim.companies.length);
      const h = houses.get(c.id) || makeHouse(c); h.mesh.position.set(c.x, 0, c.z);
    },
    built() { buildGround(sim.world.rows); for (const h of houses.values()) if (h.simple !== simpleNow()) { scene.remove(h.mesh); h.mesh.geometry.dispose(); const n = makeHouse(h.c); n.mesh.position.set(h.c.x, 0, h.c.z); } refit = true; },
    popped(c) { const h = houses.get(c.id); if (!h || calm) return; /* reduced motion: the house is simply there */ h.pop = 0; h.boom = false; h.mesh.scale.setScalar(0.001); shake = calm ? 0 : 0.9; if (rig.atHome === false) rig.flyTo(c.x, c.z + 6, 70); },
    razed(c) { const h = houses.get(c.id); if (h) { scene.remove(h.mesh); h.mesh.geometry.dispose(); houses.delete(c.id); } fx.burst(at.set(c.x, 2, c.z + 3), 'dust'); buildGround(sim.world.rows); refit = true; },
    say: (who, text, delay) => ui?.say(who, text, delay),
    changed: () => ui?.changed(),
    live() { document.querySelector('.title p').textContent = 'Only you see this. Showing what has been sent to this page.'; },
    burst: (x, y, z, kind) => { if (!calm || kind === 'dust') fx.burst(at.set(x, y, z), kind); },
    jet: (x, y, z) => { if (!calm) fx.jet(at.set(x, y, z)); },
    link: (a, b, color) => { const head = (q) => (out) => out.set(q.x, q.y + 2.6, q.z); return fx.link(head(a), head(b), color); },
    takeCar(color) { const car = cars.takeCar(color); if (car) car.root.traverse((m) => { if (m.isMesh && m.material === toy) m.material = toon; }); return car; },
    freeCar: (car) => cars.freeCar(car),
    bell() { const [x, z] = L.civic.tower; if (!calm) fx.burst(at.set(x, 15, z), 'sparkle'); fx.burst(at.set(x, 11, z + 2), 'notes'); },
    flash(a) { if (!calm) { flash = 1; const p = project(a.x, a.y + 2.5, a.z); if (p) ink.flash.set(p[0] / innerWidth, 1 - p[1] / innerHeight, 1, 0); } },
    van(c) { const car = hooks.takeCar('#12b886'); if (!car) { sim.received(); return; } const [px] = L.civic.pay; van.push({ car, x: c.x, to: px }); car.root.position.set(c.x, 0, -1.2); },
  };
  sim = createSim(scene, hooks, { calm, demo: query.get('demo') !== '0' });

  // ---- portraits for the talking panels: the same 3D character, drawn once -----------------------------------------------------------
  const faces = new Map(), studio = new THREE.Scene(), eye = new THREE.PerspectiveCamera(22, 0.82, 1, 60);
  studio.background = new THREE.Color('#bfe8ff'); studio.add(new THREE.HemisphereLight('#eef6ff', '#c8a8b8', 1.6)); { const d = new THREE.DirectionalLight('#fff4e0', 1.9); d.position.set(3, 6, 8); studio.add(d); }
  function portrait(key, spec) {
    const k = key + spec.hair + spec.shirt; let url = faces.get(k); if (url) return url;
    const W = 410, H = 500, p = createChar(spec); p.pose = 'talk'; p.talking = false; studio.add(p.root); for (let i = 0; i < 4; i++) p.update(0.1, 0.3);
    p.headWorld(V); eye.position.set(1.4, V.y + 0.2, 11.4); eye.lookAt(0, V.y - 0.3, 0);
    const target = new THREE.WebGLRenderTarget(W, H), night = U.uNight.value; U.uNight.value = 0; const f = ink.flash.z; ink.flash.z = 0;
    ink.render(studio, eye, target); U.uNight.value = night; ink.flash.z = f;
    const px = new Uint8Array(W * H * 4); renderer.readRenderTargetPixels(target, 0, 0, W, H, px); target.dispose(); p.dispose();
    const c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'), img = g.createImageData(W, H), lut = new Uint8Array(256);
    for (let i = 0; i < 256; i++) { const v = i / 255; lut[i] = Math.round(255 * (v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055)); }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const s = ((H - 1 - y) * W + x) * 4, d = (y * W + x) * 4; img.data[d] = lut[px[s]]; img.data[d + 1] = lut[px[s + 1]]; img.data[d + 2] = lut[px[s + 2]]; img.data[d + 3] = 255; }
    g.putImageData(img, 0, 0);
    // a rounded card with an inked edge
    const out = document.createElement('canvas'); out.width = W; out.height = H; const q = out.getContext('2d');
    q.beginPath(); q.roundRect(8, 8, W - 16, H - 16, 40); q.save(); q.clip(); q.drawImage(c, 0, 0); q.restore(); q.lineWidth = 14; q.strokeStyle = '#1b1533'; q.stroke();
    url = out.toDataURL(); faces.set(k, url); return url;
  }

  const actorList = []; let headBottom = 70;
  const app = {
    portrait, headBottom: () => headBottom, actors: () => sim.actors(actorList), actor: (id) => sim.actors(actorList).find((a) => a.id === id),
  };
  ui = createUI({ sim, app });
  sim.start(L, play.spots);

  // ---- time of day ----------------------------------------------------------------------------------------------------------------------
  const TIMES = [['Day', 10.5], ['Sunset', 18.1], ['Night', 22]];
  let hour = query.has('h') ? +query.get('h') : 10.5, fixed = query.has('h'), timeI = 0; sky.setHour(hour);
  const timeBtn = document.getElementById('time-btn');
  timeBtn.textContent = 'Sunset';
  timeBtn.onclick = () => { timeI = (timeI + 1) % 3; hour = TIMES[timeI][1]; fixed = true; sky.setHour(hour); timeBtn.textContent = TIMES[(timeI + 1) % 3][0]; };

  // ---- framing --------------------------------------------------------------------------------------------------------------------------
  function frameTown(snap) {
    refit = false; const pts = [];
    // a phone cannot hold dozens of readable names at once: it opens on the front rows, and the rest are a drag away
    const rowsShown = L.narrow ? Math.min(sim.world.rows, 4) : sim.world.rows, minZ = L.rowZ - (rowsShown - 1) * PITCH_Z - 1;
    for (const c of sim.companies) { if (c.z < minZ) continue; if (rowsShown > 2) pts.push([c.x, rowsShown > 3 ? 19 : 15, c.z]); const h = houses.get(c.id); pts.push([c.x - 6, 0, c.z + 3], [c.x + 6, 0, c.z + 3], [c.x, h ? h.top : 10, c.z]); }
    if (!sim.companies.length) pts.push([-12, 8, L.rowZ]);
    for (const [k, [x, z]] of Object.entries(L.civic)) pts.push([x - 5.6, 0, z + 5], [x + 5.6, 0, z + 5], [x, k === 'tower' ? 15.6 : 9.4, z]);
    pts.push(...L.points);
    headBottom = head.getBoundingClientRect().bottom; rig.size(innerWidth, innerHeight, headBottom + 4); rig.fit(pts, rowsShown); if (snap) rig.snap();
  }
  frameTown(true);
  document.fonts?.ready.then(() => { if (rig.atHome) frameTown(); });

  // ---- screen places for boards and bubbles ------------------------------------------------------------------------------------------------
  const scr = [0, 0], pv = new THREE.Vector3();
  function project(x, y, z, far) { pv.set(x, y, z).project(camera); if (!far && (pv.z > 1 || pv.x < -1.15 || pv.x > 1.15 || pv.y < -1.2 || pv.y > 1.2)) return null; scr[0] = (pv.x + 1) / 2 * innerWidth; scr[1] = (1 - pv.y) / 2 * innerHeight; return scr; }
  const anchor = new THREE.Vector3(), SIGNS = { pay: [5.5, 3.4], feed: [5.3, 3], dojo: [5.5, 2.8], tower: [8.7, 2.6] };
  function anchors(k) {
    if (k[0] === '@') { const [x, z] = L.civic[k.slice(1)], [y, dz] = SIGNS[k.slice(1)]; return anchor.set(x, y, z + dz); }
    const c = sim.byId(k), h = houses.get(k); if (!c || !h || h.pop < 0.8) return null; return anchor.set(c.x, h.sign.y, c.z + h.sign.z);
  }

  // ---- the pointer -----------------------------------------------------------------------------------------------------------------------------
  const pts = new Map(); let moved = 0, pinch = 0;
  canvas.addEventListener('pointerdown', (e) => { try { canvas.setPointerCapture(e.pointerId); } catch { /* gone */ } pts.set(e.pointerId, { x: e.clientX, y: e.clientY, turn: e.button === 2 || e.shiftKey }); if (pts.size === 1) moved = 0; else { moved = 99; const [a, b] = [...pts.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); } });
  canvas.addEventListener('pointermove', (e) => { const p = pts.get(e.pointerId); if (!p) { if (e.pointerType !== 'touch') canvas.style.cursor = pick(e.clientX, e.clientY) ? 'pointer' : 'grab'; return; } const dx = e.clientX - p.x, dy = e.clientY - p.y; if (pts.size === 1) { moved += Math.abs(dx) + Math.abs(dy); if (moved < 8) return; p.turn ? rig.turn(-dx * 0.004) : rig.pan(dx, dy); } p.x = e.clientX; p.y = e.clientY; if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y); if (d > 1 && pinch > 1) rig.zoom(pinch / d); pinch = d; } });
  const up = (e) => {
    const p = pts.get(e.pointerId); if (!p) return; pts.delete(e.pointerId); if (e.type !== 'pointerup' || pts.size || moved > 8) return;
    const a = pick(e.clientX, e.clientY); if (a) return ui.show('agent', a.id);
    for (const [k, [x, z]] of Object.entries(L.civic)) if (inside(e, x - 5, 0, x + 5, 10, z + 2)) return ui.show(k === 'tower' ? 'review' : k);
    for (const c of sim.companies) if (inside(e, c.x - 5.4, 0, c.x + 5.4, 11, c.z + c.front * HOUSE)) return ui.show('company', c.id);
  };
  function inside(e, x0, y0, x1, y1, z) { const a = project(x0, y0, z); if (!a) return false; const [ax, ay] = a, b = project(x1, y1, z); return !!b && e.clientX >= ax && e.clientX <= b[0] && e.clientY >= b[1] && e.clientY <= ay; }
  function pick(x, y) {
    let best = null, bd = 1e9;
    for (const a of sim.actors(actorList)) { if (!a.person) continue; const f = project(a.x, a.y + 0.2, a.z); if (!f) continue; const [fx0, fy] = f, t = project(a.x, a.y + 3.6, a.z); if (!t) continue; const h = Math.max(1, fy - t[1]), u = Math.max(0, Math.min(1, (fy - y) / h)), d = Math.hypot(x - fx0, y - (fy - u * h)); if (d < Math.max(mobile ? 26 : 22, h * 0.32) && d < bd) { bd = d; best = a; } }
    return best;
  }
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); rig.zoom(Math.exp(Math.max(-240, Math.min(240, e.deltaY * (e.deltaMode === 1 ? 16 : 1))) * 0.0012)); }, { passive: false });
  canvas.addEventListener('keydown', (e) => { const k = e.key.toLowerCase(), m = { arrowleft: () => rig.pan(60, 0), arrowright: () => rig.pan(-60, 0), arrowup: () => rig.pan(0, 60), arrowdown: () => rig.pan(0, -60), '+': () => rig.zoom(0.85), '=': () => rig.zoom(0.85), '-': () => rig.zoom(1.18), q: () => rig.turn(0.12), e: () => rig.turn(-0.12), home: () => frameTown() }[k]; if (m) { e.preventDefault(); m(); } });
  addEventListener('resize', () => {
    renderer.setSize(innerWidth, innerHeight, false); const next = layoutFor(innerWidth / innerHeight, innerWidth);
    if (next !== L) { L = next; buildPlan(); sim.world.L = L; for (const h of houses.values()) { scene.remove(h.mesh); h.mesh.geometry.dispose(); } houses.clear(); sim.relayout(L, play.spots); buildGround(sim.world.rows); }
    ui.changed(); if (rig.atHome || refit) frameTown(); else rig.size(innerWidth, innerHeight, head.getBoundingClientRect().bottom);
  });
  document.getElementById('home-btn').onclick = () => frameTown();
  document.getElementById('list-btn').onclick = () => ui.show('list');
  document.getElementById('add').onsubmit = (e) => {
    e.preventDefault(); const input = document.getElementById('cname'), name = input.value.trim(); if (!name) return; input.value = ''; input.blur();
    const id = sim.ui.add(name); if (id) ui.toast(sim.byId(id).name + ' moved into town', () => sim.ui.remove(id));
  };

  // ---- the loop ------------------------------------------------------------------------------------------------------------------------------------
  const cost = { sim: 0, frames: 0 };
  let tagW = 0; const rows3 = () => innerWidth < 600;
  function step(dt, draw = true) {
    time += dt; U.uTime.value = time;
    const t0 = performance.now();
    if (!fixed) { hour = (hour + dt * 24 / 420) % 24; sky.setHour(hour); }
    sim.update(dt);
    cost.sim += performance.now() - t0; cost.frames++;
    if (!draw) return;
    if (refit) { if (rig.atHome) frameTown(); else refit = false; }
    rig.update(dt);
    if (shake > 0) { shake = Math.max(0, shake - dt); camera.position.x += Math.sin(time * 61) * shake * 0.45; camera.position.y += Math.sin(time * 47) * shake * 0.45; camera.updateMatrixWorld(); }
    for (const h of houses.values()) if (h.pop < 1) {
      h.pop = Math.min(1, h.pop + dt * 0.9); const u = Math.max(0, (h.pop - 0.25) / 0.75), s = u <= 0 ? 0.001 : 1 + Math.sin(u * Math.PI * 3) * (1 - u) * 0.35 - Math.pow(1 - u, 3); const wide = u > 0 ? 1 + (1 - s) * 0.25 : 0.001; h.mesh.scale.set(wide * HOUSE, Math.max(0.001, s) * HOUSE, wide * HOUSE);
      if (u <= 0 && !calm) h.mesh.position.x = h.c.x + Math.sin(time * 70) * 0.25; else h.mesh.position.x = h.c.x;
      if (u > 0.15 && !h.boom) { h.boom = true; if (!calm) { fx.burst(at.set(h.c.x, 9, h.c.z + 3), 'confetti'); fx.burst(at.set(h.c.x - 3, 5, h.c.z + 3), 'sparkle'); fx.burst(at.set(h.c.x + 3, 5, h.c.z + 3), 'sparkle'); flash = 1; const p = project(h.c.x, 5, h.c.z + 3); if (p) ink.flash.set(p[0] / innerWidth, 1 - p[1] / innerHeight, 1, 0); } if (!calm) shake = 0.5; }
    }
    for (let i = van.length - 1; i >= 0; i--) { const v = van[i], d = v.to - v.x, s = Math.sign(d) * Math.min(Math.abs(d), 16 * dt); v.x += s; v.car.root.position.set(v.x, 0, -1.2); v.car.root.rotation.y = d > 0 ? Math.PI / 2 : -Math.PI / 2; v.car.setSpeed(16); if (!calm && Math.random() < dt * 6) fx.burst(at.set(v.x, 2.2, -1.2), 'sparkle'); if (Math.abs(v.to - v.x) < 0.1) { hooks.freeCar(v.car); van.splice(i, 1); sim.received(); } }
    if (!calm) play.update(time);
    props();
    flash = Math.max(0, flash - dt * 1.3); ink.flash.z = flash * 0.85;
    cars.update(dt, sky.night); fx.update(dt, time, camera);
    peopleDetail(camera, innerHeight * Math.min(ratio, 1.5), null);
    const edge = project(camera.position.x * 0.3, 0, backEdge(L, sim.world.rows), true); sky.frame(innerWidth / innerHeight, edge ? 1 - edge[1] / innerHeight * 2 : 1.2, rig.now.yaw);
    const tall = sim.world.rows > 2; sky.aim(rig.now.x, rig.now.z - 4, Math.min(150, Math.max(34, rig.now.d * (tall ? 0.6 : 0.46))));
    // name boards may be as wide as one plot is on screen
    { const c = sim.companies[0]; if (c) { const z = L.rowZ - (Math.min(sim.world.rows, 4) - 1) * PITCH_Z + 3, a = project(c.x, 4, z, true), ax = a[0], b = project(c.x + L.pitch, 4, z, true); /* the farthest row is the narrowest */ const w = Math.round(Math.max(rows3() ? 92 : 96, Math.min(150, Math.abs(b[0] - ax) - 6)) / 4) * 4; if (w !== tagW) { tagW = w; document.getElementById('over').style.setProperty('--w', w + 'px'); ui.resized(w); } } }
    ink.render(scene, camera);
    ui.update(dt, project, anchors);
  }

  // the documented feed for real news
  window.ownerTown = sim.api;
  window.town = { sim, ui, rig, camera, renderer, step, cost, layout: () => L, houses, setHour(h) { hour = h; fixed = true; sky.setHour(h); }, project, manual: query.has('manual') };
  let last = performance.now(), frames = 0, slow = 0;
  function loop(now) {
    const raw = Math.max(0, (now - last) / 1000); last = now;
    if (!document.hidden) step(Math.min(0.1, raw));
    if (++frames === 2) hello.classList.add('gone');
    // on a slow machine draw fewer pixels rather than fewer frames
    if (frames > 90 && raw < 0.5) { slow += (raw - slow) * 0.03; if (slow > 0.027 && ratio > 0.8) { ratio = Math.max(0.8, ratio * 0.82); renderer.setPixelRatio(ratio); renderer.setSize(innerWidth, innerHeight, false); slow = 0; frames = 3; } }
    requestAnimationFrame(loop);
  }
  if (window.town.manual) { step(1 / 30); hello.classList.add('gone'); } else requestAnimationFrame(loop);
}
boot();
