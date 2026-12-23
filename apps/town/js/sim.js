// The life of the town. Each agent runs one script (a generator) at a time; every frame advances it once.
// Nothing here is real work: until a live feed calls applyEvent(), all jobs are made up.
import * as THREE from 'three';
import { createPerson } from './people.js';
import { AGENTS, DOMAINS, TEMPLATES, CLIENTS, YES, PHONE_CHATS, LINKS, STARS, fill } from './data.js';
import { HOMES, WORKSHOP } from './layout.js';
import { createNav } from './nav.js';
import { createTraffic } from './traffic.js';
import { createPlay } from './play.js';
import { createRoles } from './roles.js';

const WALK = 2.7, RUN = 6.2, MAX_CARDS = 3, MAX_CALLS = 4;
const NEEDS_OK = /\b(send|sent|sending|email|e-mail|mail|message|text|whatsapp|publish|post|pay|reply|call|invoice|remind|tell (the|our|a) (customer|client))/i;
const hypot = Math.hypot, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => t * t * (3 - 2 * t);
const wrapA = (a) => Math.atan2(Math.sin(a), Math.cos(a));

export function createSim(world, { onEvent = () => {}, random = Math.random } = {}) {
  const rnd = random, pick = (l) => l[Math.floor(rnd() * l.length)];
  let DT = 0.016, T = 0, warming = false, live = false, jobNo = 0;
  const agents = [], byId = {}, jobs = [], calls = [], slots = new Map();
  const health = { stuck: [], failedCalls: 0, replans: 0 };
  const emit = (type, data) => { if (!warming) onEvent({ type, ...data }); };
  const nav = createNav(world), traffic = createTraffic(world, agents);

  // ---- agents ----------------------------------------------------------------------------------
  for (const def of AGENTS) {
    const person = createPerson({ role: def.role, ...def.look }); world.scene.add(person.root); person.root.rotation.order = 'YXZ';
    const a = { id: def.id, def, person, pos: person.root.position, ry: rnd() * 6.28, vel: { x: 0, z: 0 }, mode: 'ground', stand: 'idle', path: null, pi: 0, steer: null, faceTo: null, spd: WALK, look: null,
      flip: 0, bank: 0, held: new Map(), props: {}, gen: null, kind: 'none', label: 'looking around', t: 0, max: 60, hard: false, wantStop: false, ghost: 0, stuckT: 0, bestD: 1e9,
      job: null, step: null, call: null, ringing: null, reserved: null, inbox: [], recent: [], prefer: null, say: null, log: [], alt: 14 + (agents.length % 5) * 1.1, lookV: new THREE.Vector3() };
    def.star = STARS.find((s) => s.id === def.id) || null; agents.push(a); byId[def.id] = a;
  }
  const people = agents.map((a) => a.person);
  const other = (o) => (typeof o === 'string' ? byId[o] : o);
  const log = (a, text) => { a.log.push({ t: T, text }); if (a.log.length > 30) a.log.shift(); };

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
    const here = world.curbOf(a.pos.x, a.pos.z).s; let lane = rnd() < 0.5 ? 1 : -1, goal = null;
    if (to) { goal = world.curbOf(to.x, to.z).s; const up = traffic.ahead(here, goal, 1) < traffic.L / 2 ? 1 : -1; lane = traffic.dirOf[1] === up ? 1 : -1; }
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
    const col = from ? DOMAINS[from.def.home].color : '#ff6f59';
    c.link = world.link(from ? (o) => from.person.headWorld(o) : (o) => o.copy(world.camera.position).lerp(to.pos, 0.35).setY(Math.max(12, world.camera.position.y * 0.6)), (o) => to.person.headWorld(o), col);
    emit('call', { call: c }); return c;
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

  // ---- jobs -----------------------------------------------------------------------------------------
  const running = () => jobs.filter((j) => j.status === 'running');
  const okLoad = () => jobs.filter((j) => j.needsOk && !j.approved && !j.custom && (j.status === 'running' || j.status === 'waiting' || j.status === 'held')).length;
  function makeJob(tpl, extra = {}) {
    const v = { client: pick(CLIENTS), n: 2 + Math.floor(rnd() * 4), m: 8 + Math.floor(rnd() * 11) }, f = (s) => (s ? fill(s, v) : s);
    const steps = tpl.steps.map((s) => ({ ...s, label: f(s.label), doing: f(s.doing), state: 'next', progress: 0, kind: 'work' }));
    if (tpl.needsOk) steps.push({ kind: 'ok', agent: null, label: 'Your OK', state: 'next', progress: 0 }, { kind: 'send', agent: tpl.okBy, label: tpl.sendLabel || 'Send it (pretend)', doing: tpl.sendDoing || 'sending it, only pretend: this is a demo', secs: 7, state: 'next', progress: 0, thoughts: [tpl.sendLabel ? 'Undo is ready' : 'Pretend send!'] });
    const j = { id: 'job' + ++jobNo, tpl: tpl.id, title: f(tpl.title), domain: tpl.domain, why: f(tpl.why), result: f(tpl.result), needsOk: f(tpl.needsOk) || null, preview: f(tpl.preview), report: tpl.report, vars: v, steps, status: 'running', approved: false, custom: false, from: null, created: T, demo: true, ...extra };
    jobs.push(j); if (jobs.length > 60) { const i = jobs.findIndex((x) => x.status === 'done' || x.status === 'declined'); if (i >= 0) jobs.splice(i, 1); } emit('job', { job: j }); return j;
  }
  const lines = (j, list, me, you) => list.map((l) => fill(l, { ...j.vars, me: me.def.name, you: you.def.name }));
  const askLines = (j, s, me) => [...lines(j, pick(s.ask), me, byId[s.agent]), pick(YES)];
  const endJob = (a) => { a.job = null; a.step = null; prop(a, { file: false }); };

  function* giveStep(a, j, i) { const s = j.steps[i], b = byId[s.agent]; return yield* phoneOut(a, b, askLines(j, s, a), { kind: 'job', job: j, then: (w) => doStep(w, j, i) }); }

  function freeSeat(a, j) {
    if (a.def.role === 'boss' && world.bossSpot) return { s: norm(world.bossSpot), b: 'townhall' };
    if (a.def.role === 'manager' && world.managerSpot) return { s: norm(world.managerSpot), b: 'townhall' };
    const b = world.buildings[a.def.home], o = Math.floor(rnd() * b.seats.length);
    for (let k = 0; k < b.seats.length; k++) { const i = (k + o) % b.seats.length; if (take(a, 'seat-' + b.id, i)) return { s: norm(b.seats[i]), b: b.id }; }
    return null;
  }
  const norm = (s) => ({ pos: s.pos || s, ry: s.ry || 0 });
  function* sitAtDesk(a) {
    let q = freeSeat(a); const lim = T + 60; while (!q) { pose(a, 'think'); if (T > lim) return null; yield* wait(0.5); q = freeSeat(a); }
    const p = q.s.pos, e = nav.nearestFree(p.x - Math.sin(q.s.ry) * 0.4, p.z - Math.cos(q.s.ry) * 0.4, { road: false }); yield* travel(a, e.x, e.z);
    yield* hop(a, p.x, p.y, p.z, { ry: q.s.ry, dur: clamp(0.3 + hypot(p.x - a.pos.x, p.z - a.pos.z) * 0.1, 0.4, 0.8), h: 0.5 }); a.desk = q.b; return q;
  }
  function* doStep(a, j, i) {
    const s = j.steps[i]; a.kind = 'work'; a.max = 170; a.t = 0; a.job = j; a.step = s; s.state = 'now'; s.started = T; a.recent.length = 0; prop(a, { file: true }); burst(a.pos.x, 1.8, a.pos.z, 'sparkle'); pose(a, 'cheer'); a.label = 'picking up the file'; log(a, `Took on “${s.label}” for “${j.title}”.`); emit('start', { job: j, agent: a, step: s }); yield* wait(0.45);
    const q = yield* sitAtDesk(a); a.label = s.doing; pose(a, 'type'); let nextThought = 2.5 + rnd() * 3, mood = 3 + rnd() * 3;
    while (s.progress < 1) {
      if (s.external) { if (s.externalDone) s.progress = 1; } else s.progress = Math.min(1, s.progress + DT / (s.secs * 1.8));
      nextThought -= DT; mood -= DT; if (mood < 0) { pose(a, a.stand === 'type' ? 'think' : 'type'); mood = a.stand === 'type' ? 4 + rnd() * 4 : 1.4; }
      if (nextThought < 0 && s.progress < 0.9) { nextThought = 7 + rnd() * 6; if (s.thoughts?.length) say(a, fill(pick(s.thoughts), j.vars), 2.2, 'thought'); }
      if (s.external) a.t = 0; yield;
    }
    s.state = 'done'; a.label = 'finishing up'; log(a, j.custom ? `Finished “${j.title}”. This is a demo, so no real work was done.` : `Finished “${s.label}” for “${j.title}” (demo).`); emit('done', { job: j, agent: a, step: s });
    if (a.desk) burst(a.pos.x, 2.6, a.pos.z, 'sparkle'); a.desk = null; yield* land(a); yield* handOver(a, j, i);
  }
  function* handOver(a, j, i) {
    const n = j.steps[i + 1];
    if (n && n.kind === 'work') { a.label = `phoning ${byId[n.agent].def.name}`; if (n.agent === a.id) { endJob(a); return yield* doStep(a, j, i + 1); } const c = yield* giveStep(a, j, i + 1); if (!c) { health.stuck.push(`no answer from ${n.agent} for ${j.title}`); j.status = 'done'; } endJob(a); return yield* cheer(a, 0.8); }
    if (n && n.kind === 'ok') { n.state = 'now'; j.status = 'held'; j.heldBy = a.id; promote(); }
    else finish(j);
    if (j.from === 'you') { a.label = 'telling you it is done'; face(a, world.camera.position.x, world.camera.position.z); a.look = { pos: world.camera.position }; pose(a, 'wave'); say(a, n ? 'Ready! I need your OK first.' : 'All done! (Just a demo.)', 3, 'you-reply'); yield* wait(2.4); }
    else { const b = [byId.boss, byId.maya].filter((x) => x !== a && canRing(x, a))[0]; if (b && j.report?.length && calls.length < MAX_CALLS && !live) { a.label = `reporting to ${b.def.name}`; yield* phoneOut(a, b, lines(j, pick(j.report), b, a), { kind: 'report', job: j }); } }
    endJob(a); yield* cheer(a, 1.4, !n);
  }
  function* cheer(a, secs, big = false) { a.label = 'celebrating'; pose(a, 'cheer'); if (big) burst(a.pos.x, 2.8, a.pos.z, 'confetti'); yield* wait(secs); }
  function finish(j) { j.status = 'done'; j.finished = T; roles.finished(j); emit('finished', { job: j }); }
  function promote() {
    let n = jobs.filter((j) => j.status === 'waiting').length;
    // the Advisor's idea never takes the place of something that needs an answer
    if (n >= MAX_CARDS && jobs.some((j) => j.status === 'held')) { const t = jobs.find((j) => j.tip && j.status === 'waiting'); if (t) { t.status = 'done'; t.dropped = true; n--; } }
    for (const j of jobs) if (j.status === 'held' && n < MAX_CARDS) { j.status = 'waiting'; j.waitingSince = T; n++; emit('waiting', { job: j }); }
  }
  const waitingJobs = () => jobs.filter((j) => j.status === 'waiting');
  // Only the person's click comes here. Nothing in the simulation calls approve().
  function approve(id) {
    const j = jobs.find((x) => x.id === id); if (!j || j.status !== 'waiting' || j.tip || j.question) return false; const k = j.steps.findIndex((s) => s.kind === 'ok'); j.steps[k].state = 'done'; j.approved = true; promote2(j);
    if (j.liveId) { finish(j); emit('approve', { job: j, liveId: j.liveId }); return true; }
    const s = j.steps[k + 1], a = byId[s.agent]; log(a, `You said OK to “${j.needsOk}”.`); a.inbox.push({ job: j, i: k + 1, lines: [`You have my OK for “${short(j.title)}”.`, pick(['Hooray! Going now.', 'Thank you! On it.', 'Perfect, off I go!'])] }); emit('approved', { job: j }); return true;
  }
  function decline(id) {
    const j = jobs.find((x) => x.id === id); if (!j || j.status !== 'waiting') return false; j.status = 'declined'; j.finished = T;
    if (j.tip || j.question) { j.dropped = true; promote(); if (j.liveId) emit('decline', { job: j, liveId: j.liveId }); emit('declined', { job: j }); return true; }
    const s = j.steps.find((x) => x.kind === 'ok'); s.state = 'declined'; s.label = 'You said not now'; const a = byId[j.heldBy]; if (a) log(a, `You said “not now” to “${j.needsOk}”. Nothing was sent.`); promote(); if (j.liveId) emit('decline', { job: j, liveId: j.liveId }); emit('declined', { job: j }); return true;
  }
  function promote2(j) { j.status = 'running'; promote(); }
  const short = (s) => (s.length > 34 ? s.slice(0, 32).trimEnd() + '…' : s);

  function assign(target, text) {
    text = String(text || '').replace(/\s+/g, ' ').trim().slice(0, 160); if (!text) return { ok: false, message: 'Tell me what you would like done.' };
    let a = byId[target], domain = a ? a.def.home : target; if (!DOMAINS[domain]) return { ok: false, message: 'I do not know who that is.' };
    const team = agents.filter((x) => x.def.home === domain), words = text.toLowerCase();
    if (!a) { const score = (x) => (x.def.good.split(' ').filter((w) => w.length > 2 && words.includes(w)).length * 2 + (x.id === DOMAINS[domain].lead ? 1 : 0) - (x.job ? 3 : 0) - x.inbox.length * 2); a = team.filter((x) => x.def.role !== 'boss').sort((x, y) => score(y) - score(x))[0]; }
    if (a.inbox.length >= 3) return { ok: false, agent: a.id, message: `${a.def.name} already has three things from you in line. Try someone else, or wait a moment.` };
    const ok = NEEDS_OK.test(text), title = text[0].toUpperCase() + text.slice(1), checker = target === domain && ['finance', 'sales', 'reports', 'townhall'].includes(domain) ? { finance: 'victor', sales: 'rita', reports: 'quinn', townhall: 'vera' }[domain] : null;
    const steps = [{ agent: a.id, label: 'Do the work', doing: `working on “${short(title)}”`, secs: 18, thoughts: ['Good question', 'Nearly there', 'Let me see…'] }];
    if (checker && checker !== a.id) steps.push({ agent: checker, label: 'Check it', doing: 'checking it carefully', secs: 11, ask: [['{you}, a request from the top.', 'From the person?', 'The very one. Check my work?']], thoughts: ['Looks right', 'One more look'] });
    const j = makeJob({ id: 'custom', title, domain, why: 'You asked for it.', result: 'A pretend result: this town is a demo.', needsOk: ok ? title : null, okBy: a.id, preview: `Demo only: no real text was written. In a connected town, the draft for “${title}” would be shown here.`, steps }, { custom: true, from: 'you' });
    log(a, `You asked: “${title}”. (Demo: ${a.def.name} will act it out, no real work is done.)`);
    a.inbox.push({ job: j, i: 0, lines: [`${a.def.name}, ${text.length < 60 ? lower(text) : short(lower(text))}`, 'Of course. ' + pick(YES)] }); const busy = !!(a.job || a.call || a.ringing || a.reserved);
    return { ok: true, agent: a.id, job: j.id, queued: busy, needsOk: ok, message: `${a.def.name} ${busy ? 'will start as soon as the current job is done' : 'is picking up the phone now'}.${ok ? ' It will stop and wait for your OK before anything would go out.' : ''}` };
  }
  const lower = (s) => (/^[A-Z][a-z]/.test(s) ? s[0].toLowerCase() + s.slice(1) : s);

  // ---- the boss, the manager and the pace of the day ----------------------------------------------------
  function* commission(a, j) {
    a.label = 'handing out work'; const s0 = j.steps[0], w = byId[s0.agent]; const viaMaya = a.id === 'boss' && w.id !== 'maya' && canRing(byId.maya, a) && rnd() < 0.45;
    if (viaMaya) {
      const l = pick([['{you}, a job for the team.', 'I am all ears.', `“${short(j.title)}”. Who fits?`], ['{you}, are you there?', 'Always, boss.', `We need “${short(j.title)}”.`], ['Can we get this moving?', 'Which one?', `“${short(j.title)}”, please.`]]);
      j.steps.unshift({ kind: 'plan', agent: 'maya', label: 'Hand out the work', doing: 'finding the right person', state: 'next', progress: 0 });
      const c = yield* phoneOut(a, byId.maya, [...lines(j, l, a, byId.maya), pick(['I know just who!', 'Leave it with me!', 'I will call them now!'])], { kind: 'job', job: j, then: (m) => relay(m, j) }); if (!c) { j.steps.shift(); j.status = 'done'; j.dropped = true; }
    } else { const c = yield* giveStep(a, j, 0); if (!c) { j.status = 'done'; j.dropped = true; } }
    pose(a, 'idle'); yield* wait(0.4);
  }
  function* relay(m, j) {
    const s = j.steps[0]; m.kind = 'work'; m.max = 170; m.t = 0; m.job = j; m.step = s; s.state = 'now'; emit('start', { job: j, agent: m, step: s }); prop(m, { file: true }); m.label = 'finding the right person'; burst(m.pos.x, 1.8, m.pos.z, 'sparkle'); pose(m, 'think'); yield* wait(1.2); s.progress = 1; s.state = 'done'; const c = yield* giveStep(m, j, 1); if (!c) { j.status = 'done'; j.dropped = true; } endJob(m); yield* cheer(m, 0.7);
  }
  function* social(a, b) {
    const c = yield* phoneOut(a, b, pick(PHONE_CHATS), { kind: 'social' }); if (c && !c.failed) { if (rnd() < 0.5) b.prefer = a.recent[a.recent.length - 1]; pose(a, 'cheer'); yield* wait(0.5); }
  }
  const idle = (a) => a.kind === 'play' && !a.locked && !a.job && !a.call && !a.ringing && !a.reserved && !a.hard && !a.inbox.length;
  const day = { job: 0.5, chat: 3, target: 10, retarget: 0 };
  function direct(dt) {
    day.job -= dt; day.chat -= dt; day.retarget -= dt; if (day.retarget < 0) { day.retarget = 25 + rnd() * 20; day.target = 10 + Math.floor(rnd() * 3); }
    if (!live && day.job <= 0 && calls.length < MAX_CALLS) {
      const act = running(), busy = agents.filter((a) => a.job).length;
      if (act.filter((j) => !j.queued && !j.duty).length < day.target && busy < 12) {
        day.job = sendWork([byId.boss, byId.maya].filter((x) => idle(x) && !(day.hold && x === byId.boss)).sort(() => rnd() - 0.6)) ? 2.5 + rnd() * 2.5 : 0.6;
      } else day.job = 1;
    }
    if (day.chat <= 0) {
      day.chat = 1.2; if (calls.length < (day.more ? 3 : 2)) {
        const l = agents.filter((a) => idle(a) && a.t > 5 && a.def.role === 'worker' && a.recent[a.recent.length - 1] !== 'nap'); if (l.length > 3) { const a = pick(l), far = l.filter((b) => b !== a && hypot(b.pos.x - a.pos.x, b.pos.z - a.pos.z) > 11); if (far.length) { run(a, social(a, pick(far)), { kind: 'chat', label: 'phoning a friend', max: 80 }); day.more = rnd() < 0.4; } }
      }
    }
  }
  // Somebody in charge (the first of `callers` who is not in the job themselves) starts a fresh made-up job.
  function sendWork(callers) {
    const act = running(), cast = new Set(); for (const j of act) for (const s of j.steps) if (s.agent && s.state !== 'done') cast.add(s.agent); for (const a of agents) if (a.inbox.length) cast.add(a.id);
    const recent = jobs.slice(-6).map((j) => j.tpl), okFull = okLoad() >= MAX_CARDS;
    const list = TEMPLATES.filter((t) => !(okFull && t.needsOk) && !t.steps.some((s) => cast.has(s.agent) || byId[s.agent].job) && !act.some((j) => j.tpl === t.id));
    const fresh = list.filter((t) => !recent.includes(t.id)), t = pick(fresh.length ? fresh : list), from = t && callers.find((x) => !t.steps.some((s) => s.agent === x.id));
    if (!from) return false; const j = makeJob(t, { from: from.id }); run(from, commission(from, j), { kind: 'boss', label: 'handing out work', max: 200 }); return true;
  }
  // The first thing a visitor sees: someone racing over with a file, someone in the air, and the boss on the phone.
  function stageOpening() {
    const quiet = (s) => { warming = true; for (let t = 0; t < s; t += 0.08) update(0.08, T); warming = false; };
    const runner = () => agents.some((a) => a.props.file && a.mode === 'ground' && a.path && a.label === 'running over' && hypot(a.path[a.path.length - 2] - a.pos.x, a.path[a.path.length - 1] - a.pos.z) > 20);
    const flyer = () => { if (agents.some((x) => x.mode === 'air' && x.kind === 'play')) return; const a = agents.filter((x) => idle(x) && x.def.role === 'worker' && x.mode === 'ground').sort((p, q) => hypot(p.pos.x, p.pos.z - 8) - hypot(q.pos.x, q.pos.z - 8))[0]; if (a) run(a, play.acts.jet.run(a), { kind: 'play', label: play.acts.jet.label, max: play.acts.jet.max }); };
    day.hold = true; // the boss saves a call for the opening
    for (let k = 0; k < 160; k++) { flyer(); quiet(0.5); if (runner() && calls.length < MAX_CALLS - 1 && idle(byId.boss) && sendWork([byId.boss])) break; }
    day.hold = false; if (byId.boss.call === null && idle(byId.boss)) sendWork([byId.boss]); quiet(1.2);
    day.job = 5; quiet(0.25);
    for (const a of agents) if (a.def.star) { if (a.gen) { const g = a.gen; a.gen = null; g.return(); } a.job = a.step = a.desk = null; a.inbox.length = 0; a.mode = 'ground'; a.pos.set(HOMES[a.id].x, 0, HOMES[a.id].z); a.ry = 0; a.vel.x = a.vel.z = 0; a.say = null; nextThing(a); }
    roles.settle(); for (const a of agents) a.person.update(0.05, T);
  }
  const roles = createRoles({ world, agents, byId, jobs, nav, rnd, pick, wait, goTo, say, prop, pose, face, run, idle, log, emit, promote, makeJob, burst, time: () => T, dt: () => DT, live: () => live });
  const play = createPlay({ world, nav, traffic, rnd, pick, wait, goTo, hop, land, face, take, drop, count, say, prop, pose, setHard, steer, route, follow, burst, yawOf, drive, flyLaps, dt: () => DT, time: () => T, vec: () => new THREE.Vector3() });

  function nextThing(a) {
    if (a.ringing) { const c = a.ringing; return run(a, answer(a, c), { kind: 'answer', label: 'answering the phone', max: 90 }); }
    if (a.party) { const p = a.party; a.party = null; return run(a, p(a), { kind: 'play', label: 'at the party', max: 70 }); }
    if (a.def.star) return run(a, roles.home(a), { kind: 'play', label: 'going back to its place', max: 120 });
    const x = play.choose(a); a.prefer = null; a.recent.push(x.key2 || x.key); if (a.recent.length > 3) a.recent.shift(); run(a, x.run(a), { kind: 'play', label: x.label, max: x.max * 1.3 + 15 }); // walks are longer in a bigger town
  }
  function ringFromYou(a) { const q = a.inbox.shift(); const c = openCall(null, a, q.lines, { kind: 'you', job: q.job, then: (w) => doStep(w, q.job, q.i) }); c.i0 = q.i; }

  function gather(where = 'stage') {
    const list = agents.filter((a) => a.kind === 'play' && !a.job && !a.call && !a.ringing); const s = ctxStage(); let n = 0;
    for (const a of list) { const spot = n < world.play.stage.spots.length ? n : -1, ring = Math.floor(n / 7), ang = (n % 7 - 3) * 0.44, r = 5 + ring * 1.9, x = s.x + Math.sin(ang) * r, z = s.z + s.dirz * Math.cos(ang) * r; n++; a.party = (w) => party(w, x, z, s, spot); a.wantStop = true; if (!a.hard) { const p = a.party; a.party = null; run(a, p(a), { kind: 'play', label: 'at the party', max: 70 }); } }
    return n;
  }
  const ctxStage = () => play.stage();
  function* party(a, x, z, s, spot) { yield* wait(rnd() * 0.8); say(a, pick(['Party!', 'Coming!', 'Wait for me!']), 1.4); yield* goTo(a, x, z, { run: true, near: 0.8 }); face(a, s.x, s.z); if (spot >= 0 && take(a, 'dance', spot)) { const o = world.play.stage.spots[spot], p = o.isObject3D ? o.getWorldPosition(new THREE.Vector3()) : o.pos || o; yield* hop(a, p.x, p.y, p.z, { ry: s.dirz > 0 ? 0 : Math.PI, dur: 0.6, h: 1 }); } const end = T + 16 + rnd() * 6; let k = 0; while (T < end && !a.wantStop) { pose(a, k++ % 3 === 2 ? 'cheer' : 'dance'); if (rnd() < 0.3) burst(a.pos.x, 2.8, a.pos.z, 'notes'); yield* wait(2.4); } }

  // ---- live feed -----------------------------------------------------------------------------------------
  // See README.md. The first event switches the made-up jobs off.
  function applyEvent(e) {
    if (!e || typeof e !== 'object') return false;
    const news = NEWS[e.type]; if (news) { if (!live) { const ok = news.check(e); if (!ok) return false; goLive(); } return news.check(e) ? (news.run(e), true) : false; }
    const a = other(findAgent(e.agent || e.to)); if (!a && e.type !== 'waiting') return false;
    if (!live) goLive();
    const str = (v, n = 90) => String(v ?? '').slice(0, n);
    let j = e.job ? jobs.find((x) => x.liveId === String(e.job)) : null; const need = () => j || (j = makeJob({ id: 'live', title: str(e.title) || 'Work', domain: a ? a.def.home : 'townhall', why: str(e.why, 160) || 'It came from your workforce.', result: '', steps: [] }, { liveId: String(e.job || 'live-' + (jobNo + 1)), demo: false, from: findAgent(e.from) || null }));
    const stepFor = () => { need(); let s = [...j.steps].reverse().find((x) => x.agent === a.id && x.state !== 'done'); if (!s) { s = { kind: 'work', agent: a.id, label: str(e.label) || 'Work', doing: str(e.label) || 'working', secs: 1, state: 'next', progress: 0, external: true, thoughts: [] }; j.steps.push(s); } return s; };
    if (e.type === 'call') { need(); const s = stepFor(), i = j.steps.indexOf(s), from = byId[findAgent(e.from)] || byId.boss; a.inbox.push({ job: j, i, from: from === a ? null : from, lines: (Array.isArray(e.lines) && e.lines.length ? e.lines.slice(0, 5).map((l) => str(l, 70)) : [`${a.def.name}, ${str(s.label, 50)}?`, pick(YES)]) }); return true; }
    if (e.type === 'start') { need(); const s = stepFor(); if (e.label) { s.label = s.doing = str(e.label); if (a.step === s) a.label = s.doing; } if (a.job !== j && !a.inbox.some((q) => q.job === j) && a.call?.job !== j && a.ringing?.job !== j) a.inbox.push({ job: j, i: j.steps.indexOf(s), direct: true }); return true; }
    if (e.type === 'progress') { const s = stepFor(); s.progress = clamp(Number(e.progress) || 0, 0, 0.99); if (e.label) { s.doing = str(e.label); if (a.step === s) a.label = s.doing; } return true; }
    if (e.type === 'done') { const s = stepFor(); s.externalDone = true; if (e.result) j.result = str(e.result, 200); return true; }
    if (e.type === 'waiting') { need(); if (a) for (const s of j.steps) if (s.agent === a.id) s.externalDone = true; j.needsOk = str(e.title, 120) || j.title; j.preview = str(e.summary, 400); if (!j.steps.some((s) => s.kind === 'ok')) j.steps.push({ kind: 'ok', agent: null, label: 'Your OK', state: 'now', progress: 0 }); j.heldBy = a?.id; j.status = 'held'; promote(); return true; }
    if (e.type === 'idle') { a.inbox = a.inbox.filter((q) => !q.job.liveId); if (a.step?.external) a.step.externalDone = true; return true; }
    return false;
  }
  const house = (id) => (typeof id === 'string' && world.buildings[id] ? id : null);
  const liveJob = (id) => jobs.find((x) => x.liveId === String(id));
  const parcel = (e) => roles.parcels.find((p) => p.id === String(e.id));
  const txt = (v, n) => String(v ?? '').slice(0, n);
  const NEWS = { // each: is it usable, then do it
    parcel_sent: { check: (e) => e.id && house(e.from) && house(e.to) && e.from !== e.to && world.buildings[e.from].post && world.buildings[e.to].post && !parcel(e), run: (e) => roles.addParcel(e.from, e.to, { id: String(e.id), title: txt(e.title, 60) || undefined }) },
    parcel_accepted: { check: (e) => !live || !!parcel(e), run: (e) => { const p = parcel(e); p.state = 'accepted'; p.where = p.to; p.live = false; p.age = 0; roles.shelves(); } },
    parcel_returned: { check: (e) => !live || !!parcel(e), run: (e) => { const p = parcel(e); p.state = 'returned'; p.where = p.from; p.live = false; p.age = 0; roles.shelves(); } },
    question: { check: (e) => e.id && e.title && Array.isArray(e.choices) && e.choices.length >= 2 && !liveJob(e.id), run: (e) => { const by = findAgent(e.agent) || 'fern'; roles.ask(makeJob({ id: 'question', domain: byId[by].def.home, title: txt(e.title, 120), why: 'It came from your workforce.', result: '', steps: [] }, { liveId: String(e.id), demo: false, duty: true, heldBy: by, question: { text: txt(e.summary, 300), choices: e.choices.slice(0, 4).map((c) => ({ id: txt(c?.id ?? c, 40), name: txt(c?.name ?? c, 40) })) } })); } },
    answered: { check: (e) => !live || !!liveJob(e.id), run: (e) => { const j = liveJob(e.id); if (j.status === 'waiting' || j.status === 'held') { j.answer = txt(e.choice, 40); j.status = 'done'; j.finished = T; promote(); } } },
    filed: { check: (e) => e.name && house(e.building), run: (e) => { roles.addFile(e.building, e.name); const a = byId[findAgent(e.agent) || 'fern']; log(a, `Filed “${txt(e.name, 60)}” in ${world.buildings[e.building].name}.`); const p = world.buildings[e.building]; burst(p.x, p.h + 2, p.z, 'sparkle'); } },
    agent_ready: { check: (e) => e.name && (e.building === undefined || house(e.building)), run: (e) => { const where = e.building ? ` to ${world.buildings[e.building].name}` : ''; log(byId.mira, `“${txt(e.name, 60)}” is ready and goes${where} from the workshop.`); burst(WORKSHOP.x, 4, WORKSHOP.z, 'sparkle'); } },
    busy: { check: (e) => !!house(e.building), run: (e) => { lit[e.building] = e.busy === false ? 0 : clamp(Math.round(Number(e.count) || 1), 0, 4); } },
  };
  function goLive() { // the made-up day ends here: everyone drops the pretend work and plays until real news comes in
    live = true; roles.goLive(); for (const c of [...calls]) if (c.job) { c.then = null; endCall(c); }
    for (const j of jobs) if (j.status !== 'done' && j.status !== 'declined') { j.status = 'done'; j.dropped = true; }
    for (const a of agents) { a.inbox.length = 0; a.reserved = null; if (a.duty) { a.wantStop = true; if (!a.job) continue; } if (a.job || a.kind === 'boss') { a.job = a.step = a.desk = null; if (a.hard) { a.wantStop = true; a.kind = 'play'; } else run(a, cheer(a, 0.5), { kind: 'play', label: 'putting the pretend files away', max: 20 }); } }
  }
  function findAgent(id) { if (!id) return null; if (byId[id]) return id; const a = AGENTS.find((x) => x.def === id || x.name.toLowerCase() === String(id).toLowerCase()); return a ? a.id : null; }

  // ---- one frame --------------------------------------------------------------------------------------------
  function takeInbox(a) {
    const q = a.inbox[0]; if (q.direct) { a.inbox.shift(); run(a, doStep(a, q.job, q.i), { kind: 'work', label: 'starting', max: 170 }); return; }
    if (q.from) { if (!canRing(q.from, a) || !idle(q.from)) return; a.inbox.shift(); run(q.from, phoneOut(q.from, a, q.lines, { kind: 'job', job: q.job, then: (w) => doStep(w, q.job, q.i) }), { kind: 'boss', label: `phoning ${a.def.name}`, max: 200 }); a.reserved = q.from; return; }
    ringFromYou(a);
  }
  function update(dt, time) {
    DT = clamp(dt, 0, 0.1); T += DT; if (DT <= 0) return;
    direct(DT); traffic.update(DT);
    for (let i = calls.length - 1; i >= 0; i--) if (calls[i]) updateCall(calls[i], DT);
    play.machines(DT); roles.update(DT);
    for (const a of agents) {
      a.t += DT; if (a.reserved && (a.reserved.kind === 'play' || a.reserved.kind === 'answer')) a.reserved = null;
      if (a.inbox.length && a.kind === 'play' && !a.call && !a.ringing && !a.reserved && !a.job) takeInbox(a);
      if (a.ringing && a.kind === 'play') { if (a.hard) a.wantStop = true; else nextThing(a); }
      if (a.t > a.max && a.gen) { // watchdog: nothing may run for ever
        if (a.kind === 'play' && !a.wantStop) { a.wantStop = true; a.max += 12; if (!a.hard) { health.stuck.push(`${a.id}: ${a.label}`); a.gen.return(); a.gen = null; } }
        else { health.stuck.push(`${a.id}: ${a.kind} ${a.label}`); const j = a.job, s = a.step; a.gen.return(); a.gen = null; endJob(a); if (j && s && s.state === 'now') { s.state = 'done'; j.status = 'done'; } }
      }
      if (a.gen) { let r; try { r = a.gen.next(); } catch (err) { health.stuck.push(`${a.id}: ${a.label}: ${err.message}`); console.error(err); r = { done: true }; cleanup(a); endJob(a); } if (r.done) a.gen = null; }
      if (!a.gen) nextThing(a);
      if (a.follow) { a.follow.getWorldPosition(a.pos); const want = a.followRy === 'car' ? a.ride?.ry ?? a.ry : a.followRy ?? yawOf(a.follow); a.ry += wrapA(want - a.ry) * Math.min(1, DT * 14); }
      if (a.mode === 'ground') moveGround(a, DT); else { a.showPose = a.stand; a.person.speed = 0; if (a.mode === 'held' && !a.follow && a.faceTo !== null) a.ry += wrapA(a.faceTo - a.ry) * Math.min(1, DT * 8); }
      if (a.say && T > a.say.until) a.say = null;
      const r = a.person.root; r.rotation.set(a.flip, a.ry, a.bank); if (a.flip) { const h = 1.35; a.lift = h; r.position.y += h * (1 - Math.cos(a.flip)); r.position.x -= Math.sin(a.flip) * h * Math.sin(a.ry); r.position.z -= Math.sin(a.flip) * h * Math.cos(a.ry); }
      a.person.pose = a.showPose || 'idle'; if (a.look) { if (a.look.person) a.look.person.headWorld(a.lookV); else a.lookV.copy(a.look.pos); a.person.look = a.lookV; } else a.person.look = null;
      if (!warming) a.person.update(DT, time ?? T);
    }
    if (world.buildings) for (const id in world.buildings) { let n = lit[id] || 0; for (const a of agents) if (a.desk === id) n++; if (busyN[id] !== n) { busyN[id] = n; world.buildings[id].setBusy?.(n); } }
  }
  const busyN = {}, lit = {}; // lit: houses the live feed says are busy
  // Run the town for a while before anyone looks, so the first picture is already full of life.
  function warm(secs = 40) { warming = true; for (let t = 0; t < secs; t += 0.08) update(0.08, t); warming = false; for (const a of agents) a.person.update(0.05, T); }

  // ---- what the screen asks --------------------------------------------------------------------------------------
  function stats() { let working = 0, playing = 0; for (const a of agents) if (a.call) continue; else if (a.job) working++; else playing++; return { playing, working, calls: calls.length, waiting: waitingJobs().length, live }; }
  function status(a) { return a.call || a.ringing ? 'call' : a.job ? 'work' : 'play'; }
  const bookedIn = (a) => jobs.find((j) => j.status === 'running' && j !== a.job && j.steps.some((s) => s.agent === a.id && s.state === 'next' && s.kind === 'work'));
  function brief(id) {
    const a = byId[id]; if (!a) return null; const j = a.job || a.call?.job || null, st = status(a), name = a.def.name; let now, why, next; const rel = []; const link = (x, how) => { if (x && x !== a && !rel.some((r) => r.id === x.id)) rel.push({ id: x.id, name: x.def.name, how }); };
    if (st === 'call') {
      const c = a.call || a.ringing, o = c.from === a ? c.to : c.from; const about = c.job ? ` about “${c.job.title}”` : ''; now = !o ? 'On the phone with you.' : `${c.phase === 'ring' ? (c.from === a ? `Ringing ${o.def.name}` : `Being called by ${o.def.name}`) : `On the phone with ${o.def.name}`}${about}.`; if (o) link(o, 'on the phone');
      why = c.kind === 'social' ? 'Just friends catching up between jobs.' : c.kind === 'report' ? 'The work is done, and the boss likes to hear it first.' : c.kind === 'you' ? 'You asked for something.' : `${c.to.def.name} is the right one for ${c.job.steps.find((s) => s.agent === c.to.id && s.state !== 'done' && s.kind === 'work') ? `“${c.job.steps.find((s) => s.agent === c.to.id && s.state !== 'done' && s.kind === 'work').label}”` : 'this'}.`;
      next = c.kind === 'job' || c.kind === 'you' ? (c.to === a ? `Pick up the file, go to ${DOMAINS[a.def.home].name} and start.` : 'Hand over the file, then back to play.') : 'Back to the park.';
    } else if (st === 'work') {
      const s = a.step; now = a.desk ? `At a desk in ${DOMAINS[a.desk].name}${s.external ? ':' : ','} ${a.label}.` : `${cap(a.label)}${/over$/.test(a.label) ? ` to ${DOMAINS[a.def.home].name} with the file` : ''}.`; why = j.why; const n = j.steps[j.steps.indexOf(s) + 1];
      next = j.duty ? (a.asking ? 'Your answer decides where the file goes.' : 'Then back to the park.') : !n ? (j.from === 'you' ? 'Tell you it is done, then go and play.' : 'Report to the boss, then go and play.') : n.kind === 'ok' ? 'Stop and wait for your OK. Nothing goes out without it.' : `Phone ${byId[n.agent].def.name}, who will ${lower(n.label)}.`;
    } else {
      now = `${cap(a.label)}.`; const b = bookedIn(a), w = jobs.find((x) => x.status === 'waiting' && x.steps.some((s) => s.agent === id));
      why = w ? `“${w.title}” is waiting for your OK, so there is time to play.` : `Nobody needs ${name} right now, so it is playtime.`;
      if (a.inbox.length) next = `Pick up your request: “${a.inbox[0].job.title}”.`;
      else if (b) { const s = b.steps.find((x) => x.agent === id && x.state === 'next'), cur = b.steps.find((x) => x.state === 'now'); next = `${cur ? `${byId[cur.agent]?.def.name || 'Someone'} is busy with “${b.title}”. ` : ''}When it is ready, ${name} will ${lower(s.label)}.`; if (cur) link(byId[cur.agent], 'working before you'.replace('you', name)); }
      else next = w ? 'Your answer decides.' : a.def.role === 'boss' ? 'Look at what matters and call someone.' : 'Wait for the boss or the manager to call.';
      const d = a.duty ? DUTY_WORDS[a.duty] : STAR_WORDS[a.id]; if (d && !a.inbox.length) { why = d[0]; next = d[1]; }
    }
    for (const [o, how] of LINKS[id] || []) link(byId[o], how);
    const show = j || bookedIn(a) || jobs.find((x) => x.status === 'waiting' && x.steps.some((s) => s.agent === id)) || null;
    if (show) { const k = show.steps.findIndex((s) => s.agent === id); if (byId[show.from]) link(byId[show.from], 'asked for this'); show.steps.forEach((s, i) => { if (s.agent) link(byId[s.agent], i < k ? 'works before' : 'works after'); }); }
    if (rel.length < 2) { const l = TEMPLATES.find((t) => t.steps.some((s) => s.agent === id)); if (l) { const k = l.steps.findIndex((s) => s.agent === id); if (l.steps[k - 1]) link(byId[l.steps[k - 1].agent], 'usually hands work over'); if (l.steps[k + 1]) link(byId[l.steps[k + 1].agent], 'usually works next'); } if (a.def.role === 'worker') link(byId.maya, 'manager'); }
    return { id, name, title: a.def.title, does: a.def.does, home: a.def.home, planned: !!(a.def.planned || DOMAINS[a.def.home].planned), written: a.def.real, status: st, now, why, next, progress: a.step && a.desk ? a.step.progress : null, connected: rel.slice(0, 6), inbox: a.inbox.map((q) => q.job.title), log: a.log.slice(-6).reverse(),
      job: show && { id: show.id, title: show.title, status: show.status, demo: show.demo, steps: show.steps.map((s) => ({ label: s.label, state: s.state, agent: s.agent, name: s.agent ? byId[s.agent].def.name : 'You' })) } };
  }
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  const STAR_WORDS = {
    gigi: ['This is where people arrive, so the Guide waits here.', 'Walk you to whatever you ask about.'], fern: ['New files come to this table first.', 'Sort the next file that arrives, and ask you if unsure.'],
    ambrose: ['The stall is where ideas are kept until there is room for one.', 'Offer one idea, when nothing else needs you more.'], tam: ['The classroom is ready for the next short lesson.', 'Call two or three over for the next lesson.'],
  };
  const DUTY_WORDS = {
    trainer: ['A short lesson keeps everyone sharp.', 'Back to the park until the next lesson.'], pupil: ['Tam is teaching something useful.', 'Back to the park, a bit wiser.'],
    advisor: ['There is one idea worth your time, if you want it.', 'Put it on a card. You can dismiss it.'], atStall: ['Ideas come to those who watch the whole town.', 'Offer one idea, when there is room for it.'],
    atEntrance: ['New visitors come in this way.', 'Walk you to whatever you ask about.'], feedback: ['What you think should reach AK, who runs this app.', 'Carry the box to the next person.'],
    lookout: ['Campaign ideas start with what others are doing.', 'Note what was seen, and where.'], tinker: ['A machine is only useful if it can be undone.', 'Preview, dry run, your OK, then undo ready.'],
    evebrief: ['It is evening: time to say what got done.', 'Plan tomorrow.'],
  };

  // Everyone starts somewhere in the park.
  for (const a of agents) { if (a.def.star) { a.pos.set(HOMES[a.id].x, 0, HOMES[a.id].z); a.ry = 0; nextThing(a); continue; } let p = play.randomPark(); for (let k = 0; k < 30 && agents.some((b) => b !== a && hypot(b.pos.x - p.x, b.pos.z - p.z) < 1.6); k++) p = play.freeNear(p.x, p.z, 8); a.pos.set(p.x, 0, p.z); nextThing(a); }

  return { starNow: roles.starNow, guide: roles.guide, answerQuestion: roles.answerQuestion, dayBrief: roles.dayBrief, machineStages: roles.machineStages, roles, agents, jobs, calls, people, slots, health, nav, traffic, play, byId, update, warm, stageOpening, stats, status, brief, assign, approve, decline, gather, applyEvent, waiting: waitingJobs, findAgent, get time() { return T; }, get live() { return live; } };
}
