// What everyone does: playing, being called, carrying letters, checking, teaching, reporting, paying.
import * as THREE from 'three';
import { createChar, CAST, carrierSpec } from './chars.js';
import { PITCH_X, PITCH_Z, HOUSE, PALETTE } from './layout.js';
import { COMPANIES, THEMES, MESSAGES, LATER, TRAINED, feeFor } from './data.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const VERDICTS = { clear: 'clear', duplicate: 'duplicate', unclear: 'unclear', asks: 'asks again' };
const NOTES = { duplicate: 'Same message sent twice, counted once', unclear: 'Too unclear to use, so I asked them what happened', asks: 'I asked them for one more detail' };
const plain = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

/** hooks: {say(who, text), sound?, changed(), popped(company), fx, link(a,b,color), takeCar(color), freeCar(car)} */
export function createSim(scene, hooks, { random = Math.random, calm = false, demo = true } = {}) {
  const R = (a, b) => a + random() * (b - a), pick = (l) => l[(random() * l.length) | 0];
  const companies = [], letters = new Map(), improvements = new Map(), payments = [];
  const world = { L: null, rows: 1, shift: 0, spots: [], clock: 0 };
  let again = 2, serial = 0, made = 0, live = false, nextDemo = 14, demoAt = 0;
  const health = { stuck: [], delivered: new Map(), errors: 0 };

  // ---- walking ---------------------------------------------------------------------------------------------------
  const lanes = () => {
    const L = world.L, list = [];
    for (let r = world.rows - 1; r >= 0; r--) list.push({ z: L.rowZ - r * PITCH_Z + 6, row: r });
    list.push({ z: 5 });
    for (const z of [...new Set(Object.values(L.civic).map((c) => c[1]))].sort((a, b) => a - b)) list.push({ z: z + 5.6, civicRow: z });
    return list;
  };
  function alleys(upper, lower) { // where one may pass from lane `upper` (further back) to lane `lower`
    const L = world.L;
    if (upper.row !== undefined && lower.row !== undefined) { const xs = []; for (let c = 0; c <= L.cols; c++) xs.push((c - L.cols / 2) * PITCH_X + world.shift); return xs; }
    if (lower.civicRow !== undefined) { const xs = [...new Set(Object.values(L.civic).filter((c) => c[1] === lower.civicRow).map((c) => c[0]))].sort((a, b) => a - b); const out = [xs[0] - 8, xs[xs.length - 1] + 8]; for (let i = 1; i < xs.length; i++) out.push((xs[i] + xs[i - 1]) / 2); return out; }
    return null; // crossing the road: anywhere
  }
  const laneOf = (list, z) => { let best = 0; for (let i = 0; i < list.length; i++) if (Math.abs(list[i].z - z) < Math.abs(list[best].z - z)) best = i; return best; };
  /** A path as [[x,z],...]. Lanes and the gaps between them always connect, so there is always a way. */
  function route(ax, az, bx, bz, off = 0) {
    const list = lanes(); let i = laneOf(list, az); const j = laneOf(list, bz), out = [];
    let x = ax; out.push([x, list[i].z + off]);
    while (i !== j) {
      const next = i < j ? i + 1 : i - 1, up = list[Math.min(i, next)], down = list[Math.max(i, next)], gaps = alleys(up, down);
      let gx = x; if (gaps) { gx = gaps[0]; for (const g of gaps) if (Math.abs(g - x) + Math.abs(g - bx) < Math.abs(gx - x) + Math.abs(gx - bx)) gx = g; gx += off * 0.6; } else gx = x + clamp(bx - x, -3, 3);
      out.push([gx, list[i].z + off], [gx, list[next].z + off]); x = gx; i = next;
    }
    out.push([bx, list[j].z + off], [bx, bz]);
    return out;
  }

  // ---- characters ------------------------------------------------------------------------------------------------
  const cast = {};
  const actor = (spec, extra) => ({ spec, person: null, x: 0, y: 0, z: 0, ry: 0, path: null, speed: 0, mode: 'run', pose: 'idle', poseWas: '', state: 'idle', t: 0, age: 0, done: null, spot: null, off: R(-0.55, 0.55), hidden: false, file: false, car: null, fly: null, ...extra });
  function body(a) { if (!a.person) { a.person = createChar(a.spec); a.person.root.position.set(a.x, a.y, a.z); a.person.root.rotation.y = a.ry; a.person.actor = a; scene.add(a.person.root); } return a.person; }
  function vanish(a) { if (a.person) { a.person.dispose(); a.person = null; } freeSpot(a); if (a.car) { hooks.freeCar(a.car); a.car = null; } a.path = a.fly = null; a.hidden = true; }
  const freeSpot = (a) => { if (a.spot) { a.spot.by = null; a.spot = null; } };
  const to = (a, state) => { a.state = state; a.t = 0; a.age = 0; };
  /** Sends an actor somewhere: on foot, by little car or by jetpack. */
  function travel(a, x, z, done, { mode } = {}) {
    freeSpot(a); a.y = 0; a.done = done; a.car && hooks.freeCar(a.car); a.car = null; a.fly = null; a.path = null;
    const dist = Math.hypot(x - a.x, z - a.z);
    if (!mode) mode = a.file && dist > 30 ? (random() < 0.55 || calm ? 'car' : 'jet') : 'run';
    if (mode === 'jet' && calm) mode = 'run';
    if (mode === 'jet') { a.fly = { x0: a.x, z0: a.z, x, z, u: 0, d: clamp(dist / 13, 1.6, 6) }; a.mode = 'jet'; return; }
    a.path = route(a.x, a.z, x, z, a.off); a.mode = mode;
    if (mode === 'car') { const car = hooks.takeCar(a.spec.shirt); if (car) { a.car = car; a.path = [[a.x, 1.2], [x, 1.2]]; a.after = { x, z }; car.root.position.set(a.x, 0, 1.2); } else a.mode = 'run'; if (!car) a.path = route(a.x, a.z, x, z, a.off); }
  }
  function arrive(a) { const f = a.done; a.done = null; a.path = a.fly = null; a.pose = 'idle'; a.speed = 0; if (f) f(a); }
  function move(a, dt) {
    if (a.fly) {
      const f = a.fly; f.u = Math.min(1, f.u + dt / f.d); const e = f.u * f.u * (3 - 2 * f.u); a.x = f.x0 + (f.x - f.x0) * e; a.z = f.z0 + (f.z - f.z0) * e; a.y = Math.sin(f.u * Math.PI) * clamp(f.d * 2.2, 5, 11); a.ry = Math.atan2(f.x - f.x0, f.z - f.z0); a.pose = 'fly';
      if (a.person && a.y > 0.5) hooks.jet(a.x, a.y + 1, a.z);
      if (f.u >= 1) { a.y = 0; hooks.burst(a.x, 0.2, a.z, 'dust'); arrive(a); }
      return;
    }
    if (!a.path) return;
    const car = a.car, speed = car ? 15 : a.mode === 'walk' ? 2.6 : a.file ? 8 : 6.2; let left = speed * dt;
    while (left > 0 && a.path.length) {
      const [tx, tz] = a.path[0], dx = tx - a.x, dz = tz - a.z, d = Math.hypot(dx, dz);
      if (d <= left) { a.x = tx; a.z = tz; left -= d; a.path.shift(); }
      else { a.x += dx / d * left; a.z += dz / d * left; const want = Math.atan2(dx, dz); a.ry += Math.atan2(Math.sin(want - a.ry), Math.cos(want - a.ry)) * Math.min(1, dt * 12); left = 0; }
    }
    a.speed = speed; a.pose = car ? 'drive' : a.mode === 'walk' ? 'walk' : 'run';
    if (car) { car.root.position.set(a.x, 0, a.z); car.root.rotation.y = a.ry; car.setSpeed(speed); }
    if (!a.path.length) {
      if (car) { hooks.freeCar(car); a.car = null; hooks.burst(a.x, 0.3, a.z, 'dust'); a.mode = 'run'; a.path = route(a.x, a.z, a.after.x, a.after.z, a.off); }
      else arrive(a);
    }
  }

  // ---- companies ---------------------------------------------------------------------------------------------------
  const byId = (id) => companies.find((c) => c.id === id);
  const spotFor = () => { const free = world.spots.filter((s) => !s.by); return free.length ? pick(free) : null; };
  const out = () => companies.reduce((n, c) => n + c.agents.filter((a) => a.person).length, 0);
  const CAP = () => hooks.cap || 16;
  function door(c) { return { x: c.x, z: c.z + c.front * HOUSE + 1.4 }; }
  function goPlay(a) {
    if (a.hidden) return;
    a.file = false;
    // with many companies only some carriers stay outside; the others go home until they are called
    if (out() > CAP() && !a.letter) { const d = door(a.company); travel(a, d.x, d.z, (b) => { vanish(b); b.state = 'idle'; }); to(a, 'goingIn'); return; }
    const s = spotFor(); a.spot = null;
    if (s) { travel(a, s.x, s.lane.z, (b) => { b.x = s.x; b.z = s.z; b.ry = s.ry; to(b, 'play'); b.stay = R(14, 30); }, { mode: a.state === 'play' || a.state === 'wander' ? 'walk' : 'run' }); s.by = a; a.spot = s; to(a, 'toPlay'); }
    else { const L = world.L; travel(a, R(-L.roam, L.roam), L.front + R(-0.5, 2.5), (b) => { to(b, 'wander'); b.stay = R(2, 6); b.pose = pick(['idle', 'talk', 'wave', 'think', 'dance']); }, { mode: 'walk' }); to(a, 'toPlay'); }
  }
  function comeOut(a, c, then) { a.hidden = false; const d = door(c); a.x = d.x + R(-1.2, 1.2); a.z = d.z; a.y = 0; a.ry = 0; a.path = a.fly = null; to(a, 'hello'); body(a); hooks.burst(a.x, 0.3, a.z, 'dust'); a.then = then; }
  function placeAll() {
    const L = world.L; L.cols = L.colsFor(companies.length); world.rows = Math.max(1, Math.ceil(companies.length / L.cols));
    companies.forEach((c, i) => hooks.plot(c, i));
  }
  function addCompany({ id, name, color, agents = 2, paid = false }, quiet) {
    name = clean(name, 28); if (!name) return null;
    id = id || 'c' + (++serial) + '-' + plain(name).replace(/ /g, '-'); if (byId(id)) return null;
    const c = { id, name, color: color || PALETTE[(made) % PALETTE.length], paid: !!paid, plan: clamp(agents | 0, 1, 3), fee: feeFor(clamp(agents | 0, 1, 3)), agents: [], x: 0, z: 0, front: 3 };
    for (let i = 0; i < c.plan; i++) c.agents.push(actor(carrierSpec(made * 3 + i, c.color), { company: c, id: c.id + ':' + i, hidden: true }));
    made++; companies.push(c); placeAll(); hooks.built(c, quiet);
    if (!quiet) { c.agents.forEach((a, i) => { if (out() < CAP()) { a.wait = 0.9 + i * 0.35; a.hidden = false; to(a, 'arriving'); } }); }
    hooks.changed(); return id;
  }
  function removeCompany(id) {
    const i = companies.findIndex((c) => c.id === id); if (i < 0) return null; const c = companies[i];
    const held = [...letters.values()].filter((l) => l.company === id && (l.status === 'arrived' || l.status === 'carried'));
    for (const l of held) l.status = 'arrived';
    for (const a of c.agents) vanish(a);
    companies.splice(i, 1); hooks.razed(c); placeAll(); refill(); hooks.changed();
    return () => { if (byId(c.id)) return; companies.splice(Math.min(i, companies.length), 0, c); placeAll(); hooks.built(c, true); refill(); hooks.changed(); };
  }
  /** Keeps a lively number of carriers outside, without filling the town when there are many companies. */
  function refill() {
    for (const c of companies) for (const a of c.agents) {
      if (out() >= CAP()) return;
      if (!a.person && !a.letter && a.hidden) { a.hidden = false; const s = spotFor(); if (s) { s.by = a; a.spot = s; a.x = s.x; a.z = s.z; a.ry = s.ry; to(a, 'play'); a.stay = R(8, 30); } else { a.x = R(-world.L.roam, world.L.roam); a.z = world.L.front + R(-0.5, 2); to(a, 'wander'); a.stay = R(1, 5); } body(a); }
    }
  }

  // ---- the owner's four -----------------------------------------------------------------------------------------------
  const HOME = () => { const C = world.L.civic; return { fumi: [C.feed[0] - 2.4, C.feed[1] + 4.6], tam: [C.dojo[0] + 2.4, C.dojo[1] + 4.6], bruno: [C.tower[0] - 2.4, C.tower[1] + 4.6], kin: [C.pay[0] + 2.4, C.pay[1] + 4.6] }; };
  for (const k of Object.keys(CAST)) cast[k] = actor(CAST[k], { id: k, off: 0 });
  const office = () => { const C = world.L.civic; return [C.feed[0] + 0.6, C.feed[1] + 5.4]; };
  const desk = { queue: [], checked: [], stamping: null, idle: 0 };
  const dojo = { fill: 0, lesson: null };

  // ---- letters ------------------------------------------------------------------------------------------------------
  function feedback({ id, company, text, theme }) {
    const c = byId(company); text = clean(text, 240); if (!c || !text) return null;
    id = id || 'm' + (++serial); if (letters.has(id)) return null;
    const l = { id, company, companyName: c.name, color: c.color, text, theme: clean(theme, 60) || null, status: 'arrived', verdict: null, note: '' };
    letters.set(id, l); hooks.changed(); return id;
  }
  function checked({ id, verdict, note, theme }) {
    const l = letters.get(id); if (!l || !VERDICTS[verdict] || l.status === 'trained' || l.status === 'delivered') return false;
    l.verdict = verdict; l.note = clean(note, 160) || NOTES[verdict] || ''; if (theme) l.theme = clean(theme, 60); l.fromFeed = true; hooks.changed(); return true;
  }
  function judge(l) { // the demo's stand-in for Fumi's real check
    if ([...letters.values()].some((o) => o !== l && o.verdict && plain(o.text) === plain(l.text) && o.company === l.company)) return 'duplicate';
    if (plain(l.text).split(' ').length < 4) return 'unclear';
    return THEMES[l.theme] || improvements.has(l.theme) ? 'clear' : 'asks';
  }
  function dispatch() {
    for (const l of letters.values()) {
      if (l.status !== 'arrived') continue; const c = byId(l.company); if (!c) continue;
      const a = c.agents.find((x) => !x.letter && x.person && x.state !== 'arriving' && x.state !== 'hello') || c.agents.find((x) => !x.letter && !x.person && x.state !== 'arriving'); if (!a) continue;
      a.letter = l; l.status = 'carried';
      if (!a.person) { comeOut(a, c, call); } else call(a);
    }
  }
  function call(a) {
    freeSpot(a); if (a.car) { hooks.freeCar(a.car); a.car = null; } a.path = a.fly = null; a.done = null; a.y = 0;
    if (a.state === 'toPlay' || a.z < -50) a.z = a.z; a.pose = 'phone'; to(a, 'called'); a.ry = 0.25;
    a.link = hooks.link(cast.fumi, a, a.company.color); hooks.say(a, 'New feedback!'); hooks.say(cast.fumi, a.spec.name + ', come on!', 0.4);
  }

  function carrier(a, dt) {
    const c = a.company;
    switch (a.state) {
      case 'arriving': a.wait -= dt; if (a.wait <= 0) comeOut(a, c, null); break;
      case 'hello': a.pose = 'wave'; if (a.t > 0.4 && a.t - dt <= 0.4 && a === c.agents[0]) hooks.say(a, c.fresh ? 'We just moved in!' : 'On my way!'); if (a.t > (a.then ? 0.8 : 2.6)) { c.fresh = false; const f = a.then; a.then = null; f ? f(a) : goPlay(a); } break;
      case 'play': {
        const s = a.spot; if (s && s.move && !calm) { const r = s.move(world.clock, scratch); a.x = scratch.x; a.y = scratch.y; a.z = scratch.z; if (typeof r === 'string') { a.pose = r; a.ry = s.ry; if (r === 'run' || r === 'climb') a.ry = r === 'climb' ? Math.PI / 2 : -Math.PI / 2; } else { a.pose = r.pose; a.ry = r.ry; } a.speed = 4; }
        else if (s) { a.pose = calm && s.pose === 'jump' ? 'idle' : s.pose; a.x = s.x; a.z = s.z; a.y = s.y; a.ry = s.ry; }
        if (a.t > a.stay) goPlay(a); break;
      }
      case 'wander': if (a.t > a.stay) goPlay(a); break;
      case 'called': if (a.t > 2.2) { a.link?.end(); const d = door(c); to(a, 'toCompany'); travel(a, d.x, d.z, (b) => { to(b, 'pickup'); b.ry = Math.PI; }); } break;
      case 'pickup': a.pose = 'think'; if (a.t > 1.1) { a.file = true; hooks.burst(a.x, 2.6, a.z, 'sparkle'); hooks.say(a, 'Got the letter!'); to(a, 'toOffice'); const o = office(); travel(a, o[0] + a.off * 2, o[1], (b) => { to(b, 'deliver'); b.ry = Math.PI; }); } break;
      case 'deliver': a.pose = 'wave';
        if (a.t > 1.3) { const l = a.letter; a.letter = null; a.file = false; if (l && l.status === 'carried') { l.status = 'queued'; desk.queue.push(l); hooks.changed(); } hooks.say(cast.fumi, 'Thank you, ' + a.spec.name + '!'); goPlay(a); } break;
      default: break;
    }
  }
  const scratch = new THREE.Vector3();

  function fumi(a, dt) {
    const home = HOME().fumi;
    switch (a.state) {
      case 'idle': {
        a.pose = 'idle'; a.ry = 0.15; a.file = desk.checked.length > 0;
        if (desk.queue.length) { to(a, 'check'); break; }
        desk.idle += dt;
        if (desk.checked.length && (desk.checked.length >= 3 || desk.idle > 7)) { to(a, 'toDojo'); a.file = true; hooks.say(a, 'All checked. Tam, look at this!'); const t = HOME().tam; travel(a, t[0] - 2.6, t[1], (b) => { to(b, 'train'); b.ry = 1.3; }, { mode: 'run' }); }
        break;
      }
      case 'check': {
        const l = desk.queue[0]; if (!l) { to(a, 'idle'); desk.idle = 0; break; }
        a.pose = 'think'; a.file = false;
        if (a.t > 2.4) {
          if (!l.verdict && !live) { l.verdict = judge(l); l.note = NOTES[l.verdict] || ''; }
          if (!l.verdict) { if (a.t > 3.4 && a.t - dt <= 3.4) hooks.say(a, 'Waiting for the check...'); if (a.t > 30) { desk.queue.push(desk.queue.shift()); to(a, 'idle'); } break; }
          desk.queue.shift(); l.status = 'checked'; desk.checked.push(l); hooks.say(a, 'Stamp: ' + VERDICTS[l.verdict] + '!'); hooks.burst(a.x, 3.4, a.z, l.verdict === 'clear' ? 'sparkle' : 'dust'); hooks.changed(); to(a, 'idle'); desk.idle = 0;
        }
        break;
      }
      case 'train': {
        a.pose = a.t < 2.6 ? 'talk' : 'cheer'; a.file = a.t < 2.6; dojo.fill = clamp(a.t / 4.5, 0, 1);
        if (a.t - dt < 0.2 && a.t >= 0.2) hooks.say(a, desk.checked.length + (desk.checked.length > 1 ? ' messages checked.' : ' message checked.'));
        if (a.t > 2.4 && a.t - dt <= 2.4) hooks.say(cast.tam, 'Great, I can teach this!');
        if (a.t > 4.8) {
          a.carry = desk.checked.splice(0); for (const l of a.carry) l.status = 'trained';
          hooks.changed(); to(a, 'toTower'); a.file = true; const b = HOME().bruno; travel(a, b[0] - 2.4, b[1], (x) => { to(x, 'report'); x.ry = 1.35; }, { mode: 'run' });
        }
        break;
      }
      case 'report': {
        a.pose = 'wave';
        if (a.t > 1.2 && a.carry) {
          for (const l of a.carry) { l.status = 'delivered'; health.delivered.set(l.id, (health.delivered.get(l.id) || 0) + 1); if (!l.theme || !(l.verdict === 'clear' || l.verdict === 'duplicate')) continue; const im = improvements.get(l.theme) || (!live && THEMES[l.theme] ? ready({ id: l.theme, ...THEMES[l.theme] }, true) : null); if (im) im.ready = true; }
          a.carry = null; a.file = false; hooks.bell(); hooks.say(cast.bruno, 'Boss, a final review for you!'); hooks.changed();
        }
        if (a.t > 2.8) { to(a, 'back'); travel(a, home[0], home[1], (b) => { to(b, 'idle'); desk.idle = 0; dojo.fill = 0; }, { mode: 'run' }); }
        break;
      }
      default: break;
    }
  }
  function others(a, dt) {
    const k = a.id, home = HOME()[k];
    if (a.state === 'idle') {
      a.ry = k === 'bruno' ? -0.25 : k === 'kin' ? 0.25 : -0.15;
      if (k === 'tam') { const f = cast.fumi.state === 'train'; a.pose = f ? (cast.fumi.t > 2.6 ? 'cheer' : 'talk') : a.t % 11 < 2.2 ? 'wave' : 'idle'; if (f) a.ry = -1.3; if (dojo.lesson && !f) { const L = world.L; const im = dojo.lesson; dojo.lesson = null; to(a, 'toLesson'); travel(a, L.play.fountain[0] - 1, L.front + 0.8, (b) => { to(b, 'lesson'); b.ry = 0; b.lesson = im; }, { mode: 'run' }); } }
      else if (k === 'bruno') { const g = cast.fumi.state === 'report'; a.pose = g ? 'cheer' : a.t % 13 < 2 ? 'wave' : 'idle'; if (g) a.ry = -1.35; }
      else a.pose = a.cheer > 0 ? 'dance' : a.t % 9 < 1.8 ? 'think' : 'idle';
      a.cheer = Math.max(0, (a.cheer || 0) - dt);
    } else if (a.state === 'lesson') {
      a.pose = a.t % 3 < 1.5 ? 'talk' : 'wave'; if (a.t - dt < 0.3 && a.t >= 0.3) hooks.say(a, 'Lesson time: ' + a.lesson.who + '!');
      if (a.t > 7) { hooks.burst(a.x, 3, a.z, 'sparkle'); to(a, 'back'); travel(a, home[0], home[1], (b) => to(b, 'idle'), { mode: 'run' }); }
    }
  }

  // ---- reviews and money --------------------------------------------------------------------------------------------------
  function ready({ id, title, what, why, teach, who, ask }, fromDemo) {
    if (!id || !clean(title, 90)) return null;
    let im = improvements.get(id);
    if (!im) { im = { id, state: 'wait', ready: false }; improvements.set(id, im); }
    Object.assign(im, { title: clean(title, 90), what: clean(what, 240) || clean(title, 90), why: clean(why, 240), teach: clean(teach, 240), who: clean(who, 40) || 'the agents', ask: clean(ask, 240) || 'I will ask the companies for one example each.' });
    if (!fromDemo) { im.ready = true; hooks.bell(); hooks.changed(); }
    return im;
  }
  function decide({ id, decision }) {
    const im = improvements.get(id), state = { approve: 'approved', later: 'later', ask: 'asked', undo: 'wait' }[decision]; if (!im || !state) return false;
    im.state = state; if (state === 'approved') { dojo.lesson = im; hooks.flash(cast.tam); hooks.burst(cast.tam.x, 3.4, cast.tam.z, 'sparkle'); } else if (dojo.lesson === im) dojo.lesson = null;
    hooks.changed(); return true;
  }
  function paid({ company, amount, date }) {
    const c = byId(company); if (!c) return false; const n = Number(amount); const sum = Number.isFinite(n) && n > 0 ? n : c.fee;
    c.paid = true; payments.push({ company, name: c.name, amount: sum, date: clean(date, 20) });
    hooks.van(c); hooks.changed(); return true;
  }
  const received = () => { cast.kin.cheer = 4; hooks.say(cast.kin, 'A payment came in!'); hooks.burst(cast.kin.x, 3.2, cast.kin.z, 'confetti'); };

  // ---- the demo's own news ----------------------------------------------------------------------------------------------------
  function demoStep() {
    if (demoAt < MESSAGES.length) { const [company, text, theme] = MESSAGES[demoAt++]; if (byId(company)) feedback({ company, text, theme }); return 7; }
    const waiting = [...letters.values()].filter((l) => l.status !== 'delivered').length;
    if (waiting < 4 && companies.length) { const c = pick(companies), [text, theme] = LATER[demoAt++ % LATER.length]; feedback({ company: c.id, text, theme }); }
    const due = companies.find((c) => !c.paid);
    if (due && demoAt % 4 === 1) paid({ company: due.id });
    return R(16, 26);
  }

  // ---- public -------------------------------------------------------------------------------------------------------------------------
  // the first real news clears away everything made up, so the two are never mixed
  const goLive = () => {
    if (live) return; live = true;
    for (const c of companies.filter((x) => x.example)) removeCompany(c.id);
    letters.clear(); improvements.clear(); payments.length = 0; health.delivered.clear(); desk.queue.length = desk.checked.length = 0; desk.stamping = null; dojo.lesson = null; dojo.fill = 0;
    for (const c of companies) for (const a of c.agents) a.letter = null;
    const f = cast.fumi; f.carry = null; if (f.state !== 'idle') { to(f, 'back'); const [x, z] = HOME().fumi; travel(f, x, z, (b) => to(b, 'idle'), { mode: 'run' }); }
    hooks.live(); hooks.changed();
  };
  const sim = {
    companies, letters, improvements, payments, cast, desk, dojo, health, world, get trained() { return live ? [] : TRAINED; },
    get live() { return live; }, byId, route, VERDICTS,
    /** Every actor that is in the town right now. */
    actors(out = []) { out.length = 0; for (const k in cast) out.push(cast[k]); for (const c of companies) for (const a of c.agents) if (a.person) out.push(a); return out; },
    start(L, spots) {
      world.L = L; world.spots = spots;
      for (const c of COMPANIES) if (demo) { addCompany(c, true); byId(c.id).example = true; }
      if (!demo) goLive();
      for (const [k, [x, z]] of Object.entries(HOME())) { const a = cast[k]; a.x = x; a.z = z; body(a); to(a, 'idle'); }
      refill();
    },
    relayout(L, spots) { // the screen changed shape: put everyone back where the new plan has them
      world.L = L; world.spots = spots; placeAll();
      for (const [k, [x, z]] of Object.entries(HOME())) { const a = cast[k]; if (a.state === 'idle') { a.x = x; a.z = z; a.path = null; } }
      for (const c of companies) for (const a of c.agents) { a.spot = null; if (a.person && (a.state === 'play' || a.state === 'wander' || a.state === 'toPlay')) { a.path = a.fly = null; a.y = 0; to(a, 'wander'); a.x = R(-L.roam, L.roam); a.z = L.front + R(-0.5, 2); a.stay = R(0.2, 3); } else if (a.letter && a.letter.status === 'carried') { const l = a.letter; a.letter = null; l.status = 'arrived'; vanish(a); } }
      refill();
    },
    setDemo(v) { demo = v; },
    update(dt) {
      world.clock += dt;
      if (demo && !live) { nextDemo -= dt; if (nextDemo <= 0) nextDemo = demoStep(); }
      dispatch();
      if ((again -= dt) <= 0) { again = 2.5; const c = companies.find((x) => x.agents.some((a) => a.hidden && !a.letter && a.state !== 'arriving')); if (c && out() < CAP()) { const a = c.agents.find((x) => x.hidden && !x.letter && x.state !== 'arriving'); comeOut(a, c, goPlay); } }
      const all = [...companies.flatMap((c) => c.agents), cast.fumi, cast.tam, cast.bruno, cast.kin];
      for (const a of all) {
        if (a.hidden) continue;
        a.t += dt; a.age += dt;
        move(a, dt);
        if (a.company) carrier(a, dt); else if (a.id === 'fumi') fumi(a, dt); else others(a, dt);
        const busy = !(a.state === 'play' || a.state === 'wander' || a.state === 'idle'); if (busy && a.age > 120) { health.stuck.push({ id: a.id, state: a.state }); a.age = 0; }
        const p = a.person; if (!p) continue;
        p.root.position.set(a.x, a.y, a.z); p.root.rotation.y = a.ry; p.speed = a.speed; if (p.pose !== a.pose) p.pose = a.pose;
        if (p.has('file') !== a.file) p.set({ file: a.file });
        const jet = a.pose === 'fly'; if (p.has('jetpack') !== jet) p.set({ jetpack: jet });
        p.talking = a.saying > 0; a.saying = Math.max(0, (a.saying || 0) - dt);
        p.update(dt, world.clock);
      }
    },
    // ---- the documented feed: each call of these ends the made-up news ------------------------------------------------------------
    api: {
      companyAdded: (e = {}) => { goLive(); const id = addCompany(e); if (id) { const c = byId(id); c.fresh = true; hooks.popped(c); } return id; },
      companyRemoved: (e = {}) => { goLive(); return removeCompany(e.id); },
      feedbackArrived: (e = {}) => { goLive(); return feedback(e); },
      feedbackChecked: (e = {}) => { goLive(); return checked(e); },
      reviewReady: (e = {}) => { goLive(); return !!ready(e); },
      improvementDecided: (e = {}) => { goLive(); return decide(e); },
      paymentArrived: (e = {}) => { goLive(); return paid(e); },
    },
    /** What the owner does in the page. These keep the demo running. */
    ui: {
      add(name) { const id = addCompany({ name, agents: 2 }); if (id) { const c = byId(id); c.fresh = true; hooks.popped(c); } return id; },
      remove: removeCompany, decide,
    },
    received,
    /** Who they are, what they do now, why, what next, and how it connects. */
    about(a) {
      const c = a.company, s = a.state, l = a.letter;
      if (c) {
        const now = { play: a.spot ? 'Playing on the ' + ({ slide: 'slide', swing: 'swings', seesaw: 'seesaw', carousel: 'merry-go-round', trampoline: 'trampoline', football: 'football pitch', sand: 'sandpit', sand2: 'sandpit', coffee: 'coffee cart', coffee2: 'coffee cart' }[a.spot.kind] || 'fountain square') + '.' : 'Playing.', toPlay: 'Heading to the playground.', wander: 'Taking a stroll.', hello: 'Saying hello.', arriving: 'Moving in.', called: 'On the phone: feedback has arrived.', goingIn: 'Going home.', toCompany: 'Running to ' + c.name + ' for the letter.', pickup: 'Picking up the letter.', toOffice: 'Taking the letter to Fumi.', deliver: 'Handing the letter to Fumi.' }[s] || 'Resting.';
        return { now, why: l ? '"' + l.text + '"' : 'No new feedback from ' + c.name + ' right now.', next: l ? 'Fumi checks it and stamps it.' : 'A call from Fumi when ' + c.name + ' writes something.', link: 'Carries feedback for ' + c.name + ' only. Never sees or brings their files.' };
      }
      if (a.id === 'fumi') { const q = desk.queue.length, k = desk.checked.length; return { now: { idle: k ? 'Holding the checked folder.' : 'Waiting for letters at the office.', check: 'Checking a letter.', toDojo: 'Walking to Tam with the checked folder.', train: 'Going through it with Tam.', toTower: 'Carrying the final review to your tower.', report: 'Giving you the final review.', back: 'Walking back to the office.' }[s], why: `${q} waiting to be checked, ${k} checked.`, next: k ? 'Talk it through with Tam, then bring you the review.' : 'Check the next letter that arrives.', link: 'Gets letters from the carriers, works with Tam, reports to you.' }; }
      if (a.id === 'tam') return { now: s === 'lesson' || s === 'toLesson' ? 'Giving a lesson on the playground.' : cast.fumi.state === 'train' ? 'Studying the checked feedback with Fumi.' : 'Preparing lessons at the Trainer hall.', why: 'So the agents get better from what companies say.', next: 'Teach what you approve. Nothing changes until you do.', link: 'Gets checked feedback from Fumi.' };
      if (a.id === 'bruno') return { now: cast.fumi.state === 'report' ? 'Receiving the final review.' : 'Looking after your tower.', why: 'So the answer is always yours to give.', next: 'Show you the improvements that wait.', link: 'Gets the final review from Fumi and brings it to you.' };
      const due = companies.filter((x) => !x.paid).length; return { now: 'Keeping the payments book.', why: due ? due + (due > 1 ? ' companies have' : ' company has') + ' not paid yet.' : 'Everyone has paid.', next: 'Match the next payment to its company.', link: 'Watches payments from every company building. Cannot move money.' };
    },
  };
  return sim;
}
