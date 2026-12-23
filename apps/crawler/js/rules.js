// How the character behaves. No page and no 3D here, so every rule can be tested.
// Places are in pixels of the area it lives in (a screen, or a web page). y grows downwards.
// (x, y) is always the middle of the bottom of the character.

export const SPEED = { walk: 38, run: 260, climb: 24, hang: 20, gravity: 1800 };
/** How long things last, in seconds. Slow and rare by default. */
export const TIMES = { rest: [18, 50], sit: [20, 45], wave: 2.6, nap: [60, 180], napAfter: 180, runInHold: 8, dwell: 1.2, onIt: 6, land: 0.55 };
export const NEAR = 70;   // the pointer counts as close by inside this margin
export const CLEAR = 14;  // it never moves to within this many pixels of the pointer

/** The room the character takes. */
export function box(s, x = s.x, y = s.y) { const w = s.size * 0.8; return { x0: x - w / 2, x1: x + w / 2, y0: y - s.size, y1: y }; }
export const covers = (b, p, m = 0) => !!p && p.x >= b.x0 - m && p.x <= b.x1 + m && p.y >= b.y0 - m && p.y <= b.y1 + m;
const overlaps = (a, b) => !!a && !!b && a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;

const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
export const limits = (s) => ({ left: s.size * 0.4, right: s.world.w - s.size * 0.4, top: s.size, floor: s.world.h });

export function createState({ world, size = 110, random = Math.random } = {}) {
  const s = { world: { ...world }, size, random, x: 0, y: 0, edge: 'bottom', mode: 'idle', t: 0, until: 0, target: null, facing: 1, vy: 0, quietFor: 0, near: 0, onIt: 0, count: 0, urgent: 0, last: null, hidden: false, why: '' };
  s.x = limits(s).right - size; s.y = world.h;
  return rest(s);
}

const between = (s, [a, b]) => a + (b - a) * s.random();
function go(s, mode, until = Infinity, target = null) { s.mode = mode; s.t = 0; s.until = until; s.target = target; return s; }
function rest(s) { return go(s, 'idle', between(s, TIMES.rest)); }

export function resize(s, world, size = s.size) {
  s.world = { ...world }; s.size = size; const l = limits(s);
  s.x = clamp(s.x, l.left, l.right); s.y = clamp(s.y, l.top, l.floor);
  if (s.edge === 'bottom') s.y = l.floor; else if (s.edge === 'left') s.x = l.left; else if (s.edge === 'right') s.x = l.right; else if (s.edge === 'top') s.y = l.top;
  return s;
}

/** Picked up: it follows the pointer until let go. */
export function pickUp(s) { s.edge = 'air'; s.vy = 0; return go(s, 'held'); }
export function drag(s, x, y) { if (s.mode !== 'held') return s; const l = limits(s); s.x = clamp(x, l.left, l.right); s.y = clamp(y, l.top, l.floor); return s; }
export function drop(s) { if (s.mode !== 'held') return s; s.vy = 0; return go(s, 'fall'); }
export function wave(s) { if (s.mode === 'held' || s.mode === 'fall' || s.hidden) return s; return go(s, 'wave', TIMES.wave); }

/** A spot on the floor away from the pointer and from where the person is working, reachable without passing under the pointer. */
export function calmSpot(s, env) {
  const l = limits(s), p = env.pointer, spots = [l.right - s.size * 0.3, l.left + s.size * 0.3, l.right - s.world.w * 0.22, l.left + s.world.w * 0.22];
  // a pointer down by the floor is a wall: stay on this side of it, unless it is already on top of us
  const wall = p && p.y > l.floor - s.size - CLEAR && !covers(box(s), p, CLEAR);
  const free = (x) => { const b = box(s, x, l.floor); return !covers(b, p, NEAR) && !(env.avoid || []).some((r) => overlaps(b, r)) && !(wall && (x - p.x) * (s.x - p.x) <= 0); };
  const good = spots.filter(free);
  if (good.length) return good.sort((a, b) => Math.abs(a - s.x) - Math.abs(b - s.x))[0];
  return p && p.x > (wall ? s.x : s.world.w / 2) ? l.left : l.right;
}

/** Moves towards (tx, ty), but never onto the pointer. Says whether it arrived or had to stop. */
function move(s, env, tx, ty, speed, dt) {
  const dx = tx - s.x, dy = ty - s.y, d = Math.hypot(dx, dy), k = d <= speed * dt ? 1 : speed * dt / d;
  const x = s.x + dx * k, y = s.y + dy * k;
  if (covers(box(s, x, y), env.pointer, CLEAR) && !covers(box(s), env.pointer, CLEAR)) return 'blocked';
  if (Math.abs(dx) > 0.5) s.facing = Math.sign(dx);
  s.x = x; s.y = y; return k === 1 ? 'there' : 'going';
}

