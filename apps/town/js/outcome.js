// The Outcome hall and Dash, the carrier (ADR-0055). Finished work of every department ends in the glass
// hall: Dash fetches it at the house where it was made with a golden folder on a hand cart, rings the bell, and people
// come to collect. Only the company town has this; nothing here is real work until a live feed reports it.
import * as THREE from 'three';
import { Kit, toy, box, rbox, ball, cyl, cone, torus, puck, dome, flat } from './build.js';
import { OUTCOME, HOMES } from './layout.js';
import { DOMAINS, FILES } from './data.js';

const PI = Math.PI;
export const SHELF_DEPTS = ['finance', 'sales', 'support', 'legal', 'it', 'procurement', 'inventory', 'operations', 'reports', 'frontdesk', 'hr', 'marketing', 'invoice'];
const PER_SHELF = 3, W = 16, D = 7, H = 4.4;
const GOLD = '#f2b60c', CREAM = '#fff6e2', STONE = '#e9e2d0', FRAME = '#c99410';

function boardTexture() {
  const cv = document.createElement('canvas'); cv.width = 512; cv.height = 160; const g = cv.getContext('2d'), tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  let line = '';
  const paint = () => { g.fillStyle = '#2c2a3b'; g.fillRect(0, 0, 512, 160); g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = '#ffd23f'; g.font = '700 82px Fredoka, "Baloo 2", "Trebuchet MS", sans-serif'; g.fillText('OUTCOME', 256, 62); g.fillStyle = '#fffaf0'; g.font = '600 40px Fredoka, "Baloo 2", "Trebuchet MS", sans-serif'; g.fillText(line, 256, 128); tex.needsUpdate = true; };
  paint(); try { document.fonts?.load('700 82px Fredoka').then(paint, () => {}); } catch { /* fallback font stays */ }
  return { tex, say(s) { if (s !== line) { line = s; paint(); } } };
}

