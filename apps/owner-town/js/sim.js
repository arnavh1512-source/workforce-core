// What everyone does. Playing, walking, driving, flying and phoning come from move.js (the company town's own ways);
// this file adds the owner's work: letters are carried, checked, taught and reported, and payments arrive.
import * as THREE from 'three';
import { createChar, carrierSpec } from './chars.js';
import { createLife } from './move.js';
import { createFolk } from './folk.js';
import { PLOTS, OWN, PALETTE } from './layout.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
export const VERDICTS = { clear: 'clear', duplicate: 'duplicate', unclear: 'unclear', asks: 'asks again' };
const NOTES = { duplicate: 'Same message sent twice, counted once', unclear: 'Too unclear to use, so I asked them what happened', asks: 'I asked them for one more detail' };
const plain = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const clean = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n);
const TASTES = ['car', 'jetpack', 'glider'];
export const MAX_CARDS = 3;
/** A spot in front of a plot, on the pavement. */
export function doorOf(p, out = 11) { return { x: p.x + Math.sin(p.ry) * out, z: p.z + Math.cos(p.ry) * out }; }

/**
 * heroes: who plays each of the owner's roles (heroes.js, or a skin). hooks: {built(company, quiet), popped, razed, changed, burst, bell, flash, van, live, cap}
 * data: the standalone page's made-up news (data.js). On the console (ADR-0084) there is none: `site` is true, every
 * company and letter is told to the town by live.js, and nothing is judged, studied or reported by the town itself.
 */
