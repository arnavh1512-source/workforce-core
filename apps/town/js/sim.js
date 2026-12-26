// The life of the town. Each agent runs one script (a generator) at a time; every frame advances it once.
// Nothing here is real work: until a live feed calls applyEvent(), all jobs are made up.
import * as THREE from 'three';
import { createPerson } from './people.js';
import { AGENTS, DOMAINS, TEMPLATES, CLIENTS, YES, PHONE_CHATS, CHATS, LINKS, STARS, fill, CONNECTED } from './data.js';
import { HOMES, FRONT } from './layout.js';
import { createNav } from './nav.js';
import { createTraffic } from './traffic.js';
import { createPlay } from './play.js';
import { createRoles } from './roles.js';
import { createMoves, WALK, RUN, MAX_CALLS } from './move.js';

const MAX_CARDS = 3;
const NEEDS_OK = /\b(send|sent|sending|email|e-mail|mail|message|text|whatsapp|publish|post|pay|reply|call|invoice|remind|tell (the|our|a) (customer|client))/i;
const hypot = Math.hypot, clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const ease = (t) => t * t * (3 - 2 * t);
const wrapA = (a) => Math.atan2(Math.sin(a), Math.cos(a));

// `company`: the town of a company on its site (ADR-0083). It is live before its first frame, and nothing in it is made up.
export function createSim(world, { onEvent = () => {}, random = Math.random, company = false } = {}) {
  const rnd = random, pick = (l) => l[Math.floor(rnd() * l.length)];
  let DT = 0.016, T = 0, warming = false, live = company, jobNo = 0;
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

  // ---- walking, travel and phone calls: move.js, shared with the owner's town ------------------------------------------
  const laneFor = (to, here) => {
    let lane = rnd() < 0.5 ? 1 : -1, goal = null;
    if (to) { goal = world.curbOf(to.x, to.z).s; const up = traffic.ahead(here, goal, 1) < traffic.L / 2 ? 1 : -1; lane = traffic.dirOf[1] === up ? 1 : -1; }
    return { lane, goal };
  };
  const { take, drop, prop, say, pose, setHard, face, burst, yawOf, cleanup, run, wait, route, steer, goTo, hop, land, follow, moveGround, drive, flyLaps, travel, openCall, endCall, updateCall, canRing, phoneOut, answer, count } = createMoves({ world, agents, calls, slots, health, rnd, pick, nav, traffic, laneFor, log, play: () => play,
    clock: { get dt() { return DT; }, get t() { return T; }, get warming() { return warming; } }, colorOf: (a) => DOMAINS[a.def.home].color, onCall: (c) => emit('call', { call: c }) });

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
  const idle = (a) => a.kind === 'play' && !a.away && !a.rest && !a.plan && !a.locked && !a.job && !a.call && !a.ringing && !a.reserved && !a.hard && !a.inbox.length;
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
  const roles = createRoles({ world, agents, byId, jobs, nav, rnd, pick, wait, goTo, say, prop, pose, face, run, idle, log, emit, promote, makeJob, burst, time: () => T, dt: () => DT, live: () => live, company });
  const play = createPlay({ world, nav, traffic, rnd, pick, wait, goTo, hop, land, face, take, drop, count, say, prop, pose, setHard, steer, route, follow, burst, yawOf, drive, flyLaps, dt: () => DT, time: () => T, vec: () => new THREE.Vector3(),
    // a joke about a paid invoice could be taken for news
    chats: company ? CHATS.filter((c) => !/invoice|file/i.test(c.join(' '))) : CHATS });

  // ---- who is in a company's town (ADR-0083) ---------------------------------------------------------
  /** `ids` are not in this town: hidden, taken out of every game and call, until a later call leaves them out. */
  function setAway(ids) {
    for (const a of agents) {
      const away = ids.has(a.id); if (!!a.away === away) continue;
      a.away = away; a.person.root.visible = !away;
      if (away) {
        for (const c of [...calls]) if (c.from === a || c.to === a) { c.then = null; endCall(c); }
        if (a.gen) { const g = a.gen; a.gen = null; g.return(); }
        cleanup(a); a.job = a.step = a.desk = a.call = a.ringing = a.reserved = a.say = null; a.inbox.length = 0; a.mode = 'ground'; a.pos.set(0, -200, 0);
      } else { const p = play.randomPark(); a.pos.set(p.x, 0, p.z); nextThing(a); }
    }
  }
  /** `ids` cannot work just now: they go to their own door and sleep there until a later call leaves them out. */
  function setResting(ids) { for (const a of agents) { const rest = ids.has(a.id); if (!!a.rest === rest) continue; a.rest = rest; if (rest && a.kind === 'play') a.wantStop = true; } }
  function* resting(a) {
    const gate = world.buildings[a.def.home].gate; yield* goTo(a, gate.x, gate.z, { near: 1.2, max: 60 });
    face(a, gate.x, gate.z + 40); pose(a, 'sleep'); let z = 1;
    while (a.rest) { a.t = 0; z -= DT; if (z < 0) { z = 5 + rnd() * 6; say(a, 'Zzz', 2.2, 'soft'); } yield; }
  }

  // ---- repeated work (ADR-0087): a department's agent walks to the front with a rolled plan and waits there ----
  const roll = new THREE.Group();
  for (const [r, long, colour, x] of [[0.18, 1.3, '#fff4df', 0], [0.195, 0.22, '#e8333a', 0], [0.1, 1.36, '#c9a86a', 0]]) {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, long, 16), new THREE.MeshStandardMaterial({ color: colour, roughness: 0.8 }));
    m.rotation.z = Math.PI / 2; m.position.x = x; roll.add(m);
  }
  roll.position.set(0, 1.2, 0.78); roll.rotation.z = 0.3;
  let bringing = null;
  const stopNow = (a) => { if (a.hard) { a.wantStop = true; return; } if (a.gen) { const g = a.gen; a.gen = null; g.return(); } cleanup(a); a.mode = 'ground'; a.pos.y = 0; };
  /** `p` is `{ agent, line }`, or null. One at a time; the town says only what the site gave. */
  function setPlan(p) {
    const next = p ? byId[p.agent] || null : null;
    if (bringing && bringing !== next) { bringing.plan = null; bringing.say = null; bringing.wantStop = true; bringing.person.root.remove(roll); if (bringing.label === PLAN_LABEL) stopNow(bringing); }
    const fresh = next && bringing !== next; bringing = next;
    if (!next) return;
    next.plan = String(p.line).slice(0, 120);
    if (fresh) { next.person.root.add(roll); if (next.kind === 'play') stopNow(next); }
  }
  const PLAN_LABEL = 'waiting with a plan';
  function* presenting(a) {
    yield* goTo(a, FRONT.x, FRONT.z, { run: true, near: 0.9 });
    let next = 0;
    while (a.plan) {
      a.t = 0; face(a, world.camera.position.x, world.camera.position.z); a.look = { pos: world.camera.position };
      if (T > next) { next = T + 3; say(a, a.plan, 4, 'you-reply'); pose(a, a.stand === 'wave' ? 'idle' : 'wave'); }
      yield;
    }
    a.look = null;
  }

  function nextThing(a) {
    if (a.plan && !a.ringing) return run(a, presenting(a), { kind: 'play', label: PLAN_LABEL, max: 90 });
    if (a.rest && !a.ringing) return run(a, resting(a), { kind: 'play', label: 'resting until there is an AI key', max: 90 });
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
    // Outcome (ADR-0055). `id` is the result's id on the company site.
    resultReady: { check: (e) => e.id && house(e.from) && !world.outcome.find(e.id), run: (e) => { world.outcome.add({ id: String(e.id), from: e.from, title: txt(e.title, 60) || 'Finished work', state: 'ready', live: true }); } },
    resultDelivered: { check: (e) => e.id && (!!world.outcome.find(e.id) ? world.outcome.find(e.id).state === 'ready' : !!house(e.from)), run: (e) => { const it = world.outcome.find(e.id); if (it) world.outcome.set(it, 'delivered'); else { world.outcome.add({ id: String(e.id), from: e.from, title: txt(e.title, 60) || 'Finished work', state: 'delivered', live: true, fetched: true, picked: true, carried: true }); world.outcome.ring(); } } },
    resultAccepted: { check: (e) => !live || world.outcome.find(e.id)?.state === 'delivered', run: (e) => { world.outcome.set(world.outcome.find(e.id), 'accepted'); burst(world.outcome.x, 6, world.outcome.z, 'sparkle'); } },
    // The company site's tour (ADR-0061): the Guide walks to the house being explained.
    tourStop: { check: (e) => !!house(e.building), run: (e) => { roles.guide('', e.building); } },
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
      if (a.away) continue;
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
      a.person.root.userData.busy = !!(a.job || a.call || a.ringing); // nothing for a party is put in busy hands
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
    return { id, name, title: a.def.title, does: a.def.does, home: a.def.home, planned: !a.def.local && !!(a.def.planned || DOMAINS[a.def.home].planned), written: a.def.real, onSite: CONNECTED.has(a.def.real), status: st, now, why, next, progress: a.step && a.desk ? a.step.progress : null, connected: rel.slice(0, 6), inbox: a.inbox.map((q) => q.job.title), log: a.log.slice(-6).reverse(),
      job: show && { id: show.id, title: show.title, status: show.status, demo: show.demo, steps: show.steps.map((s) => ({ label: s.label, state: s.state, agent: s.agent, name: s.agent ? byId[s.agent].def.name : 'You' })) } };
  }
  const cap = (s) => s[0].toUpperCase() + s.slice(1);
  const STAR_WORDS = {
    gigi: ['This is where people arrive, so the Guide waits here.', 'Walk you to whatever you ask about.'], fern: ['New files come to this table first.', 'Sort the next file that arrives, and ask you if unsure.'],
    dash: ['Finished work ends at the hall, so Dash waits beside it.', 'Fetch the next finished piece and ring the bell.'], ambrose: ['The stall is where ideas are kept until there is room for one.', 'Offer one idea, when nothing else needs you more.'], tam: ['The classroom is ready for the next short lesson.', 'Call two or three over for the next lesson.'],
  };
  const DUTY_WORDS = {
    round: ['Something is finished and belongs in the Outcome hall.', 'Back beside the hall.'], collect: ['Finished work has arrived.', 'Back to the park.'],
    trainer: ['A short lesson keeps everyone sharp.', 'Back to the park until the next lesson.'], pupil: ['Tam is teaching something useful.', 'Back to the park, a bit wiser.'],
    advisor: ['There is one idea worth your time, if you want it.', 'Put it on a card. You can dismiss it.'], atStall: ['Ideas come to those who watch the whole town.', 'Offer one idea, when there is room for it.'],
    atEntrance: ['New visitors come in this way.', 'Walk you to whatever you ask about.'], feedback: ['What you think should reach AK, who runs this app.', 'Carry the box to the next person.'],
    lookout: ['Campaign ideas start with what others are doing.', 'Note what was seen, and where.'], tinker: ['A machine is only useful if it can be undone.', 'Preview, dry run, your OK, then undo ready.'],
    evebrief: ['It is evening: time to say what got done.', 'Plan tomorrow.'],
  };

  // Everyone starts somewhere in the park.
  for (const a of agents) { if (a.def.star) { a.pos.set(HOMES[a.id].x, 0, HOMES[a.id].z); a.ry = 0; nextThing(a); continue; } let p = play.randomPark(); for (let k = 0; k < 30 && agents.some((b) => b !== a && hypot(b.pos.x - p.x, b.pos.z - p.z) < 1.6); k++) p = play.freeNear(p.x, p.z, 8); a.pos.set(p.x, 0, p.z); nextThing(a); }

  return { starNow: roles.starNow, guide: roles.guide, answerQuestion: roles.answerQuestion, dayBrief: roles.dayBrief, machineStages: roles.machineStages, roles, agents, jobs, calls, people, slots, health, nav, traffic, play, byId, update, warm, stageOpening, stats, status, brief, assign, approve, decline, gather, applyEvent, setAway, setResting, waiting: waitingJobs, findAgent, setPlan, get time() { return T; }, get live() { return live; } };
}
