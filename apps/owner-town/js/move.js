// What the owner's town needs around the company town's own ways of moving (../../town/js/move.js): the park games,
// one frame for everybody, and a character record. The tram has one lane, so cars here keep to the other.
import * as THREE from 'three';
import { createNav } from '../../town/js/nav.js';
import { createTraffic } from '../../town/js/traffic.js';
import { createPlay } from '../../town/js/play.js';
import { createMoves, WALK } from '../../town/js/move.js';

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const wrapA = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/** agents: the live list, shared with the caller and the traffic. */
export function createLife(world, agents, { random = Math.random, health, onCall = () => {} }) {
  const rnd = random, pick = (l) => l[Math.floor(rnd() * l.length)];
  let DT = 0.016, T = 0; const calls = [], slots = new Map();
  const nav = createNav(world), traffic = createTraffic(world, agents);
  const { take, drop, count, say, prop, pose, setHard, face, burst, yawOf, cleanup, run, wait, route, steer, goTo, hop, land, follow, moveGround, drive, flyLaps, travel, flyTo, openCall, endCall, updateCall, answer } =
    createMoves({ world, agents, calls, slots, health, rnd, pick, nav, traffic, onCall, play: () => play, colorOf: (a) => a.def.color,
      clock: { get dt() { return DT; }, get t() { return T; }, warming: false },
      laneFor: (to) => ({ lane: -1, goal: to ? world.curbOf(to.x, to.z).s : null }) });

  const play = createPlay({ world, nav, traffic, rnd, pick, wait, goTo, hop, land, face, take, drop, count, say, prop, pose, setHard, steer, route, follow, burst, yawOf, drive, flyLaps, dt: () => DT, time: () => T, vec: () => new THREE.Vector3() });
  const lastBusy = {};
  /** One frame for everybody. idle(a) starts the next thing for someone with nothing to do. */
  function frame(dt, idle) {
    DT = clamp(dt, 0, 0.1); T += DT; if (DT <= 0) return;
    traffic.update(DT);
    for (let i = calls.length - 1; i >= 0; i--) if (calls[i]) updateCall(calls[i], DT);
    play.machines(DT);
    for (const a of agents) {
      a.t += DT;
      if (a.t > a.max && a.gen) { // watchdog: nothing may run for ever
        if (a.kind === 'play' && !a.wantStop) { a.wantStop = true; a.max += 12; if (!a.hard) { health.stuck.push(`${a.id}: ${a.label}`); a.gen.return(); a.gen = null; } }
        else { health.stuck.push(`${a.id}: ${a.kind} ${a.label}`); a.gen.return(); a.gen = null; }
      }
      if (a.gen) { let r; try { r = a.gen.next(); } catch (err) { health.stuck.push(`${a.id}: ${a.label}: ${err.message}`); console.error(err); r = { done: true }; cleanup(a); } if (r.done) a.gen = null; }
      if (!a.gen) idle(a);
      if (!a.gen && a.gone) continue;
      if (a.follow) { a.follow.getWorldPosition(a.pos); const want = a.followRy === 'car' ? a.ride?.ry ?? a.ry : a.followRy ?? yawOf(a.follow); a.ry += wrapA(want - a.ry) * Math.min(1, DT * 14); }
      if (a.mode === 'ground') moveGround(a, DT); else { a.showPose = a.stand; a.person.speed = 0; if (a.mode === 'held' && !a.follow && a.faceTo !== null) a.ry += wrapA(a.faceTo - a.ry) * Math.min(1, DT * 8); }
      if (a.say && T > a.say.until) a.say = null;
      const r = a.person.root; r.rotation.set(a.flip, a.ry, a.bank); if (a.flip) { const h = 1.35; r.position.y += h * (1 - Math.cos(a.flip)); r.position.x -= Math.sin(a.flip) * h * Math.sin(a.ry); r.position.z -= Math.sin(a.flip) * h * Math.cos(a.ry); }
      a.person.root.userData.busy = a.kind !== 'play'; // nothing for a party is put in busy hands (season.js)
      a.person.pose = a.showPose || 'idle'; if (a.look) { if (a.look.person) a.look.person.headWorld(a.lookV); else a.lookV.copy(a.look.pos); a.person.look = a.lookV; } else a.person.look = null;
      a.person.update(DT, T);
    }
  }
  /** A character record round an already made person. */
  function agent(id, def, person) {
    world.scene.add(person.root); person.root.rotation.order = 'YXZ';
    return { id, def, person, pos: person.root.position, ry: rnd() * 6.28, vel: { x: 0, z: 0 }, mode: 'ground', stand: 'idle', path: null, pi: 0, steer: null, faceTo: null, spd: WALK, look: null,
      flip: 0, bank: 0, held: new Map(), props: {}, gen: null, kind: 'none', label: 'looking around', t: 0, max: 60, hard: false, wantStop: false, ghost: 0, stuckT: 0, bestD: 1e9,
      job: null, call: null, ringing: null, reserved: null, inbox: [], recent: [], prefer: null, say: null, alt: 14 + (agents.length % 5) * 1.1, lookV: new THREE.Vector3() };
  }
  const stop = (a) => { if (a.gen) { const g = a.gen; a.gen = null; g.return(); } };
  return { frame, agent, run, stop, wait, goTo, hop, land, travel, flyTo, drive, say, prop, pose, face, burst, openCall, endCall, answer, take, drop, play, nav, traffic, calls, get time() { return T; }, get dt() { return DT; }, rnd, pick };
}
