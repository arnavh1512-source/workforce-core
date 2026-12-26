// Start-up, the frame loop, the camera and the pointer. Camera and controls behave as in the company town.
import * as THREE from 'three';
import { createSound } from '../../town/js/sound.js';
import { peopleDetail } from '../../town/js/people.js';
import { createWorld } from './world.js';
import { createSim } from './sim.js';
import { createChar } from './chars.js';
import { createHeroFx } from './herofx.js';
import { makeHeroes } from './heroes.js';
import { createSlime } from './slime.js';
import { toy, U } from '../../town/js/build.js';
import { PLOTS, OWN, PLANS } from './layout.js';

const canvas = document.getElementById('view'), hello = document.getElementById('hello'), query = new URLSearchParams(location.search);
const mobile = matchMedia('(pointer: coarse)').matches || innerWidth <= 720, calm = matchMedia('(prefers-reduced-motion: reduce)').matches;
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
// In the owner's console (ADR-0084) the town is real: live.js feeds it, and the made-up news and the looks are never loaded.
const site = document.documentElement.dataset.town === 'owner';
const KEY = 'ownerTown.cast', store = (v) => { try { if (v !== undefined) localStorage.setItem(KEY, v); return localStorage.getItem(KEY); } catch { return null; } };

async function boot() {
  const screen = site ? await import('./live.js') : await import('./ui.js'), data = site ? null : await import('./data.js'), skins = site ? null : await import('./skins.js');
  const reading = site ? screen.readFeed() : null;
  let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }); }
  catch { const t = document.getElementById('hello-text'); t.textContent = 'This browser cannot draw 3D pictures (WebGL is off). Another browser or device should work. '; if (site) t.append(Object.assign(document.createElement('a'), { href: '/simple?why=webgl', textContent: 'Open the simple page' })); return; }
  let ratio = Math.min(devicePixelRatio || 1, mobile ? 1.5 : 2); renderer.setPixelRatio(ratio); renderer.setSize(innerWidth, innerHeight, false);
  const world = createWorld(renderer, { mobile, calm, site }), { scene, camera } = world, sound = createSound(), fx = createHeroFx(scene);
  { const { season, festival } = document.documentElement.dataset; if (site && season) world.setSeason({ season, festival }); }
  let ui = null, sim = null, shake = 0, time = 0;
  const at = new THREE.Vector3(), burst = (x, y, z, kind) => { if (!calm || kind === 'dust') world.fx.burst(at.set(x, y, z), kind); };
  const flashAt = (x, y, z) => { if (!calm) burst(x, y + 1, z, 'sparkle'); };

  // ---- who plays the roles -----------------------------------------------------------------------------------------------
  const pack = skins && await skins.loadPack();
  const usual = makeHeroes({ fx, burst, flash: (a) => flashAt(a.pos.x, 3, a.pos.z) });
  const chosen = pack && (query.get('cast') || store()) !== 'usual' ? 'pack' : 'usual';
  const heroes = chosen === 'pack' ? skins.withPack(usual, pack.pack({ THREE, createChar, createSlime, toy, fx, burst, flash: (a) => flashAt(a.pos.x, 3, a.pos.z) }).heroes) : usual;

  // on the console the help desk is a place like the other four
  const own = site ? { ...OWN, help: PLANS.help } : OWN, designs = { van: [] };
  const hooks = {
    cap: mobile ? 10 : 16, crowd: mobile ? 36 : 40,
    built(c) { world.plot(c, c.slot); refit = true; }, popped(c) { const h = world.houses.get(c.id); if (!h || calm) return; h.pop = 0; h.boom = false; h.mesh.scale.setScalar(0.001 * h.k); },
    razed(c) { world.unplot(c); const p = PLOTS[c.slot]; burst(p.x, 2, p.z, 'dust'); refit = true; },
    changed: () => ui?.refresh(), live() {},
    burst, bell() { const [x, z] = own.owner; burst(x, 17, z, 'sparkle'); burst(x, 12, z + 3, 'notes'); sound.play('chime'); },
    flash: (a) => flashAt(a.pos.x, 3, a.pos.z),
    van(c) { const car = world.takeCar('#12b886'); if (!car) { sim.received(); return; } const p = PLOTS[c.slot]; designs.van.push({ car, x: clamp(p.x, -31, 31), to: own.pay[0] }); },
  };
  let refit = true;
  sim = createSim(world, heroes, hooks, { calm, demo: !site && query.get('demo') !== '0', site, data });

  // ---- portraits: the same 3D characters, drawn once ------------------------------------------------------------------------
  const faces = new Map(), urls = new Map(), studio = new THREE.Scene(), eye = new THREE.PerspectiveCamera(22, 1, 1, 60), head = new THREE.Vector3();
  studio.background = new THREE.Color('#bfe8ff'); studio.add(new THREE.HemisphereLight('#eef6ff', '#c8a8b8', 1.6)); { const d = new THREE.DirectionalLight('#fff4e0', 1.9); d.position.set(3, 6, 8); studio.add(d); }
  function drawn(key, spec) {
    const kept = faces.get(key); if (kept) return kept;
    const S = 256, p = heroes[key] ? heroes[key].create() : createChar(spec); p.pose = 'talk'; studio.add(p.root); for (let i = 0; i < 4; i++) p.update(0.1, 0.3);
    p.headWorld(head); const slime = p.role === 'slime'; eye.position.set(1.2, head.y - (slime ? 0.4 : 0.1), slime ? 9.5 : 8.6); eye.lookAt(0, head.y - (slime ? 1.1 : 0.35), 0);
    // drawn in a corner of the town's own canvas, so it is shaded exactly like the town, then copied out
    const css = S / renderer.getPixelRatio(), night = U.uNight.value; U.uNight.value = 0; renderer.setViewport(0, 0, css, css); renderer.setScissor(0, 0, css, css); renderer.setScissorTest(true); renderer.render(studio, eye);
    const c = document.createElement('canvas'); c.width = c.height = S; c.getContext('2d').drawImage(canvas, 0, canvas.height - S, S, S, 0, 0, S, S);
    renderer.setScissorTest(false); renderer.setViewport(0, 0, innerWidth, innerHeight); U.uNight.value = night; p.dispose(); faces.set(key, c); return c;
  }
  const portrait = (key, spec) => urls.get(key) || urls.set(key, drawn(key, spec).toDataURL()).get(key);
  /** The same face as a picture of its own: the console's policy allows no data: addresses. */
  const face = (key, spec) => { const c = document.createElement('canvas'); c.width = c.height = 96; c.getContext('2d').drawImage(drawn(key, spec), 0, 0, 96, 96); return c; };

  const app = {
    paused: false, hour: query.has('h') ? +query.get('h') : 10, sound, own, portrait, face, pack: chosen, packs: pack && [['usual', 'Town heroes'], ['pack', pack.name || 'My characters']],
    choose(v) { store(v); const u = new URL(location.href); u.searchParams.delete('cast'); location.replace(u); },
    actors: () => sim.agents, actor: (id) => sim.agents.find((a) => a.id === id),
    setPaused(p) { app.paused = p; ui.setPaused(p); }, setHour(h) { app.hour = ((h % 24) + 24) % 24; world.setHour(app.hour); ui.setHour(app.hour); },
    focus(kind, id) {
      cam.follow = null; if (!kind) return; const near = (innerWidth < 720 ? 62 : 48) * (site ? 1.45 : 1); // the real town is fuller: a step further back
      if (kind === 'agent') { const a = app.actor(id); if (a) { cam.follow = a; cam.flyDist(clamp(cam.goal.d, 24, 44)); } }
      else if (kind === 'place') cam.flyTo(own[id][0], own[id][1] + 4, near + 6);
      else if (kind === 'company') { const c = sim.byId(id); if (c) { const p = PLOTS[c.slot]; const out = site ? 2 : 8; cam.flyTo(p.x + Math.sin(p.ry) * out, p.z + Math.cos(p.ry) * out, near); if (site) cam.goal.pitch = 0.98; /* from higher, so that no house in front hides it */ } }
    },
    whole() { cam.home(true); }, isWhole: () => cam.isWhole,
  };
  // the console is read before the first picture, so that nothing but what is real is ever shown
  const first = await reading;
  if (site) sim.start();
  ui = screen.createUI({ sim, world, root: document.getElementById('ui'), over: document.getElementById('over'), app, mobile, first });
  if (!site) sim.start();

  // ---- the camera: the company town's angle, the closest view that shows the ring and your four houses clear of the cards --------
  const cam = createRig();
  function createRig() {
    const r = { goal: { x: 0, z: 6, yaw: 0, pitch: 0.74, d: 140 }, now: {}, follow: null, byHand: false, atHome: true, isWhole: false, idle: 0, off: { x: 0, y: 0 } }, look = new THREE.Vector3();
    r.edge = -50;
    function points(whole) {
      const pts = [];
      const house = (x, z, ry, w, h) => { const s = Math.sin(ry), c = Math.cos(ry); for (const lx of [-w, w]) pts.push([x + lx * c + 4 * s, 0.5, z - lx * s + 4 * c], [x + lx * c - 4 * s, h, z - lx * s - 4 * c]); };
      for (const p of whole ? [...new Set(sim.companies.map((c) => PLOTS[c.slot]))] : []) house(p.x, p.z, p.ry, 8, 14);
      for (const p of PLOTS) if (p.tier === 1) house(p.x, p.z, p.ry, 6, 8); // the same view whether a company or the town's own place stands there
      for (const [x, z] of Object.values(OWN)) pts.push([x - 9, 0, z + 11], [x + 9, 0, z + 11], [x, 18, z]);
      if (site) for (const [x, z] of Object.values(PLANS)) pts.push([x - 4, 0, z + 5], [x + 4, 0, z + 5], [x, 6, z]);
      pts.push([-40, 0, -34], [40, 0, -34], [-40, 0, 46], [40, 0, 46], [0, 4, r.edge - 8]); // the ring, and a little sky
      return pts;
    }
    function fit(whole) {
      const W = innerWidth, H = innerHeight, probe = camera.clone(), v = new THREE.Vector3(); probe.clearViewOffset(); probe.aspect = W / H; probe.fov = W / H < 0.8 ? 40 : 32; probe.updateProjectionMatrix();
      const cards = [...document.querySelectorAll('.head, .stars, .clock, .dock .chips, .column')].map((e) => e.getBoundingClientRect()).filter((q) => q.width > 10).map((q) => [q.left - 4, q.top - 4, q.right + 4, q.bottom + 4]);
      const top = document.querySelector('.stars')?.getBoundingClientRect(), pts = points(whole), bottom = H - 88, roof = innerWidth <= 720 ? (top?.bottom || 150) : 60;
      const ok = (x, z, d, pitch) => {
        const cp = Math.cos(pitch); probe.position.set(x, 1.4 + Math.sin(pitch) * d, z + cp * d); probe.lookAt(x, 1.4, z); probe.updateMatrixWorld();
        for (const p of pts) { v.set(p[0], p[1], p[2]).project(probe); const X = (v.x + 1) / 2 * W, Y = (1 - v.y) / 2 * H; if (X < 4 || X > W - 4 || Y < 4 || Y > bottom) return false; if (innerWidth <= 720 && Y < roof) return false; for (const q of cards) if (X > q[0] && X < q[2] && Y > q[1] && Y < q[3]) return false; }
        return true;
      };
      for (let d = 100; d <= 600; d += 5) for (const pitch of [0.74, 0.82, 0.92]) for (const x of [0, -4, 4, -8, -12]) for (let z = -20; z <= 44; z += 3) if (ok(x, z, d, pitch)) return { x, z, d, pitch };
      return null;
    }
    r.home = (whole = false) => {
      const tiers = sim.companies.reduce((m, c) => Math.max(m, PLOTS[c.slot].tier), 1); r.edge = world.land(tiers);
      const port = innerWidth / innerHeight < 0.62, best = port && !whole ? null : fit(whole);
      Object.assign(r.goal, best || { x: 0, z: port ? 18 : 4, d: whole ? (port ? 420 : 260) : port ? 225 : 165, pitch: 0.9 }, { yaw: 0 }); r.atHome = true; r.isWhole = whole; r.follow = null;
    };
    r.snap = () => Object.assign(r.now, r.goal);
    r.flyTo = (x, z, d) => { r.atHome = false; r.follow = null; r.goal.x = clamp(x, -90, 90); r.goal.z = clamp(z, -90, 80); if (d) r.goal.d = d; r.idle = 0; }; r.flyDist = (d) => { r.atHome = false; r.goal.d = d; r.idle = 0; };
    r.pan = (dx, dy) => { const g = r.goal, s = 2 * Math.tan(camera.fov * Math.PI / 360) * r.now.d / innerHeight, c = Math.cos(r.now.yaw), n = Math.sin(r.now.yaw), fy = dy * s / Math.max(0.35, Math.sin(r.now.pitch)); r.follow = null; r.atHome = false; g.x = clamp(g.x - dx * s * c - fy * n, -90, 90); g.z = clamp(g.z + dx * s * n - fy * c, -90, 80); r.idle = 0; };
    r.zoom = (f) => { r.goal.d = clamp(r.goal.d * f, 16, 600); r.atHome = false; r.idle = 0; };
    r.update = (dt) => {
      const g = r.goal, n = r.now; r.idle += dt; if (r.follow) { if (r.follow.gone) r.follow = null; else { g.x = clamp(r.follow.pos.x, -90, 90); g.z = clamp(r.follow.pos.z, -90, 80); } }
      g.pitch = clamp(g.pitch, 0.22, 1.42); const k = 1 - Math.exp(-dt * 6), k2 = 1 - Math.exp(-dt * 4.5);
      n.x += (g.x - n.x) * k; n.z += (g.z - n.z) * k; n.yaw += (g.yaw - n.yaw) * k; n.pitch += (g.pitch - n.pitch) * k; n.d += (g.d - n.d) * k2;
      camera.aspect = innerWidth / innerHeight; camera.fov = camera.aspect < 0.8 ? 40 : 32;
      const cp = Math.cos(n.pitch); camera.position.set(n.x + Math.sin(n.yaw) * cp * n.d, 1.4 + Math.sin(n.pitch) * n.d, n.z + Math.cos(n.yaw) * cp * n.d); camera.lookAt(look.set(n.x, 1.4, n.z)); camera.near = Math.max(1, n.d * 0.05);
      const c = ui.centre(); r.off.x += (c.x - r.off.x) * k2; r.off.y += (c.y - r.off.y) * k2; camera.setViewOffset(innerWidth, innerHeight, -r.off.x * innerWidth, r.off.y * innerHeight, innerWidth, innerHeight); camera.updateProjectionMatrix(); camera.updateMatrixWorld();
    };
    return r;
  }
  const pv = new THREE.Vector3(), scr = [0, 0];
  function project(x, y, z) { pv.set(x, y, z).project(camera); if (pv.z > 1) return null; scr[0] = (pv.x + 1) / 2 * innerWidth; scr[1] = (1 - pv.y) / 2 * innerHeight; return scr; }

  // ---- rings under the stars -------------------------------------------------------------------------------------------------------
  const rings = new THREE.InstancedMesh(new THREE.TorusGeometry(1.7, 0.17, 6, 28).rotateX(Math.PI / 2), new THREE.MeshBasicMaterial(), Object.keys(sim.cast).length), ringOf = Object.keys(sim.cast).map((k) => sim.cast[k]), rm = new THREE.Matrix4(); Object.keys(sim.cast).forEach((k, i) => rings.setColorAt(i, new THREE.Color(heroes[k].color))); rings.frustumCulled = false; scene.add(rings);

  // ---- the pointer and keys ----------------------------------------------------------------------------------------------------------
  const pts = new Map(); let moved = 0, pinch = 0;
  function pickActor(x, y) {
    let best = null, bd = 1e9;
    for (const a of sim.agents) { const f = project(a.pos.x, a.pos.y + 0.2, a.pos.z); if (!f) continue; const [fx0, fy] = f, t = project(a.pos.x, a.pos.y + 3.4 * (a.person.scale || 1), a.pos.z); if (!t) continue; const h = Math.max(1, fy - t[1]), u = clamp((fy - y) / h, 0, 1), d = Math.hypot(x - fx0, y - (fy - u * h)); if (d < Math.max(mobile ? 28 : 22, h * 0.35) && d < bd) { bd = d; best = a; } }
    return best;
  }
  const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), box = new THREE.Box3(), hit = new THREE.Vector3();
  function pickHouse(x, y) {
    ndc.set(x / innerWidth * 2 - 1, 1 - y / innerHeight * 2); ray.setFromCamera(ndc, camera); let found = null, bd = 1e9;
    const test = (cx, cz, w, h, kind, id) => { box.min.set(cx - w, 0, cz - w); box.max.set(cx + w, h, cz + w); if (ray.ray.intersectBox(box, hit)) { const d = hit.distanceTo(ray.ray.origin); if (d < bd) { bd = d; found = [kind, id]; } } };
    for (const c of sim.companies) { const p = PLOTS[c.slot]; test(p.x, p.z, p.tier > 1 ? 6 : 7, p.tier > 1 ? 13 : 16, 'company', c.id); }
    for (const k in own) test(own[k][0], own[k][1], 8.5, 18, 'place', k);
    return found;
  }
  canvas.addEventListener('pointerdown', (e) => { try { canvas.setPointerCapture(e.pointerId); } catch { /* gone */ } pts.set(e.pointerId, { x: e.clientX, y: e.clientY, turn: e.button === 2 || e.shiftKey }); if (pts.size === 1) moved = 0; else { moved = 99; const [a, b] = [...pts.values()]; pinch = Math.hypot(a.x - b.x, a.y - b.y); } });
  canvas.addEventListener('pointermove', (e) => { const p = pts.get(e.pointerId); if (!p) { if (e.pointerType !== 'touch') canvas.classList.toggle('point', !!pickActor(e.clientX, e.clientY) || onToday(e)); return; } const dx = e.clientX - p.x, dy = e.clientY - p.y; if (pts.size === 1) { moved += Math.abs(dx) + Math.abs(dy); if (moved < 8) return; canvas.classList.add('drag'); if (p.turn) { cam.goal.yaw -= dx * 0.006; cam.goal.pitch += dy * 0.005; cam.atHome = false; } else cam.pan(dx, dy); } p.x = e.clientX; p.y = e.clientY; if (pts.size === 2) { const [a, b] = [...pts.values()], d = Math.hypot(a.x - b.x, a.y - b.y); if (d > 1 && pinch > 1) cam.zoom(pinch / d); pinch = d; } });
  /** The day's thing in the park (season.js). */
  const onToday = (e) => world.onToday(e.clientX / innerWidth * 2 - 1, 1 - e.clientY / innerHeight * 2);
  const up = (e) => {
    const p = pts.get(e.pointerId); if (!p) return; pts.delete(e.pointerId); if (!pts.size) canvas.classList.remove('drag'); if (e.type !== 'pointerup' || pts.size || moved > 8) return;
    const a = pickActor(e.clientX, e.clientY); if (a) return ui.show('agent', a.id); if (onToday(e)) return world.today().tap(); const h = pickHouse(e.clientX, e.clientY); if (h) return ui.show(...h); ui.close();
  };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); cam.zoom(Math.exp(clamp(e.deltaY * (e.deltaMode === 1 ? 16 : 1), -240, 240) * 0.0013)); }, { passive: false });
  canvas.addEventListener('keydown', (e) => { const k = e.key.toLowerCase(), m = { arrowleft: () => cam.pan(60, 0), arrowright: () => cam.pan(-60, 0), arrowup: () => cam.pan(0, 60), arrowdown: () => cam.pan(0, -60), '+': () => cam.zoom(0.85), '=': () => cam.zoom(0.85), '-': () => cam.zoom(1.18), q: () => { cam.goal.yaw += 0.12; cam.atHome = false; }, e: () => { cam.goal.yaw -= 0.12; cam.atHome = false; }, ' ': () => app.setPaused(!app.paused), home: () => cam.home(), enter: () => world.today()?.tap() }[k]; if (m) { e.preventDefault(); m(); } });
  addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight, false); ui.measure(); if (cam.atHome) setTimeout(() => cam.home(cam.isWhole), 30); });

  // ---- the loop ---------------------------------------------------------------------------------------------------------------------------
  let preparing = false;
  const cost = { sim: 0, frames: 0 }, state = { letters: 0, fill: 0 };
  function step(real, draw = true) {
    const dt = app.paused ? 0 : real; time += dt;
    if (dt) { app.hour = (app.hour + dt * 24 / 300) % 24; world.setHour(app.hour); ui.setHour(app.hour); }
    const t0 = performance.now(); fx.begin(); if (dt) sim.update(dt); cost.sim += performance.now() - t0; cost.frames++;
    if (!draw) return;
    if (refit) { refit = false; if (cam.atHome) cam.home(cam.isWhole); else world.land(sim.companies.reduce((m, c) => Math.max(m, PLOTS[c.slot].tier), 1)); }
    cam.update(real); world.detail(cam.now.d > 240);
    for (const h of world.houses.values()) if (h.pop < 1) {
      h.pop = Math.min(1, h.pop + dt * 0.9); const u = Math.max(0, (h.pop - 0.25) / 0.75), s = u <= 0 ? 0.001 : 1 + Math.sin(u * Math.PI * 3) * (1 - u) * 0.35 - (1 - u) ** 3, wide = u > 0 ? 1 + (1 - s) * 0.25 : 0.001;
      h.mesh.scale.set(wide * h.k, Math.max(0.001, s) * h.k, wide * h.k); h.mesh.position.x = h.p.x + (u <= 0 ? Math.sin(time * 70) * 0.25 : 0);
      if (u > 0.15 && !h.boom) { h.boom = true; burst(h.p.x, 14, h.p.z, 'confetti'); burst(h.p.x - 3, 5, h.p.z + 3, 'sparkle'); burst(h.p.x + 3, 5, h.p.z + 3, 'sparkle'); flashAt(h.p.x, 5, h.p.z); shake = 0.5; }
    }
    if (shake > 0) { shake = Math.max(0, shake - dt); camera.position.x += Math.sin(time * 61) * shake * 0.45; camera.position.y += Math.sin(time * 47) * shake * 0.45; camera.updateMatrixWorld(); }
    const vans = designs.van; for (let i = vans.length - 1; i >= 0; i--) { const v = vans[i], d = v.to - v.x, s = Math.sign(d) * Math.min(Math.abs(d), 14 * dt); v.x += s; v.car.root.position.set(v.x, 0, 47.75); v.car.root.rotation.y = d > 0 ? Math.PI / 2 : -Math.PI / 2; v.car.speed = 14; if (Math.abs(v.to - v.x) < 0.1) { world.freeCar(v.car); vans.splice(i, 1); sim.received(); } }
    ringOf.forEach((a, i) => rings.setMatrixAt(i, a.pos.y < 2 ? rm.makeTranslation(a.pos.x, 0.12, a.pos.z) : rm.makeScale(0, 0, 0))); rings.instanceMatrix.needsUpdate = true;
    world.settle();
    state.letters = sim.desk.queue.length + sim.desk.checked.length; state.fill = sim.dojo.fill;
    world.update(dt, time, sim.agents, state);
    peopleDetail(camera, innerHeight * Math.min(ratio, 1.5), world.blobs);
    renderer.render(scene, camera);
    ui.update(real);
    // bodies are built in the gaps between frames, so that calling someone out costs an update nothing
    if (!preparing) { preparing = true; const idle = window.requestIdleCallback || ((f) => setTimeout(f, 60)); idle(() => { preparing = false; sim.prepare(); }); }
  }
  if (!site) window.ownerTown = sim.api;
  window.town = { sim, ui, app, cam, world, renderer, step, cost, project, heroes, fx, manual: query.has('manual') };
  app.setHour(app.hour); ui.refresh(); ui.measure();
  await new Promise((r) => setTimeout(r, 30));
  cam.home(); cam.snap();
  let last = performance.now(), frames = 0, slow = 0;
  function loop(now) {
    const raw = Math.max(0, (now - last) / 1000); last = now;
    if (!document.hidden) step(Math.min(0.1, raw));
    if (++frames === 2) hello.classList.add('gone');
    if (frames > 90 && raw < 0.5) { slow += (raw - slow) * 0.03; if (slow > 0.027 && ratio > 0.8) { ratio = Math.max(0.8, ratio * 0.82); renderer.setPixelRatio(ratio); renderer.setSize(innerWidth, innerHeight, false); slow = 0; frames = 3; } }
    requestAnimationFrame(loop);
  }
  if (window.town.manual) { step(1 / 30); step(1 / 30); hello.classList.add('gone'); window.ready = true; } else requestAnimationFrame(loop);
}
boot();
