import { test } from 'vitest';
import assert from 'node:assert/strict';
import { createState, step, box, covers, frameRate, pickUp, drag, drop, limits, CLEAR, NEAR, TIMES } from '../js/rules.js';
const rng = (seed) => { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; };

const world = { w: 1600, h: 900 };
const make = (seed = 1, size = 55) => createState({ world, size, random: rng(seed) });
const env = (o = {}) => ({ pointer: null, avoid: [], perches: [], signedIn: true, count: 0, ...o });
const run = (s, e, seconds, each) => { for (let t = 0; t < seconds; t += 0.05) { step(s, e, 0.05); each?.(s); } return s; };

test('it never moves itself onto the pointer', () => {
  let checked = 0;
  for (let seed = 1; seed <= 60; seed++) {
    const r = rng(seed * 31), s = make(seed, 40 + (seed % 5) * 30);
    const e = env({ perches: [{ x: 500, y: 400 }] });
    for (let i = 0; i < 60000; i++) {
      if (i % 37 === 0) e.pointer = r() < 0.45 ? { x: r() * world.w, y: world.h - r() * 200 } : r() < 0.5 ? { x: s.x + (r() - 0.5) * 300, y: s.y - r() * 200 } : { x: r() * world.w, y: r() * world.h };
      if (i % 2111 === 0) e.count = Math.floor(r() * 4);
      const before = covers(box(s), e.pointer, CLEAR), mode = s.mode;
      step(s, e, 0.1);
      // falling is what the person's own drop does; everything else it chooses
      if (!s.hidden && mode !== 'fall' && s.mode !== 'fall' && mode !== 'held') { checked++; assert.ok(before || !covers(box(s), e.pointer), `seed ${seed} step ${i}: ${mode} -> ${s.mode}`); }
    }
  }
  assert.ok(checked > 3e6);
}, 60_000);

test('it stays on the screen whatever happens', () => {
  const r = rng(7);
  for (let seed = 1; seed <= 30; seed++) {
    const s = make(seed), l = limits(s), e = env();
    for (let i = 0; i < 20000; i++) {
      if (i % 90 === 0) e.pointer = { x: r() * world.w, y: r() * world.h };
      step(s, e, 0.1);
      assert.ok(s.x >= l.left - 0.01 && s.x <= l.right + 0.01 && s.y >= l.top - 0.01 && s.y <= l.floor + 0.01, `${s.mode} ${s.x},${s.y}`);
    }
  }
});

test('a pointer left on it is waited for, then it steps aside', () => {
  const s = make(), e = env({ pointer: { x: s.x, y: s.y - 40 } }), x = s.x;
  run(s, e, TIMES.onIt - 1); assert.equal(s.x, x, 'it waits to be clicked');
  run(s, e, 20); assert.ok(!covers(box(s), e.pointer), 'then it moves off');
});

test('working close by for a while sends it away', () => {
  const s = make(), x = s.x, e = env({ pointer: { x: x - 90, y: s.y - 40 } });
  run(s, e, 8); assert.ok(!covers(box(s), e.pointer, NEAR), 'gone from beside the pointer'); assert.ok(s.x > x);
});

test('it keeps off the box being typed in', () => {
  const s = make(), b = box(s), e = env({ avoid: [b] });
  run(s, e, 30); assert.ok(box(s).x1 < b.x0 || box(s).x0 > b.x1);
});

for (const why of ['fullscreen', 'presentation', 'game', 'hiddenPage']) {
  test(`it sleeps out of sight during ${why}, even with things waiting`, () => {
    const s = make(), e = env({ [why]: true, count: 5 });
    run(s, e, 60, () => { assert.ok(s.hidden); assert.equal(frameRate(s), 0); });
    e[why] = false; step(s, e, 0.05); assert.equal(s.hidden, false);
  });
}

for (const why of ['batterySaver', 'reducedMotion', 'quiet']) {
  test(`${why}: it does not walk, climb or run`, () => {
    const s = make(), e = env({ [why]: true }), x = s.x;
    run(s, e, 300, () => assert.ok(['still', 'nap'].includes(s.mode), s.mode));
    e.count = 3; run(s, e, 20, () => assert.ok(!['walk', 'climb', 'runin', 'flee', 'hang'].includes(s.mode), s.mode));
    assert.equal(s.x, x);
    if (why !== 'quiet') assert.equal(frameRate(s), 0);
  });
}

