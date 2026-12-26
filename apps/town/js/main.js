// Start-up, the frame loop, the camera and the pointer.
const canvas = document.getElementById('view'), hello = document.getElementById('hello'), helloText = document.getElementById('hello-text');
const mobile = matchMedia('(pointer: coarse)').matches || innerWidth <= 720, calm = matchMedia('(prefers-reduced-motion: reduce)');
const HOME_DRIFT = 0.04;
// On a company's site (ADR-0083) the town shows that company's real activity and nothing made up.
const company = document.documentElement.dataset.town === 'company';
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function sorry(text) { helloText.textContent = text; document.getElementById('hello-bar').remove(); if (company) helloText.append(' ', Object.assign(document.createElement('a'), { href: '/', textContent: 'Open the simple page' })); }

async function boot() {
  let THREE, mods;
  const screen = () => import(company ? './live.js' : './ui.js'), reading = company ? import('./live.js').then((m) => m.readFeed()) : null;
  try { [THREE, ...mods] = await Promise.all([import('three'), import('./world.js'), import('./sim.js'), screen(), import('./sound.js'), import('./layout.js')]); }
  catch (e) { console.error(e); return sorry('The town could not be loaded. Please check your connection and reload the page.'); }
  const [{ createWorld }, { createSim }, { createUI }, { createSound }, { HOMES }] = mods; let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }); }
  catch (e) { return sorry('This browser cannot draw 3D pictures (WebGL is off), so the town cannot be shown here. Another browser or device should work.'); }
  let ratio = Math.min(devicePixelRatio || 1, mobile ? 1.5 : 2); renderer.setPixelRatio(ratio); renderer.setSize(innerWidth, innerHeight, false);
  await new Promise((r) => setTimeout(r, 20));
  const world = createWorld(renderer, { mobile }), sound = createSound(), sim = createSim(world, { company, onEvent: (e) => sound.event(e) }), people = sim.people;
  const cam = createRig(THREE, world.camera, world.buildings, HOMES);
  { const { season, festival } = document.documentElement.dataset; if (company && season) world.setSeason({ season, festival }); }
  sim.warm(45); if (!company) sim.stageOpening();
  const first = await reading; // read before the first frame, so that no other company's picture is ever shown

  // The hour in India (ADR-0091), whatever zone the viewer's computer is set to.
  const INDIA = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const now = () => { const [h, m] = INDIA.format(new Date()).split(':').map(Number); return h + m / 60; };
  const app = {
    sim, world, sound, paused: false, hour: company ? now() : 9.2, sample: null, hover: null,
    setPaused(p) { app.paused = p; ui.setPaused(p); },
    setHour(h) { app.hour = ((h % 24) + 24) % 24; world.setHour(app.hour); ui.setHour(app.hour); },
    focus(kind, id) { cam.follow = null; cam.turnTo = null; cam.byHand = false; if (kind === 'agent') { cam.follow = sim.byId[id]; cam.flyDist(clamp(cam.goal.d, 24, 40)); } else if (kind === 'building') { const b = world.buildings[id]; if (b) { cam.flyTo(b.x + Math.sin(b.ry) * 5, b.z + Math.cos(b.ry) * 5, innerWidth < 720 ? 62 : 50); cam.turnTo = b.ry * 0.62; } } },
    show(kind, id) { if (kind === 'agent') ui.open('agent', id); else if (kind === 'building') ui.open('building', id); else if (kind === 'ok') ui.showOks(true); else if (kind === 'star') { ui.open('agent', id); cam.flyDist(innerWidth < 720 ? 52 : 42); cam.turnTo = 0; cam.byHand = false; } else if (kind === 'view') { ui.close(); cam.flyTo(id.x, id.z, id.d * (innerWidth < 720 ? 1.25 : 1)); cam.turnTo = 0; cam.byHand = false; } else if (kind === 'stage') { ui.close(); const s = sim.play.stage(); cam.flyTo(s.x, s.z + 2.5, innerWidth < 720 ? 58 : 46); cam.turnTo = 0; cam.byHand = false; } },
  };
  const ui = createUI({ sim, world, root: document.getElementById('ui'), over: document.getElementById('over'), app, mobile, first });
  window.town = { sim, world, app, ui, cam, renderer }; app.setHour(app.hour);
  // A company's town keeps India's time, unless they move the slider.
  if (company) setInterval(() => { if (!app.ownHour) app.setHour(now()); }, 60_000);
  const opening = () => { cam.home(); Object.assign(cam.now, cam.goal, { d: cam.goal.d * 1.18, pitch: cam.goal.pitch + 0.1 }); };
  opening(); document.fonts?.ready.then(() => { if (cam.atHome) cam.home(); });
  try { if (!company) window.claude?.use?.('sample')?.then?.((s) => { app.sample = s || null; }, () => {}); } catch { /* not on claude.ai */ }

  function createRig(T3, camera, shown, HOMES) {
    const r = { goal: { x: 0, z: 6, yaw: 0, pitch: 0.74, d: 118 }, now: {}, follow: null, turnTo: null, byHand: false, idle: 0, off: { x: 0, y: 0 } }, look = new T3.Vector3();
    r.size = () => { const w = innerWidth, h = innerHeight; camera.aspect = w / h; camera.fov = w / h < 0.8 ? 40 : 32; };
    // The opening view is measured, not guessed: the closest view in which all nine houses are on screen and clear of the cards.
    // A phone is too narrow for that with characters anyone can see, so it gets the middle of the town and can pinch out.
    r.home = () => {
      const port = innerWidth / innerHeight < 0.62, best = port ? null : fit();
      Object.assign(r.goal, best || (port ? { x: 0, z: -6, d: 170, pitch: 0.94 } : { x: 0, z: 2, d: 150, pitch: 0.8 }), { yaw: 0 }); r.atHome = true; r.follow = null; r.turnTo = null;
    };
    function fit() {
      const W = innerWidth, H = innerHeight, probe = camera.clone(), v = new T3.Vector3(); probe.clearViewOffset();
      const cards = [...document.querySelectorAll('.head, .stars, .clock, .ask, .chips, .begin, .need, #notices > *')].map((e) => e.getBoundingClientRect()).filter((q) => q.width > 10).map((q) => [q.left - 4, q.top - 4, q.right + 4, q.bottom + 4]);
      const pts = []; for (const b of Object.values(shown)) { const s = Math.sin(b.ry), c = Math.cos(b.ry), at = (lx, y, lz) => pts.push([b.x + lx * c + lz * s, y, b.z - lx * s + lz * c]); for (const lx of [-b.w / 2, b.w / 2]) { at(lx, 0.6, 8); at(lx, b.h, -4.5); } at(0, b.h + (b.id === 'townhall' ? 6 : 3), -1); }
      for (const h of Object.values(HOMES)) pts.push([h.x, 0, h.z + 1], [h.x, 7.5, h.z]); // the stars must be seen
      const o = world.outcome.box; pts.push([o.min.x, 0, o.max.z], [o.max.x, 0, o.max.z], [o.min.x, o.max.y, o.min.z], [o.max.x, o.max.y, o.min.z]); // and the Outcome hall
      const ok = (x, z, d, pitch) => {
        for (const yaw of [-HOME_DRIFT, HOME_DRIFT]) {
          const cp = Math.cos(pitch); probe.position.set(x + Math.sin(yaw) * cp * d, 1.4 + Math.sin(pitch) * d, z + Math.cos(yaw) * cp * d); probe.lookAt(x, 1.4, z); probe.updateMatrixWorld();
          for (const p of pts) { v.set(p[0], p[1], p[2]).project(probe); const X = (v.x + 1) / 2 * W, Y = (1 - v.y) / 2 * H; if (X < 4 || X > W - 4 || Y < 4 || Y > H - 4) return false; for (const q of cards) if (X > q[0] && X < q[2] && Y > q[1] && Y < q[3]) return false; }
        }
        return true;
      };
      for (let d = 100; d <= 320; d += 4) for (const pitch of [0.74, 0.82, 0.92, 1.02]) for (const x of [0, -3, 3, -6, 6, -9, -12]) for (let z = -12; z <= 36; z += 3) if (ok(x, z, d, pitch)) return { x, z, d, pitch };
      return null;
    }
    r.flyTo = (x, z, d) => { r.atHome = false; r.follow = null; r.goal.x = clamp(x, -55, 55); r.goal.z = clamp(z, -46, 70); if (d) r.goal.d = d; r.idle = 0; }; r.flyDist = (d) => { r.atHome = false; r.goal.d = d; r.idle = 0; };
    r.update = (dt) => {
      const g = r.goal, n = r.now; r.idle += dt; if (r.follow) { const p = r.follow.pos; g.x = clamp(p.x, -60, 60); g.z = clamp(p.z, -52, 72); r.high = (r.high || 0) + (p.y * 0.92 - (r.high || 0)) * Math.min(1, dt * 4); } else r.high = (r.high || 0) * Math.max(0, 1 - dt * 3);
      // Turn so that whoever sits at a desk is seen from the front, unless the person is steering.
      if (r.follow && !r.byHand) { const b = r.follow.desk && world.buildings[r.follow.desk]; if (b) r.turnTo = b.ry * 0.62; }
      if (r.turnTo !== null && !r.byHand) { let q = r.turnTo - g.yaw; q = Math.atan2(Math.sin(q), Math.cos(q)); g.yaw += q * (1 - Math.exp(-dt * 2.2)); if (Math.abs(q) < 0.01) r.turnTo = null; }
      g.d = clamp(g.d, 13, 340); g.pitch = clamp(g.pitch, 0.22, 1.42); const k = 1 - Math.exp(-dt * (r.follow ? 5 : 6.5)), k2 = 1 - Math.exp(-dt * 4.5);
      n.x += (g.x - n.x) * k; n.z += (g.z - n.z) * k; n.yaw += (g.yaw - n.yaw) * (1 - Math.exp(-dt * 9)); n.pitch += (g.pitch - n.pitch) * (1 - Math.exp(-dt * 9)); n.d += (g.d - n.d) * k2;
      const drift = calm.matches || app?.paused ? 0 : clamp((r.idle - 6) / 6, 0, 1); r.dr = (r.dr || 0) + (drift - (r.dr || 0)) * Math.min(1, dt); r.ph = (r.ph || 0) + dt * r.dr * 0.12; const yaw = n.yaw + Math.sin(r.ph) * (r.atHome ? HOME_DRIFT : 0.16);
      const cp = Math.cos(n.pitch), y = 1.4 + r.high; camera.position.set(n.x + Math.sin(yaw) * cp * n.d, y + Math.sin(n.pitch) * n.d, n.z + Math.cos(yaw) * cp * n.d); camera.lookAt(look.set(n.x, y, n.z));
      const c = ui ? ui.centre() : { x: 0, y: 0 }; r.off.x += (c.x - r.off.x) * k2; r.off.y += (c.y - r.off.y) * k2; camera.setViewOffset(innerWidth, innerHeight, -r.off.x * innerWidth / 1, r.off.y * innerHeight, innerWidth, innerHeight); camera.updateMatrixWorld();
    };
    r.size(); return r;
  }

  // ---- pointer, wheel, keys -----------------------------------------------------------------------------------
  const pts = new Map(); let moved = 0, downAt = 0, pinch = null, lastTap = 0, tapX = 0, tapY = 0;
  const ndc = (e) => [e.clientX / innerWidth * 2 - 1, 1 - e.clientY / innerHeight * 2], touched = (e) => e.pointerType === 'touch';
  function pan(dx, dy) { const g = cam.goal, s = 2 * Math.tan(world.camera.fov * Math.PI / 360) * cam.now.d / innerHeight, c = Math.cos(cam.now.yaw), n = Math.sin(cam.now.yaw), fy = dy * s / Math.max(0.35, Math.sin(cam.now.pitch)); cam.follow = null; cam.atHome = false; g.x = clamp(g.x - dx * s * c - fy * n, -55, 55); g.z = clamp(g.z + dx * s * n - fy * c, -46, 70); cam.idle = 0; }
  const spread = () => { const [a, b] = [...pts.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, a: Math.atan2(b.y - a.y, b.x - a.x), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
  canvas.addEventListener('pointerdown', (e) => { try { canvas.setPointerCapture(e.pointerId); } catch { /* gone already */ } pts.set(e.pointerId, { x: e.clientX, y: e.clientY, turn: e.button === 2 || e.button === 1 || e.shiftKey }); if (pts.size === 1) { moved = 0; downAt = performance.now(); } else { moved = 99; pinch = pts.size === 2 ? spread() : null; } cam.idle = 0; });
  canvas.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId); if (!p) { if (!touched(e)) hoverAt = e; return; } const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (pts.size === 1) { moved += Math.abs(dx) + Math.abs(dy); if (moved < (touched(e) ? 9 : 5)) return; p.x = e.clientX; p.y = e.clientY; canvas.classList.add('drag'); if (p.turn) { cam.atHome = false; cam.goal.yaw -= dx * 0.006; cam.goal.pitch += dy * 0.005; cam.idle = 0; cam.byHand = true; } else pan(dx, dy); }
    else { p.x = e.clientX; p.y = e.clientY; if (pts.size === 2 && pinch) { const q = spread(); cam.atHome = false; cam.goal.d *= pinch.d / q.d; let t = q.a - pinch.a; t = Math.atan2(Math.sin(t), Math.cos(t)); cam.goal.yaw += t; cam.byHand = true; const f = cam.follow; pan(q.x - pinch.x, q.y - pinch.y); if (f && Math.hypot(q.x - pinch.x, q.y - pinch.y) < 3) cam.follow = f; pinch = q; } }
  });
  const up = (e) => {
    const p = pts.get(e.pointerId); if (!p) return; pts.delete(e.pointerId); pinch = pts.size === 2 ? spread() : null; if (!pts.size) canvas.classList.remove('drag');
    if (e.type !== 'pointerup' || pts.size || moved > (touched(e) ? 9 : 5) || performance.now() - downAt > 600 || p.turn) return;
    const now = performance.now(), [x, y] = ndc(e); const twice = now - lastTap < 320 && Math.hypot(e.clientX - tapX, e.clientY - tapY) < 24; lastTap = now; tapX = e.clientX; tapY = e.clientY;
    const i = world.pick(x, y, people, touched(e)); if (i >= 0) return ui.open('agent', sim.agents[i].id);
    if (world.onToday(x, y)) return world.today().tap(); // the day's thing in the park (season.js)
    if (twice) { const g = world.ground ? world.ground(x, y) : null; if (g) { ui.close(); cam.flyTo(g.x, g.z, Math.min(cam.goal.d, Math.max(22, cam.goal.d * 0.55))); } return; }
    if (world.pickOutcome(x, y)) return ui.hall(); const b = world.pickBuilding(x, y); if (b) return ui.open('building', b); ui.close();
  };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); const k = e.deltaMode === 1 ? 16 : 1; if (e.ctrlKey || !e.shiftKey) cam.atHome = false, cam.goal.d *= Math.exp(clamp(e.deltaY * k, -240, 240) * (e.ctrlKey ? 0.009 : 0.0013)); cam.idle = 0; }, { passive: false });
  canvas.addEventListener('pointerleave', () => { hoverAt = null; app.hover = null; });
  const keys = new Set(); canvas.addEventListener('keydown', (e) => { const k = e.key.toLowerCase(); if (/^(arrow(up|down|left|right)|\+|=|-|q|e)$/.test(k)) { keys.add(k); e.preventDefault(); } else if (k === ' ') { app.setPaused(!app.paused); e.preventDefault(); } else if (k === 'home') { cam.follow = null; cam.home(); } else if (k === 'enter') world.today()?.tap(); });
  addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase())); addEventListener('blur', () => { keys.clear(); pts.clear(); });
  let hoverAt = null, hoverT = 0;
  function handleKeys(dt) { if (!keys.size) return; const v = 520 * dt, g = cam.goal; if (keys.has('arrowleft')) pan(v, 0); if (keys.has('arrowright')) pan(-v, 0); if (keys.has('arrowup')) pan(0, v); if (keys.has('arrowdown')) pan(0, -v); cam.atHome = false; if (keys.has('+') || keys.has('=')) g.d *= 1 - dt * 1.3; if (keys.has('-')) g.d *= 1 + dt * 1.3; if (keys.has('q') || keys.has('e')) cam.byHand = true; if (keys.has('q')) g.yaw += dt * 1.4; if (keys.has('e')) g.yaw -= dt * 1.4; cam.idle = 0; }
  addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight, false); cam.size(); ui.measure(); if (cam.atHome) cam.home(); });
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); app.setPaused(true); });

  // ---- the loop ---------------------------------------------------------------------------------------------------
  let last = performance.now(), time = 0, slow = 0, seen = 0;
  function frame(nowMs) {
    const raw = Math.max(0, (nowMs - last) / 1000), real = Math.min(0.1, raw); last = nowMs; const dt = app.paused ? 0 : real; time += dt;
    if (dt && !company) { app.hour = (app.hour + dt * 24 / 300) % 24; world.setHour(app.hour); ui.setHour(app.hour); }
    handleKeys(real); cam.update(real); world.update(dt, time); if (dt) sim.update(dt, time);
    hoverT -= real; if (hoverAt && hoverT <= 0 && !pts.size) { hoverT = 0.08; const i = world.pick(...ndc(hoverAt), people, false); app.hover = i >= 0 ? sim.agents[i] : null; canvas.classList.toggle('point', i >= 0 || world.onToday(...ndc(hoverAt))); }
    renderer.render(world.scene, world.camera); ui.update(real);
    // On a slow machine draw fewer pixels rather than fewer frames.
    seen++; if (seen > 90 && raw < 0.5) { slow += (raw - slow) * 0.03; if (slow > 0.027 && ratio > 0.8) { ratio = Math.max(0.8, ratio * 0.82); renderer.setPixelRatio(ratio); slow = 0; seen = 0; } }
    if (seen === 3) hello.classList.add('gone');
    if (!app.manual) requestAnimationFrame(frame);
  }
  app.frame = frame; requestAnimationFrame((t) => { last = t; frame(t); });
}
boot();
