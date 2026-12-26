// Everything the characters do for fun. Each activity is a generator that runs one frame per `yield`.
// Slots taken with take() and all props are given back by sim.js when the script ends or is interrupted.
import { CHATS, SHOUTS } from './data.js';

const TAU = Math.PI * 2;

export function createPlay(ctx) {
  const { world, nav, rnd, pick, wait, goTo, hop, face, take, drop, count, say, prop, pose, setHard, land } = ctx;
  const P = world.play, dt = ctx.dt, m = {};
  const at = (o) => (o.isObject3D ? o.getWorldPosition(ctx.vec()) : o.pos || o);
  const spin = (o, fallback) => (o.ry !== undefined ? o.ry : fallback);

  // --- moving equipment ---------------------------------------------------------------------
  const see = { on: [null, null], ang: 0, vel: 0, amp: 0, ph: 0 };
  const swing = P.swings.map(() => ({ on: null, ph: 0, amp: 0 }));
  const car = { n: 0, ang: 0, v: 0 }; const tramp = { sq: 0 };
  function machines(d) {
    const both = see.on[0] && see.on[1]; see.amp += ((both ? 0.3 : 0) - see.amp) * Math.min(1, d * 1.6);
    if (both) see.ph += d * 2.3;
    const rest = see.on[0] && !see.on[1] ? -0.26 : see.on[1] && !see.on[0] ? 0.26 : 0;
    const want = both ? Math.sin(see.ph) * see.amp : rest;
    see.ang += (want - see.ang) * Math.min(1, d * 6); P.seesaw.set(see.ang);
    see.up = see.ang > 0.2 ? 0 : see.ang < -0.2 ? 1 : -1;
    P.swings.forEach((s, i) => { const w = swing[i]; w.amp += ((w.on ? 0.85 : 0) - w.amp) * Math.min(1, d * (w.on ? 0.45 : 0.9)); w.ph += d * 2.5; s.set(Math.sin(w.ph) * w.amp); });
    car.v += ((car.n ? 0.9 + car.n * 0.28 : 0) - car.v) * Math.min(1, d * 0.8); car.ang = (car.ang + car.v * d) % TAU; P.carousel.set(car.ang);
    tramp.sq += (0 - tramp.sq) * Math.min(1, d * 9); P.trampoline.set(tramp.sq);
    football(d);
  }

  // --- football -----------------------------------------------------------------------------
  const pit = P.pitch, ball = { x: pit.x, z: pit.z, vx: 0, vz: 0, y: 0, vy: 0, spin: 0, dead: 0 }; const team = [[], []];
  const alongX = pit.w >= pit.d, half = (alongX ? pit.w : pit.d) / 2, side = (alongX ? pit.d : pit.w) / 2;
  const by = pit.ball ? pit.ball.position.y : 0.4;
  function football(d) {
    const b = ball; b.x += b.vx * d; b.z += b.vz * d; const f = Math.exp(-0.9 * d); b.vx *= f; b.vz *= f;
    b.vy -= 18 * d; b.y += b.vy * d; if (b.y < 0) { b.y = 0; b.vy = b.vy < -2 ? -b.vy * 0.5 : 0; }
    let u = alongX ? b.x - pit.x : b.z - pit.z, v = alongX ? b.z - pit.z : b.x - pit.x;
    if (Math.abs(v) > side - 0.6) { v = Math.sign(v) * (side - 0.6); if (alongX) b.vz *= -0.7; else b.vx *= -0.7; }
    if (Math.abs(u) > half - 0.7) {
      if (Math.abs(v) < 2 && !b.dead) goal(u > 0 ? 0 : 1);
      u = Math.sign(u) * (half - 0.7); if (alongX) b.vx *= b.dead ? -0.15 : -0.6; else b.vz *= b.dead ? -0.15 : -0.6;
    }
    b.x = pit.x + (alongX ? u : v); b.z = pit.z + (alongX ? v : u);
    if (b.dead > 0) { b.dead -= d; if (b.dead < 1.4) { b.vx += (pit.x - b.x) * d * 9; b.vz += (pit.z - b.z) * d * 9; b.vx *= 1 - 3 * d; b.vz *= 1 - 3 * d; } }
    if (pit.ball) { pit.ball.position.set(b.x, by + b.y, b.z); pit.ball.rotation.x += b.vz * d * 2; pit.ball.rotation.z -= b.vx * d * 2; }
  }
  function goal(t) {
    ball.dead = 2.6; const s = team[t]; m.scored = t; m.scoredAt = ctx.time();
    if (s.length) { say(pick(s), pick(SHOUTS.goal), 1.8); ctx.burst(ball.x, 1.5, ball.z, 'confetti'); }
  }
  function kick(a, tx, tz, power) {
    const dx = tx - ball.x, dz = tz - ball.z, l = Math.hypot(dx, dz) || 1; ball.vx = dx / l * power; ball.vz = dz / l * power; ball.vy = 2 + rnd() * 3; ctx.burst(ball.x, 0.2, ball.z, 'dust');
  }

  // --- free places in the park ----------------------------------------------------------------
  const special = [[pit.x, pit.z, 11], ...[P.slide.ladder, P.slide.bottom].map((p) => [at(p).x, at(p).z, 4]), [at(P.trampoline).x, at(P.trampoline).z, 5], [at(P.cart.queue).x, at(P.cart.queue).z, 4],
    ...P.seesaw.seats.map((s) => { const p = at(s); return [p.x, p.z, 3.4]; }), ...P.swings.map((s) => { const p = at(s.seat); return [p.x, p.z, 5]; }), ...P.carousel.spots.map((s) => { const p = at(s); return [p.x, p.z, 3.5]; })];
  function roomy(x, z, r) { for (let i = 0; i < 8; i++) { const a = i / 8 * TAU, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r; if (!nav.free(px, pz) || nav.onRoad(px, pz)) return false; } return nav.free(x, z) && !nav.onRoad(x, z); }
  function openSpots(n, r, apart) {
    const out = [];
    for (let k = 0; k < 4000 && out.length < n; k++) {
      const x = -25 + rnd() * 50, z = -19 + rnd() * 58; if (!roomy(x, z, r)) continue;
      if (special.some((s) => Math.hypot(s[0] - x, s[1] - z) < s[2] + 0.5) || out.some((o) => Math.hypot(o.x - x, o.z - z) < apart)) continue;
      out.push({ x, z });
    }
    return out;
  }
  const chatSpots = openSpots(5, 2, 13).map((s) => ({ ...s, who: [], line: 0, t: 0, script: null }));
  const parkPoints = openSpots(26, 1, 5);
  const randomPark = () => pick(parkPoints) || { x: 0, z: 9 };
  const freeNear = (x, z, r = 3) => { const a = rnd() * TAU; return nav.nearestFree(x + Math.cos(a) * r * rnd(), z + Math.sin(a) * r * rnd(), { road: false }); };

  // --- activities -----------------------------------------------------------------------------
  const acts = {};
  const add = (key, label, o) => { acts[key] = { key, label, max: 75, weight: () => 1, night: 1, ...o }; };
  const T = (lo, hi) => ctx.time() + lo + rnd() * (hi - lo);

  { const L = at(P.slide.ladder), top = at(P.slide.top), bot = at(P.slide.bottom), ry = Math.atan2(bot.x - top.x, bot.z - top.z), dl = Math.hypot(L.x - top.x, L.z - top.z) || 1;
    const ux = (L.x - top.x) / dl, uz = (L.z - top.z) / dl;
    add('slide', 'playing on the slide', { max: 90, weight: () => (count('slide') < 3 ? 1.6 : 0), *run(a) {
      let i = 0; while (i < 3 && !take(a, 'slide', i)) i++; if (i === 3) return;
      for (let rep = 0; rep < 2 + rnd() * 2 && !a.wantStop; rep++) {
        yield* goTo(a, L.x + ux * (1.4 + i * 1.5), L.z + uz * (1.4 + i * 1.5) + (i ? 0.6 : 0), { run: rep > 0 });
        face(a, L.x, L.z); const until = T(14, 15);
        while (!take(a, 'ladder', 0)) { if (ctx.time() > until || a.wantStop) return; if (rnd() < 0.004) { pose(a, 'jump'); yield* wait(0.5); pose(a, 'idle'); } yield; }
        setHard(a, true); yield* hop(a, L.x, L.y, L.z, { ry, dur: 0.35 }); pose(a, 'climb');
        for (let t = 0; t < 1; t += dt() / 1.2) { a.pos.set(L.x + (top.x - L.x) * t * t, L.y + (top.y - L.y) * Math.min(1, t * 1.05), L.z + (top.z - L.z) * t * t); a.ry = ry; yield; }
        a.pos.copy(top); pose(a, 'slide'); yield* wait(0.45); if (rnd() < 0.6) say(a, pick(SHOUTS.slide), 1.3);
        for (let t = 0; t < 1; t += dt() / 1.0) { const e = t * t * (1.6 - 0.6 * t); a.pos.set(top.x + (bot.x - top.x) * e, top.y + (bot.y - top.y) * Math.sin(Math.min(1, e) * Math.PI / 2 * 0.8 + e * 0.314), top.z + (bot.z - top.z) * e); yield; }
        a.pos.copy(bot); drop(a, 'ladder', 0);
        const off = nav.nearestFree(bot.x - ux * 1.6, bot.z - uz * 1.6); yield* hop(a, off.x, 0, off.z, { ry, dur: 0.4, h: 0.5, land: true }); setHard(a, false);
        if (rnd() < 0.5) { pose(a, 'cheer'); yield* wait(0.6); }
      }
    } }); }

  { const c = ctx.vec(); P.seesaw.seats.forEach((s) => c.add(at(s))); c.multiplyScalar(0.5);
    add('seesaw', 'on the seesaw', { max: 60, weight: () => [1, 9, 0][count('seesaw')], *run(a) {
      const i = take(a, 'seesaw', 0) ? 0 : take(a, 'seesaw', 1) ? 1 : -1; if (i < 0) return; const s = P.seesaw.seats[i], p = at(s), l = Math.hypot(p.x - c.x, p.z - c.z) || 1;
      const nx = (p.z - c.z) / l, nz = -(p.x - c.x) / l;
      if (!(yield* goTo(a, p.x + (p.x - c.x) / l * 1.2 + nx * 0.5, p.z + (p.z - c.z) / l * 1.2 + nz * 0.5, { run: rnd() < 0.5 }))) return;
      const ry = Math.atan2(c.x - p.x, c.z - p.z); setHard(a, true); yield* hop(a, s, 0, 0, { ry, dur: 0.45, h: 0.7 });
      see.on[i] = a; ctx.follow(a, s, ry); pose(a, 'seesaw');
      try {
        let lonely = 0; const end = T(14, 24);
        while (ctx.time() < end && !a.wantStop) {
          const o = see.on[1 - i]; if (!o) { lonely += dt(); if (lonely > 11) break; } else { lonely = 0; a.look = o; if (see.up === i && rnd() < 0.006) say(a, pick(SHOUTS.seesaw), 1.2); }
          yield;
        }
      } finally { see.on[i] = null; }
      yield* land(a); setHard(a, false);
    } }); }

  P.swings.forEach((s, i) => add('swing' + i, 'on the swings', { key2: 'swings', max: 50, weight: () => (count('swing' + i) ? 0 : 0.9), *run(a) {
    if (!take(a, 'swing' + i, 0)) return; const p = at(s.seat), ry = ctx.yawOf(s.seat);
    if (!(yield* goTo(a, p.x - Math.sin(ry) * 1.7, p.z - Math.cos(ry) * 1.7))) return;
    const until = T(8, 8); while (swing[i].amp > 0.12 && ctx.time() < until) yield;
    setHard(a, true); yield* hop(a, s.seat, 0, 0, { ry, dur: 0.45, h: 0.5 }); swing[i].on = a; ctx.follow(a, s.seat, ry); pose(a, 'swing');
    try { const end = T(13, 24); while (ctx.time() < end && !a.wantStop) { if (rnd() < 0.0025) say(a, pick(SHOUTS.swings), 1.3); yield; } } finally { swing[i].on = null; }
    if (!a.wantStop) { const e2 = T(3, 3); while (Math.abs(Math.sin(swing[i].ph)) > 0.3 && ctx.time() < e2) yield; }
    yield* land(a); setHard(a, false);
  } }));

  { const c = ctx.vec(); P.carousel.spots.forEach((s) => c.add(at(s))); c.multiplyScalar(1 / P.carousel.spots.length);
    add('carousel', 'on the merry-go-round', { max: 50, weight: () => { const n = count('carousel'); return n >= P.carousel.spots.length ? 0 : n ? 1.8 : 1; }, *run(a) {
      let i = 0; const n = P.carousel.spots.length; while (i < n && !take(a, 'carousel', i)) i++; if (i === n) return; const s = P.carousel.spots[i];
      const ang = Math.atan2(a.pos.z - c.z, a.pos.x - c.x), r = Math.hypot(at(s).x - c.x, at(s).z - c.z) + 2.2;
      if (!(yield* goTo(a, c.x + Math.cos(ang) * r, c.z + Math.sin(ang) * r, { run: true }))) return;
      face(a, c.x, c.z); const w = T(5, 5); // wait until our place comes round
      while (ctx.time() < w) { const p = at(s); if (Math.hypot(p.x - a.pos.x, p.z - a.pos.z) < 3.2) break; yield; }
      setHard(a, true); yield* hop(a, s, 0, 0, { dur: 0.45, h: 0.7 }); ctx.follow(a, s); pose(a, 'spin'); car.n++;
      try { const end = T(12, 22); while (ctx.time() < end && !a.wantStop) { if (rnd() < 0.0025) say(a, pick(SHOUTS.carousel), 1.3); yield; } } finally { car.n--; }
      yield* land(a); setHard(a, false); if (rnd() < 0.5) { pose(a, 'think'); yield* wait(1); }
    } }); }

  { const c = at(P.trampoline);
    add('trampoline', 'doing flips on the trampoline', { max: 50, weight: () => (count('trampoline') ? 0 : 1.4), *run(a) {
      if (!take(a, 'trampoline', 0)) return;
      if (!(yield* goTo(a, c.x + (a.pos.x > c.x ? 4 : -4), c.z, { run: true }))) return;
      setHard(a, true); yield* hop(a, c.x, c.y, c.z, { dur: 0.6, h: 1.3 }); const ry0 = a.ry; let n = 9 + rnd() * 6;
      for (let k = 0; k < n && !a.wantStop; k++) {
        const h = Math.min(4.6, 1.5 + k * 0.55), g = 15, up = Math.sqrt(2 * g * h), dur = 2 * up / g, kind = k > 2 ? Math.floor(rnd() * 4) : 0, dbl = h > 4 && rnd() < 0.35 ? 2 : 1;
        tramp.sq = 1; pose(a, kind === 3 ? 'cheer' : 'jump'); if (rnd() < 0.18) say(a, pick(SHOUTS.trampoline), 1.3);
        for (let t = 0; t < dur; t += dt()) {
          const q = t / dur, e = q * q * (3 - 2 * q); a.pos.set(c.x, c.y + up * t - g * t * t / 2, c.z);
          a.flip = kind === 1 ? -e * TAU * dbl : kind === 2 ? e * TAU : 0; a.ry = kind === 3 ? ry0 + e * TAU : ry0; yield;
        }
        a.flip = 0; a.pos.copy(c); if (k === 0) ctx.burst(c.x, c.y + 0.3, c.z, 'dust');
      }
      tramp.sq = 1; const off = nav.nearestFree(c.x + (rnd() < 0.5 ? 4 : -4), c.z + 1); yield* hop(a, off.x, 0, off.z, { dur: 0.7, h: 1.6, land: true }); setHard(a, false); pose(a, 'cheer'); yield* wait(1);
    } }); }

  add('football', 'playing football', { max: 80, night: 0.4, weight: () => { const n = count('football'); return n >= 6 ? 0 : n ? 2.6 : 1.5; }, *run(a) {
    let i = 0; while (i < 6 && !take(a, 'football', i)) i++; if (i === 6) return;
    const t = team[0].length <= team[1].length ? 0 : 1, G = t === 0 ? 1 : -1, w = (u, v) => (alongX ? [pit.x + u, pit.z + v] : [pit.x + v, pit.z + u]);
    const [ex, ez] = w(-G * half * 0.4, (rnd() - 0.5) * side); if (!(yield* goTo(a, ex, ez, { run: true, near: 2 }))) return;
    team[t].push(a); let cool = 0, cheer = ctx.time(); const end = T(28, 50);
    try {
      while (ctx.time() < end && !a.wantStop) {
        cool -= dt();
        if (m.scoredAt > cheer) { cheer = ctx.time() + 0.01; if (m.scored === t) { ctx.steer(a, null); pose(a, 'cheer'); yield* wait(1.4); } continue; }
        const d = Math.hypot(ball.x - a.pos.x, ball.z - a.pos.z); let first = true;
        for (const o of team[t]) if (o !== a && Math.hypot(ball.x - o.pos.x, ball.z - o.pos.z) < d - 0.01) first = false;
        const [gx, gz] = w(G * half, 0), gl = Math.hypot(gx - ball.x, gz - ball.z) || 1;
        if (first && ball.dead <= 0) {
          if (d < 1.35 && cool <= 0) {
            ctx.steer(a, null); face(a, ball.x, ball.z); pose(a, 'kick'); yield* wait(0.16); const mate = team[t].find((o) => o !== a && rnd() < 0.5);
            if (Math.hypot(ball.x - a.pos.x, ball.z - a.pos.z) < 1.9) { if (mate && gl > 7) { kick(a, mate.pos.x, mate.pos.z, 9); if (rnd() < 0.3) say(a, pick(SHOUTS.football), 1.1); } else kick(a, gx + (alongX ? 0 : (rnd() - 0.5) * 4), gz + (alongX ? (rnd() - 0.5) * 4 : 0), 10 + rnd() * 4); }
            yield* wait(0.3); cool = 0.9; continue;
          }
          ctx.steer(a, ball.x - (gx - ball.x) / gl * 0.7, ball.z - (gz - ball.z) / gl * 0.7, 5.6);
        } else {
          const u = (alongX ? ball.x - pit.x : ball.z - pit.z), k = team[t].indexOf(a), [hx, hz] = w(Math.max(-half + 1.5, Math.min(half - 1.5, u * 0.55 - G * (2.5 + k * 2.2))), (k % 2 ? 1 : -1) * side * 0.45);
          if (Math.hypot(hx - a.pos.x, hz - a.pos.z) > 0.9) ctx.steer(a, hx, hz, 4); else { ctx.steer(a, null); face(a, ball.x, ball.z); }
        }
        yield;
      }
    } finally { team[t].splice(team[t].indexOf(a), 1); a.steer = null; }
  } });

  P.stage.spots.forEach((s, i) => { s.crowd = null; });
  { const c = ctx.vec(); P.stage.spots.forEach((s) => c.add(at(s))); c.multiplyScalar(1 / P.stage.spots.length); const dirz = nav.free(c.x, c.z + 4.5) || !nav.free(c.x, c.z - 4.5) ? 1 : -1;
    ctx.stage = { x: c.x, z: c.z, dirz };
    add('dance', 'dancing on the stage', { max: 85, night: 1.5, weight: () => { const n = count('dance'); return n >= P.stage.spots.length ? 0 : n ? 2.2 : 1.1; }, *run(a) {
      let i = 0; const n = P.stage.spots.length; while (i < n && !take(a, 'dance', i)) i++; if (i === n) return; const p = at(P.stage.spots[i]).clone();
      if (!(yield* goTo(a, p.x, p.z + dirz * 3.4, { run: rnd() < 0.5 }))) return;
      yield* hop(a, p.x, p.y, p.z, { ry: dirz < 0 ? Math.PI : 0, dur: 0.6, h: 0.9 }); pose(a, 'dance'); const end = T(16, 32); let nt = 0;
      while (ctx.time() < end && !a.wantStop) { nt -= dt(); if (nt < 0) { nt = 1.6 + rnd() * 2; ctx.burst(p.x, p.y + 2.8, p.z, 'notes'); if (rnd() < 0.18) say(a, pick(SHOUTS.dance), 1.4); } yield; }
    } }); }

  const benchSeats = P.benches.flatMap((b, bi) => b.seats.map((s) => ({ p: at(s).clone(), ry: spin(s, b.ry), b, bi })));
  function* sitDown(a, s, k) {
    if (!(yield* goTo(a, s.p.x + Math.sin(s.ry) * 1.5, s.p.z + Math.cos(s.ry) * 1.5))) return false;
    yield* hop(a, s.p.x, s.p.y, s.p.z, { ry: s.ry, dur: 0.45, h: 0.3 }); return true;
  }
  const takeBench = (a) => { const o = Math.floor(rnd() * benchSeats.length); for (let k = 0; k < benchSeats.length; k++) { const i = (k + o) % benchSeats.length; if (take(a, 'bench', i)) return benchSeats[i]; } return null; };
  add('bench', 'resting on a bench', { max: 60, weight: () => (count('bench') < benchSeats.length - 1 ? 0.8 : 0), *run(a) {
    const s = takeBench(a); if (!s || !(yield* sitDown(a, s))) return; pose(a, 'sit'); const end = T(12, 24);
    while (ctx.time() < end && !a.wantStop) { if (rnd() < 0.002) { a.person.talking = true; say(a, pick(['What a day.', 'Best seat in town.', 'Hm hm hmm.', 'I like it here.']), 1.8); } yield; }
  } });
  add('nap', 'asleep on a bench', { max: 90, weight: () => (world.night > 0.6 && count('bench') < benchSeats.length ? 2.6 : 0), *run(a) {
    const s = takeBench(a); if (!s || !(yield* sitDown(a, s))) return; pose(a, 'sleep'); const end = T(30, 65); let z = 1;
    while (ctx.time() < end && !a.wantStop && world.night > 0.2) { z -= dt(); if (z < 0) { z = 7 + rnd() * 6; say(a, 'Zzz', 2.2, 'soft'); } yield; }
  } });

  { const q = at(P.cart.queue), cartAt = P.cart.pos ? at(P.cart.pos) : { x: 11, z: -9 }; const l = Math.hypot(q.x - cartAt.x, q.z - cartAt.z) || 1, ux = (q.x - cartAt.x) / l, uz = (q.z - cartAt.z) / l;
    add('icecream', 'getting an ice cream', { max: 70, night: 0.4, weight: () => (count('cart') < 3 ? 1.2 : 0), *run(a) {
      let i = 2; if (!take(a, 'cart', 0)) { if (!take(a, 'cart', 1) && !take(a, 'cart', 2)) return; } i = [0, 1, 2].find((k) => a.held.has('cart:' + k));
      const spot = (k) => [q.x + ux * k * 1.7, q.z + uz * k * 1.7]; if (!(yield* goTo(a, ...spot(i), { near: 0.6 }))) return; const until = T(30, 30);
      while (i > 0) { face(a, cartAt.x, cartAt.z); if (take(a, 'cart', i - 1)) { drop(a, 'cart', i); i--; yield* goTo(a, ...spot(i), { near: 0.5 }); } if (ctx.time() > until || a.wantStop) return; yield; }
      face(a, cartAt.x, cartAt.z); pose(a, 'talk'); say(a, pick(['One strawberry, please!', 'Two scoops!', 'The big one!']), 1.6); yield* wait(2); prop(a, { icecream: true }); ctx.burst(a.pos.x, 2.4, a.pos.z, 'sparkle'); pose(a, 'cheer'); yield* wait(0.7); drop(a, 'cart', 0);
      a.label = 'enjoying an ice cream'; const s = rnd() < 0.5 && takeBench(a); if (s) { if (!(yield* sitDown(a, s))) return; } else { const p = randomPark(); yield* goTo(a, p.x, p.z); }
      pose(a, 'eat'); const end = T(8, 14); while (ctx.time() < end && !a.wantStop) { if (rnd() < 0.003) say(a, pick(SHOUTS.icecream), 1.3); yield; }
      prop(a, { icecream: false }); pose(a, 'cheer'); yield* wait(0.6);
    } }); }

  if (P.coffee) add('coffee', 'at the coffee corner', { max: 70, night: 0.5, weight: () => (count('coffee') >= P.coffee.seats.length ? 0 : count('coffee') ? 2.6 : 1.7), *run(a) {
    const n = P.coffee.seats.length, o = Math.floor(rnd() * n); let i = -1; for (let k = 0; k < n; k++) if (take(a, 'coffee', (k + o) % n)) { i = (k + o) % n; break; } if (i < 0) return;
    const s = P.coffee.seats[i], q = P.coffee.cart; a.label = 'getting a coffee';
    if (!(yield* goTo(a, q.x + (i % 3 - 1) * 1.1, q.z + (i % 2) * 0.5, { near: 0.8 }))) return;
    face(a, P.coffee.at.x, P.coffee.at.z); pose(a, 'talk'); if (rnd() < 0.35) say(a, pick(['A small one, please.', 'Oat milk, please!', 'The usual!']), 1.6); yield* wait(1.6); prop(a, { cup: true });
    a.label = 'taking the coffee to a table'; if (!(yield* goTo(a, s.x - Math.sin(s.ry) * 0.9, s.z - Math.cos(s.ry) * 0.9, { near: 0.5 }))) return;
    yield* hop(a, s.x, 0, s.z, { ry: s.ry, dur: 0.4, h: 0.3 }); pose(a, 'sit'); a.label = 'drinking a coffee'; const end = T(16, 30);
    while (ctx.time() < end && !a.wantStop) { if (rnd() < 0.0022) { a.person.talking = true; say(a, pick(['Mmm, foam art.', 'Just five minutes.', 'Good coffee here.', 'Did you try the muffin?']), 1.8); } else if (!a.say) a.person.talking = false; yield; }
    a.person.talking = false; prop(a, { cup: false }); yield* land(a);
  } });

  { const e = P.pond.edge, c = P.pond.pos ? at(P.pond.pos) : P.pond.x !== undefined ? P.pond : { x: 16, z: 12 };
    add('ducks', 'feeding the ducks', { max: 50, night: 0.3, weight: () => (count('ducks') < Math.min(3, e.length) ? 1 : 0), *run(a) {
      const o = Math.floor(rnd() * e.length); let i = -1; for (let k = 0; k < e.length; k++) if (take(a, 'ducks', (k + o) % e.length)) { i = (k + o) % e.length; break; } if (i < 0) return;
      const p = at(e[i]); if (!(yield* goTo(a, p.x, p.z, { near: 0.6 }))) return; const end = T(12, 20); if (rnd() < 0.6) say(a, pick(SHOUTS.pond), 1.6);
      while (ctx.time() < end && !a.wantStop) { face(a, c.x, c.z); pose(a, 'wave'); yield* wait(0.7); const l = Math.hypot(c.x - a.pos.x, c.z - a.pos.z) || 1; ctx.burst(a.pos.x + (c.x - a.pos.x) / l * 3, 0.2, a.pos.z + (c.z - a.pos.z) / l * 3, 'splash'); pose(a, 'idle'); yield* wait(1.4 + rnd() * 1.6); }
    } }); }

  chatSpots.forEach((s, i) => add('chat' + i, 'having a chat', { key2: 'chat', max: 75, weight: () => (s.who.length === 1 ? 5 : count('chat' + i) >= 2 ? 0 : count('chat' + i) ? 5 : 0.5), *run(a) {
    const k = take(a, 'chat' + i, 0) ? 0 : take(a, 'chat' + i, 1) ? 1 : -1; if (k < 0) return; const sx = s.x + (k ? 0.95 : -0.95);
    if (!(yield* goTo(a, sx, s.z, { near: 0.35 }))) return; s.who.push(a); if (s.who.length === 1) { s.script = pick(ctx.chats || CHATS); s.line = 0; s.t = 0.8; }
    try {
      let alone = 0; const end = T(18, 28);
      while (ctx.time() < end && !a.wantStop) {
        const o = s.who.find((w) => w !== a);
        if (!o) { alone += dt(); if (alone > 12 || (s.line > 0 && alone > 0.6)) break; if (rnd() < 0.003) { pose(a, 'wave'); yield* wait(1); pose(a, 'idle'); } }
        else {
          face(a, o.pos.x, o.pos.z); a.look = o;
          if (s.who[0] === a) { s.t -= dt(); if (s.t <= 0) { if (s.line >= s.script.length) break; const w = s.who[s.line % 2]; const line = s.script[s.line++]; const d = 1.7 + line.length * 0.035; say(w, line, d); s.t = d + 0.25; s.talker = w; } }
          pose(a, s.talker === a && s.t > 0.3 ? 'talk' : 'idle'); a.person.talking = s.talker === a && s.t > 0.3;
        }
        yield;
      }
      if (s.line) { pose(a, 'cheer'); yield* wait(0.7); }
    } finally { s.who.splice(s.who.indexOf(a), 1); a.person.talking = false; }
  } }));

  { const tag = { who: [], it: null, safe: 0 };
    add('tag', 'playing tag', { max: 60, weight: () => { const n = count('tag'); return n >= 3 ? 0 : n ? 5 : 1.2; }, *run(a) {
      const k = [0, 1, 2].find((i) => take(a, 'tag', i)); if (k === undefined) return; const p = tag.who[0] ? tag.who[0].pos : randomPark(); if (!(yield* goTo(a, p.x, p.z, { run: true, near: 2.5 }))) return;
      tag.who.push(a); if (!tag.it) tag.it = a; let lonely = 0, re = 0; const end = T(24, 40);
      try {
        while (ctx.time() < end && !a.wantStop) {
          re -= dt(); if (tag.who.length < 2) { lonely += dt(); if (lonely > 11) break; if (rnd() < 0.01) { pose(a, 'jump'); yield* wait(0.5); pose(a, 'idle'); } yield; continue; }
          lonely = 0; tag.safe -= tag.it === a ? dt() : 0;
          if (tag.it === a) {
            let best = null, bd = 1e9; for (const o of tag.who) if (o !== a) { const d = Math.hypot(o.pos.x - a.pos.x, o.pos.z - a.pos.z); if (d < bd) { bd = d; best = o; } }
            if (bd < 1.5 && tag.safe <= 0) { tag.it = best; tag.safe = 1.6; say(a, pick(SHOUTS.tag), 1.4); ctx.steer(a, null); a.path = null; pose(a, 'cheer'); ctx.burst(best.pos.x, 1.6, best.pos.z, 'sparkle'); yield* wait(0.5); re = 0; continue; }
            if (re <= 0) { re = 0.45; ctx.route(a, best.pos.x + best.vel.x * 0.3, best.pos.z + best.vel.z * 0.3, tag.safe > 0 ? 3 : 6.5); }
          } else if (re <= 0 || !a.path) {
            re = 2.2 + rnd(); let best = null, bs = -1; for (let i = 0; i < 6; i++) { const q = randomPark(), s = Math.hypot(q.x - tag.it.pos.x, q.z - tag.it.pos.z) - Math.hypot(q.x - a.pos.x, q.z - a.pos.z) * 0.6; if (s > bs) { bs = s; best = q; } }
            if (best) ctx.route(a, best.x, best.z, 5.9); if (rnd() < 0.15) say(a, 'Catch me!', 1.2);
          }
          yield;
        }
      } finally { tag.who.splice(tag.who.indexOf(a), 1); if (tag.it === a) tag.it = tag.who[0] || null; a.path = null; }
    } }); }

  add('laps', 'racing round the fountain', { max: 65, weight: () => { const n = count('laps'); return n >= 3 ? 0 : n ? 2.5 : 0.8; }, *run(a) {
    const k = [0, 1, 2].find((i) => take(a, 'laps', i)); if (k === undefined) return; let r = 6.5; for (; r < 12; r += 0.5) { let ok = true; for (let i = 0; i < 24; i++) if (!nav.free(Math.cos(i / 24 * TAU) * r, Math.sin(i / 24 * TAU) * r)) ok = false; if (ok) break; }
    if (r >= 12) r = 7; r += k * 0.4; let ang = Math.atan2(a.pos.z, a.pos.x); const d = k === 2 ? -1 : 1; yield* goTo(a, Math.cos(ang) * r, Math.sin(ang) * r, { run: true, near: 1 });
    ang = Math.atan2(a.pos.z, a.pos.x); const stop = ang + d * TAU * (2 + rnd()); const sp = 5.4 + rnd() * 0.9;
    while (d * (stop - ang) > 0 && !a.wantStop) { const nx = Math.cos(ang) * r, nz = Math.sin(ang) * r; ctx.steer(a, nx, nz, sp, true); if (Math.hypot(nx - a.pos.x, nz - a.pos.z) < 1.6) ang += d * 0.2; yield; }
    ctx.steer(a, null); pose(a, 'cheer'); yield* wait(1); pose(a, 'think'); yield* wait(1);
  } });

  const picnic = (P.picnic || []).map((p) => at(p));
  if (picnic.length) add('picnic', 'having a picnic', { max: 70, night: 0.2, weight: () => (count('picnic') < picnic.length * 2 ? 0.7 : 0), *run(a) {
    const o = Math.floor(rnd() * picnic.length * 2); let s = -1; for (let k = 0; k < picnic.length * 2; k++) { const i = (k + o) % (picnic.length * 2); if (take(a, 'picnic', i)) { s = i; break; } } if (s < 0) return;
    const p = picnic[s >> 1], sx = p.x + (s % 2 ? 0.8 : -0.8); if (!(yield* goTo(a, sx, p.z, { near: 1.2 }))) return;
    yield* hop(a, sx, Math.max(0.02, p.y || 0), p.z, { ry: s % 2 ? -0.7 : 0.7, dur: 0.4, h: 0.4 }); pose(a, 'sit'); const end = T(12, 22);
    while (ctx.time() < end && !a.wantStop) { if (rnd() < 0.003) say(a, pick(['Who packed cake?', 'Ants. Friendly ones.', 'Mmm, jam.']), 1.6); yield; }
  } });

  add('stroll', 'out for a walk', { max: 100, weight: () => 0.9, *run(a) {
    for (let i = 0; i < 2 && !a.wantStop; i++) {
      let p = randomPark(); if (rnd() < 0.6) { const b = pick(Object.values(world.buildings)), c = Math.cos(b.ry), s = Math.sin(b.ry), lx = (rnd() - 0.5) * 16, lz = 13 + rnd() * 1.6; p = nav.nearestFree(b.x + lx * c + lz * s, b.z - lx * s + lz * c, { road: false }); }
      yield* goTo(a, p.x, p.z, { near: 1 }); pose(a, pick(['idle', 'think', 'wave'])); yield* wait(1.2 + rnd() * 1.6);
    }
  } });
  add('hello', 'waving at you', { max: 40, weight: () => (count('hello') ? 0 : 0.7), *run(a) {
    if (!take(a, 'hello', 0)) return; const p = freeNear(a.pos.x, a.pos.z, 6); yield* goTo(a, p.x, p.z); const c = world.camera.position; face(a, c.x, c.z); a.look = { pos: c }; pose(a, 'wave'); say(a, pick(SHOUTS.wave), 1.8); yield* wait(2.4); pose(a, 'jump'); yield* wait(0.6); pose(a, 'wave'); yield* wait(1.2);
  } });
  add('joyride', 'out for a drive', { max: 90, weight: (a) => (count('joyride') >= 2 || ctx.traffic.cars.length > 4 ? 0 : a.def.taste === 'car' ? 2.4 : 0.7), *run(a) {
    const k = [0, 1].find((i) => take(a, 'joyride', i)); if (k === undefined) return; yield* ctx.drive(a, null, 24 + rnd() * 22);
  } });
  add('glide', 'gliding over the town', { max: 60, night: 0.7, weight: (a) => (count('air') >= 3 ? 0 : a.def.taste === 'glider' ? 2.4 : 0.7), *run(a) { const k = [0, 1, 2].find((i) => take(a, 'air', i)); if (k !== undefined) yield* ctx.flyLaps(a, 'glider', k); } });
  add('jet', 'zooming about with a jetpack', { max: 60, night: 0.7, weight: (a) => (count('air') >= 3 ? 0 : a.def.taste === 'jetpack' ? 2.4 : 0.7), *run(a) { const k = [0, 1, 2].find((i) => take(a, 'air', i)); if (k !== undefined) yield* ctx.flyLaps(a, 'jetpack', k); } });

  // A season's or a festival's own gathering (season.js). Only whoever has nothing to do is ever here.
  add('party', 'joining in', { max: 60, weight: () => { const p = world.party; return p && count('party') < p.spots.length ? 24 : 0; }, *run(a) {
    const p = world.party, i = p.spots.findIndex((_, k) => take(a, 'party', k)); if (i < 0) return; const s = p.spots[i], here = () => world.party === p && !a.wantStop, end = () => T(16, 26);
    a.label = p.label;
    if (s.y) { // up on a roof
      prop(a, { jetpack: true }); setHard(a, true); yield* hop(a, s.x, s.y, s.z, { ry: s.ry, dur: 2, h: 5 }); prop(a, { jetpack: false }); pose(a, s.pose);
      for (const until = end(); ctx.time() < until && here();) { if (rnd() < 0.003) say(a, pick(p.say), 1.6); yield; }
      yield* land(a); setHard(a, false); return;
    }
    if (!(yield* goTo(a, s.x, s.z, { near: 0.5 }))) return; if (!here()) return;
    const body = a.person.root.userData; body.holds = p.holds;
    try {
      const o = p.orbit; let turn = Math.atan2(s.z - (o?.z || 0), s.x - (o?.x || 0));
      pose(a, s.pose); if (!o) a.faceTo = s.ry;
      for (const until = end(); ctx.time() < until && here();) {
        if (o) { turn += dt() * o.speed; const x = o.x + Math.cos(turn) * o.r, z = o.z + Math.sin(turn) * o.r * 0.85; ctx.steer(a, x, z, 2.4, true); face(a, o.x, o.z); }
        if (rnd() < 0.0025) say(a, pick(p.say), 1.6); yield;
      }
    } finally { body.holds = null; if (p.orbit) ctx.steer(a, null); }
  } });

  function choose(a) {
    const n = world.night || 0; let sum = 0; const list = [];
    for (const k in acts) {
      const x = acts[k]; let w = x.weight(a); if (w <= 0) continue; w *= 1 + (x.night - 1) * n;
      const g = x.key2 || k; if (a.recent.includes(g)) w *= 0.12; if (a.prefer === g) w *= 12; if (a.def.role === 'boss' && /tag|laps|trampoline|carousel/.test(k)) w *= 0.3;
      sum += w; list.push([x, w]);
    }
    let r = rnd() * sum; for (const [x, w] of list) { r -= w; if (r <= 0) return x; } return acts.stroll;
  }
  return { stage: () => ctx.stage, acts, choose, machines, ball, team, see, chatSpots, randomPark, freeNear };
}