test('it runs in when something new needs the person, and holds up the sign', () => {
  const s = make(), e = env(), seen = [];
  run(s, e, 2); e.count = 3; s.x = 200;
  run(s, e, 8, () => { if (seen.at(-1) !== s.mode) seen.push(s.mode); });
  assert.deepEqual(seen.slice(0, 2), ['runin', 'sign']);
});

test('something turning urgent brings it in again, even with the same count', () => {
  const s = make(), e = env({ count: 3 });
  run(s, e, 30); assert.notEqual(s.mode, 'runin');
  e.urgent = 1; const seen = new Set(); run(s, e, 3, () => seen.add(s.mode));
  assert.ok(seen.has('runin') || seen.has('sign'), [...seen].join());
});

test('it does not drop past the pointer: from a wall it hops to a clear spot instead', () => {
  for (const edge of ['left', 'right', 'top']) {
    const s = make(), l = limits(s);
    s.edge = edge; s.x = edge === 'right' ? l.right : edge === 'left' ? l.left : 800; s.y = edge === 'top' ? l.top : 300; s.mode = 'cling'; s.until = 0.01;
    const e = env({ pointer: { x: s.x, y: 700 }, avoid: [box(s)] }); // in the way, so it has to leave now
    for (let i = 0; i < 4000 && !(s.edge === 'bottom' && s.mode === 'idle'); i++) { step(s, e, 0.05); assert.ok(!covers(box(s), e.pointer), `${edge}: ${s.mode} at ${s.x},${s.y}`); }
    assert.equal(s.edge, 'bottom', edge);
  }
});

test('running in from a wall, it does not land on the pointer', () => {
  const s = make(), l = limits(s), e = env();
  s.edge = 'left'; s.x = l.left; s.y = 300; s.mode = 'cling'; s.until = 99;
  e.pointer = { x: l.left, y: world.h - 40 }; e.count = 2;
  step(s, e, 0.05); assert.ok(!covers(box(s), e.pointer, CLEAR), `${s.mode} at ${s.x},${s.y}`);
});

test('when the thing it sits on moves away, it comes down', () => {
  const s = make(), e = env({ perches: [{ x: 500, y: 400 }] });
  s.edge = 'perch'; s.x = 500; s.y = 400; s.mode = 'sit'; s.t = 0; s.until = 99;
  run(s, e, 2); assert.equal(s.mode, 'sit');
  e.perches = [{ x: 500, y: 250 }]; run(s, e, 2); assert.equal(s.edge, 'bottom'); assert.equal(s.y, world.h);
});

test('signed out it never runs in', () => {
  const s = make(), e = env({ signedIn: false, count: 9 });
  run(s, e, 600, () => assert.ok(s.mode !== 'runin' && s.mode !== 'sign'));
});

test('picked up, dropped, it falls and lands on the floor', () => {
  const s = make(), e = env();
  pickUp(s); drag(s, 700, 200); run(s, e, 1); assert.equal(s.y, 200);
  drop(s); const seen = new Set(); run(s, e, 2, () => seen.add(s.mode));
  assert.ok(seen.has('fall') && seen.has('land')); assert.equal(s.y, world.h); assert.equal(s.edge, 'bottom');
});

test('over an hour it is mostly resting, visits the walls and top, and rarely draws', () => {
  const tally = {}, edges = new Set(); let frames = 0, n = 0;
  for (let seed = 1; seed <= 8; seed++) {
    const s = make(seed);
    run(s, env(), 3600, () => { tally[s.mode] = (tally[s.mode] || 0) + 1; edges.add(s.edge); frames += frameRate(s) * 0.05; n++; });
  }
  const moving = ['walk', 'climb', 'hang', 'runin', 'flee'].reduce((a, m) => a + (tally[m] || 0), 0) / n;
  assert.ok(moving < 0.4, `moving ${moving}`);
  assert.ok(['left', 'right', 'top'].some((e) => edges.has(e)) && tally.hang && tally.nap && tally.sit, JSON.stringify(tally));
  assert.ok(frames / (8 * 3600) < 9, `pictures a second ${frames / (8 * 3600)}`);
  console.log(`moving ${(moving * 100).toFixed(1)}% of the time, ${(frames / (8 * 3600)).toFixed(1)} pictures a second on average`);
});
