// How characters move and phone each other. Copied from the company town's sim.js (slots, walking, hopping, cars,
// jetpacks, gliders, phone calls) so both towns live the same way, and the company town stays untouched.
import * as THREE from 'three';
import { createNav } from '../../town/js/nav.js';
import { createTraffic } from '../../town/js/traffic.js';
import { createPlay } from '../../town/js/play.js';

const WALK = 2.7, RUN = 6.2, MAX_CALLS = 4;
const hypot = Math.hypot, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => t * t * (3 - 2 * t);
const wrapA = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** agents: the live list, shared with the caller and the traffic. */
export function createLife(world, agents, { random = Math.random, health, onCall = () => {} }) {
  const rnd = random, pick = (l) => l[Math.floor(rnd() * l.length)];
  let DT = 0.016, T = 0; const warming = false, calls = [], slots = new Map();
  const nav = createNav(world), traffic = createTraffic(world, agents);
  const log = () => {}, emit = () => {};
  // ---- slots, props, speech ----------------------------------------------------------------------
  function take(a, name, i = 0) { const k = name + ':' + i; if (slots.has(k)) return false; slots.set(k, a); a.held.set(k, name); counts[name] = (counts[name] || 0) + 1; return true; }
  const counts = {}; const count = (name) => counts[name] || 0;
  function drop(a, name, i = 0) { const k = name + ':' + i; if (slots.get(k) !== a) return; slots.delete(k); a.held.delete(k); counts[name]--; }
  function prop(a, p) { let ch = false; for (const k in p) if (!!a.props[k] !== p[k]) { a.props[k] = p[k]; ch = true; } if (ch) a.person.set(p); }
  function say(a, text, dur = 2, kind = 'talk') { a.say = { text, until: T + dur, kind, at: T }; }
  const pose = (a, p) => { a.stand = p; };
  const setHard = (a, v) => { a.hard = v; };
  const face = (a, x, z) => { a.faceTo = Math.atan2(x - a.pos.x, z - a.pos.z); };
  const burst = (x, y, z, kind) => { if (!warming) world.fx.burst(tmpV.set(x, y, z), kind); }; const tmpV = new THREE.Vector3();
  const yawOf = (o) => { o.getWorldDirection(tmpV); return Math.atan2(tmpV.x, tmpV.z); };

  function cleanup(a) {
    for (const [k, name] of a.held) { slots.delete(k); counts[name]--; } a.held.clear();
    prop(a, { file: false, phone: false, jetpack: false, glider: false, icecream: false });
    if (a.ride) { traffic.release(a.ride); a.ride = null; }
    if (a.call) endCall(a.call, true);
    a.follow = null; a.path = null; a.steer = null; a.look = null; a.faceTo = null; a.flip = 0; a.bank = 0; a.hard = false; a.wantStop = false; a.stand = 'idle'; a.person.talking = false; a.ghost = 0;
  }
  // Every behaviour runs inside this: however it ends, slots and props are given back.
  function* guarded(a, body) { try { yield* land(a); yield* body; } finally { cleanup(a); } }
  function run(a, body, { kind, label, max }) {
    if (a.gen) { const g = a.gen; a.gen = null; g.return(); }
    a.kind = kind; a.label = label; a.max = max; a.t = 0; a.gen = guarded(a, body);
  }

  // ---- moving ------------------------------------------------------------------------------------
  function* wait(s) { while (s > 0) { s -= DT; yield; } }
  function route(a, x, z, speed) { const p = nav.path(a.pos.x, a.pos.z, x, z); a.path = p; a.pi = 0; a.steer = null; a.spd = speed; a.bestD = 1e9; a.stuckT = 0; return !!p; }
  function steer(a, x, z, speed = WALK, flow = false) { if (x === null) { a.steer = null; return; } a.path = null; a.steer = a.steer || {}; a.steer.x = x; a.steer.z = z; a.steer.flow = flow; a.spd = speed; }
  function* goTo(a, x, z, { run: r = false, near = 0.45, max = 45 } = {}) {
    if (!route(a, x, z, r ? RUN * (a.bikeOn ? 1.15 : 0.92 + rnd() * 0.16) : WALK * (0.9 + rnd() * 0.25))) return false;
    a.stand = 'idle'; a.faceTo = null; const end = T + max;
    while (a.path) {
      if (a.wantStop && a.kind === 'play') { a.path = null; return false; }
      if (T > end) { a.path = null; health.replans++; return false; }
      const n = a.path.length; if (near > 0.45 && a.pi >= n - 2 && hypot(a.path[n - 2] - a.pos.x, a.path[n - 1] - a.pos.z) < near) a.path = null;
      yield;
    }
    return true;
  }
  // A little jump from here to a point, or onto something that moves (pass an Object3D as x).
  function* hop(a, x, y, z, { ry = null, dur = 0.5, h = 0.6, land: down = false } = {}) {
    a.mode = 'held'; a.follow = null; a.path = null; a.steer = null; a.vel.x = a.vel.z = 0; const x0 = a.pos.x, y0 = a.pos.y, z0 = a.pos.z, r0 = a.ry; a.faceTo = null; const o = x.isObject3D ? x : null; const old = a.stand; a.stand = 'jump';
    for (let t = 0; t < 1;) {
      t = Math.min(1, t + DT / dur); const e = ease(t); if (o) { o.getWorldPosition(tmpV); x = tmpV.x; y = tmpV.y; z = tmpV.z; }
      a.pos.set(x0 + (x - x0) * e, y0 + (y - y0) * e + Math.sin(t * Math.PI) * h, z0 + (z - z0) * e);
      const want = ry !== null ? ry : Math.atan2(x - x0, z - z0); a.ry = r0 + wrapA(want - r0) * Math.min(1, t * 1.6); if (t < 1) yield;
    }
    a.stand = old === 'jump' ? 'idle' : old; if (ry !== null) a.faceTo = ry; if (down) { a.mode = 'ground'; a.pos.y = 0; }
  }
  function* land(a) {
    a.follow = null; a.flip = 0; a.bank = 0;
    if (a.mode === 'ground' && a.pos.y < 0.05 && nav.free(a.pos.x, a.pos.z)) { a.pos.y = 0; return; }
    const p = nav.nearestFree(a.pos.x, a.pos.z, { road: a.mode === 'ground' }), d = hypot(p.x - a.pos.x, p.z - a.pos.z), high = a.pos.y > 5;
    if (high) a.stand = 'glide'; yield* hop(a, p.x, 0, p.z, { dur: high ? 1.6 : clamp(0.3 + d * 0.09, 0.35, 0.9), h: high ? 0 : 0.5, land: true });
    if (!high) burst(p.x, 0.1, p.z, 'dust');
  }
  function follow(a, obj, ry = null) { a.mode = 'held'; a.follow = obj; a.followRy = ry; a.faceTo = null; }

  function moveGround(a, dt) {
    let dx = 0, dz = 0, sp = 0, rem = 0; const p = a.path, s = a.steer;
    if (p) {
      const n = p.length; dx = p[a.pi] - a.pos.x; dz = p[a.pi + 1] - a.pos.z; let d = hypot(dx, dz); const last = a.pi >= n - 2;
      if (d < (last ? 0.32 : 0.7)) { if (last) { a.path = null; a.bestD = 1e9; return moveGround(a, dt); } a.pi += 2; a.bestD = 1e9; a.stuckT = 0; dx = p[a.pi] - a.pos.x; dz = p[a.pi + 1] - a.pos.z; d = hypot(dx, dz); }
      rem = d; sp = a.pi >= p.length - 2 ? Math.min(a.spd, Math.sqrt(2 * 9 * d) + 0.35) : a.spd; dx /= d || 1; dz /= d || 1;
      if (d < a.bestD - 0.25) { a.bestD = d; a.stuckT = 0; } else a.stuckT += dt;
      if (a.stuckT > 1.4) { // somebody is in the way: try another path, then squeeze through
        health.replans++; a.ghost = 1.6; a.stuckT = 0; a.bestD = 1e9; const q = nav.path(a.pos.x, a.pos.z, p[n - 2], p[n - 1]); if (q) { a.path = q; a.pi = 0; }
        if (rem < 1.1 && last) a.path = null;
      }
    } else if (s) { dx = s.x - a.pos.x; dz = s.z - a.pos.z; const d = hypot(dx, dz); if (d > 0.12) { sp = s.flow ? a.spd : Math.min(a.spd, Math.sqrt(2 * 12 * d)); dx /= d; dz /= d; } }
    let vx = dx * sp, vz = dz * sp; a.ghost -= dt;
    let px = 0, pz = 0;
    for (const o of agents) {
      if (o === a || o.mode !== 'ground') continue; const ex = a.pos.x - o.pos.x, ez = a.pos.z - o.pos.z, q = ex * ex + ez * ez; if (q > (o.def.star ? 14 : 4.4) || q === 0 || a.def.star && !o.def.star) continue;
      const d = Math.sqrt(q), near = a.ghost > 0 ? 0.6 : o.def.star && !a.def.star ? 3.6 : sp > 0.3 ? 2.1 : 1.25; if (d > near) continue; const f = (near - d) / near;
      if (sp > 0.3) { // step aside, always to the same hand, so two people never dance on the spot
        const fwd = -(ex * dx + ez * dz) / d; if (fwd > 0.1) { px += dz * f * sp * 1.1; pz -= dx * f * sp * 1.1; }
        px += ex / d * f * 2.2; pz += ez / d * f * 2.2;
      } else if (d < (o.def.star ? 3.2 : 1.15)) { px += ex / d * f * 1.6; pz += ez / d * f * 1.6; }
    }
    for (const c of traffic.cars) { // let cars pass, walk round parked ones
      const ex = a.pos.x - c.x, ez = a.pos.z - c.z; if (ex * ex + ez * ez > 90) continue; const s1 = Math.sin(c.ry), c1 = Math.cos(c.ry), f = ex * s1 + ez * c1, l = ex * c1 - ez * s1, al = Math.abs(l), sg = l < 0 ? -1 : 1;
      if (al > 3 || f < -3.4 || f > 3 + c.v * 0.6) continue; const into = (vx * c1 - vz * s1) * sg;
      if (al > 1.35 && into < 0 && (c.v > 0.7 || Math.abs(f) < 2.9)) { const cut = al < 2.1 ? 1 : 0.8; vx -= into * sg * c1 * cut; vz += into * sg * s1 * cut; a.stuckT = Math.min(a.stuckT, 1); if (c.v < 0.7) { vx -= s1 * 2.4; vz -= c1 * 2.4; } }
      else if (al <= 1.35 && Math.abs(f) < 2.8) { px += sg * c1 * 4; pz -= sg * s1 * 4; }
    }
    vx += px; vz += pz; const vm = hypot(vx, vz), cap = Math.max(sp * 1.1, 1.2); if (vm > cap) { vx *= cap / vm; vz *= cap / vm; }
    const k = Math.min(1, dt * 9); a.vel.x += (vx - a.vel.x) * k; a.vel.z += (vz - a.vel.z) * k;
    let v = hypot(a.vel.x, a.vel.z); if (sp === 0 && v < 0.12) { a.vel.x = a.vel.z = v = 0; }
    const ox = a.pos.x, oz = a.pos.z; let nx = ox + a.vel.x * dt, nz = oz + a.vel.z * dt;
    if (v > 0) {
      for (const o of world.obstacles) { const ex = nx - o.x, ez = nz - o.z, r = o.r + 0.36, q = ex * ex + ez * ez; if (q < r * r && q > 0) { const d = Math.sqrt(q); nx = o.x + ex / d * r; nz = o.z + ez / d * r; } }
      if (nav.free(ox, oz) && !nav.free(nx, nz)) { if (nav.free(nx, oz)) nz = oz; else if (nav.free(ox, nz)) nx = ox; else { nx = ox; nz = oz; } }
      a.pos.x = nx; a.pos.z = nz;
    }
    const real = dt > 0 ? hypot(nx - ox, nz - oz) / dt : 0; a.shown = a.shown === undefined ? real : a.shown + (real - a.shown) * Math.min(1, dt * 10);
    const moving = a.shown > 0.35 && (sp > 0 || a.shown > 0.8); let want = null;
    if (moving) want = Math.atan2(a.vel.x, a.vel.z); else if (a.faceTo !== null) want = a.faceTo;
    if (want !== null) { const d = wrapA(want - a.ry), m = dt * (moving ? 9 : 7); a.ry += clamp(d * Math.min(1, m), -dt * 11, dt * 11); }
    a.person.speed = a.shown; a.showPose = a.bikeOn ? 'drive' : moving ? (a.shown > 3.7 ? 'run' : 'walk') : a.stand;
  }

  // ---- cars, jetpacks, gliders ---------------------------------------------------------------------
  function* drive(a, to, secs) {
    const here = world.curbOf(a.pos.x, a.pos.z).s; let lane = -1, goal = null; // the tram has the other lane
    if (to) goal = world.curbOf(to.x, to.z).s;
    const p = traffic.pavement(here, lane, {}); if (!(yield* goTo(a, p.x, p.z, { run: !!to }))) return false;
    face(a, (world.loop(here, lane, p), p.x), p.z); pose(a, 'wave'); let c = null; const until = T + 7;
    while (!(c = traffic.call(here, lane, a.def.look.shirt))) { if (T > until || a.wantStop && !to) return false; yield* wait(0.3); }
    a.ride = c; const lim = T + 14; while (!traffic.arrived(c)) { if (T > lim) return false; yield; }
    setHard(a, true); pose(a, 'drive'); yield* hop(a, c.car.seat, 0, 0, { ry: c.ry, dur: 0.5, h: 1.2 }); follow(a, c.car.seat, 'car'); pose(a, 'drive'); a.label = to ? 'driving over' : 'out for a drive'; if (!to && rnd() < 0.7) say(a, pick(['Beep beep!', 'Sunday drive!', 'Hold on, tie!']), 1.6);
    const stopAt = () => { for (let k = 0; k < 40; k++) { const s = traffic.wrap(c.s + c.dir * (9 + k * 3)), q = traffic.pavement(s, lane, {}); if (nav.free(q.x, q.z)) return s; } return traffic.wrap(c.s + c.dir * 12); };
    if (to) { let s = goal; for (let k = 0; k < 14; k++) { const q = traffic.pavement(s, lane, {}); if (nav.free(q.x, q.z) && traffic.ahead(c.s, s, c.dir) > 5) break; s = traffic.wrap(s + c.dir * 2); } c.stop = s; }
    else { c.stop = null; const end = T + secs; while (T < end && !a.wantStop) yield; c.stop = stopAt(); }
    c.state = 'driving'; const lim2 = T + 60; while (!traffic.arrived(c)) { if (T > lim2) break; yield; }
    const q = nav.nearestFree(traffic.pavement(c.s, lane, p).x, p.z, { road: false }); yield* hop(a, q.x, 0, q.z, { dur: 0.55, h: 1.2, land: true }); setHard(a, false); pose(a, 'idle'); traffic.release(c); a.ride = null; return true;
  }
  const roofs = Object.values(world.buildings).map((b) => ({ x: b.x, z: b.z, y: b.roof ? b.roof.y : 9 }));
  function clearHeight(x0, z0, x1, z1) {
    let h = 9; const dx = x1 - x0, dz = z1 - z0, q = dx * dx + dz * dz || 1;
    for (const r of roofs) { const t = clamp(((r.x - x0) * dx + (r.z - z0) * dz) / q, 0, 1); if (hypot(x0 + dx * t - r.x, z0 + dz * t - r.z) < 11) h = Math.max(h, r.y + 3); }
    return h;
  }
  function* takeOff(a, kind) {
    const p = nav.nearestFree(a.pos.x, a.pos.z, { road: false }); if (hypot(p.x - a.pos.x, p.z - a.pos.z) > 0.6) yield* goTo(a, p.x, p.z);
    prop(a, { [kind]: true }); pose(a, 'cheer'); burst(a.pos.x, 0.4, a.pos.z, 'sparkle'); yield* wait(0.45); setHard(a, true); a.mode = 'air'; a.vel.x = a.vel.z = 0; a.faceTo = null; pose(a, kind === 'glider' ? 'glide' : 'fly'); burst(a.pos.x, 0.2, a.pos.z, 'dust');
  }
  function airTurn(a, nx, nz) { const vx = (nx - a.pos.x) / (DT || 1), vz = (nz - a.pos.z) / (DT || 1); if (hypot(vx, vz) > 1) { const d = wrapA(Math.atan2(vx, vz) - a.ry), s = clamp(d * 4, -2.6, 2.6); a.ry += s * DT; a.bank += (-s * 0.16 - a.bank) * Math.min(1, DT * 4); } }
  function* touchDown(a, kind) { a.pos.y = 0; a.mode = 'ground'; a.bank = 0; a.vel.x = a.vel.z = 0; a.shown = 0; prop(a, { [kind]: false }); setHard(a, false); pose(a, 'idle'); burst(a.pos.x, 0.1, a.pos.z, 'dust'); yield* wait(0.25); }
  function* flyTo(a, x, z, kind) {
    const e = nav.nearestFree(x, z, { road: false }); if (hypot(e.x - a.pos.x, e.z - a.pos.z) < 4) return yield* goTo(a, e.x, e.z);
    yield* takeOff(a, kind); const x0 = a.pos.x, z0 = a.pos.z, D = hypot(e.x - x0, e.z - z0), H = clearHeight(x0, z0, e.x, e.z) + (a.alt - 14) * 0.5, dur = 2.6 + D / (kind === 'glider' ? 9.5 : 12), curve = (rnd() - 0.5) * Math.min(10, D * 0.25), ux = (e.x - x0) / D, uz = (e.z - z0) / D;
    for (let t = 0; t < 1;) {
      t = Math.min(1, t + DT / dur); const lift = 1.3 / dur, u = ease(clamp((t - lift * 0.55) / (1 - lift * 1.25), 0, 1)), side = Math.sin(u * Math.PI) * curve;
      const up = kind === 'glider' ? ease(clamp(t / (lift * 1.25), 0, 1)) * (1 - 0.35 * u) : ease(clamp(t / (lift * 1.5), 0, 1)), down = ease(clamp((1 - t) / (lift * 1.5), 0, 1));
      const nx = x0 + ux * D * u - uz * side, nz = z0 + uz * D * u + ux * side; airTurn(a, nx, nz); a.pos.set(nx, H * Math.min(up, down) + Math.sin(T * 3 + a.alt) * 0.12 * down, nz); if (kind === 'jetpack' && !warming) world.fx.jet(a.pos); yield;
    }
    yield* touchDown(a, kind); return true;
  }
  function* flyLaps(a, kind, k) {
    yield* takeOff(a, kind); const H = 15 + k * 2.6, rx = 25 + k * 4, rz = 30 + k * 3, cz = 9, d = k % 2 ? -1 : 1; let y = 0, sp = 0, t = 0, ang = Math.atan2((a.pos.z - cz) / rz, a.pos.x / rx); const len = 17 + rnd() * 14, rate = (kind === 'glider' ? 9 : 12) / 28; let x = a.pos.x, z = a.pos.z; let shout = false;
    while (t < len && !a.wantStop) {
      t += DT; sp += (1 - sp) * DT * 0.8; y += (H - y) * Math.min(1, DT * 0.9); if (y > 5) ang += d * rate * sp * DT;
      const wob = 1 + Math.sin(t * 0.7) * 0.12, tx = Math.cos(ang) * rx * wob, tz = cz + Math.sin(ang) * rz * wob, dx = tx - x, dz = tz - z, l = hypot(dx, dz), m = Math.min(l, (y > 5 ? 13 : 0) * DT * sp); if (l > 0.001) { x += dx / l * m; z += dz / l * m; }
      airTurn(a, x, z); a.pos.set(x, y + Math.sin(t * 1.6) * 0.5 * Math.min(1, y / 8), z); if (kind === 'jetpack' && !warming) world.fx.jet(a.pos);
      if (!shout && t > 5) { shout = true; if (rnd() < 0.7) say(a, pick(['Woohoo!', 'Hello down there!', 'What a view!']), 1.8); } yield;
    }
    // Come down over the park, clear of the roofs.
    const e = play.randomPark(), x0 = a.pos.x, y0 = a.pos.y, z0 = a.pos.z, D = hypot(e.x - x0, e.z - z0), dur = 1.8 + D / 11;
    for (let q = 0; q < 1;) { q = Math.min(1, q + DT / dur); const u = ease(q), nx = x0 + (e.x - x0) * u, nz = z0 + (e.z - z0) * u; airTurn(a, nx, nz); a.pos.set(nx, y0 * (1 - q * q * (1.5 - 0.5 * q * q) * 1), nz); if (kind === 'jetpack' && !warming) world.fx.jet(a.pos); yield; }
    yield* touchDown(a, kind);
  }
  function* travel(a, x, z) {
    const d = hypot(x - a.pos.x, z - a.pos.z), r = rnd(), t = a.def.taste; let how = 'run';
    if (d > 26) how = r < 0.62 ? t : pick(['run', 'car', 'jetpack', 'glider']);
    if (how === 'car' && (traffic.cars.length >= 6)) how = 'run';
    a.how = how; if (how === 'car') { if (yield* drive(a, { x, z })) a.how = 'run'; }
    else if (how !== 'run') { const e = nav.nearestFree(x, z, { road: false }), k = rnd() * 6.28, q = nav.nearestFree(e.x + Math.cos(k) * 2, e.z + Math.sin(k) * 2, { road: false }); a.label = how === 'glider' ? 'gliding over' : 'jetting over'; yield* flyTo(a, q.x, q.z, how); }
    a.label = 'running over'; for (let k = 0; k < 3; k++) if (yield* goTo(a, x, z, { run: true, near: 0.6 })) return true;
    return false;
  }

  // ---- phone calls ----------------------------------------------------------------------------------
  // lines alternate caller, answerer, caller... `you` calls come from the person at the screen.
  function openCall(from, to, lines, { kind, job = null, then = null, first = 0 }) {
    const c = { from, to, lines, kind, job, then, first, i: -1, t: 0, phase: 'ring', done: false, failed: false, link: null, ready: false, at: T };
    calls.push(c); to.ringing = c; if (from) from.call = c;
    const col = from ? from.def.color : '#ff6f59';
    c.link = world.link(from ? (o) => from.person.headWorld(o) : (o) => o.copy(world.camera.position).lerp(to.pos, 0.35).setY(Math.max(12, world.camera.position.y * 0.6)), (o) => to.person.headWorld(o), col);
    onCall(c); return c;
  }
  function endCall(c, failed = false) {
    if (c.done) return; if (failed && !c.ready && c.kind === 'you') c.to.inbox.unshift({ job: c.job, i: c.i0, lines: c.lines }); c.done = true; c.failed = failed; if (failed) health.failedCalls++; c.link?.end(); const i = calls.indexOf(c); if (i >= 0) calls.splice(i, 1);
    for (const p of [c.from, c.to]) if (p) { if (p.call === c) p.call = null; if (p.ringing === c) p.ringing = null; p.person.talking = false; prop(p, { phone: false }); }
  }
  function updateCall(c, dt) {
    c.t += dt;
    if (c.phase === 'ring') { if (c.t > 1.1 && c.ready) { c.phase = 'talk'; c.t = 99; c.dur = 0; } else if (c.t > 45) endCall(c, true); return; }
    if (c.t < c.dur) { if (c.t > c.dur - 0.35) { if (c.from) c.from.person.talking = false; c.to.person.talking = false; } return; }
    c.i++; if (c.i >= c.lines.length) return endCall(c);
    const who = (c.i + c.first) % 2 === 0 ? c.from : c.to, text = c.lines[c.i]; c.t = 0; c.dur = 1.35 + text.length * 0.034; c.speaker = who;
    // Each line stays up into the reply, so both ends of a call can be read together.
    if (who) say(who, text, c.dur + 1.3, 'phone'); else c.to.say = { text, until: T + c.dur + 1.3, kind: 'you', at: T };
    if (c.from) c.from.person.talking = who === c.from; c.to.person.talking = who === c.to;
  }
  const canRing = (b, by) => b.kind === 'play' && !b.locked && !b.party && !b.call && !b.ringing && !b.job && (!b.reserved || b.reserved === by);
  function* phoneOut(a, b, lines, opts) {
    const until = T + (opts.kind === 'job' ? 150 : 9); let waited = 0; a.t = 0;
    while (!canRing(b, a) || calls.length >= MAX_CALLS) { if (T > until) return null; if (!b.reserved && opts.kind === 'job') b.reserved = a; waited += DT; pose(a, 'think'); if (waited > 2 && waited - DT <= 2 && opts.kind === 'job') say(a, `${b.def.name} is busy, one moment.`, 2, 'soft'); yield; }
    if (nav.onRoad(a.pos.x, a.pos.z)) { const p = nav.nearestFree(a.pos.x, a.pos.z, { road: false }); yield* goTo(a, p.x, p.z, { run: true }); if (!canRing(b, a)) return yield* phoneOut(a, b, lines, opts); }
    a.t = 0; b.reserved = null; prop(a, { phone: true }); pose(a, 'phone'); const c = openCall(a, b, lines, opts); if (a.def.role === 'boss') say(a, `Calling ${b.def.name}…`, 3, 'phone'); if (opts.job) log(a, `Phoned ${b.def.name} about “${opts.job.title}”.`);
    while (!c.done) { a.look = b; face(a, b.pos.x, b.pos.z); yield; }
    prop(a, { phone: false }); a.look = null; pose(a, 'idle'); if (c.failed && !c.ready && opts.kind === 'job') return yield* phoneOut(a, b, lines, opts); return c;
  }
  // The one called: startled, steps off the road, phone up, talks; then `then` says what happens next.
  function* answer(b, c) {
    b.call = c; b.ringing = null; pose(b, 'startled'); if (c.from) face(b, c.from.pos.x, c.from.pos.z); say(b, pick(['Oh! My phone!', 'Ring ring!', 'Oh, for me?']), 0.9, 'soft'); yield* wait(0.6);
    if (nav.onRoad(b.pos.x, b.pos.z)) { const p = nav.nearestFree(b.pos.x, b.pos.z, { road: false }); yield* goTo(b, p.x, p.z, { run: true }); }
    prop(b, { phone: true }); pose(b, 'phone'); yield* wait(0.25); c.ready = true;
    while (!c.done) { if (c.from) { b.look = c.from; face(b, c.from.pos.x, c.from.pos.z); } else { b.look = { pos: world.camera.position }; face(b, world.camera.position.x, world.camera.position.z); } yield; }
    prop(b, { phone: false }); b.look = null; pose(b, 'idle'); if (c.then) yield* c.then(b, c);
  }

  const play = createPlay({ world, nav, traffic, rnd, pick, wait, goTo, hop, land, face, take, drop, count, say, prop, pose, setHard, steer, route, follow, burst, yawOf, drive, flyLaps, dt: () => DT, time: () => T, vec: () => new THREE.Vector3() });
  const lastBusy = {};
  /** One frame for everybody. idle(a) starts the next thing for someone with nothing to do. */
  function frame(dt, idle) {
    DT = clamp(dt, 0, 0.1); T += DT; if (DT <= 0) return;
    traffic.update(DT);
    for (let i = calls.length - 1; i >= 0; i--) if (calls[i]) updateCall(calls[i], DT);
    play.machines(DT);
    for (const a of agents) {
      a.t += DT;
      if (a.t > a.max && a.gen) { // watchdog: nothing may run for ever
        if (a.kind === 'play' && !a.wantStop) { a.wantStop = true; a.max += 12; if (!a.hard) { health.stuck.push(`${a.id}: ${a.label}`); a.gen.return(); a.gen = null; } }
        else { health.stuck.push(`${a.id}: ${a.kind} ${a.label}`); a.gen.return(); a.gen = null; }
      }
      if (a.gen) { let r; try { r = a.gen.next(); } catch (err) { health.stuck.push(`${a.id}: ${a.label}: ${err.message}`); console.error(err); r = { done: true }; cleanup(a); } if (r.done) a.gen = null; }
      if (!a.gen) idle(a);
      if (!a.gen && a.gone) continue;
      if (a.follow) { a.follow.getWorldPosition(a.pos); const want = a.followRy === 'car' ? a.ride?.ry ?? a.ry : a.followRy ?? yawOf(a.follow); a.ry += wrapA(want - a.ry) * Math.min(1, DT * 14); }
      if (a.mode === 'ground') moveGround(a, DT); else { a.showPose = a.stand; a.person.speed = 0; if (a.mode === 'held' && !a.follow && a.faceTo !== null) a.ry += wrapA(a.faceTo - a.ry) * Math.min(1, DT * 8); }
      if (a.say && T > a.say.until) a.say = null;
      const r = a.person.root; r.rotation.set(a.flip, a.ry, a.bank); if (a.flip) { const h = 1.35; r.position.y += h * (1 - Math.cos(a.flip)); r.position.x -= Math.sin(a.flip) * h * Math.sin(a.ry); r.position.z -= Math.sin(a.flip) * h * Math.cos(a.ry); }
      a.person.pose = a.showPose || 'idle'; if (a.look) { if (a.look.person) a.look.person.headWorld(a.lookV); else a.lookV.copy(a.look.pos); a.person.look = a.lookV; } else a.person.look = null;
      a.person.update(DT, T);
    }
  }
  /** A character record round an already made person. */
  function agent(id, def, person) {
    world.scene.add(person.root); person.root.rotation.order = 'YXZ';
    return { id, def, person, pos: person.root.position, ry: rnd() * 6.28, vel: { x: 0, z: 0 }, mode: 'ground', stand: 'idle', path: null, pi: 0, steer: null, faceTo: null, spd: WALK, look: null,
      flip: 0, bank: 0, held: new Map(), props: {}, gen: null, kind: 'none', label: 'looking around', t: 0, max: 60, hard: false, wantStop: false, ghost: 0, stuckT: 0, bestD: 1e9,
      job: null, call: null, ringing: null, reserved: null, inbox: [], recent: [], prefer: null, say: null, alt: 14 + (agents.length % 5) * 1.1, lookV: new THREE.Vector3() };
  }
  const stop = (a) => { if (a.gen) { const g = a.gen; a.gen = null; g.return(); } };
  return { frame, agent, run, stop, wait, goTo, hop, land, travel, flyTo, drive, say, prop, pose, face, burst, openCall, endCall, answer, take, drop, play, nav, traffic, calls, get time() { return T; }, get dt() { return DT; }, rnd, pick };
}