/** The building, the board, the shelves and the bell. Returns what the town and the page need of it. */
export function createOutcomeHall(scene, ctx) {
  const { x, z } = OUTCOME, k = new Kit();
  k.at(x, 0, z, 0, () => {
    k.add(rbox(W + 1.2, 0.34, D + 1.2, 0.1), STONE, { p: [0, 0.17, 0] }); // plinth
    k.add(rbox(6, 0.16, 1.4, 0.05), '#f7d774', { p: [0, 0.1, D / 2 + 1.1] }); // step
    k.add(rbox(W, H - 0.9, 0.26, 0.06), CREAM, { p: [0, 0.34 + (H - 0.9) / 2, -D / 2 + 0.2] }); // back wall, behind the shelves
    for (const sx of [-1, -0.5, 0.5, 1]) for (const sz of [-1, 1]) k.add(cyl(0.16, 0.16, H, 8), FRAME, { p: [sx * (W / 2 - 0.15), 0.34 + H / 2, sz * (D / 2 - 0.15)] });
    for (const sz of [-1, 1]) k.add(rbox(W + 0.6, 0.3, 0.45, 0.1), GOLD, { p: [0, H + 0.45, sz * (D / 2 + 0.05)], glow: 0.18 }); // a gold rim round a glass roof
    for (const sx of [-1, -0.5, 0, 0.5, 1]) k.add(rbox(sx && Math.abs(sx) < 1 ? 0.18 : 0.4, 0.22, D + 0.2, 0.06), GOLD, { p: [sx * (W / 2 + 0.1), H + 0.45, 0], glow: 0.18 });
    for (const s of [-1, 1]) k.add(cyl(0.09, 0.09, 1.5, 8), FRAME, { p: [s * 0.95, H + 1.65, -1.6] }); // the bell's frame
    k.add(rbox(2.3, 0.18, 0.3, 0.05), FRAME, { p: [0, H + 2.45, -1.6] }); k.add(ball(10, 8), GOLD, { p: [0, H + 2.72, -1.6], s: 0.2, glow: 0.5 });
    for (let level = 0; level < PER_SHELF; level++) k.add(rbox(W - 0.6, 0.09, 0.7, 0.02), '#d79a5e', { p: [0, 0.72 + level * 0.86, -D / 2 + 0.68] });
    SHELF_DEPTS.forEach((id, i) => k.add(rbox(0.96, 0.22, 0.16, 0.04), DOMAINS[id].color, { p: [shelfX(i), 3.32, -D / 2 + 0.38], glow: 0.2 }));
  });
  const house = k.mesh(); house.name = 'outcome'; scene.add(house);
  function shelfX(i) { return (i - (SHELF_DEPTS.length - 1) / 2) * 1.15; }
  // glass: three sides and the two halves beside the open door
  const glass = new THREE.MeshBasicMaterial({ color: '#bfeaff', transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide });
  const pane = (w, px, pz, ry) => { const m = new THREE.Mesh(new THREE.PlaneGeometry(w, H - 0.2), glass); m.position.set(x + px, 0.34 + (H - 0.2) / 2, z + pz); m.rotation.y = ry; m.renderOrder = 2; scene.add(m); };
  const roof = new THREE.Mesh(new THREE.PlaneGeometry(W, D).rotateX(-PI / 2), glass); roof.position.set(x, H + 0.46, z); roof.renderOrder = 2; scene.add(roof);
  pane(D - 0.3, -W / 2 + 0.15, 0, PI / 2); pane(D - 0.3, W / 2 - 0.15, 0, PI / 2);
  for (const s of [-1, 1]) pane(W / 2 - 2.2, s * (W / 4 + 1), D / 2 - 0.15, 0);
  const board = boardTexture();
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(6.4, 2), new THREE.MeshBasicMaterial({ map: board.tex, toneMapped: false })); sign.position.set(x, H + 0.95, z + D / 2 + 0.36); sign.rotation.x = -0.28; scene.add(sign);
  const bellKit = new Kit(); bellKit.add(dome(14, 8), GOLD, { p: [0, -0.62, 0], s: [0.55, 0.66, 0.55], glow: 0.35 }); bellKit.add(torus(0.56, 0.08, 6, 18), FRAME, { p: [0, -0.62, 0], r: [PI / 2, 0, 0] }); bellKit.add(ball(8, 6), '#8c5a00', { p: [0, -0.74, 0], s: 0.14 });
  const bell = bellKit.mesh({ cast: false }); bell.position.set(x, H + 2.36, z - 1.6); scene.add(bell);
  // golden folders on the shelves: one instance per place; green once someone has collected it
  const folderGeo = (() => { const f = new Kit(); f.add(rbox(0.72, 0.56, 0.16, 0.04), '#ffffff', { p: [0, 0.28, 0] }); f.add(rbox(0.32, 0.12, 0.17, 0.03), '#ffffff', { p: [-0.17, 0.6, 0] }); f.add(box(0.5, 0.06, 0.02), '#fff4cf', { p: [0, 0.3, 0.09] }); return f.build(); })();
  const folders = new THREE.InstancedMesh(folderGeo, toy, SHELF_DEPTS.length * PER_SHELF); folders.frustumCulled = false; folders.castShadow = false; scene.add(folders);
  const HIDE = new THREE.Matrix4().makeScale(0, 0, 0), M = new THREE.Matrix4(), col = new THREE.Color();
  for (let i = 0; i < folders.count; i++) { folders.setMatrixAt(i, HIDE); folders.setColorAt(i, col.set(GOLD)); }

  for (let i = -3; i <= 3; i++) ctx.obstacles.push({ x: x + i * 2.3, z, r: 1.6 }, { x: x + i * 2.3, z: z - 2.2, r: 1.4 });
  ctx.shade(x, z, W / 2, D / 2, 0, 0.5, 2.2); for (const sx of [-6, 0, 6]) ctx.light(x + sx, z + D / 2 + 1, 6, '#ffd06a', 0.6);

  /** What lies in the hall, newest last: {id, from, title, state: 'ready' | 'delivered' | 'accepted', live}. */
  const items = [];
  function paint() {
    SHELF_DEPTS.forEach((id, i) => {
      const here = items.filter((it) => it.from === id && it.state !== 'ready').slice(-PER_SHELF);
      for (let level = 0; level < PER_SHELF; level++) {
        const n = i * PER_SHELF + level, it = here[level];
        if (it) { M.makeTranslation(x + shelfX(i), 0.77 + level * 0.86, z - D / 2 + 0.72); folders.setColorAt(n, col.set(it.state === 'accepted' ? '#4fc277' : GOLD)); }
        folders.setMatrixAt(n, it ? M : HIDE);
      }
    });
    folders.instanceMatrix.needsUpdate = true; folders.instanceColor.needsUpdate = true;
    const waiting = items.filter((it) => it.state === 'delivered').length; board.say(waiting ? `${waiting} to collect` : 'Finished work');
  }
  paint();
  let ringing = 0;
  return {
    items, paint, x, z, door: { x, z: z + D / 2 + 1.6 }, box: new THREE.Box3(new THREE.Vector3(x - W / 2, 0, z - D / 2), new THREE.Vector3(x + W / 2, H + 2.8, z + D / 2)),
    find: (id) => items.find((it) => it.id === String(id)),
    add(it) { items.push(it); while (items.length > 60) items.shift(); paint(); return it; },
    set(it, state) { if (it) { it.state = state; paint(); } },
    clear() { items.length = 0; paint(); },
    ring() { ringing = 1.6; },
    update(dt, time) { if (ringing > 0) { ringing -= dt; bell.rotation.z = Math.sin(time * 17) * 0.55 * Math.max(0, ringing) / 1.6; } else bell.rotation.z = 0; },
  };
}

