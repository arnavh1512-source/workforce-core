// The activity system: what there is to do, how it is chosen, and the manners around it. No page and no 3D: the two
// files that draw are stood in for, so the helper itself can be run for hours in a moment.
import { test, vi } from 'vitest';
import assert from 'node:assert/strict';

vi.mock('three', () => ({}));
const drawn = vi.hoisted(() => ({ casts: [], tidies: 0, guests: 0 }));
vi.mock('../js/cast.js', () => ({ OWN: {}, CAST_IDS: ['mochi', 'ryo', 'kaito', 'noct', 'kin'] }));
vi.mock('../js/character.js', () => ({
  frameOf: (size, room) => { const k = size / 3.6, w = Math.ceil((5.6 + (room?.side || 0) * 2) * k), h = Math.ceil((7.6 + (room?.up || 0)) * k); return { w, h, footX: w / 2, footY: h - 1.6 * k, k }; },
  createCharacter: () => ({ slime: true, setCharacter() {}, draw() {}, dispose() {}, resize: (size, _d, room) => { const k = size / 3.6, w = Math.ceil((5.6 + (room?.side || 0) * 2) * k), h = Math.ceil((7.6 + (room?.up || 0)) * k); return { w, h, footX: w / 2, footY: h - 1.6 * k, k }; }, cast(l) { drawn.guests = l.length; }, tidy() { drawn.guests = 0; drawn.tidies++; } }),
}));

const { ACTIVITIES } = await import('../js/activities.js');
const { createDirector, RECENT, INPUT_QUIET } = await import('../js/director.js');
const { helper } = await import('../js/stage.js');
const { createCrawler } = await import('../js/crawler.js');
const { lightBounds, PULSE_HZ } = await import('../js/light.js');

const rng = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };
const forAll = ACTIVITIES.filter((a) => a.who === 'any' && !a.two && !a.moment);

test('there is plenty for everyone to do, each with a name of its own', () => {
  assert.ok(forAll.length >= 30, `${forAll.length}`);
  assert.equal(new Set(ACTIVITIES.map((a) => a.id)).size, ACTIVITIES.length);
  for (const a of ACTIVITIES) assert.ok(a.name && a.len[0] > 0 && a.len[1] >= a.len[0] && a.fps >= 8 && a.fps <= 30, a.id);
});

const finite = (v) => typeof v === 'number' ? Number.isFinite(v) : Array.isArray(v) ? v.every(finite) : v && typeof v === 'object' ? Object.values(v).every(finite) : true;
test('every activity and game can be shown from start to end, for a person and for a slime, and keeps nothing', () => {
  for (const def of ACTIVITIES) for (const slime of [false, true]) {
    const len = (def.len[0] + def.len[1]) / 2;
    for (let i = 0; i <= 60; i++) {
      const all = Array.from({ length: def.places?.length || 1 }, helper), [s] = all;
      all.forEach((a, n) => Object.assign(a, { t: len * i / 60, len, u: i / 60, seed: 7, slime, id: n ? 'ryo' : 'mochi', at: def.places?.[n] || 0, toward: n ? -1 : 1, data: { dir: 1, side: -1, win: i % 2, gap: def.gap || 0, grown: 0.5, color: '#ffd23d' } }));
      s.others = all.slice(1); s.other = s.others[0] || null;
      def.frame(s);
      for (const a of all) assert.ok(finite([a.arm.filter(Boolean), a.leg.filter(Boolean), a.ops.map((o) => o.filter((x) => typeof x !== 'string' && x !== undefined))]) && finite([a.body.x, a.body.y, a.body.sq]) && a.ops.length < 200, `${def.id} at ${i}/60`);
    }
  }
});