/** Get down and away. From a wall or the top it lets go; on the floor it walks. */
function leave(s, env) {
  if (s.edge !== 'bottom') {
    // if the pointer is underneath, dropping would sweep over it: hop to a clear spot instead
    const p = env.pointer;
    if (p && !covers(box(s), p, CLEAR) && Math.abs(p.x - s.x) <= s.size * 0.4 + CLEAR && p.y > s.y - s.size) { s.x = calmSpot(s, env); s.y = limits(s).floor; s.edge = 'bottom'; return go(s, 'land', TIMES.land); }
    s.edge = 'air'; s.vy = 0; return go(s, 'fall');
  }
  let x = calmSpot(s, env);
  if (Math.abs(x - s.x) < s.size) { const p = env.pointer, l = limits(s); x = p ? (p.x > s.x ? l.left : l.right) : s.x > s.world.w / 2 ? l.left : l.right; }
  return go(s, 'flee', Infinity, { x, y: s.world.h });
}

/** Things to do when it has rested enough. Mostly small ones. */
function choose(s, env) {
  const l = limits(s), r = s.random();
  s.near = 0;
  if (s.edge === 'bottom') {
    if (s.quietFor > TIMES.napAfter) { s.quietFor = 0; return go(s, 'nap', between(s, TIMES.nap)); }
    if (r < 0.34) return go(s, 'walk', Infinity, { x: l.left + s.random() * (l.right - l.left), y: l.floor });
    if (r < 0.52) return go(s, 'sit', between(s, TIMES.sit));
    if (r < 0.62) return go(s, 'wave', TIMES.wave);
    if (r < 0.74) return go(s, 'walk', Infinity, { x: s.x > s.world.w / 2 ? l.right : l.left, y: l.floor, climb: true });
    if (r < 0.86 && env.perches?.length) { const p = env.perches[Math.floor(s.random() * env.perches.length)]; const x = clamp(p.x, l.left, l.right), y = clamp(p.y, l.top, l.floor); if (!covers(box(s, x, y), env.pointer, NEAR)) { s.edge = 'perch'; s.x = x; s.y = y; return go(s, 'sit', between(s, TIMES.sit)); } }
    return rest(s);
  }
  if (s.edge === 'left' || s.edge === 'right') {
    if (r < 0.4) return go(s, 'climb', Infinity, { x: s.x, y: l.top });
    if (r < 0.7) return go(s, 'climb', Infinity, { x: s.x, y: l.floor });
    return leave(s, env);
  }
  if (s.edge === 'top') {
    if (r < 0.55) return go(s, 'hang', Infinity, { x: clamp(s.x + (s.x > s.world.w / 2 ? -1 : 1) * (60 + s.random() * 220), l.left, l.right), y: l.top });
    return leave(s, env);
  }
  return leave(s, env);
}

/**
 * One step. env: { pointer, avoid, perches, signedIn, count, urgent, fullscreen, presentation, game, batterySaver,
 * reducedMotion, quiet, hiddenPage }. Returns the same state, changed.
 */
