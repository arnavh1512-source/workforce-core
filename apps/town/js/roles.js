// What the newer townsfolk do: sorting files, carrying parcels, guiding, lessons, the evening brief,
// the Advisor's one idea and the little machine. Like the rest of the demo, everything is made up.
import * as THREE from 'three';
import { Kit, toy, rbox, cyl, ball, torus, box, puck } from './build.js';
import { PLACES, COFFEE, STALL, MACHINE, LESSON, ENTRANCE, HOMES, OUTCOME, toWorld } from './layout.js';
import { DOMAINS, FILES, CLIENTS, IDEAS, LESSONS, STARS } from './data.js';
import { createCarrier } from './outcome.js';

const PI = Math.PI, MAX_DOTS = 90;
const DEPTS = ['finance', 'sales', 'support', 'legal', 'it', 'procurement', 'reports', 'frontdesk', 'hr', 'marketing', 'invoice', 'inventory', 'operations'];
const STAGES = ['Preview', 'Dry run', 'Your OK', 'Undo ready'];

export function createRoles(c) {
  const { world, agents, byId, jobs, rnd, pick, wait, goTo, say, prop, pose, face, run, emit, log } = c;
  const nameOf = (b) => DOMAINS[b]?.name || world.buildings[b]?.name || b;
  const camera = () => world.camera.position;
  const lookAtYou = (a) => { face(a, camera().x, camera().z); a.look = { pos: camera() }; };
  const at = (b) => world.buildings[b].post?.stand || world.buildings[b].gate;
  const filed = {}; // building id -> files the Sorter (or the live feed) put there
  const addFile = (b, name) => { (filed[b] = filed[b] || []).unshift(String(name).slice(0, 60)); filed[b].length = Math.min(filed[b].length, 4); };

  // ---- parcels and the cargo bike ----------------------------------------------------------------
  const parcels = []; let parcelNo = 0, nextParcel = 4;
  function shelves() {
    for (const id of DEPTS) world.buildings[id].setParcels?.(parcels.filter((p) => p.where === id).map((p) => p.state));
  }
  function addParcel(from, to, { state = 'new', title, id } = {}) {
    if (!world.buildings[from]?.post || !world.buildings[to]?.post || from === to) return null;
    const p = { id: id || 'parcel' + ++parcelNo, from, to, state, where: state === 'new' ? from : state === 'accepted' ? to : from, title: title || pick(FILES[from]), age: 0, live: !!id };
    parcels.push(p); while (parcels.length > 30) parcels.shift(); shelves(); emit('parcel', { parcel: p }); return p;
  }
  const waits = (p) => p.state === 'new' && p.where === p.from; // still to be picked up
  const bikeKit = new Kit();
  { const k = bikeKit;
    for (const z of [1.25, -0.85]) { k.add(torus(0.34, 0.09, 6, 18), '#2a2c3d', { p: [0, 0.4, z], r: [0, PI / 2, 0] }); k.add(puck(0.1, 0.16, 0.04, 8), '#dfe4f2', { p: [-0.08, 0.4, z], r: [0, 0, -PI / 2] }); }
    k.add(rbox(0.16, 0.16, 2.1, 0.05), '#e8333a', { p: [0, 0.46, 0.2] }); k.add(cyl(0.06, 0.06, 0.55, 6), '#e8333a', { p: [0, 0.36, -0.32] }); k.add(rbox(0.42, 0.14, 0.62, 0.06), '#3a2b2b', { p: [0, 0.55, -0.22] });
    k.add(cyl(0.06, 0.06, 1.2, 6), '#e8333a', { p: [0, 0.82, 0.86], r: [-0.3, 0, 0] }); k.add(rbox(0.9, 0.09, 0.09, 0.03), '#2a2c3d', { p: [0, 1.4, 0.68] }); for (const s of [-1, 1]) k.add(ball(7, 5), '#ffcf45', { p: [s * 0.47, 1.4, 0.68], s: 0.09 });
    k.add(rbox(0.9, 0.14, 0.8, 0.05), '#e8333a', { p: [0, 0.62, -1.02] }); k.add(rbox(0.85, 0.62, 0.72, 0.08), '#ffcf45', { p: [0, 1.0, -1.02] }); k.add(box(0.87, 0.12, 0.74), '#fff4df', { p: [0, 1.06, -1.02] });
    k.add(ball(8, 6), '#fff6cf', { p: [0, 0.95, 1.14], s: 0.13, glow: 1.6 }); }
  const bike = bikeKit.mesh(); bike.name = 'bike'; world.scene.add(bike);
  const carried = new THREE.Mesh((() => { const k = new Kit(); k.add(rbox(0.62, 0.42, 0.5, 0.05), '#d9a25c', { p: [0, 1.52, -1.02] }); k.add(box(0.64, 0.09, 0.52), '#fff0c8', { p: [0, 1.52, -1.02] }); k.add(box(0.12, 0.44, 0.52), '#fff0c8', { p: [0, 1.52, -1.02] }); return k.build(); })(), toy);
  carried.visible = false; bike.add(carried);
  const park = () => { const p = at('frontdesk'); bike.position.set(p.x + 0.4, 0, p.z - 2.6); bike.rotation.y = 0.5; }; park();

  function* ride(a, x, z) {
    a.bike = true; const ok = yield* goTo(a, x, z, { run: true, near: 1.2, max: 60 }); a.bike = false; pose(a, 'idle'); return ok;
  }
  function* mount(a) { // walk to the bike, then off
    if (Math.hypot(bike.position.x - a.pos.x, bike.position.z - a.pos.z) > 1.6) yield* goTo(a, bike.position.x, bike.position.z, { run: true, near: 1.4 });
    a.bikeOn = true;
  }
  function* courier(a) {
    const p = parcels.find(waits); if (!p) return;
    const job = c.makeJob({ id: 'courier', domain: 'frontdesk', title: `Parcel for ${nameOf(p.to)}`, why: `${nameOf(p.from)} has something for ${nameOf(p.to)}.`, result: 'The parcel is delivered, or comes back.', steps: [{ agent: a.id, label: 'Carry the parcel', doing: 'carrying a parcel', secs: 1 }] }, { duty: true });
    const step = job.steps[0]; step.state = 'now'; a.job = job; a.step = step; a.kind = 'work'; a.max = 170; a.t = 0;
    try {
      const from = at(p.from), to = at(p.to);
      a.label = `riding to the ${nameOf(p.from)} post`; yield* mount(a); yield* ride(a, from.x, from.z); step.progress = 0.3;
      face(a, from.x - Math.sin(world.buildings[p.from].ry) * 2, from.z - Math.cos(world.buildings[p.from].ry) * 2); pose(a, 'idle'); p.where = null; shelves(); prop(a, { parcel: true }); a.label = 'picking up the parcel'; yield* wait(1.6); prop(a, { parcel: false }); carried.visible = true;
      a.label = `taking a parcel to ${nameOf(p.to)}`; yield* ride(a, to.x, to.z); step.progress = 0.8;
      carried.visible = false; prop(a, { parcel: true }); a.label = 'handing it over'; say(a, 'Parcel for you!', 1.8); yield* wait(1.8);
      const back = !p.live && rnd() < 0.22;
      if (!back) { p.where = p.state === 'returned' ? p.from : p.to; if (!p.live) p.state = 'accepted'; p.age = 0; shelves(); prop(a, { parcel: false }); say(a, p.state === 'accepted' ? 'Accepted, thank you!' : 'Left on the shelf.', 2, 'soft'); log(a, p.state === 'accepted' ? `Delivered a parcel from ${nameOf(p.from)} to ${nameOf(p.to)}: accepted (demo).` : `Took a parcel to ${nameOf(p.to)}.`); emit('parcel', { parcel: p }); }
      else {
        say(a, 'They sent it back.', 2.2); yield* wait(1.4); prop(a, { parcel: false }); carried.visible = true; a.label = `bringing a returned parcel back to ${nameOf(p.from)}`; yield* ride(a, from.x, from.z); carried.visible = false;
        p.where = p.from; p.state = 'returned'; p.age = 0; shelves(); log(a, `${nameOf(p.to)} returned a parcel to ${nameOf(p.from)} (demo).`); emit('parcel', { parcel: p });
      }
      step.progress = 1; step.state = 'done'; job.status = 'done';
    } finally {
      a.bike = false; a.bikeOn = false; carried.visible = false; if (job.status !== 'done') { job.status = 'done'; job.dropped = true; }
      if (p.where === null) { p.where = p.from; shelves(); }
      a.job = a.step = null; prop(a, { parcel: false });
    }
  }

  // ---- the File Sorter ---------------------------------------------------------------------------
  const questions = () => jobs.filter((j) => j.question && (j.status === 'waiting' || j.status === 'held'));
  function ask(job) { job.status = 'held'; c.promote(); }
  function answerQuestion(id, choice) {
    const j = jobs.find((x) => x.id === id); if (!j || !j.question || j.status !== 'waiting') return false;
    const picked = j.question.choices.find((x) => x.id === choice); if (!picked) return false;
    j.answer = picked.id; j.status = 'done'; j.finished = c.time(); c.promote(); emit('answer', { job: j, liveId: j.liveId, choice: picked.id }); return true;
  }
  function* sorter(a) {
    const from = pick(['frontdesk', 'townhall', ...DEPTS]), others = DEPTS.filter((d) => d !== from), to = pick(others), file = pick(FILES[to]), unsure = rnd() < 0.3 && !questions().length;
    const job = c.makeJob({ id: 'sort', domain: 'townhall', title: `Sort “${file}”`, why: `A new file arrived in the ${nameOf(from)} inbox.`, result: 'The file is in the right building, or set aside for you.', steps: [{ agent: a.id, label: 'Look inside and file it', doing: 'sorting a file', secs: 1 }] }, { duty: true });
    const step = job.steps[0]; step.state = 'now'; a.job = job; a.step = step; a.kind = 'work'; a.max = 170; a.t = 0;
    let q = null;
    try {
      const box_ = at(from); a.label = `collecting a file from the ${nameOf(from)} inbox`; yield* goTo(a, box_.x, box_.z, { run: true, near: 1 });
      prop(a, { file: true }); a.label = 'looking inside the file'; pose(a, 'think'); say(a, 'Let me look inside…', 2.2, 'thought'); yield* wait(2.6); step.progress = 0.4;
      let dest = to;
      if (unsure) {
        a.label = 'coming to ask you'; yield* goTo(a, HOMES.fern.x, HOMES.fern.z, { run: true, near: 0.8 });
        const alt = pick(others.filter((d) => d !== to));
        q = c.makeJob({ id: 'question', domain: 'townhall', title: `Where does “${file}” belong?`, why: 'The File Sorter is not sure.', result: '', steps: [] }, { duty: true, heldBy: a.id, question: { text: `It could be for ${nameOf(to)} or ${nameOf(alt)}.`, choices: [{ id: to, name: nameOf(to) }, { id: alt, name: nameOf(alt) }] } });
        ask(q); a.label = 'waiting for your answer'; a.asking = q; lookAtYou(a); pose(a, 'wave'); say(a, 'I am not sure. Can you tell me?', 3.5, 'you-reply'); const until = c.time() + 75; let n = 0;
        while (!q.answer && q.status !== 'declined' && c.time() < until) { lookAtYou(a); pose(a, n++ % 240 < 90 ? 'wave' : 'idle'); a.t = 0; yield; }
        a.look = null; a.asking = null;
        if (!q.answer) { if (q.status !== 'declined') { q.status = 'done'; q.dropped = true; c.promote(); } say(a, 'I will keep it aside. Nothing moved.', 2.6); log(a, `Set “${file}” aside. Nothing was moved.`); yield* wait(2.4); job.status = 'done'; job.dropped = true; return; }
        dest = q.answer; say(a, `${nameOf(dest)} it is. Thank you!`, 2);
      }
      a.label = `walking the file to ${nameOf(dest)}`; const d = at(dest); yield* goTo(a, d.x, d.z, { run: true, near: 1 }); step.progress = 0.9;
      pose(a, 'cheer'); prop(a, { file: false }); addFile(dest, file); say(a, `Filed in ${nameOf(dest)}.`, 2); log(a, `Filed “${file}” in ${nameOf(dest)} (demo).`); c.burst(d.x, 2.6, d.z, 'sparkle'); emit('filed', { file, building: dest }); yield* wait(1.2);
      step.progress = 1; step.state = 'done'; job.status = 'done';
    } finally {
      if (q && (q.status === 'waiting' || q.status === 'held')) { q.status = 'done'; q.dropped = true; c.promote(); }
      if (job.status !== 'done') { job.status = 'done'; job.dropped = true; }
      a.asking = null; a.job = a.step = null; prop(a, { file: false });
    }
  }

  // ---- the Guide ---------------------------------------------------------------------------------
  const dots = new THREE.InstancedMesh(new THREE.CircleGeometry(0.34, 10).rotateX(-PI / 2), new THREE.MeshBasicMaterial({ color: '#ff7a1f', toneMapped: false }), MAX_DOTS);
  dots.count = 0; dots.frustumCulled = false; dots.renderOrder = 3; world.scene.add(dots);
  let trail = null; const M = new THREE.Matrix4(), Q = new THREE.Quaternion(), S = new THREE.Vector3(), V = new THREE.Vector3();
  function drawTrail(x0, z0, x1, z1) {
    const path = c.nav.path(x0, z0, x1, z1) || [x1, z1], pts = []; let x = x0, z = z0, carry = 1.2;
    for (let i = 0; i < path.length; i += 2) {
      const dx = path[i] - x, dz = path[i + 1] - z, d = Math.hypot(dx, dz);
      let s = carry; for (; s < d && pts.length < MAX_DOTS - 1; s += 1.3) pts.push([x + dx * s / d, z + dz * s / d]);
      carry = s - d; x = path[i]; z = path[i + 1];
    }
    pts.push([x, z]); trail = { pts, until: c.time() + 22 }; dots.count = pts.length;
  }
  function* guideTo(a, place) {
    a.label = `showing you the way to ${place.name}`; drawTrail(a.pos.x, a.pos.z, place.x, place.z);
    const e = c.nav.nearestFree(place.x, place.z, { road: false }); yield* goTo(a, e.x, e.z, { run: true, near: 1.4, max: 40 });
    lookAtYou(a); pose(a, 'wave'); say(a, place.line, 4.5, 'you-reply'); yield* wait(2); pose(a, 'talk'); a.person.talking = true; a.label = `explaining ${place.name}`; yield* wait(4); a.person.talking = false; pose(a, 'idle'); yield* wait(6); a.look = null;
  }
  const HOWTO = [
    [/\b(approve|ok|say yes|accept|decline|reject)\b/, 'cards', 'Cards waiting for your OK appear on the right, under the clock. Press “OK, go ahead” or “Not now”. I never press them for you.'],
    [/\b(give|assign|ask).*\b(work|task|job)|\b(work|task|job)\b/, 'townhall', 'Click a person or a building button, type what you want in the box at the bottom and press send. In this demo they act it out.'],
    [/\b(results?|outcome|finished)\b/, 'dash', 'Finished work is carried by Dash to the Outcome hall, at the front of town. Click the hall to see it. The real results are on the company site, under Outcome.'],
    [/\b(files?|documents?|papers?)\b/, 'frontdesk', 'Click a building to see its Files list. They are example files until the login step is built.'],
    [/\b(time|night|day|clock)\b/, 'fountain', 'Use the slider at the top right to change the time of day, or ask me to “make it night”.'],
    [/\b(pause|stop|freeze)\b/, 'fountain', 'The button at the top right pauses the town. The space bar does too.'],
    [/\b(feedback|complain|suggest)\b/, 'bea', 'Tell Bea. What you tell her is shared with AK, who runs this app. In this demo nothing is sent.'],
    [/\b(move|zoom|turn|look around|camera)\b/, 'fountain', 'Drag to move, scroll or pinch to zoom, double click to fly to a spot. Home shows the whole town again.'],
  ];
  const SPOTS = [[/\bcoffee|barista|cafe\b/, 'the coffee corner', COFFEE.x - 1, COFFEE.z + 3.5, 'This is the coffee corner. People sit here when nobody needs them.'], [/\bstall|market\b/, 'the Advisor’s stall', STALL.x, STALL.z + 2.4, 'Ambrose offers one idea at a time from here. You can always dismiss it.'], [/\bmachine\b/, 'the little machine', MACHINE.x, MACHINE.z + 2.4, 'Every machine shows four stages: preview, dry run, your OK, and undo.'], [/\blesson|school|class\b/, 'the lesson spot', LESSON.x + 2, LESSON.z + 1, 'Tam holds short lessons here.'], [/\boutcome|results? hall\b/, 'the Outcome hall', OUTCOME.x, OUTCOME.z + 6, 'The Outcome hall: finished work arrives here.'], [/\bfountain\b/, 'the fountain', 0, 7, 'The fountain: the middle of town.'], [/\bstage\b/, 'the stage', 0, 39, 'The stage. Ask the town to call everyone here.'], [/\bpond|ducks?\b/, 'the pond', 9, 12, 'The pond. The ducks say hello.'], [/\bentrance|gate\b/, 'the entrance', ENTRANCE.x, ENTRANCE.z, 'This is the entrance. I usually wait here.']];
  /** Answers “where is …” and “how do I …” and sends the Guide there. target: what chat.js found in the words. */
  function guide(text, target) {
    const t = String(text).toLowerCase(), how = /\bhow (do|can|to|would)\b/.test(t), g = byId.gigi; let place = null, reply = null;
    const toBuilding = (id, line) => { const p = at(id), b = world.buildings[id]; return { id, name: nameOf(id), x: p.x, z: p.z, line: line || `This is ${nameOf(id)}. ${DOMAINS[id]?.blurb || 'Jetpacks, gliders and cars live here.'}` }; };
    const toAgent = (x, line) => ({ id: x.id, name: x.def.name, x: x.pos.x, z: x.pos.z, line: line || `Here is ${x.def.name}, ${x.def.title.toLowerCase()}.` });
    if (how) { const h = HOWTO.find((x) => x[0].test(t)); if (h) { reply = h[2]; place = h[1] === 'fountain' ? { name: 'the fountain', x: 0, z: 7 } : h[1] === 'cards' ? { name: 'the Town Hall', x: 0, z: -28 } : byId[h[1]] ? toAgent(byId[h[1]]) : toBuilding(h[1]); place.line = 'Here is how. It is in the chat too.'; } }
    if (!place) { const s = SPOTS.find((x) => x[0].test(t)); if (s) place = { name: s[1], x: s[2], z: s[3], line: s[4] }; }
    if (!place && target) { if (byId[target]) place = toAgent(byId[target]); else if (world.buildings[target]) place = toBuilding(target); }
    if (!place && /\bskyport|jetpack|glider\b/.test(t)) place = toBuilding('skyport');
    if (!place && how) return null;
    if (!place) return null;
    if (place.id === 'gigi') return { text: 'I am right here by you.', focus: ['agent', 'gigi'] };
    const free = g.kind === 'play' && !g.call && !g.ringing && !g.job && !g.inbox.length;
    if (free) { g.wantStop = false; run(g, guideTo(g, place), { kind: 'play', label: `walking to ${place.name}`, max: 70 }); }
    else drawTrail(g.pos.x, g.pos.z, place.x, place.z);
        const len = Math.hypot(place.x - g.pos.x, place.z - g.pos.z);
    return { view: { x: (place.x + g.pos.x) / 2, z: (place.z + g.pos.z) / 2 + 4, d: Math.max(62, Math.min(150, len * 2.1)) }, text: `${reply || place.line}\n${free ? 'Follow the dotted trail: Gigi is walking there.' : 'Gigi is busy just now, so here is the trail.'}`, chips: [{ label: 'Follow Gigi', show: ['agent', 'gigi'] }] };
  }

  // ---- lessons, the brief, the Advisor, Feedback, the machine -------------------------------------
  let lesson = null;
  function* pupil(a, i) {
    const [x, z] = [[LESSON.x - 3.7, LESSON.z + 1.4], [LESSON.x + 3.7, LESSON.z + 1.4], [LESSON.x - 3.2, LESSON.z + 3.4]][i];
    a.label = 'joining a short lesson'; if (!(yield* goTo(a, x, z, { run: true, near: 0.6 }))) return;
    const t = byId.tam; const until = c.time() + 40; a.label = 'at a short lesson with Tam';
    while (lesson && !a.wantStop && c.time() < until) { face(a, t.pos.x, t.pos.z); a.look = t; pose(a, lesson.reply === a ? 'cheer' : lesson.on ? 'think' : 'idle'); yield; }
    a.look = null; pose(a, 'cheer'); yield* wait(0.6);
  }
  function* trainer(a) {
    const pool = agents.filter((b) => b !== a && c.idle(b) && !b.locked && !b.duty && b.def.role === 'worker' && b.mode === 'ground' && !b.def.duty).sort((p, q) => (q.def.look.junior ? 1 : 0) - (p.def.look.junior ? 1 : 0) || rnd() - 0.5).slice(0, 3);
    if (pool.length < 2) return;
    lesson = { on: false, reply: null }; const topic = pick(LESSONS);
    try {
      pool.forEach((b, i) => { const body = pupil(b, i); run(b, (function* () { b.duty = 'pupil'; try { yield* body; } finally { b.duty = null; } })(), { kind: 'play', label: 'joining a short lesson', max: 70 }); });
      a.label = `holding a lesson: ${topic[0]}`; yield* goTo(a, HOMES.tam.x, HOMES.tam.z, { run: true, near: 0.8 }); say(a, 'Tweet! Lesson time!', 2); pose(a, 'wave');
      const end = c.time() + 14; while (c.time() < end && pool.some((b) => Math.hypot(b.pos.x - LESSON.x, b.pos.z - LESSON.z - 2.4) > 5)) { lookAtYou(a); yield; }
      lesson.on = true; for (let i = 1; i < topic.length && !a.wantStop; i++) { lookAtYou(a); pose(a, 'talk'); a.person.talking = true; say(a, topic[i], 3.2); yield* wait(3.6); a.person.talking = false; pose(a, 'idle'); }
      lesson.reply = pool[0]; say(pool[0], pick(['Got it!', 'I wrote that down.', 'Makes sense!']), 1.8); yield* wait(1.8);
      log(a, `Held a short lesson for ${pool.map((b) => b.def.name).join(', ')}: ${topic[0]} (demo).`);
    } finally { lesson = null; a.person.talking = false; }
  }

  const done = []; let lastHour = world.hour, briefed = false;
  const evening = () => world.hour >= 17.4 && world.hour < 20.5;
  function dayBrief() {
    const open = jobs.filter((j) => !j.duty && !j.tip && (j.status === 'running' || j.status === 'waiting' || j.status === 'held'));
    return { evening: evening(), count: done.length, done: done.slice(-6).reverse(), next: open.slice(0, 5).map((j) => (j.status === 'running' ? j.title : `${j.title} (waiting for your OK)`)) };
  }
  function* evebrief(a) {
    const hall = PLACES.find((p) => p.id === 'townhall'), spot = toWorld(hall, 0, 0, 10.2);
    a.locked = true;
    try {
      a.label = 'walking to the Town Hall steps'; yield* goTo(a, spot.x, spot.z, { run: true, near: 0.6 }); a.label = 'giving the end-of-day brief';
      const b = dayBrief(), lines = [`End of day! Done today: ${b.count} ${b.count === 1 ? 'job' : 'jobs'}.`, b.done[0] ? `Last one: ${b.done[0]}.` : 'A quiet one so far.', b.next[0] ? `Planned next: ${b.next[0]}.` : 'Planned next: rest, then the inbox.'];
      for (const l of lines) { lookAtYou(a); pose(a, 'talk'); a.person.talking = true; say(a, l, 4.2); yield* wait(4.6); a.person.talking = false; if (a.wantStop) return; }
      log(a, `Gave the end-of-day brief: ${b.count} done (demo).`); pose(a, 'wave'); lookAtYou(a); yield* wait(8);
    } finally { a.locked = false; a.look = null; a.person.talking = false; }
  }

  let idea = 0; const tip = () => jobs.find((j) => j.tip && j.status === 'waiting');
  function canOffer() { return !tip() && jobs.filter((j) => j.status === 'waiting').length < 2 && !jobs.some((j) => j.status === 'held'); }
  function* advisor(a) {
    if (!canOffer()) return;
    a.label = 'coming over with one idea'; yield* goTo(a, HOMES.ambrose.x, HOMES.ambrose.z + 3.2, { run: false, max: 50 });
    if (!canOffer()) return;
    const [title, text] = IDEAS[idea++ % IDEAS.length];
    const j = c.makeJob({ id: 'tip', domain: 'townhall', title, why: 'The Advisor has one idea.', result: '', steps: [] }, { duty: true, tip: text, heldBy: a.id, status: 'waiting' });
    emit('waiting', { job: j }); log(a, `Offered an idea: ${title}.`);
    lookAtYou(a); pose(a, 'wave'); say(a, 'One idea, if you like.', 3, 'you-reply'); const until = c.time() + 16;
    while (j.status === 'waiting' && c.time() < until && !a.wantStop) { lookAtYou(a); pose(a, 'idle'); yield; }
    a.look = null;
  }
  const hall = world.outcome, carrier = createCarrier({ ...c, hall });
  // each star has a place of its own: between rounds it goes back there and faces you
  const atHome = { gigi: 'waiting at the entrance', fern: 'at the sorting table', ambrose: 'at the idea stall', tam: 'at the open-air classroom', dash: 'waiting beside the Outcome hall' };
  const CALLS = { gigi: ['Lost? Ask me!', 'Where to?', 'Welcome in!'], fern: ['Any files for me?', 'Tidy trays!'], ambrose: ['Ideas here!', 'I have a thought.'], tam: ['Lesson soon!', 'Who wants to learn?'], dash: ['Anything finished?', 'Ready to roll!'] };
  const goingTo = { gigi: 'the entrance', fern: 'the sorting table', ambrose: 'the idea stall', tam: 'the classroom', dash: 'the Outcome hall' };
  function* home(a) {
    const h = HOMES[a.id]; a.label = `going back to ${goingTo[a.id]}`;
    if (Math.hypot(a.pos.x - h.x, a.pos.z - h.z) > 0.8 && !(yield* goTo(a, h.x, h.z, { run: true, near: 0.5, max: 60 }))) { yield* wait(1); return; }
    a.label = atHome[a.id]; const end = c.time() + 14 + rnd() * 8; let wave = 2 + rnd() * 4;
    while (c.time() < end && !a.wantStop) { face(a, h.x, h.z + 30); wave -= c.dt(); pose(a, wave < 0 ? 'wave' : 'idle'); if (wave < -1.8) { wave = 6 + rnd() * 7; if (rnd() < 0.2 && !c.company) say(a, pick(CALLS[a.id]), 2); } yield; }
  }
  function* feedback(a) {
    const b = pick(agents.filter((x) => x !== a && c.idle(x) && x.mode === 'ground' && !x.hard && x.pos.y < 0.3 && Math.abs(x.pos.x) < 24 && x.pos.z > -18 && x.pos.z < 38)); if (!b) return;
    a.label = 'collecting feedback in the park'; const e = c.nav.nearestFree(b.pos.x + 1.6, b.pos.z + 0.4, { road: false }); yield* goTo(a, e.x, e.z, { near: 1 });
    face(a, camera().x, camera().z); pose(a, 'idle'); log(a, `Asked ${b.def.name} for feedback (demo: nothing is sent).`); say(a, pick(['Ideas for the box?', 'What would you change?', 'Feedback goes to AK.']), 2.6); yield* wait(3); pose(a, 'cheer'); yield* wait(0.8);
  }
  function* lookout(a) {
    const s = pick([[9, 12], [-21, 20], [21, -8], [6, 37], [-20, -1]]), e = c.nav.nearestFree(s[0], s[1], { road: false }); a.label = 'looking at what others show in public'; yield* goTo(a, e.x, e.z);
    for (let i = 0; i < 3 && !a.wantStop; i++) { face(a, (i - 1) * 60, -50); pose(a, 'think'); if (i === 1) say(a, pick(['Hm, a new sign.', 'They open till nine.', 'Noted, with the source.']), 2.2, 'thought'); yield* wait(2.6); }
  }
  function* tinker(a) {
    a.label = 'tuning the little machine'; if (!(yield* goTo(a, MACHINE.x + 2.6, MACHINE.z + 1.4, { run: rnd() < 0.5 }))) return;
    const end = c.time() + 10 + rnd() * 8; let n = 2; while (c.time() < end && !a.wantStop) { face(a, MACHINE.x, MACHINE.z); pose(a, 'think'); n -= c.dt(); if (n < 0) { n = 3 + rnd() * 3; c.burst(MACHINE.x + (rnd() - 0.5) * 2, 2.4, MACHINE.z, 'sparkle'); if (rnd() < 0.5) say(a, pick(['Preview first.', 'Dry run: nothing changes.', 'And an undo button.']), 2, 'thought'); } yield; }
  }

  // the machine's board and its four lamps show where the newest automation job stands
  const boardTex = (() => {
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = 256; const g = cv.getContext('2d'), t = new THREE.CanvasTexture(cv); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4;
    const paint = () => { g.fillStyle = '#fffaf0'; g.fillRect(0, 0, 512, 256); g.fillStyle = '#2c2a3b'; g.textBaseline = 'middle'; g.textAlign = 'left'; g.font = '700 46px Fredoka, "Baloo 2", "Trebuchet MS", sans-serif'; STAGES.forEach((s, i) => g.fillText(`${i + 1}  ${s}`, 100, 36 + i * 61)); t.needsUpdate = true; };
    paint(); try { document.fonts?.load('700 46px Fredoka').then(paint, () => {}); } catch { /* fallback font stays */ } return t;
  })();
  const board = new THREE.Mesh(new THREE.PlaneGeometry(3.7, 1.85), new THREE.MeshBasicMaterial({ map: boardTex, toneMapped: false })); board.position.set(MACHINE.x, 3.75, MACHINE.z - 0.35); board.rotation.x = -0.25; world.scene.add(board);
  const lamps = new THREE.InstancedMesh(new THREE.SphereGeometry(0.17, 10, 8), new THREE.MeshBasicMaterial({ toneMapped: false }), 4); const col = new THREE.Color();
  for (let i = 0; i < 4; i++) { V.set(MACHINE.x - 1.45, 3.75 + (1.5 - i) * 0.43, MACHINE.z - 0.35 - (1.5 - i) * 0.11 + 0.12); lamps.setMatrixAt(i, M.compose(V, Q.identity(), S.set(1, 1, 1))); lamps.setColorAt(i, col.set('#c9c3d6')); } world.scene.add(lamps);
  /** 'off' | 'now' | 'done' for preview, dry run, your OK, undo. */
  function machineStages() {
    const j = [...jobs].reverse().find((x) => x.tpl === 'automation' && !x.dropped); if (!j) return { job: null, states: ['off', 'off', 'off', 'off'] };
    const s = (i) => (j.steps[i]?.state === 'done' ? 'done' : j.steps[i]?.state === 'now' && j.status !== 'done' && j.status !== 'declined' ? 'now' : 'off');
    const ok = j.status === 'waiting' || j.status === 'held' ? 'now' : s(2); return { job: j, states: [s(0), s(1), ok, j.approved && j.steps[3]?.state === 'done' ? 'done' : j.approved ? 'now' : 'off'] };
  }

  // a soft ring under each star, wherever it goes
  const rings = new THREE.InstancedMesh(new THREE.RingGeometry(1.55, 2.2, 40).rotateX(-PI / 2), new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.85, depthWrite: false, toneMapped: false }), STARS.length);
  rings.frustumCulled = false; rings.renderOrder = 2; STARS.forEach((s, i) => rings.setColorAt(i, col.set(s.color))); world.scene.add(rings);
  function starRings() {
    STARS.forEach((s, i) => { const a = byId[s.id], k = (a.pos.y > 1.5 ? 0 : 1) * (1 + Math.sin(c.time() * 2.4 + i * 1.7) * 0.05); rings.setMatrixAt(i, M.compose(V.set(a.pos.x, 0.11, a.pos.z), Q.identity(), S.set(k, 1, k))); }); rings.instanceMatrix.needsUpdate = true;
  }
  const BODIES = { fern: sorter, ambrose: advisor, tam: trainer };
  // Dash's button opens the hall instead (ui.js).
  /** A button asked a star to do its thing now. Returns words for the person; everything is an example. */
  function starNow(id) {
    const a = byId[id]; if (!BODIES[id]) return '';
    if (c.live()) return 'Connected: this comes from your workforce, so there is no example to play.';
    if (a.duty === BODIES[id].name) return `${a.def.name} is already on it.`;
    if (a.call || a.ringing || a.job || a.inbox.length) return `${a.def.name} is busy just now and will be back soon.`;
    if (id === 'ambrose' && !canOffer()) return 'Here are the example ideas. No new card while others wait for you.';
    const body = BODIES[id](a); a.duty = BODIES[id].name; a.wantStop = false;
    run(a, (function* () { try { yield* body; } finally { a.duty = null; } })(), { kind: 'play', label: 'starting a round', max: 130 });
    return { fern: 'Fern is off to collect an example file.', ambrose: 'Ambrose is bringing one example idea.', tam: 'Tam is calling a short example lesson.' }[id];
  }

  /** When the town opens the stars are at their places; their first rounds come a little later. */
  function settle() { for (const d of DUTIES) { const at = { fern: 30, ambrose: 50, tam: 75 }[d.id]; if (at) d.t = at; } }

  // ---- the pace ----------------------------------------------------------------------------------
  // who, how soon (then how often), what. A duty starts only when its owner is free.
  const DUTIES = [
    ['fern', 6, 34, sorter, 'work'], ['pip', 3, 3, courier, 'work'], ['dash', 8, 22, carrier.round, 'work'], ['tam', 35, 70, trainer], ['ambrose', 20, 80, advisor], 
    ['bea', 20, 45, feedback], ['nell', 25, 55, lookout], ['ada', 15, 40, tinker],
  ].map(([id, first, every, body, kind]) => ({ id, t: first, every, body, kind }));
  function update(dt) {
    const h = world.hour; if (h < lastHour - 1) { done.length = 0; briefed = false; } lastHour = h;
    if (!evening()) briefed = false; else if (!briefed && !c.company && c.idle(byId.boss) && !byId.boss.locked && byId.boss.mode === 'ground') { briefed = true; const body = evebrief(byId.boss); run(byId.boss, (function* () { byId.boss.duty = 'evebrief'; try { yield* body; } finally { byId.boss.duty = null; } })(), { kind: 'play', label: 'giving the end-of-day brief', max: 80 }); }
    const live = c.live();
    if (!live) { nextParcel -= dt; if (nextParcel < 0) { nextParcel = 14 + rnd() * 12; if (parcels.filter(waits).length < 3) { const from = pick(DEPTS); addParcel(from, pick(DEPTS.filter((d) => d !== from))); } } }
    for (let i = parcels.length - 1; i >= 0; i--) { const p = parcels[i]; if (p.live || p.state === 'new' || !p.where) continue; p.age += dt; if (p.age > 40) { parcels.splice(i, 1); shelves(); } }
    for (const d of DUTIES) {
      d.t -= dt; if (d.t > 0) continue; const a = byId[d.id];
      if (!c.idle(a) || a.duty || a.locked || a.mode !== 'ground' || a.hard) continue;
      if (live && (d.body === sorter || d.body === courier && !parcels.some(waits) || d.body === advisor)) continue;
      if (d.body === courier && !parcels.some(waits)) continue;
      if (live && d.id === 'dash' && !carrier.waiting()) continue;
      // In a company's town only the two who carry real things have rounds; lessons, ideas and the rest are acted out.
      if (c.company && d.id !== 'pip' && d.id !== 'dash') continue;
      if (d.body === advisor && !canOffer()) continue;
      d.t = live && d.id === 'dash' ? 2 : d.every * (0.7 + rnd() * 0.6); a.duty = d.body.name;
      const body = d.body(a); run(a, (function* () { try { yield* body; } finally { a.duty = null; } })(), { kind: 'play', label: 'busy with a round', max: 120 });
    }
    if (trail) {
      const left = trail.until - c.time(); if (left <= 0) { trail = null; dots.count = 0; } else {
        const fade = Math.min(1, left / 2); trail.pts.forEach((p, i) => { const s = (0.75 + 0.35 * Math.max(0, Math.sin(c.time() * 5 - i * 0.55))) * fade * (i === trail.pts.length - 1 ? 2.2 : 1); dots.setMatrixAt(i, M.compose(V.set(p[0], 0.14, p[1]), Q.identity(), S.set(s, 1, s))); }); dots.instanceMatrix.needsUpdate = true;
      }
    }
    starRings(); carrier.update();
    const m = machineStages().states, blink = Math.sin(c.time() * 7) > 0;
    m.forEach((s, i) => lamps.setColorAt(i, col.set(s === 'done' ? '#2fc46f' : s === 'now' ? (blink ? '#ffb000' : '#ffe08a') : '#c9c3d6'))); lamps.instanceColor.needsUpdate = true;
    // the bike goes where its rider goes
    const pip = byId.pip; if (pip.bikeOn && pip.mode === 'ground') { bike.position.set(pip.pos.x, 0, pip.pos.z); bike.rotation.y = pip.ry; }
  }

  // ---- the live feed -----------------------------------------------------------------------------
  function goLive() {
    parcels.length = 0; shelves(); trail = null; dots.count = 0; done.length = 0; hall.clear();
    for (const j of jobs) if ((j.question || j.tip) && (j.status === 'waiting' || j.status === 'held')) { j.status = 'done'; j.dropped = true; }
  }
  return {
    settle, home, starNow, update, goLive, guide, answerQuestion, dayBrief, machineStages, parcels, addParcel, addFile, filed, shelves, ask, bike,
    finished(j) { if (!j.duty && !j.dropped) { done.push(j.title); while (done.length > 200) done.shift(); } },
    stages: STAGES, ideas: IDEAS, clients: CLIENTS,
  };
}
