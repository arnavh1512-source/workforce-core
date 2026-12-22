// Start-up, the frame loop, the camera and the pointer.
const canvas = document.getElementById('view'), hello = document.getElementById('hello'), helloText = document.getElementById('hello-text');
const mobile = matchMedia('(pointer: coarse)').matches || innerWidth <= 720, calm = matchMedia('(prefers-reduced-motion: reduce)');
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
function sorry(text) { helloText.textContent = text; document.getElementById('hello-bar').remove(); }

async function boot() {
  let THREE, mods;
  try { [THREE, ...mods] = await Promise.all([import('three'), import('./world.js'), import('./sim.js'), import('./ui.js')]); }
  catch (e) { console.error(e); return sorry('The town could not be loaded. Please check your connection and reload the page.'); }
  const [{ createWorld }, { createSim }, { createUI }] = mods; let renderer;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' }); }
  catch (e) { return sorry('This browser cannot draw 3D pictures (WebGL is off), so the town cannot be shown here. Another browser or device should work.'); }
  let ratio = Math.min(devicePixelRatio || 1, mobile ? 1.5 : 2); renderer.setPixelRatio(ratio); renderer.setSize(innerWidth, innerHeight, false);
  await new Promise((r) => setTimeout(r, 20));
  const world = createWorld(renderer, { mobile }), sim = createSim(world), people = sim.people;
  const cam = createRig(THREE, world.camera);
  sim.warm(45);

  const app = {
    sim, world, paused: false, hour: 9.2, sample: null, hover: null,
    setPaused(p) { app.paused = p; ui.setPaused(p); },
    setHour(h) { app.hour = ((h % 24) + 24) % 24; world.setHour(app.hour); ui.setHour(app.hour); },
    focus(kind, id) { cam.follow = null; cam.turnTo = null; cam.byHand = false; if (kind === 'agent') { cam.follow = sim.byId[id]; cam.flyDist(clamp(cam.goal.d, 24, 40)); } else if (kind === 'building') { const b = world.buildings[id]; if (b) { cam.flyTo(b.x + Math.sin(b.ry) * 5, b.z + Math.cos(b.ry) * 5, innerWidth < 720 ? 62 : 50); cam.turnTo = b.ry * 0.62; } } },
    show(kind, id) { if (kind === 'agent') ui.open('agent', id); else if (kind === 'building') ui.open('building', id); else if (kind === 'ok') ui.showOks(true); else if (kind === 'stage') { ui.close(); const s = sim.play.stage(); cam.flyTo(s.x, s.z + 2.5, innerWidth < 720 ? 58 : 46); cam.turnTo = 0; cam.byHand = false; } },
  };
  const ui = createUI({ sim, world, root: document.getElementById('ui'), over: document.getElementById('over'), app, mobile });
  window.town = { sim, world, app, ui, cam }; app.setHour(app.hour);
  try { window.claude?.use?.('sample')?.then?.((s) => { app.sample = s || null; }, () => {}); } catch { /* not on claude.ai */ }

  function createRig(T3, camera) {
    const r = { goal: { x: 0, z: 6, yaw: 0, pitch: 0.74, d: 118 }, now: {}, follow: null, turnTo: null, byHand: false, idle: 0, off: { x: 0, y: 0 } }, look = new T3.Vector3();
    r.size = () => { const w = innerWidth, h = innerHeight; camera.aspect = w / h; camera.fov = w / h < 0.8 ? 40 : 32; };
    r.home = () => { const port = innerWidth / innerHeight < 0.8; Object.assign(r.goal, port ? { x: 0, z: 9, d: 122, pitch: 0.86, yaw: 0 } : { x: 0, z: 5, d: innerWidth < 1000 ? 112 : 104, pitch: 0.7, yaw: 0 }); };
    r.flyTo = (x, z, d) => { r.follow = null; r.goal.x = clamp(x, -52, 52); r.goal.z = clamp(z, -46, 58); if (d) r.goal.d = d; r.idle = 0; }; r.flyDist = (d) => { r.goal.d = d; r.idle = 0; };
    r.update = (dt) => {
      const g = r.goal, n = r.now; r.idle += dt; if (r.follow) { const p = r.follow.pos; g.x = clamp(p.x, -60, 60); g.z = clamp(p.z, -52, 60); r.high = (r.high || 0) + (p.y * 0.92 - (r.high || 0)) * Math.min(1, dt * 4); } else r.high = (r.high || 0) * Math.max(0, 1 - dt * 3);
      // Turn so that whoever sits at a desk is seen from the front, unless the person is steering.
      if (r.follow && !r.byHand) { const b = r.follow.desk && world.buildings[r.follow.desk]; if (b) r.turnTo = b.ry * 0.62; }
      if (r.turnTo !== null && !r.byHand) { let q = r.turnTo - g.yaw; q = Math.atan2(Math.sin(q), Math.cos(q)); g.yaw += q * (1 - Math.exp(-dt * 2.2)); if (Math.abs(q) < 0.01) r.turnTo = null; }
      g.d = clamp(g.d, 13, 150); g.pitch = clamp(g.pitch, 0.22, 1.42); const k = 1 - Math.exp(-dt * (r.follow ? 5 : 6.5)), k2 = 1 - Math.exp(-dt * 4.5);
      n.x += (g.x - n.x) * k; n.z += (g.z - n.z) * k; n.yaw += (g.yaw - n.yaw) * (1 - Math.exp(-dt * 9)); n.pitch += (g.pitch - n.pitch) * (1 - Math.exp(-dt * 9)); n.d += (g.d - n.d) * k2;
      const drift = calm.matches || app?.paused ? 0 : clamp((r.idle - 6) / 6, 0, 1); r.dr = (r.dr || 0) + (drift - (r.dr || 0)) * Math.min(1, dt); r.ph = (r.ph || 0) + dt * r.dr * 0.12; const yaw = n.yaw + Math.sin(r.ph) * 0.16;
      const cp = Math.cos(n.pitch), y = 1.4 + r.high; camera.position.set(n.x + Math.sin(yaw) * cp * n.d, y + Math.sin(n.pitch) * n.d, n.z + Math.cos(yaw) * cp * n.d); camera.lookAt(look.set(n.x, y, n.z));
      const c = ui ? ui.centre() : { x: 0, y: 0 }; r.off.x += (c.x - r.off.x) * k2; r.off.y += (c.y - r.off.y) * k2; camera.setViewOffset(innerWidth, innerHeight, -r.off.x * innerWidth / 1, r.off.y * innerHeight, innerWidth, innerHeight); camera.updateMatrixWorld();
    };
    r.size(); r.home(); Object.assign(r.now, r.goal, { d: r.goal.d * 1.35, pitch: r.goal.pitch + 0.12 }); return r;
  }

  // ---- pointer, wheel, keys -----------------------------------------------------------------------------------
  const pts = new Map(); let moved = 0, downAt = 0, pinch = null, lastTap = 0, tapX = 0, tapY = 0;
  const ndc = (e) => [e.clientX / innerWidth * 2 - 1, 1 - e.clientY / innerHeight * 2], touched = (e) => e.pointerType === 'touch';
  function pan(dx, dy) { const g = cam.goal, s = 2 * Math.tan(world.camera.fov * Math.PI / 360) * cam.now.d / innerHeight, c = Math.cos(cam.now.yaw), n = Math.sin(cam.now.yaw), fy = dy * s / Math.max(0.35, Math.sin(cam.now.pitch)); cam.follow = null; g.x = clamp(g.x - dx * s * c - fy * n, -52, 52); g.z = clamp(g.z + dx * s * n - fy * c, -46, 58); cam.idle = 0; }
  const spread = () => { const [a, b] = [...pts.values()]; return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, a: Math.atan2(b.y - a.y, b.x - a.x), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }; };
  canvas.addEventListener('pointerdown', (e) => { try { canvas.setPointerCapture(e.pointerId); } catch { /* gone already */ } pts.set(e.pointerId, { x: e.clientX, y: e.clientY, turn: e.button === 2 || e.button === 1 || e.shiftKey }); if (pts.size === 1) { moved = 0; downAt = performance.now(); } else { moved = 99; pinch = pts.size === 2 ? spread() : null; } cam.idle = 0; });
  canvas.addEventListener('pointermove', (e) => {
    const p = pts.get(e.pointerId); if (!p) { if (!touched(e)) hoverAt = e; return; } const dx = e.clientX - p.x, dy = e.clientY - p.y;
    if (pts.size === 1) { moved += Math.abs(dx) + Math.abs(dy); if (moved < (touched(e) ? 9 : 5)) return; p.x = e.clientX; p.y = e.clientY; canvas.classList.add('drag'); if (p.turn) { cam.goal.yaw -= dx * 0.006; cam.goal.pitch += dy * 0.005; cam.idle = 0; cam.byHand = true; } else pan(dx, dy); }
    else { p.x = e.clientX; p.y = e.clientY; if (pts.size === 2 && pinch) { const q = spread(); cam.goal.d *= pinch.d / q.d;  let t = q.a - pinch.a; t = Math.atan2(Math.sin(t), Math.cos(t)); cam.goal.yaw += t; cam.byHand = true; const f = cam.follow; pan(q.x - pinch.x, q.y - pinch.y); if (f && Math.hypot(q.x - pinch.x, q.y - pinch.y) < 3) cam.follow = f; pinch = q; } }
  });
  const up = (e) => {
    const p = pts.get(e.pointerId); if (!p) return; pts.delete(e.pointerId); pinch = pts.size === 2 ? spread() : null; if (!pts.size) canvas.classList.remove('drag');
    if (e.type !== 'pointerup' || pts.size || moved > (touched(e) ? 9 : 5) || performance.now() - downAt > 600 || p.turn) return;
    const now = performance.now(), [x, y] = ndc(e); const twice = now - lastTap < 320 && Math.hypot(e.clientX - tapX, e.clientY - tapY) < 24; lastTap = now; tapX = e.clientX; tapY = e.clientY;
    const i = world.pick(x, y, people, touched(e)); if (i >= 0) return ui.open('agent', sim.agents[i].id);
    if (twice) { const g = world.ground ? world.ground(x, y) : null; if (g) { ui.close(); cam.flyTo(g.x, g.z, Math.min(cam.goal.d, Math.max(22, cam.goal.d * 0.55))); } return; }
    const b = world.pickBuilding(x, y); if (b) return ui.open('building', b); ui.close();
  };
  canvas.addEventListener('pointerup', up); canvas.addEventListener('pointercancel', up); canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('wheel', (e) => { e.preventDefault(); const k = e.deltaMode === 1 ? 16 : 1; if (e.ctrlKey || !e.shiftKey) cam.goal.d *= Math.exp(clamp(e.deltaY * k, -240, 240) * (e.ctrlKey ? 0.009 : 0.0013)); cam.idle = 0; }, { passive: false });
  canvas.addEventListener('pointerleave', () => { hoverAt = null; app.hover = null; });
  const keys = new Set(); canvas.addEventListener('keydown', (e) => { const k = e.key.toLowerCase(); if (/^(arrow(up|down|left|right)|\+|=|-|q|e)$/.test(k)) { keys.add(k); e.preventDefault(); } else if (k === ' ') { app.setPaused(!app.paused); e.preventDefault(); } else if (k === 'home') { cam.follow = null; cam.home(); } });
  addEventListener('keyup', (e) => keys.delete(e.key.toLowerCase())); addEventListener('blur', () => { keys.clear(); pts.clear(); });
  let hoverAt = null, hoverT = 0;
  function handleKeys(dt) { if (!keys.size) return; const v = 520 * dt, g = cam.goal; if (keys.has('arrowleft')) pan(v, 0); if (keys.has('arrowright')) pan(-v, 0); if (keys.has('arrowup')) pan(0, v); if (keys.has('arrowdown')) pan(0, -v); if (keys.has('+') || keys.has('=')) g.d *= 1 - dt * 1.3; if (keys.has('-')) g.d *= 1 + dt * 1.3; if (keys.has('q') || keys.has('e')) cam.byHand = true; if (keys.has('q')) g.yaw += dt * 1.4; if (keys.has('e')) g.yaw -= dt * 1.4; cam.idle = 0; }
  addEventListener('resize', () => { renderer.setSize(innerWidth, innerHeight, false); cam.size(); ui.measure(); });
  canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); app.setPaused(true); });

  // ---- the loop ---------------------------------------------------------------------------------------------------
  let last = performance.now(), time = 0, slow = 0, seen = 0;
  function frame(nowMs) {
    const raw = Math.max(0, (nowMs - last) / 1000), real = Math.min(0.1, raw); last = nowMs; const dt = app.paused ? 0 : real; time += dt;
    if (dt) { app.hour = (app.hour + dt * 24 / 300) % 24; world.setHour(app.hour); ui.setHour(app.hour); }
    handleKeys(real); cam.update(real); world.update(dt, time); if (dt) sim.update(dt, time);
    hoverT -= real; if (hoverAt && hoverT <= 0 && !pts.size) { hoverT = 0.08; const i = world.pick(...ndc(hoverAt), people, false); app.hover = i >= 0 ? sim.agents[i] : null; canvas.classList.toggle('point', i >= 0); }
    renderer.render(world.scene, world.camera); ui.update(real);
    // On a slow machine draw fewer pixels rather than fewer frames.
    seen++; if (seen > 90 && raw < 0.5) { slow += (raw - slow) * 0.03; if (slow > 0.027 && ratio > 0.8) { ratio = Math.max(0.8, ratio * 0.82); renderer.setPixelRatio(ratio); slow = 0; seen = 0; } }
    if (seen === 3) hello.classList.add('gone');
    if (!app.manual) requestAnimationFrame(frame);
  }
  app.frame = frame; requestAnimationFrame((t) => { last = t; frame(t); });
}
boot();