export function step(s, env, dt) {
  dt = Math.min(Math.max(dt, 0), 0.25);
  const l = limits(s), count = env.signedIn ? env.count || 0 : 0, urgent = env.signedIn ? env.urgent || 0 : 0;

  // full screen, presentations, games and a hidden page: gone, and nothing is drawn
  const why = env.fullscreen ? 'fullscreen' : env.presentation ? 'presentation' : env.game ? 'game' : env.hiddenPage ? 'hidden page' : '';
  if (why) { s.hidden = true; s.why = why; if (s.mode === 'held') { s.mode = 'idle'; } return s; }
  if (s.hidden) { s.hidden = false; s.why = ''; s.edge = 'bottom'; s.y = l.floor; if (covers(box(s), env.pointer, CLEAR)) s.x = calmSpot(s, env); rest(s); }

  const news = count > s.count || urgent > s.urgent; s.count = count; s.urgent = urgent;
  // the card or window it sat on has moved or gone (the page scrolled): it comes down
  if (s.edge === 'perch' && s.mode !== 'held' && !(env.perches || []).some((p) => Math.abs(clamp(p.x, l.left, l.right) - s.x) < 3 && Math.abs(clamp(p.y, l.top, l.floor) - s.y) < 3)) leave(s, env);
  const moved = env.pointer && s.last && Math.hypot(env.pointer.x - s.last.x, env.pointer.y - s.last.y) > 2;
  s.last = env.pointer ? { ...env.pointer } : null;
  s.t += dt; s.quietFor += dt;

  if (s.mode === 'held') return s;
  if (s.mode === 'fall') {
    s.edge = 'air';
    s.vy += SPEED.gravity * dt; s.y += s.vy * dt;
    if (s.y >= l.floor) { s.y = l.floor; s.edge = 'bottom'; s.vy = 0; go(s, 'land', TIMES.land); }
    return s;
  }

  // told to keep still: quiet hour, battery saver, reduced motion
  if (env.quiet || env.batterySaver || env.reducedMotion) {
    const want = env.quiet ? 'nap' : 'still';
    if (s.edge !== 'bottom') { s.edge = 'bottom'; s.y = l.floor; s.mode = ''; }
    if (s.mode !== want && !(s.mode === 'wave' && !env.quiet)) { if (covers(box(s), env.pointer, CLEAR)) s.x = calmSpot(s, env); go(s, want); }
    if (s.mode === 'wave' && s.t >= s.until) go(s, 'still');
    // it may step aside, by appearing elsewhere, never by walking
    s.onIt = covers(box(s), env.pointer) && !moved ? s.onIt + dt : 0;
    if (s.onIt > TIMES.onIt) { s.onIt = 0; s.x = calmSpot(s, env); }
    return s;
  }
  if (s.mode === 'still' || (s.mode === 'nap' && s.until === Infinity)) rest(s);

  // something needs the person: run in from the side and hold the number up
  if (news) {
    const x = calmSpot(s, env), edge = x > s.world.w / 2 ? l.right : l.left;
    if (s.edge !== 'bottom' || Math.abs(s.x - x) > s.world.w * 0.3) { if (!covers(box(s, edge, l.floor), env.pointer, NEAR)) { s.x = edge; } s.edge = 'bottom'; s.y = l.floor; if (covers(box(s), env.pointer, CLEAR)) s.x = x; }
    s.quietFor = 0; go(s, 'runin', Infinity, { x, y: l.floor });
  }

  // the pointer. On it: it waits to be clicked. Close by for a while: the person is working there, so it moves off
  const b = box(s), on = covers(b, env.pointer), near = !on && covers(b, env.pointer, NEAR);
  s.near = near ? s.near + dt : 0; s.onIt = on && !moved ? s.onIt + dt : 0;
  const busy = s.mode === 'flee' || s.mode === 'runin';
  const inWay = (env.avoid || []).some((r) => overlaps(b, r)) && s.mode !== 'sign';
  if (!busy && (s.near > TIMES.dwell || s.onIt > TIMES.onIt || (inWay && !on))) { s.near = s.onIt = 0; return leave(s, env); }
  if (on && (s.mode === 'walk' || s.mode === 'climb' || s.mode === 'hang')) return s; // stop and wait

  switch (s.mode) {
    case 'walk': case 'flee': case 'runin': {
      const speed = s.mode === 'walk' ? SPEED.walk : s.mode === 'runin' ? SPEED.run : SPEED.walk * 2.4;
      const got = move(s, env, s.target.x, s.target.y, speed, dt);
      if (got === 'blocked') { if (s.mode === 'runin') go(s, 'sign'); else rest(s); }
      else if (got === 'there') {
        if (s.mode === 'runin') go(s, 'sign');
        else if (s.target.climb) { s.edge = s.x > s.world.w / 2 ? 'right' : 'left'; go(s, 'climb', Infinity, { x: s.x, y: l.floor - (l.floor - l.top) * (0.3 + 0.7 * s.random()) }); }
        else rest(s);
      }
      return s;
    }
    case 'climb': {
      const got = move(s, env, s.target.x, s.target.y, SPEED.climb, dt);
      if (got === 'blocked') return leave(s, env);
      if (got === 'there') {
        if (s.y <= l.top + 0.5) { s.edge = 'top'; go(s, 'hang', Infinity, { x: clamp(s.x + (s.x > s.world.w / 2 ? -1 : 1) * 180, l.left, l.right), y: l.top }); }
        else if (s.y >= l.floor - 0.5) { s.edge = 'bottom'; rest(s); }
        else go(s, 'cling', between(s, TIMES.rest) / 3);
      }
      return s;
    }
    case 'hang': {
      const got = move(s, env, s.target.x, s.target.y, SPEED.hang, dt);
      if (got === 'blocked') return leave(s, env);
      if (got === 'there') go(s, 'dangle', between(s, TIMES.rest) / 3);
      return s;
    }
    case 'sign': {
      if (s.count <= 0) return rest(s);
      return s.t > TIMES.runInHold ? go(s, 'idle', between(s, TIMES.rest)) : s;
    }
    case 'land': return s.t >= s.until ? rest(s) : s;
    case 'nap': if (s.t >= s.until || on) { s.quietFor = 0; return wave(s); } return s;
    case 'sit': if (s.t >= s.until) { if (s.edge === 'perch') { s.edge = 'air'; s.vy = 0; return go(s, 'fall'); } return choose(s, env); } return s;
    case 'wave': return s.t >= s.until ? rest(s) : s;
    default: return s.t >= s.until ? choose(s, env) : s;
  }
}

const MOVING = new Set(['walk', 'climb', 'hang', 'wave', 'land']);
const FAST = new Set(['runin', 'flee', 'held', 'fall']);
/**
 * How many pictures a second are worth drawing. 0 means keep the last picture.
 * When resting it wakes for a short breath and blink now and then, and is otherwise still.
 */
export function frameRate(s) {
  if (s.hidden) return 0;
  if (FAST.has(s.mode)) return 30;
  if (MOVING.has(s.mode)) return 20;
  if (s.mode === 'sign') return s.t < 3 ? 20 : 0;
  if (s.mode === 'still') return 0;
  if (s.mode === 'nap') return s.t < 1 || s.t % 6 < 0.5 ? 8 : 0;
  return s.t < 0.6 || s.t % 7 < 0.45 ? 15 : 0;
}
