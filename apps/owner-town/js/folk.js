// The townspeople: they shop, sweep, fish, play, cycle, drive, phone each other and call in at the doors, so the town is
// lived in from the first company. They are not anyone's staff: they carry no letters and are in none of the counts.
// Cats wander about too.
import * as THREE from 'three';
import { Kit, toy, box, rbox, ball, cyl, cone, torus } from '../../town/js/build.js';
import { createChar } from './chars.js';
import { PLOTS, OWN, RIVER, onPlot } from './layout.js';

const PI = Math.PI;
const NAMES = ['Aki', 'Bo', 'Chie', 'Daiki', 'Ena', 'Fuji', 'Goro', 'Hana', 'Ichiro', 'Juri', 'Kenta', 'Lulu', 'Momo', 'Natsu', 'Oki', 'Pino', 'Rika', 'Shun', 'Tomo', 'Umi', 'Wako', 'Yota', 'Zen', 'Asa', 'Beni', 'Chiyo', 'Dan', 'Emma', 'Fumio', 'Gen', 'Hiro', 'Ito', 'Jiro', 'Kumi', 'Leo', 'Miki', 'Nana', 'Ozu', 'Rui', 'Saki', 'Toru', 'Ume', 'Yui', 'Koji'];
const SHIRTS = ['#4aa8ff', '#ff8f5a', '#4cc9a6', '#ffcf4a', '#ff8fc0', '#8ed15a', '#b98cff', '#f6f1e6', '#e8553c', '#3f86c8'];
const HAIRS = ['#3a2620', '#1f1a24', '#a8562a', '#e3b04b', '#6b4226', '#d9643a', '#c9ced8', '#46527a'];
const CUTS = ['bob', 'short', 'ponytail', 'side', 'pigtails', 'curly', 'bun', 'quiff', 'long', 'wavy', 'afro', 'buzz'];
const CHATTER = [['Lunch at the tea house?', 'Yes! Save me a seat.'], ['Did you see the new flowers?', 'I am looking at them now.'], ['The bakery has melon bread.', 'On my way!'], ['Fish are biting today.', 'Bring me one.'], ['Band plays at five.', 'I will bring a cushion.'], ['Your cat is on my roof.', 'He likes it there.']];
const SAY = { shop: ['Two, please!', 'That looks good.', 'How much?', 'Fresh today!'], sweep: ['All tidy.', 'Petals again!'], fish: ['Got one!', 'Shh, fish.'] };

function prop(fill) { const k = new Kit(); fill(k); const m = k.mesh(); m.visible = false; m.castShadow = false; return m; }
const PROPS = {
  broom: () => prop((k) => { k.add(cyl(0.04, 0.04, 1.7, 6), '#c9864c', { p: [-0.25, 0.85, 0.55], r: [0.6, 0, -0.25] }); k.add(cone(0.28, 0.5, 8), '#e0b45a', { p: [-0.06, 0.2, 1.0], r: [0.25, 0, 0] }); }),
  rod: () => prop((k) => { k.add(cyl(0.03, 0.05, 2.8, 5), '#8a5a3c', { p: [0, 1.9, 1.5], r: [1.05, 0, 0] }); k.add(box(0.015, 2.3, 0.015), '#f2f2f2', { p: [0, 1.45, 2.72] }); k.add(ball(6, 4), '#e3282f', { p: [0, 0.3, 2.72], s: 0.14 }); }),
  bike: () => prop((k) => { for (const z of [-0.62, 0.72]) { k.add(torus(0.46, 0.07, 6, 16), '#2c2a3b', { p: [0, 0.46, z], r: [0, PI / 2, 0] }); k.add(cyl(0.05, 0.05, 0.16, 6), '#c9cddc', { p: [0, 0.46, z], r: [0, 0, PI / 2] }); } k.add(box(0.1, 0.1, 1.2), '#e8553c', { p: [0, 0.66, 0.05], r: [-0.1, 0, 0] }); k.add(box(0.1, 0.7, 0.1), '#e8553c', { p: [0, 0.75, 0.62], r: [-0.35, 0, 0] }); k.add(box(0.7, 0.08, 0.08), '#59607e', { p: [0, 1.12, 0.5] }); k.add(rbox(0.24, 0.12, 0.42, 0.04), '#59607e', { p: [0, 0.85, -0.3] }); k.add(rbox(0.5, 0.34, 0.36, 0.06), '#c9864c', { p: [0, 0.95, 0.98] }); }),
};
function cat(color) {
  const k = new Kit(); k.add(ball(10, 7), color, { p: [0, 0.42, -0.05], s: [0.3, 0.28, 0.46] }); k.add(ball(10, 7), color, { p: [0, 0.72, 0.36], s: 0.27 });
  for (const s of [-1, 1]) { k.add(cone(0.1, 0.2, 4), color, { p: [s * 0.15, 0.98, 0.36] }); k.add(ball(5, 3), '#241a2b', { p: [s * 0.1, 0.76, 0.6], s: 0.04 }); for (const z of [-0.3, 0.22]) k.add(cyl(0.07, 0.07, 0.3, 5), color, { p: [s * 0.16, 0.15, z] }); }
  k.add(cyl(0.05, 0.07, 0.6, 5), color, { p: [0, 0.78, -0.55], r: [-0.45, 0, 0], sway: 0.1 }); const m = k.mesh(); m.castShadow = false; return m;
}