export function createSim(world, heroes, hooks, { random = Math.random, calm = false, demo = true, site = false, data = null } = {}) {
  const { COMPANIES = [], THEMES = {}, MESSAGES = [], LATER = [], TRAINED = [], feeFor = () => 0 } = data || {};
  const R = (a, b) => a + random() * (b - a), pick = (l) => l[(random() * l.length) | 0];
  const companies = [], letters = new Map(), improvements = new Map(), payments = [], agents = [];
  const health = { stuck: [], delivered: new Map(), replans: 0, failedCalls: 0 };
  let serial = 0, made = 0, live = false, nextDemo = 9, demoAt = 0, again = 2;
  const life = createLife(world, agents, { random, health });
  const desk = { queue: [], checked: [], idle: 0 }, dojo = { fill: 0, lesson: null }, cast = {};
  const say = (a, text, dur = 2.6, kind = 'talk') => { if (a) life.say(a, text, dur, kind); };
  const CAP = () => hooks.cap || 16;
  const N = (k) => heroes[k].name;

  // ---- characters --------------------------------------------------------------------------------------------------
  function make(id, def, person, extra = {}) {
    const a = Object.assign(life.agent(id, { taste: TASTES[agents.length % 3], star: null, role: 'worker', ...def }, person), extra);
    person.actor = a; agents.push(a); return a;
  }
  function vanish(a) {
    if (a.gone) return; a.gone = true; life.stop(a); if (a.call) life.endCall(a.call, true); if (a.ringing) life.endCall(a.ringing, true);
    // a carrier's body is kept for the next time it is called out: building one is the dearest thing in an update
    if (a.member) { a.person.root.visible = false; a.person.root.removeFromParent(); } else a.person.dispose(); const i = agents.indexOf(a); if (i >= 0) agents.splice(i, 1); if (a.member) a.member.agent = null;
  }
  const out = () => agents.reduce((n, a) => n + (a.company ? 1 : 0), 0);
  let born = false;
  function comeOut(c, m) {
    const p = PLOTS[c.slot], s = m.spec;
    m.person ||= createChar(s); m.person.root.visible = true; m.waiting = false;
    const a = make(m.id, { name: s.name, title: s.title, look: { shirt: s.shirt }, color: c.color }, m.person, { company: c, member: m, spec: s }); m.agent = a;
    // houses on the back streets send their carriers out to the park's edge, so they can play with everyone else
    const d = p.tier === 1 ? doorOf(p) : { x: R(-24, 24), z: R(-17, -12) };
    a.pos.set(d.x + R(-1, 1), 0, d.z); a.ry = p.ry; world.fx.burst(new THREE.Vector3(d.x, 0.4, d.z), 'dust'); return a;
  }
  const arrivals = [];
  /** The next one who has just moved in walks out. */
  function arrive() {
    const q = arrivals.shift(); if (!q) return false; q.m.waiting = false; if (!companies.includes(q.c) || q.m.agent || q.m.letter || out() >= CAP()) return false;
    const a = comeOut(q.c, q.m); life.run(a, hello(a, q.first), { kind: 'work', label: 'saying hello', max: 30 }); return true;
  }
  function* hello(a, first) { a.label = 'saying hello'; a.stand = 'wave'; if (first) say(a, a.company.fresh ? 'We just moved in!' : 'On my way!'); yield* life.wait(2.6); a.company.fresh = false; a.stand = 'idle'; }

  /** A star's signature move: its pose and effects for a few seconds. */
  function perform(a, key) { const m = a && a.hero.moves[key]; if (!m || calm) return; a.act = { move: m, t: 0 }; m.start?.(a); }

  // ---- the plots -----------------------------------------------------------------------------------------------------------------
  const byId = (id) => companies.find((c) => c.id === id);
  const freeSlot = () => { const used = new Set(companies.map((c) => c.slot)); for (let i = 0; i < PLOTS.length; i++) if (!used.has(i)) return i; return -1; };
  function addCompany({ id, name, color, agents: n = 2, paid = false }, quiet) {
    name = clean(name, site ? 100 : 28); const slot = freeSlot(); if (!name || slot < 0) return null;
    id = id || 'c' + (++serial) + '-' + plain(name).replace(/ /g, '-'); if (byId(id)) return null;
    const plan = clamp(n | 0 || 1, 1, 3), c = { id, name, color: color || PALETTE[made % PALETTE.length], paid: !!paid, plan, fee: feeFor(plan), slot, members: [] };
    for (let i = 0; i < plan; i++) c.members.push({ id: id + ':' + i, spec: carrierSpec(made * 3 + i, c.color), agent: null, letter: null });
    c.design0 = made; made++; companies.push(c); hooks.built(c, quiet);
    // they walk out one update apart, so that no single update builds them all
    if (!quiet) c.members.forEach((m, i) => { m.waiting = true; arrivals.push({ c, m, first: i === 0 }); });
    hooks.changed(); return id;
  }
  function removeCompany(id) {
    const i = companies.findIndex((c) => c.id === id); if (i < 0) return null; const c = companies[i];
    for (const l of letters.values()) if (l.company === id && l.status === 'carried') l.status = 'arrived';
    for (const m of c.members) { if (m.agent) vanish(m.agent); m.letter = null; }
    companies.splice(i, 1); hooks.razed(c); hooks.changed();
    return () => { if (byId(c.id)) return; if (companies.some((o) => o.slot === c.slot)) c.slot = freeSlot(); if (c.slot < 0) return; companies.splice(Math.min(i, companies.length), 0, c); hooks.built(c, true); hooks.changed(); };
  }

  /** A closed company keeps its building and has nobody to send out; one that opens again gets its carrier back. */
  function setClosed(id, closed) {
    const c = byId(id); if (!c || !!c.closed === closed) return; c.closed = closed;
    if (closed) { for (const m of c.members) { if (m.letter) toDesk(m.letter); m.letter = null; if (m.agent) vanish(m.agent); } c.members = []; }
    else c.members.push({ id: id + ':0', spec: carrierSpec(c.design0 * 3, c.color), agent: null, letter: null });
    hooks.changed();
  }

  // ---- letters ------------------------------------------------------------------------------------------------------
  const toDesk = (l) => { if (!letters.has(l.id) || desk.queue.includes(l)) return; l.status = 'queued'; desk.queue.push(l); hooks.changed(); };
  /** Real feedback that was already waiting when the page opened, or whose company has nobody in the town: it is on the desk. */
  function letterOnDesk(e) { if (letters.has(e.id)) return; const c = byId(e.company); const l = { id: e.id, company: e.company, companyName: c?.name || e.company, color: c?.color, text: 'New feedback', theme: null, status: 'arrived', verdict: null, note: '' }; letters.set(e.id, l); toDesk(l); }
  /** Checked on its page: it leaves the desk. */
  function settle(id) {
    const l = letters.get(id); if (!l) return; letters.delete(id); const i = desk.queue.indexOf(l); if (i >= 0) desk.queue.splice(i, 1);
    for (const c of companies) for (const m of c.members) if (m.letter === l) { m.letter = null; if (m.agent) { m.agent.holding = false; life.prop(m.agent, { file: false }); } }
    hooks.changed();
  }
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
  function judge(l) { // the demo's stand-in for the real check
    if ([...letters.values()].some((o) => o !== l && o.verdict && plain(o.text) === plain(l.text) && o.company === l.company)) return 'duplicate';
    if (plain(l.text).split(' ').length < 4) return 'unclear';
    return THEMES[l.theme] || improvements.has(l.theme) ? 'clear' : 'asks';
  }
  function dispatch() {
    for (const l of letters.values()) {
      if (l.status !== 'arrived') continue; if (born) return; const c = byId(l.company); if (!c) continue;
      if (life.calls.length >= 3) return;
      const m = c.members.find((x) => !x.letter && x.agent && x.agent.kind === 'play' && !x.agent.call && !x.agent.ringing) || c.members.find((x) => !x.letter && !x.agent && !x.waiting); if (!m) continue;
      const boss = [cast.feedback, cast.owner, cast.trainer, cast.pay].find((x) => !x.call && !x.ringing); if (!boss) return;
      if (!m.agent) born = true; const a = m.agent || comeOut(c, m); m.letter = l; l.status = 'carried';
      const call = life.openCall(boss, a, [`${a.def.name}, a letter is waiting!`, 'On my way!'], { kind: 'job', job: { title: 'a letter' }, then: (w) => carry(w) });
      a.wantStop = false; life.run(a, life.answer(a, call), { kind: 'answer', label: 'on the phone: feedback has arrived', max: 200 }); say(a, 'New feedback!', 1.6, 'soft');
    }
  }
  /** A straight jetpack flight, for trips to the back streets where there is no walking map. */
  function* jumpTo(a, x, z) {
    const x0 = a.pos.x, z0 = a.pos.z, D = Math.hypot(x - x0, z - z0), dur = 1.6 + D / 14; a.mode = 'air'; a.vel.x = a.vel.z = 0; a.path = null; a.steer = null; a.hard = true;
    life.prop(a, { jetpack: true }); a.stand = 'fly'; a.ry = Math.atan2(x - x0, z - z0);
    for (let t = 0; t < 1;) { t = Math.min(1, t + life.dt / dur); const e = t * t * (3 - 2 * t); a.pos.set(x0 + (x - x0) * e, Math.sin(t * Math.PI) * clamp(D * 0.3, 6, 16), z0 + (z - z0) * e); if (!calm) world.fx.jet(a.pos); yield; }
    a.pos.y = 0; a.mode = 'ground'; a.hard = false; life.prop(a, { jetpack: false }); a.stand = 'idle'; world.fx.burst(new THREE.Vector3(x, 0.2, z), 'dust');
  }
  const office = (k) => [OWN.feedback[0] - 2 + (k % 3) * 1.8, OWN.feedback[1] + 10.5];
  function* carry(a) {
    const m = a.member, l = m.letter, c = a.company; if (!l) return; const p = PLOTS[c.slot], d = doorOf(p);
    a.kind = 'work'; a.t = 0; a.max = 200;
    if (l.status === 'carried' && !a.holding) {
      a.label = 'going to ' + c.name + ' for the letter';
      if (p.tier === 1) { if (calm) yield* life.goTo(a, d.x, d.z, { run: true, near: 1 }); else yield* life.travel(a, d.x, d.z); }
      if (p.tier > 1 || Math.hypot(a.pos.x - d.x, a.pos.z - d.z) > 3) yield* jumpTo(a, d.x, d.z);
      a.stand = 'think'; a.faceTo = p.ry + Math.PI; a.label = 'picking up the letter'; yield* life.wait(1.1); a.holding = true;
    }
    a.t = 0; life.prop(a, { file: true }); world.fx.burst(new THREE.Vector3(a.pos.x, 2.6, a.pos.z), 'sparkle'); say(a, 'Got the letter!'); a.label = 'taking the letter to ' + N('feedback'); a.stand = 'idle';
    if (p.tier > 1) yield* jumpTo(a, clamp(p.x, -26, 26), -31);
    const [ox, oz] = office(serial++);
    if (calm) yield* life.goTo(a, ox, oz, { run: true, near: 1 }); else yield* life.travel(a, ox, oz);
    if (Math.hypot(a.pos.x - ox, a.pos.z - oz) > 3.5) yield* jumpTo(a, ox, oz);
    a.stand = 'wave'; a.faceTo = Math.PI; a.label = 'handing the letter over'; yield* life.wait(1.2);
    life.prop(a, { file: false }); a.holding = false; m.letter = null; if (l.status === 'carried') toDesk(l); say(cast.feedback, 'Thank you, ' + a.def.name + '!'); a.stand = 'idle';
  }
  function* goHome(a) {
    a.label = 'going home'; const p = PLOTS[a.company.slot]; if (p.tier === 1) { const d = doorOf(p); yield* life.goTo(a, d.x, d.z, { run: false, near: 1 }); } else yield* jumpTo(a, clamp(p.x, -26, 26), -31);
    a.gone = 'soon';
  }

  // ---- the owner's stars ----------------------------------------------------------------------------------------------
  const SPOT = { feedback: [OWN.feedback[0] - 4, OWN.feedback[1] + 9.4], trainer: [OWN.trainer[0] + 4, OWN.trainer[1] + 9.4], owner: [OWN.owner[0] - 2, OWN.owner[1] + 9.4], pay: [OWN.pay[0] + 3, OWN.pay[1] + 9.4], companion: [OWN.owner[0] - 6, OWN.owner[1] + 10] };
  function* goSpot(a, x, z) { yield* life.goTo(a, x, z, { run: true, near: 0.8, max: 60 }); if (Math.hypot(a.pos.x - x, a.pos.z - z) > 3) yield* jumpTo(a, x, z); }
  const busy = (a) => !!(a.call || a.ringing);
  const stand = (a, pose, ry) => { a.stand = a.act ? a.act.move.pose : busy(a) ? 'phone' : pose; a.faceTo = ry; };
  function* feedbackLife(a) {
    const home = SPOT.feedback; let t = 0;
    for (;;) {
      a.t = 0; t += life.dt; stand(a, t % 9 < 1.6 ? 'think' : 'idle', 0.1); life.prop(a, { file: desk.checked.length > 0 }); a.label = desk.checked.length ? 'holding the checked folder' : 'waiting for letters at the office';
      // On the console the check is made by the owner on its page: the letters only lie here until then.
      if (site) { if (desk.queue.length) a.label = 'keeping the new feedback until it is checked'; yield; continue; }
      if (t > 16) { t = 0; if (!desk.queue.length) perform(a, 'two'); }
      if (desk.queue.length && !busy(a)) {
        const l = desk.queue[0]; life.prop(a, { file: false }); a.stand = 'think'; a.label = 'reading a letter'; yield* life.wait(1.4); perform(a, 'one'); a.stand = 'wave'; yield* life.wait(1);
        if (!l.verdict && !live) { l.verdict = judge(l); l.note = NOTES[l.verdict] || ''; }
        if (desk.queue[0] !== l) continue;
        if (!l.verdict) { say(a, 'Waiting for the check...'); yield* life.wait(3); desk.queue.push(desk.queue.shift()); continue; }
        desk.queue.shift(); l.status = 'checked'; desk.checked.push(l); desk.idle = 0; say(a, 'Stamp: ' + VERDICTS[l.verdict] + '!'); world.fx.burst(new THREE.Vector3(a.pos.x, 3.8, a.pos.z), l.verdict === 'clear' ? 'sparkle' : 'dust'); hooks.changed();
        continue;
      }
      desk.idle += life.dt;
      if (desk.checked.length && !desk.queue.length && !busy(a) && (desk.checked.length >= 3 || desk.idle > 7)) {
        a.label = 'walking to ' + N('trainer') + ' with the checked folder'; say(a, `All checked. ${N('trainer')}, look at this!`); a.t = 0; yield* goSpot(a, SPOT.trainer[0] - 2.8, SPOT.trainer[1]); perform(a, 'two');
        a.label = 'going through it with ' + N('trainer'); a.stage = 'talk'; stand(a, 'talk', 1.4); say(a, desk.checked.length + (desk.checked.length > 1 ? ' messages checked.' : ' message checked.'));
        for (let q = 0; q < 2.4; q += life.dt) { dojo.fill = clamp(q / 4.5, 0, 1); stand(a, 'talk', 1.4); yield; }
        say(cast.trainer, 'Good. I can teach this.'); perform(cast.trainer, 'two'); a.stand = 'cheer';
        for (let q = 2.4; q < 4.8; q += life.dt) { dojo.fill = clamp(q / 4.5, 0, 1); yield; }
        const folder = desk.checked.splice(0); for (const l of folder) l.status = 'trained'; hooks.changed();
        a.stage = null; a.label = 'carrying the final review to your tower'; a.t = 0; life.prop(a, { file: true }); yield* goSpot(a, SPOT.owner[0] - 2.8, SPOT.owner[1]);
        a.stage = 'report'; a.label = 'giving you the final review'; perform(a, 'two'); stand(a, 'wave', 1.4); yield* life.wait(1.2);
        for (const l of folder) { if (!letters.has(l.id)) continue; l.status = 'delivered'; health.delivered.set(l.id, (health.delivered.get(l.id) || 0) + 1); if (!l.theme || !(l.verdict === 'clear' || l.verdict === 'duplicate')) continue; const im = improvements.get(l.theme) || (!live && THEMES[l.theme] ? ready({ id: l.theme, ...THEMES[l.theme] }, true) : null); if (im) im.ready = true; }
        life.prop(a, { file: false }); hooks.bell(); say(cast.owner, 'A final review! Let me see.', 3.2); perform(cast.owner, 'two'); hooks.changed(); yield* life.wait(1.6);
        a.stage = null; a.label = 'walking back to the office'; a.t = 0; yield* goSpot(a, home[0], home[1]); dojo.fill = 0; desk.idle = 0;
      }
      yield;
    }
  }
  function* trainerLife(a) {
    const home = SPOT.trainer; let t = 0, next = 9;
    for (;;) {
      a.t = 0; t += life.dt; const f = cast.feedback.stage === 'talk';
      a.label = f ? 'studying the checked feedback' : 'preparing lessons at the hall';
      stand(a, f ? 'talk' : t % 11 < 2.2 ? 'think' : 'idle', f ? -1.4 : -0.1);
      if (t > next && !f) { next = t + 13; perform(a, random() < 0.5 ? 'one' : 'two'); }
      if (dojo.lesson && !f && !busy(a)) {
        const im = dojo.lesson; dojo.lesson = null; a.label = 'giving a lesson in the park'; perform(a, 'one'); yield* goSpot(a, 3, 38.5); perform(a, 'two'); stand(a, 'talk', Math.PI); say(a, 'Lesson time: ' + im.who + '.', 3); yield* life.wait(3.5); a.stand = 'wave'; yield* life.wait(3); world.fx.burst(new THREE.Vector3(a.pos.x, 3, a.pos.z), 'sparkle'); a.t = 0; yield* goSpot(a, home[0], home[1]);
      }
      yield;
    }
  }
  function* ownerLife(a) {
    let t = 0, next = 6; for (;;) { a.t = 0; t += life.dt; const g = cast.feedback.stage === 'report'; a.label = a.act ? 'powering up' : g ? 'receiving the final review' : 'looking after your tower'; stand(a, g ? 'cheer' : t % 13 < 2 ? 'wave' : 'idle', g ? -1.4 : -0.2); if (t > next) { next = t + 17; perform(a, 'one'); } yield; }
  }
  function* payLife(a) {
    let t = 0; for (;;) { a.t = 0; t += life.dt; a.cheer = Math.max(0, (a.cheer || 0) - life.dt); a.label = a.cheer > 0 ? 'celebrating a payment' : 'keeping the payments book'; stand(a, a.cheer > 0 ? 'dance' : t % 9 < 1.8 ? 'think' : 'idle', 0.15); yield; }
  }
  /** The little companion: follows you, holds letters inside, splits when busy, melts when there is nothing to do at night. */
  function* companionLife(a) {
    let t = 0;
    for (;;) {
      a.t = 0; t += life.dt; const o = cast.owner, n = desk.queue.length + desk.checked.length;
      a.person.set({ letters: Math.min(3, n), split: n >= 3 });
      a.label = n >= 3 ? 'split in two, holding letters' : n ? 'holding letters safe inside' : world.night > 0.8 && t % 30 < 14 ? 'asleep in a puddle' : 'bouncing along beside you';
      const gx = o.pos.x - 4, gz = o.pos.z + 1.5;
      if (Math.hypot(a.pos.x - gx, a.pos.z - gz) > 3 && !busy(a)) { a.stand = 'idle'; yield* life.goTo(a, gx, gz, { run: true, near: 1.2, max: 30 }); }
      stand(a, a.label === 'asleep in a puddle' ? 'sleep' : o.act ? 'jump' : t % 8 < 1.5 ? 'cheer' : 'idle', 0.1);
      yield;
    }
  }
  // the townspeople: more of them as more companies live here
  const folk = createFolk({ world, life, make, vanish, random, letters: () => [...letters.values()].some((l) => l.status === 'arrived') });
  const crowd = () => Math.min(hooks.crowd || 44, 34 + companies.length);
  const SCRIPTS = { feedback: feedbackLife, trainer: trainerLife, owner: ownerLife, pay: payLife, companion: companionLife };
  for (const k in SCRIPTS) {
    const h = heroes[k], a = cast[k] = make(k, { name: h.name, title: h.title, look: { shirt: h.color }, color: h.color }, h.create(), { cast: true, hero: h, spec: { name: h.name, title: h.title } });
    a.pos.set(SPOT[k][0], 0, SPOT[k][1]); a.ry = 0;
  }

  /** Whoever has nothing to do gets the next thing: a waiting call, a letter still in hand, home, or play. */
  function idle(a) {
    if (a.folk) return folk.idle(a);
    if (a.cast) return life.run(a, SCRIPTS[a.id](a), { kind: 'work', label: 'at work', max: 200 });
    if (a.ringing) { const c = a.ringing; return life.run(a, life.answer(a, c), { kind: 'answer', label: 'on the phone', max: 200 }); }
    if (a.member.letter) return life.run(a, carry(a), { kind: 'work', label: 'carrying a letter', max: 200 });
    if (out() > CAP() && a.kind === 'play') return life.run(a, goHome(a), { kind: 'work', label: 'going home', max: 60 });
    const x = life.play.choose(a); a.prefer = null; a.recent.push(x.key2 || x.key); if (a.recent.length > 3) a.recent.shift(); life.run(a, x.run(a), { kind: 'play', label: x.label, max: x.max * 1.3 + 15 });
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
    im.state = state; if (state === 'approved') { dojo.lesson = im; hooks.flash(cast.owner); perform(cast.owner, 'one'); hooks.burst(cast.owner.pos.x, 3.4, cast.owner.pos.z, 'sparkle'); } else if (dojo.lesson === im) dojo.lesson = null;
    hooks.changed(); return true;
  }
  function paid({ company, amount, date }) {
    const c = byId(company); if (!c) return false; const n = Number(amount); const sum = Number.isFinite(n) && n > 0 ? n : c.fee;
    c.paid = true; payments.push({ company, name: c.name, amount: sum, date: clean(date, 20) });
    hooks.van(c); hooks.changed(); return true;
  }
  const received = () => { cast.pay.cheer = 4; say(cast.pay, 'A payment came in!'); hooks.burst(cast.pay.pos.x, 3.2, cast.pay.pos.z, 'confetti'); perform(cast.owner, 'one'); };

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
  const goLive = () => {
    if (live) return; live = true;
    for (const c of companies.filter((x) => x.example)) removeCompany(c.id);
    letters.clear(); improvements.clear(); payments.length = 0; health.delivered.clear(); desk.queue.length = desk.checked.length = 0; dojo.lesson = null; dojo.fill = 0;
    for (const c of companies) for (const m of c.members) { m.letter = null; if (m.agent) { m.agent.holding = false; life.stop(m.agent); } }
    hooks.live(); hooks.changed();
  };
  const cap = (s) => s[0].toUpperCase() + s.slice(1) + '.';
  const waiting = () => [...improvements.values()].filter((i) => i.ready && i.state === 'wait');
  const sim = {
    companies, letters, improvements, payments, cast, desk, dojo, health, agents, life, heroes, waiting, perform, get trained() { return live ? [] : TRAINED; },
    setClosed, settle, letterOnDesk, add: addCompany,
    get live() { return live; }, byId, VERDICTS,
    stats() { const bringing = companies.reduce((n, c) => n + c.members.filter((m) => m.letter).length, 0); return { companies: companies.length, playing: agents.filter((a) => a.company && a.kind === 'play').length, bringing, waiting: Math.min(MAX_CARDS, waiting().length), all: waiting().length }; },
    setDemo(v) { demo = v; },
    folk,
    /** Builds one carrier's body ahead of time, when the page has nothing else to do. */
    prepare() { for (const c of companies) for (const m of c.members) if (!m.person && !m.agent) { m.person = createChar(m.spec); m.person.root.visible = false; return true; } return false; },
    start() { for (const c of COMPANIES) if (demo) { addCompany(c, true); byId(c.id).example = true; } if (!demo) goLive(); folk.sync(crowd(), true); },
    update(dt) {
      if (demo && !live) { nextDemo -= dt; if (nextDemo <= 0) nextDemo = demoStep(); }
      // at most one new body is built in any one update
      born = arrive(); dispatch();
      if ((again -= dt) <= 0) { again = 1.2; if (!born && out() < CAP()) { const free = (m) => !m.agent && !m.letter && !m.waiting, c = companies.find((x) => x.members.some(free)); if (c) { comeOut(c, c.members.find(free)); born = true; } } }
      if (!born) folk.sync(crowd()); folk.update(dt);
      life.frame(dt, idle); folk.roam(dt, life.time);
      for (const k in cast) { const a = cast[k]; if (!a.act) continue; a.act.t += dt; const u = a.act.t / a.act.move.seconds; if (u >= 1) { a.act.move.end?.(a); a.act = null; } else a.act.move.frame?.(a, u, dt); }
      for (let i = agents.length - 1; i >= 0; i--) if (agents[i].gone === 'soon') { const a = agents[i]; a.gone = false; vanish(a); }
    },
    api: {
      companyAdded: (e = {}) => { goLive(); const id = addCompany(e); if (id) { const c = byId(id); c.fresh = true; hooks.popped(c); } return id; },
      companyRemoved: (e = {}) => { goLive(); return removeCompany(e.id); },
      feedbackArrived: (e = {}) => { goLive(); return feedback(e); },
      feedbackChecked: (e = {}) => { goLive(); return checked(e); },
      reviewReady: (e = {}) => { goLive(); return !!ready(e); },
      improvementDecided: (e = {}) => { goLive(); return decide(e); },
      paymentArrived: (e = {}) => { goLive(); return paid(e); },
    },
    ui: { add(name) { const id = addCompany({ name, agents: 2 }); if (id) { const c = byId(id); c.fresh = true; hooks.popped(c); } return id; }, remove: removeCompany, decide },
    received,
    /** Who they are, what they do now, why, what next, and how it connects. */
    about(a) {
      const c = a.company, l = a.member?.letter, now = cap(a.label);
      if (a.folk) return { now, why: 'Lives in the town.', next: 'Get on with the day.', link: 'Part of the town: not a company or its staff, and carries nobody\'s feedback.' };
      if (c) return { now, why: l ? '"' + l.text + '"' : 'No new feedback from ' + c.name + ' right now.', next: l ? N('feedback') + ' checks it and stamps it.' : 'A call when ' + c.name + ' writes something.', link: 'Carries feedback for ' + c.name + ' only. Never sees or brings their files.' };
      if (a.id === 'feedback') return { now, why: `${desk.queue.length} waiting to be checked, ${desk.checked.length} checked.`, next: desk.checked.length ? `Talk it through with ${N('trainer')}, then bring you the review.` : 'Check the next letter that arrives.', link: `Gets letters from the carriers, works with ${N('trainer')}, reports to you.` };
      if (a.id === 'trainer') return { now, why: 'So the agents get better from what companies say.', next: 'Teach what you approve. Nothing changes until you do.', link: `Gets checked feedback from ${N('feedback')}.` };
      if (a.id === 'owner') return { now, why: 'So the answer is always yours to give.', next: 'Show you the improvements that wait.', link: `Gets the final review from ${N('feedback')}.` };
      if (a.id === 'companion') return { now, why: 'To keep the letters safe while they wait.', next: 'Follow you wherever you go.', link: 'Goes everywhere with you.' };
      const due = companies.filter((x) => !x.paid).length; return { now, why: due ? due + (due > 1 ? ' companies have' : ' company has') + ' not paid yet.' : 'Everyone has paid.', next: 'Match the next payment to its company.', link: 'Watches payments from every company. Cannot move money.' };
    },
  };
  return sim;
}