const ctx = (o = {}) => ({ id: 'mochi', slime: true, mode: 'lively', idle: 999, hour: 14, now: 0, day: 'd1', special: false, friends: ['ryo'], visiting: false, ...o });
test('nothing comes back among the last eight, and calm mode keeps to the gentle ones', () => {
  const d = createDirector({ random: rng(3) }), seen = [];
  for (let i = 0; i < 3000; i++) { const c = ctx({ now: i * 40 }), a = d.pick(c); assert.ok(!seen.slice(-RECENT).includes(a.id), a.id); seen.push(a.id); d.note(a, c); }
  assert.ok(new Set(seen).size > 45, `${new Set(seen).size}`);
  const calm = createDirector({ random: rng(4) });
  for (let i = 0; i < 500; i++) { const c = ctx({ mode: 'calm', now: i * 40 }), a = calm.pick(c); assert.ok(a.gentle, a.id); calm.note(a, c); }
});

test('nothing crosses the screen while the mouse or keyboard was just used', () => {
  const d = createDirector({ random: rng(5) });
  const big = [{ id: 'b', who: 'any', rare: 'big' }, { id: 'across', who: 'any', open: true }, { id: 'edge', who: 'any' }];
  const e = createDirector({ random: rng(5), activities: big });
  for (let i = 0; i < 400; i++) { assert.ok(!d.pick(ctx({ idle: INPUT_QUIET - 1, now: i * 40 })).open); assert.equal(e.pick(ctx({ idle: 1, now: i * 40 })).id, 'edge'); }
});

test('the big one is rare: ten to twenty minutes apart when lively, about an hour when calm', () => {
  const list = [{ id: 'beam', who: 'any', rare: 'big' }, ...Array.from({ length: 12 }, (_, i) => ({ id: `a${i}`, who: 'any', gentle: true }))];
  for (const [mode, least, most] of [['lively', 600, 1200], ['calm', 3600, 4200]]) {
    const d = createDirector({ random: rng(9), activities: list }), at = [];
    for (let now = 0; now < 12 * 3600; now += 30) { const c = ctx({ mode, now }), a = d.pick(c); d.note(a, c); if (a.id === 'beam') at.push(now); }
    assert.ok(at.length >= 8, `${mode} ${at.length}`);
    for (let i = 1; i < at.length; i++) assert.ok(at[i] - at[i - 1] >= least && at[i] - at[i - 1] <= most + 30, `${mode} ${at[i] - at[i - 1]}`);
  }
});

test('everyone at once: at most twice a day, and only when lively', () => {
  const list = [{ id: 'all', who: 'any', rare: 'group' }, ...Array.from({ length: 12 }, (_, i) => ({ id: `a${i}`, who: 'any', gentle: true }))];
  for (const [mode, want] of [['lively', 2], ['calm', 0]]) {
    const d = createDirector({ random: rng(11), activities: list }); let n = 0;
    for (let now = 0; now < 86400; now += 30) { const c = ctx({ mode, now }), a = d.pick(c); d.note(a, c); if (a.id === 'all') n++; }
    assert.ok(n <= 2 && (want ? n >= 1 : n === 0), `${mode} ${n}`);
  }
});

/** The helper itself, on a made-up screen, with a clock that runs as fast as the test likes. */
function screenOf({ env = {}, settings = {}, seed = 1 } = {}) {
  const world = { w: 1600, h: 900 }, log = { lights: [], starts: [], shown: [] };
  const state = { idle: 999, pointer: null, avoid: [], signedIn: true, count: 0, ...env };
  const host = { dpr: () => 1, world: () => world, env: () => ({ ...state }), place() {}, show() {}, hit() {}, open() {}, panel() {}, save() {}, menu() {}, menuExtra() {}, light: (spec) => { if (spec) log.lights.push({ spec, idle: state.idle }); } };
  const hit = { addEventListener() {} };
  const c = createCrawler({ canvas: {}, hit, host, settings: { character: 'mochi', ...settings }, random: rng(seed) });
  return { c, env: state, log, world };
}
const fake = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'], now: new Date(2026, 4, 5, 14, 0, 0) });
function run(t, seconds, each) { for (let i = 0; i < seconds * 2; i++) { vi.advanceTimersByTime(500); const d = t.c.doing; if (d && d !== t.last) t.log.starts.push({ id: d, at: i / 2, idle: t.env.idle }); t.last = d; each?.(i / 2); } }