/** Dash's round, the hand cart that goes with Dash, and the people who come to collect. c: what roles.js has. */
export function createCarrier(c) {
  const { world, agents, byId, rnd, pick, wait, goTo, say, prop, pose, face, run, log, hall } = c;
  const nameOf = (b) => DOMAINS[b]?.name || b;
  // the hand cart: two wheels, a red tray and the golden folder
  const k = new Kit();
  for (const s of [-1, 1]) { k.add(torus(0.3, 0.085, 6, 18), '#2a2c3d', { p: [s * 0.5, 0.36, 0], r: [0, PI / 2, 0] }); k.add(puck(0.09, 0.1, 0.03, 8), '#dfe4f2', { p: [s * 0.5, 0.36, 0], r: [0, 0, PI / 2] }); }
  k.add(rbox(0.9, 0.14, 1.05, 0.05), '#e8333a', { p: [0, 0.5, 0] }); k.add(rbox(0.9, 0.42, 0.09, 0.03), '#e8333a', { p: [0, 0.74, -0.5] });
  for (const s of [-1, 1]) k.add(cyl(0.035, 0.035, 0.85, 6), '#59607e', { p: [s * 0.3, 0.72, 0.78], r: [1.15, 0, 0] });
  const cart = k.mesh(); cart.name = 'outcome-cart'; cart.scale.setScalar(1.7); world.scene.add(cart); // as large as Dash is drawn
  const f = new Kit(); f.add(rbox(0.82, 0.66, 0.2, 0.05), GOLD, { p: [0, 0.92, 0], glow: 0.55 }); f.add(rbox(0.36, 0.14, 0.21, 0.03), GOLD, { p: [-0.19, 1.31, 0], glow: 0.55 }); f.add(box(0.56, 0.07, 0.02), '#fff4cf', { p: [0, 0.95, 0.11] });
  const folder = f.mesh(); cart.add(folder);
  // Dash's own gold pad, beside the hall (the other helpers' pads are part of the park).
  const pad = new Kit(); const circle = (r) => Array.from({ length: 36 }, (_, i) => [HOMES.dash.x + Math.cos(i / 36 * PI * 2) * r, HOMES.dash.z + Math.sin(i / 36 * PI * 2) * r]);
  pad.add(flat(circle(2.5)), '#f8dc85', { p: [0, 0.02, 0] }); pad.add(flat(circle(2.05)), '#f7e6c0', { p: [0, 0.024, 0] }); world.scene.add(pad.mesh({ cast: false }));
  const makers = SHELF_DEPTS.filter((id) => world.buildings[id]);
  let demo = 0;
  const waiting = () => hall.items.find((it) => it.state === 'ready' && !it.fetched);

  function* collect(a, it, i) {
    a.label = 'going to collect finished work'; const x = hall.door.x + (i ? 1.7 : -1.7);
    if (!(yield* goTo(a, x, hall.door.z + 0.6 + i * 0.6, { run: true, near: 0.8 }))) return;
    face(a, x, hall.z); pose(a, 'cheer'); say(a, pick(['That one is mine!', 'Just what I needed.', 'Nicely done!']), 2, 'soft'); yield* wait(2.4);
    if (!it.live && hall.items.includes(it) && it.state === 'delivered') hall.set(it, 'accepted'); // only the pretend ones: a real one is accepted by a person on the company site
  }
  function invite(it) {
    const pool = agents.filter((a) => !a.def.star && c.idle(a) && !a.locked && !a.duty && a.def.role === 'worker' && a.mode === 'ground' && !a.def.duty);
    const mine = pool.filter((a) => a.def.home === it.from); const who = [...mine, ...pool.sort(() => rnd() - 0.5)].slice(0, 2);
    [...new Set(who)].forEach((a, i) => { const body = collect(a, it, i); run(a, (function* () { a.duty = 'collect'; try { yield* body; } finally { a.duty = null; } })(), { kind: 'play', label: 'going to collect finished work', max: 70 }); });
  }

  function* round(a) {
    let it = waiting();
    if (!it) { if (c.live()) return; const from = pick(makers); it = hall.add({ id: 'demo' + ++demo, from, title: pick(FILES[from]), state: 'ready', live: false }); }
    it.fetched = true;
    const job = c.makeJob({ id: 'deliver', domain: 'townhall', title: `Carry “${it.title}” to Outcome`, why: `${nameOf(it.from)} has finished it.`, result: 'The finished work is in the Outcome hall, once.', steps: [{ agent: a.id, label: 'Carry it to Outcome', doing: 'carrying finished work', secs: 1 }] }, { duty: true });
    const step = job.steps[0]; step.state = 'now'; a.job = job; a.step = step; a.kind = 'work'; a.max = 190; a.t = 0;
    try {
      const b = world.buildings[it.from], at = b.post?.stand || b.gate;
      a.label = `fetching finished work from ${nameOf(it.from)}`; yield* goTo(a, at.x, at.z, { run: true, near: 1.1, max: 70 }); step.progress = 0.4;
      it.picked = true; say(a, 'I will take that one.', 1.8); pose(a, 'think'); yield* wait(1.6);
      a.label = 'taking it to the Outcome hall'; yield* goTo(a, hall.door.x, hall.door.z, { run: true, near: 1.1, max: 70 }); step.progress = 0.9;
      face(a, hall.x, hall.z); pose(a, 'wave'); hall.ring(); c.burst(hall.x, 7, hall.z, 'notes');
      // A real one goes on the shelf only when the database says it was delivered.
      if (!it.live && it.state === 'ready') hall.set(it, 'delivered');
      say(a, 'Ding! It has arrived.', 2.2); log(a, `Took “${it.title}” from ${nameOf(it.from)} to the Outcome hall${it.live ? '' : ' (demo)'}.`); yield* wait(1.6);
      it.carried = true; invite(it); step.progress = 1; step.state = 'done'; job.status = 'done';
    } finally {
      if (job.status !== 'done') { job.status = 'done'; job.dropped = true; it.fetched = false; it.picked = false; }
      a.job = a.step = null; prop(a, { file: false });
    }
  }

  function update() {
    // Pulled behind on the way; stood beside Dash when still, so the folder is seen.
    const a = byId.dash, ry = a.ry, still = (a.person.speed || 0) < 0.3, back = still ? -1.3 : 2.3, side = still ? 1.9 : 0;
    cart.position.set(a.pos.x - Math.sin(ry) * back - Math.cos(ry) * side, a.pos.y > 1 ? 0 : a.pos.y, a.pos.z - Math.cos(ry) * back + Math.sin(ry) * side); cart.rotation.y = ry;
    // The golden folder is on the cart at home too, so Dash is easy to know; empty only on the way to fetch.
    folder.visible = !hall.items.some((it) => it.fetched && !it.picked && !it.carried);
  }
  return { round, update, waiting, invite, cart, folder };
}
