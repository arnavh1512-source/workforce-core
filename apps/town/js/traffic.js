// Cars: they keep left, keep their distance, and stop for people.
const GAP = 7.5, BRAKE = 16, ACCEL = 9;

export function createTraffic(world, agents) {
  const L = world.loopLength, a = {}, b = {}, cars = [];
  const wrap = (s) => ((s % L) + L) % L;
  // Which way does each lane drive? The lane that lies to the left of its own direction keeps left.
  function side(lane) {
    world.loop(10, lane, a); world.loop(10, -lane, b); world.loop(11, lane, tmp);
    const tx = tmp.x - a.x, tz = tmp.z - a.z;            // direction of rising s
    return (tz * (a.x - b.x) - tx * (a.z - b.z)) > 0 ? 1 : -1;  // left of (tx,tz) is (tz,-tx)
  }
  const tmp = {}, dirOf = {}; dirOf[1] = side(1); dirOf[-1] = side(-1);
  const place = (s, lane, out) => world.loop(wrap(s), lane, out);
  // A point on the pavement beside this lane.
  function pavement(s, lane, out = {}) {
    place(s, lane, a); place(s, -lane, b);
    const cx = (a.x + b.x) / 2, cz = (a.z + b.z) / 2, d = Math.hypot(a.x - cx, a.z - cz) || 1;
    out.x = cx + (a.x - cx) / d * 4.75; out.z = cz + (a.z - cz) / d * 4.75; return out;
  }
  const ahead = (from, to, dir) => wrap((to - from) * dir);
  function clear(s, lane, gap = GAP + 2) {
    for (const c of cars) if (c.lane === lane) { const d = ahead(c.s, s, 1); if (Math.min(d, L - d) < gap) return false; }
    return true;
  }
  function call(s, lane, color) {          // a car drives up and stops at s
    const dir = dirOf[lane], s0 = wrap(s - dir * 13);
    if (!clear(s0, lane)) return null;
    const car = world.takeCar(color); if (!car) return null;
    const c = { car, s: s0, lane, dir, v: 5, stop: s, state: 'arriving', scale: 0.01, held: 0, driver: null, honk: 0, left: 0 };
    cars.push(c); put(c, 1); return c;
  }
  function put(c, k) {
    const dir = c.dir; place(c.s, c.lane, a); place(c.s + dir * 0.8, c.lane, b); place(c.s - dir * 0.8, c.lane, tmp);
    const r = c.car.root; r.position.set(a.x, r.position.y, a.z);
    c.ry = Math.atan2(b.x - tmp.x, b.z - tmp.z); r.rotation.y = c.ry;
    c.x = a.x; c.z = a.z; if (c.state === 'leaving') r.scale.setScalar(c.scale); // cars.js does the pop on arrival
  }
  const arrived = (c) => c.stop !== null && c.v < 0.2 && Math.min(ahead(c.s, c.stop, 1), ahead(c.stop, c.s, 1)) < 0.9;
  function release(c) { if (c.state !== 'gone') { c.state = 'leaving'; c.driver = null; c.stop = null; c.left = 16; } }
  function update(dt) {
    for (let i = cars.length - 1; i >= 0; i--) {
      const c = cars[i]; let want = c.state === 'leaving' ? 9 : 11.5;
      if (c.stop !== null) { const d = ahead(c.s, c.stop, c.dir); want = d > L - 2 || d < 0.12 ? 0 : Math.min(want, Math.sqrt(2 * 7 * d) * 0.9 + 0.15); }
      for (const o of cars) if (o !== c && o.lane === c.lane) {
        const d = ahead(c.s, o.s, c.dir); if (d < 24) want = Math.min(want, Math.sqrt(Math.max(0, 2 * 8 * (d - GAP))));
      }
      let person = false; const sx = Math.sin(c.ry), cz = Math.cos(c.ry);
      for (const p of agents) {
        if (p.mode !== 'ground') continue;
        const dx = p.pos.x - c.x, dz = p.pos.z - c.z; if (dx * dx + dz * dz > 110) continue;
        const f = dx * sx + dz * cz, l = Math.abs(dx * cz - dz * sx);
        if (f > 0.5 && f < 9 && l < 2) { person = true; want = Math.min(want, Math.sqrt(Math.max(0, 2 * BRAKE * 0.8 * (f - 3.9)))); }
      }
      c.held = person && c.v < 0.5 ? c.held + dt : 0;
      if (c.held > 2.5 && c.honk <= 0) { c.car.horn?.(); c.honk = 6; }
      if (c.held > 7) want = Math.max(want, 1.6);          // edge past someone who will not move
      c.honk -= dt;
      c.v += Math.max(-BRAKE * dt, Math.min(ACCEL * dt, want - c.v)); if (c.v < 0) c.v = 0;
      c.s = wrap(c.s + c.dir * c.v * dt);
      if (c.state === 'leaving') { c.left -= Math.max(c.v, 0.8) * dt; if (c.left < 4) c.scale = Math.max(0.01, c.scale - dt * 2.4); }
      else c.scale = Math.min(1, c.scale + dt * 2.6);
      c.car.speed = c.v; put(c);
      if (c.state === 'leaving' && c.scale <= 0.02) { c.state = 'gone'; c.car.root.scale.setScalar(1); world.freeCar(c.car); cars.splice(i, 1); }
    }
  }
  return { cars, call, release, arrived, update, pavement, ahead, dirOf, wrap, L };
}