test('over eight hours it keeps finding something to do, and nothing piles up', () => {
  fake();
  const t = screenOf();
  run(t, 3600);
  const first = t.log.starts.length, shapes = vi.getTimerCount();
  run(t, 7 * 3600);
  assert.equal(vi.getTimerCount(), shapes); assert.ok(shapes <= 2, `${shapes} timers`);
  assert.ok(t.c.character.draw && t.log.starts.length > first * 5);
  assert.ok(new Set(t.log.starts.map((s) => s.id)).size >= 35, `${new Set(t.log.starts.map((s) => s.id)).size} kinds`);
  const gaps = t.log.starts.slice(1).map((s, i) => s.at - t.log.starts[i].at).sort((a, b) => a - b);
  const middle = gaps[gaps.length >> 1];
  assert.ok(middle >= 20 && middle <= 60, `something new every ${middle} s`);
  assert.equal(drawn.guests, 0);
  t.c.destroy(); assert.equal(vi.getTimerCount(), 0);
  vi.useRealTimers();
}, 120_000);

test('while the person is at the mouse or keyboard, nothing crosses the screen and no light is thrown', () => {
  fake();
  const t = screenOf({ env: { idle: 0 }, seed: 2 });
  run(t, 2 * 3600);
  assert.ok(t.log.starts.length > 50);
  for (const s of t.log.starts) assert.ok(!ACTIVITIES.find((a) => a.id === s.id).open, s.id);
  assert.equal(t.log.lights.length, 0);
  t.c.destroy(); vi.useRealTimers();
});

test('it does not play over the pointer or a box being typed in', () => {
  fake();
  // big, so that the room an activity takes reaches well past what sends it walking off: the pointer rests in that room,
  // then a text box lies in it: an activity that needs room there does not start
  for (const where of ['pointer', 'avoid']) {
    const t = screenOf({ seed: 4, settings: { size: 180 } }), s = t.c.state;
    s.x = 800; s.mode = 'idle'; s.until = 1e9;
    if (where === 'pointer') t.env.pointer = { x: s.x + 200, y: s.y - 100 };
    else t.env.avoid = [{ x0: s.x + 160, x1: s.x + 260, y0: s.y - 90, y1: s.y - 50 }];
    t.c.act('do', 'kite'); run(t, 10);
    assert.notEqual(t.c.doing, 'kite', where);
    t.env.pointer = null; t.env.avoid = []; s.x = 800; t.c.act('do', 'kite'); run(t, 2);
    assert.equal(t.c.doing, 'kite', where);
    // and one that is already going stops when the box appears around it
    if (where === 'avoid') { t.env.avoid = [{ x0: s.x + 160, x1: s.x + 260, y0: s.y - 90, y1: s.y - 50 }]; run(t, 1); assert.notEqual(t.c.doing, 'kite'); }
    t.c.destroy();
  }
  vi.useRealTimers();
});

for (const why of ['fullscreen', 'game', 'call', 'batterySaver', 'quiet']) {
  test(`${why}: no activity starts`, () => {
    fake();
    const t = screenOf({ env: why === 'quiet' ? {} : { [why]: true }, settings: why === 'quiet' ? { quietUntil: Date.parse('2030-01-01') } : {}, seed: 6 });
    run(t, 1800);
    assert.deepEqual(t.log.starts, []);
    t.c.destroy(); vi.useRealTimers();
  });
}

test('light stays on the screen and never flashes', () => {
  assert.ok(PULSE_HZ < 3);
  const world = { w: 800, h: 600 };
  for (const kind of ['beam', 'orb', 'crescent', 'dome', 'clash']) for (const still of [false, true]) {
    const b = lightBounds({ kind, x: 10, y: 590, to: 790, size: 180, still }, world);
    assert.ok(b.x >= 0 && b.y >= 0 && b.w > 0 && b.h > 0 && b.x + b.w <= 800 && b.y + b.h <= 600, kind);
  }
});