/** life: move.js. make and vanish come from the sim, so townspeople walk and are drawn like everybody else. */
export function createFolk({ world, life, make, vanish, random = Math.random, letters }) {
  const R = (a, b) => a + random() * (b - a), pick = (l) => l[(random() * l.length) | 0];
  const folk = []; let n = 0, chat = 6;
  const say = (a, t, d = 2) => life.say(a, t, d, 'soft');
  function born() {
    const i = n++, kid = i % 5 === 2, color = SHIRTS[(i * 3) % SHIRTS.length];
    const spec = { name: NAMES[i % NAMES.length], style: CUTS[(i * 5) % CUTS.length], hair: HAIRS[(i * 3) % HAIRS.length], skin: ['#ffd9b8', '#f3bd92', '#d99a6c', '#a86a42', '#7a4a30'][(i * 2) % 5], shirt: color, tie: i % 2 ? '#ffd23d' : '#ffffff', scale: kid ? 0.82 : 1, acc: i % 4 === 1 ? [['cap'], ['glasses'], ['flower'], ['bow']][(i / 4 | 0) % 4] : [] };
    // the first nine have a way of life of their own; the rest do a bit of everything
    const role = i < 3 ? 'sweep' : i < 6 ? 'fish' : i < 9 ? 'cycle' : i < 11 ? 'drive' : 'any';
    const a = make('folk' + i, { name: spec.name, title: 'Townsperson', look: { shirt: color }, color }, createChar(spec), { folk: true, role, spec, no: i });
    const w = life.play.randomPark?.() || { x: R(-22, 22), z: R(-14, 36) }, q = i % 3 === 0 ? { x: R(-36, 36), z: R(58, 61) } : { x: w.x + R(-4, 4), z: w.z + R(-4, 4) };
    const p = life.nav.nearestFree(q.x, q.z, { road: false }); a.pos.set(p.x, 0, p.z); a.ry = R(-PI, PI); folk.push(a); return a;
  }
  /** As many as the town should have now; new ones come one at a time so no frame is held up. */
  function sync(want, all = false) {
    while (folk.length > want) { const a = folk.pop(); for (const m of Object.values(a.kit || {})) m.removeFromParent(); vanish(a); }
    while (folk.length < want) { born(); if (!all) break; }
  }
  const hold = (a, name, on) => { a.kit ||= {}; if (!a.kit[name]) { if (!on) return; a.kit[name] = PROPS[name](); a.person.root.add(a.kit[name]); } a.kit[name].visible = on; };

  const open = () => PLOTS.map((p, i) => ({ p, i })).filter((q) => q.p.tier === 1 && world.houses.size <= 40);
  const taken = () => new Set([...world.houses.values()].map((h) => h.index));
  function* shop(a) {
    const used = taken(), places = open().filter((q) => !used.has(q.i)), at = places.length ? onPlot(pick(places).p, R(-2.5, 2.5), R(5.8, 7)) : { x: R(8, 17), z: R(-12, -8) };
    a.label = 'going shopping'; if (!(yield* life.goTo(a, at.x, at.z, { run: false, near: 1.2 }))) return;
    a.label = 'at the shop'; a.stand = 'talk'; if (random() < 0.4) say(a, pick(SAY.shop)); yield* life.wait(R(3, 7)); a.stand = 'think'; yield* life.wait(R(1, 3)); a.stand = 'cheer'; yield* life.wait(0.8);
  }
  function* visit(a) {
    const houses = [...world.houses.values()].filter((h) => h.p.tier === 1); if (!houses.length) return yield* shop(a); const p = pick(houses).p, door = onPlot(p, R(-0.6, 0.6), 5.4);
    a.label = 'calling in at a door'; if (!(yield* life.goTo(a, door.x, door.z, { run: false, near: 1.6 }))) return;
    a.stand = 'wave'; a.faceTo = p.ry + PI; yield* life.wait(1.2); world.fx.burst(new THREE.Vector3(a.pos.x, 0.3, a.pos.z), 'dust'); a.person.root.visible = false; a.ghost = 99;
    try { a.label = 'indoors for a moment'; yield* life.wait(R(3, 6)); } finally { a.person.root.visible = true; a.ghost = 0; }
    a.stand = 'cheer'; yield* life.wait(0.8);
  }
  function* sweep(a) {
    const z = [59.5, 61, 77][a.no % 3], x = [-24, 4, -6][a.no % 3];
    a.label = 'walking to the sweeping'; if (!(yield* life.goTo(a, x, z, { run: false, near: 1 }))) return; hold(a, 'broom', true); a.label = 'sweeping the path';
    try { for (let i = 0; i < 4 && !a.wantStop; i++) { yield* life.goTo(a, x + (i % 2 ? 0 : 14) + R(-1, 1), z, { run: false }); a.stand = 'idle'; for (let t = 0; t < 2; t += life.dt) { a.faceTo = Math.sin(t * 5) * 0.5; yield; } if (random() < 0.3) say(a, pick(SAY.sweep)); } } finally { hold(a, 'broom', false); }
  }
  function* fish(a) {
    const x = [-27, -8.5, 12][a.no % 3] + R(-1, 1), z = RIVER.z - 3.2;
    a.label = 'going fishing'; if (!(yield* life.goTo(a, x, z, { run: false, near: 0.6 }))) return; a.label = 'fishing in the river'; a.faceTo = 0; a.stand = 'idle'; hold(a, 'rod', true);
    try { for (let i = 0; i < 6 && !a.wantStop; i++) { yield* life.wait(R(5, 9)); if (random() < 0.3) { a.stand = 'cheer'; say(a, pick(SAY.fish)); world.fx.burst(new THREE.Vector3(x, 0.4, z + 2.7), 'sparkle'); yield* life.wait(1.4); a.stand = 'idle'; } } } finally { hold(a, 'rod', false); }
  }
  function* cycle(a) {
    hold(a, 'bike', true); a.bikeOn = true; a.label = 'out on a bicycle';
    try { for (let i = 0; i < 4 && !a.wantStop; i++) { const q = i % 2 ? { x: R(-36, 36), z: R(60, 62) } : { x: R(-24, 24), z: R(-18, 40) }, p = life.nav.nearestFree(q.x, q.z, { road: false }); yield* life.goTo(a, p.x, p.z, { run: true, near: 1.5, max: 30 }); } } finally { hold(a, 'bike', false); a.bikeOn = false; }
  }
  const ACTS = { shop, visit, sweep, fish, cycle };
  function idle(a) {
    const run = (gen, label, max, kind = 'play') => life.run(a, gen, { kind, label, max });
    if (a.ringing) return run(life.answer(a, a.ringing), 'on the phone', 120, 'answer');
    let what = a.role;
    if (what === 'drive') return run(life.drive(a, null, 25), 'out for a drive', 100);
    if (what === 'any') { const q = random(); what = q < 0.2 ? 'shop' : q < 0.34 ? 'visit' : 'play'; }
    if (what !== 'play') return run(ACTS[what](a), what, 130);
    const x = life.play.choose(a); a.prefer = null; a.recent.push(x.key2 || x.key); if (a.recent.length > 3) a.recent.shift(); run(x.run(a), x.label, x.max * 1.3 + 15);
  }
  /** Now and then one phones another: the dotted link is drawn like any call. Never while a letter waits for a call. */
  function update(dt) {
    if ((chat -= dt) > 0) return; chat = R(5, 9);
    if (life.calls.length >= 2 || letters()) return;
    const free = folk.filter((a) => a.role === 'any' && a.kind === 'play' && !a.call && !a.ringing && a.mode === 'ground' && a.person.root.visible); if (free.length < 2) return;
    const a = pick(free), b = pick(free.filter((o) => o !== a));
    const call = life.openCall(a, b, pick(CHATTER), { kind: 'chat' });
    life.run(b, life.answer(b, call), { kind: 'answer', label: 'on the phone', max: 120 });
    life.run(a, (function* () { life.pose(a, 'phone'); a.person.set({ phone: true }); a.props.phone = true; a.label = 'on the phone to ' + b.def.name; while (!call.done) { life.face(a, b.pos.x, b.pos.z); yield; } a.person.set({ phone: false }); a.props.phone = false; life.pose(a, 'idle'); })(), { kind: 'answer', label: 'on the phone', max: 60 });
  }

  // ---- cats ----------------------------------------------------------------------------------------------------------
  const cats = ['#f2a93a', '#59607e', '#fffaf2', '#c9793f'].map((c, i) => { const m = cat(c); world.scene.add(m); const s = life.nav.nearestFree(-18 + i * 9, i % 2 ? 60 : -6 + i * 7, { road: false }); m.position.set(s.x, 0, s.z); return { m, x: s.x, z: s.z, rest: i * 2 }; });
  function roam(dt, time) {
    for (const c of cats) {
      const dx = c.x - c.m.position.x, dz = c.z - c.m.position.z, d = Math.hypot(dx, dz);
      if (d > 0.2) { c.m.position.x += dx / d * Math.min(d, 1.6 * dt); c.m.position.z += dz / d * Math.min(d, 1.6 * dt); c.m.rotation.y = Math.atan2(dx, dz); c.m.position.y = Math.abs(Math.sin(time * 9)) * 0.06; }
      else if ((c.rest -= dt) <= 0) { c.rest = R(3, 12); const x = c.m.position.x + R(-7, 7), z = c.m.position.z + R(-7, 7); if (life.nav.straight(c.m.position.x, c.m.position.z, x, z) < 1e9 && !life.nav.onRoad(x, z)) { c.x = x; c.z = z; } }
    }
  }
  return { list: folk, sync, idle, update, roam };
}
