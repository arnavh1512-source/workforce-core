// One character on a see-through canvas, drawn as the towns draw: their own models, their soft shaded material, the
// same daylight and colour mapping, and a soft shadow under the feet. Plus the few moves a screen needs (stuck to a
// side, hanging from the top, sitting on an edge, holding up a number, snoozing). It only draws when asked.
import * as THREE from 'three';
import { U } from '../../town/js/build.js';
import { createCrawlerPerson } from './cast.js';
import { createShapes, helper, flush } from './stage.js';

const UNIT = 3.6;                       // world units in the height the character is given
const VIEW = { w: 5.6, below: 1.6, above: 6 };
/**
 * The canvas for a character `size` pixels tall, and where its feet are on it. room widens it for an activity that
 * needs it: { side: units added on the left and on the right, up: units added above }.
 */
export function frameOf(size, room) {
  const k = size / UNIT, side = room?.side || 0, up = room?.up || 0;
  const w = Math.ceil((VIEW.w + side * 2) * k), h = Math.ceil((VIEW.below + VIEW.above + up) * k);
  return { w, h, footX: w / 2, footY: h - VIEW.below * k, k };
}

const E = new THREE.Euler(), V = new THREE.Vector3();
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));
const clamp = (v, a, b) => Math.min(Math.max(v, a), b);
// the town's sky at midday
const DAY = { key: '#fff6e2', keyI: 3.1, sky: '#dcf0ff', ground: '#a9b88c', hemiI: 1.75, zenith: '#389cf2', from: [0.45, 0.75, 0.6] };

function textTexture(w, h, paint) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; paint(c.getContext('2d'));
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}
const FONT = 'Fredoka, "Segoe UI", system-ui, sans-serif';

/** The sign: a soft white card with the number. Anything urgent turns it coral, with an exclamation mark. */
function paintCard(g, text, urgent) {
  g.shadowColor = 'rgba(40,40,70,.38)'; g.shadowBlur = 18; g.shadowOffsetY = 7;
  g.beginPath(); g.roundRect(22, 30, 292, 186, 46); g.fillStyle = urgent ? '#d8402a' : '#fffaf1'; g.fill();
  g.shadowColor = 'transparent';
  g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillStyle = urgent ? '#ffffff' : '#2c2a3b';
  g.font = `700 ${urgent ? (text.length > 2 ? 86 : 106) : (text.length > 2 ? 110 : 140)}px ${FONT}`;
  g.fillText(text, 168, urgent ? 98 : 127);
  if (!urgent) return;
  g.beginPath(); g.roundRect(46, 154, 244, 46, 23); g.fillStyle = '#fffaf1'; g.fill();
  g.fillStyle = '#b4301c'; g.font = `700 42px ${FONT}`; g.fillText(`${urgent} urgent`, 168, 179);
  g.beginPath(); g.arc(296, 46, 36, 0, Math.PI * 2); g.fillStyle = '#ffc93d'; g.fill();
  g.fillStyle = '#4a2a00'; g.font = `700 54px ${FONT}`; g.fillText('!', 296, 49);
}

export function createCharacter(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
  renderer.setClearColor(0x000000, 0);
  renderer.toneMapping = THREE.NeutralToneMapping; renderer.toneMappingExposure = 1; renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene(), camera = new THREE.OrthographicCamera(-VIEW.w / 2, VIEW.w / 2, VIEW.above, -VIEW.below, 0.1, 100);
  camera.position.set(0, 0, 20);
  scene.add(new THREE.HemisphereLight(DAY.sky, DAY.ground, DAY.hemiI));
  const sun = new THREE.DirectionalLight(DAY.key, DAY.keyI); sun.position.set(...DAY.from); scene.add(sun);
  // what the town's material asks of the sky: where the sun is, its colour, and the sky's
  U.uSunV.value.set(...DAY.from).normalize(); U.uSunC.value.set(DAY.key); U.uSkyC.value.set(DAY.sky).lerp(new THREE.Color(DAY.zenith), 0.35); U.uNight.value = 0;
  // the rig turns the whole character onto a wall or the top edge
  const rig = new THREE.Group(); scene.add(rig);

  const flat = (map) => new THREE.MeshBasicMaterial({ map, transparent: true, depthWrite: false, toneMapped: false });
  // a soft spot where the feet touch
  const shade = new THREE.Mesh(new THREE.PlaneGeometry(3.4, 0.62), flat(textTexture(128, 128, (g) => {
    const r = g.createRadialGradient(64, 64, 4, 64, 64, 64); r.addColorStop(0, 'rgba(30,30,55,.42)'); r.addColorStop(1, 'rgba(30,30,55,0)'); g.fillStyle = r; g.fillRect(0, 0, 128, 128);
  })));
  shade.position.set(0, -0.04, -3); scene.add(shade);

  const sign = new THREE.Mesh(new THREE.PlaneGeometry(2.8, 2.0), flat(null));
  sign.renderOrder = 3; sign.material.depthTest = false; sign.visible = false; scene.add(sign);
  let signShown = '';
  function paintSign(text, urgent) {
    const key = `${text}/${urgent}`; if (key === signShown) return; signShown = key;
    sign.material.map?.dispose();
    sign.material.map = textTexture(336, 240, (g) => paintCard(g, text, urgent));
    sign.material.needsUpdate = true;
  }
  // little z's while it naps
  const zTex = textTexture(64, 64, (g) => { g.font = `700 52px ${FONT}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.shadowColor = 'rgba(40,40,90,.55)'; g.shadowBlur = 8; g.fillStyle = '#ffffff'; g.fillText('z', 32, 32); });
  const zs = [0, 1, 2].map(() => { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: zTex, transparent: true, toneMapped: false })); s.visible = false; scene.add(s); return s; });

  let main = null, grown = 1, person = null, slime = false, bone = {}, k = 1, yaw = 0, time = 0, lastMode = '', scaleNow = null;
  const look = new THREE.Vector3(), shapes = createShapes(scene), W = new THREE.Vector3(), extras = [];

  /** One character standing on the stage: its own place, and a pivot for turning it head over heels. */
  function actor(id) {
    const p = createCrawlerPerson(id), round = p.role === 'slime';
    p.root.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; o.frustumCulled = false; } });
    // everyone fills the same room, whatever size they are in their town
    p.update(0.016, 0);
    const g = round ? 0.92 : (UNIT * 0.83) / (p.headWorld(V).y + 0.2);
    p.root.scale.setScalar(g);
    const holder = new THREE.Group(), pivot = new THREE.Group(), back = new THREE.Group();
    holder.add(pivot); pivot.add(back); back.add(p.root); rig.add(holder);
    const bones = round ? {} : Object.fromEntries(p.mesh.skeleton.bones.map((b) => [b.name, b]));
    const a = { id, p, slime: round, grown: g, bone: bones, holder, pivot, back, s: helper(), yaw: 0, tag: null };
    if (!round) p.override = (pen) => {
      const s = a.s;
      for (const i of [0, 1]) { if (s.arm[i]) pen.arm(i === 0, ...s.arm[i]); if (s.leg[i]) pen.foot(i === 0, ...s.leg[i]); }
      for (const n in s.ch) pen.set(n, s.ch[n]);
    };
    return a;
  }
  const drop = (a) => { a.p.dispose(); a.holder.removeFromParent(); };

  function setCharacter(next) {
    if (next === main?.id) return;
    if (main) drop(main);
    main = actor(next); person = main.p; slime = main.slime; grown = main.grown; bone = main.bone;
  }

  function resize(size, dpr = 1, room = null) {
    const f = frameOf(size, room); k = f.k; scaleNow = [size, dpr];
    camera.left = -f.w / 2 / k; camera.right = f.w / 2 / k; camera.top = VIEW.above + (room?.up || 0); camera.updateProjectionMatrix();
    renderer.setPixelRatio(Math.min(dpr, 2)); renderer.setSize(f.w, f.h, true);
    return f;
  }

  /** Where a hand is on the stage, for the props held in it. */
  function handOf(a) {
    return (side, [dx, dy, dz]) => {
      if (a.slime) W.set(side === 'L' ? 1.35 : -1.35, 1.0, 0.6).applyMatrix4(a.p.root.matrixWorld);
      else W.set(0, -0.31, 0.02).applyMatrix4(a.bone[side === 'L' ? 'aLF' : 'aRF'].matrixWorld);
      return [W.x + dx, W.y + dy, W.z + 0.25 + dz];
    };
  }

  /** Who else is on the stage: a list of { id, x, tag }. Guests are made when they arrive and thrown away when they go. */
  function cast(list = []) {
    while (extras.length > list.length) drop(extras.pop());
    list.forEach((c, i) => { if (extras[i]?.id !== c.id) { if (extras[i]) drop(extras[i]); extras[i] = actor(c.id); extras[i].yaw = 0; } extras[i].x = c.x; });
  }
  const everyone = () => [main, ...extras];

  function pose(a, dt, still) {
    const s = a.s, p = a.p, root = p.root, b = s.body;
    p.pose = a.slime ? ({ sit: 'idle', walk: 'walk', run: 'run', cheer: 'cheer', sleep: 'sleep', startled: 'startled', jump: 'jump', talk: 'talk', dance: 'dance', wave: 'cheer' }[s.base] || 'idle') : s.base;
    p.speed = s.speed;
    if (!a.slime) {
      if (s.gaze) { look.set(a.holder.position.x + s.gaze[0], s.gaze[1], s.gaze[2] ?? 5); p.look = look; } else p.look = null;
      p.set({ cup: s.held === 'cup', icecream: s.held === 'ice', phone: s.held === 'phone', file: s.held === 'file', parcel: s.held === 'parcel' });
      for (const n of ['aLU', 'aRU']) a.bone[n].scale.set(1, 1, 1);
    } else p.set({ split: !!s.ch.split });
    a.yaw = still || b.ry === null ? (b.ry ?? 0) : damp(a.yaw, b.ry, 12, dt);
    root.rotation.set(0, a.yaw, 0, 'YXZ'); root.position.set(0, 0, 0);
    root.scale.set(a.grown * b.sw / Math.sqrt(b.sq), a.grown * b.sq, a.grown * b.sw / Math.sqrt(b.sq));
    a.pivot.position.set(b.x, b.pivot + b.y, b.z); a.pivot.rotation.set(0, 0, b.rz); a.back.position.set(0, -b.pivot, 0);
    a.holder.visible = b.show;
    p.update(Math.min(Math.max(dt, 0.001), 0.1), time);
  }

  /** An activity: it is asked how everyone stands now, then they are posed and its shapes are drawn around them. */
  function perform(act, dt, still) {
    const all = everyone();
    all.forEach((a, i) => { a.s.reset(); a.holder.position.set(i ? a.x : act.x || 0, 0, i ? -0.3 * i : 0); });
    const s = all[0].s;
    Object.assign(s, { t: act.t, len: act.len, u: act.len ? Math.min(1, act.t / act.len) : 0, seed: act.seed, dt, still, data: act.data });
    all.forEach((a, i) => Object.assign(a.s, { t: s.t, len: s.len, u: s.u, seed: s.seed, dt, still, data: act.data, slime: a.slime, id: a.id, at: a.holder.position.x - (act.x || 0), toward: i ? -Math.sign(a.holder.position.x - all[0].holder.position.x || 1) : Math.sign((all[1]?.holder.position.x ?? 1) - all[0].holder.position.x || 1) }));
    s.others = all.slice(1).map((a) => a.s); s.other = s.others[0] || null;
    act.frame(s);
    if (act.worn) act.worn(s);
    for (const a of all) pose(a, dt, still);
    scene.updateMatrixWorld(true);
    for (const a of all) flush(shapes, a.s, handOf(a), a.holder.position.x);
  }

  /** Both arms forward, to the edges of the sign. */
  function hold() {
    for (const [n, side] of [['aL', 1], ['aR', -1]]) {
      bone[n + 'U'].quaternion.setFromEuler(E.set(-1.25, 0, side * 0.75)); bone[n + 'F'].quaternion.identity();
      bone[n + 'U'].scale.set(1, 1.5, 1);
    }
  }
  /** Arms out wide, waving a little. */
  function armsOut(t) {
    for (const [n, side] of [['aL', 1], ['aR', -1]]) { bone[n + 'U'].quaternion.setFromEuler(E.set(0, 0, side * (2.0 + Math.sin(t * 2.5 + side) * 0.25))); bone[n + 'F'].quaternion.identity(); bone[n + 'U'].scale.set(1, 1.5, 1); }
  }
  /** Legs hanging from the hips, swinging a little. */
  function dangle(t, swing) {
    const hipY = bone.hips.position.y - 0.03;
    for (const [n, side, f] of [['lL', 1, 'fL'], ['lR', -1, 'fR']]) {
      const a = Math.sin(t * 2.2 + (side > 0 ? 0 : 2)) * swing - 0.12, upper = bone[n + 'U'];
      upper.position.set(side * 0.19, hipY, 0.12); upper.quaternion.setFromEuler(E.set(a, 0, side * 0.08)); bone[n + 'F'].quaternion.identity();
      bone[f].position.set(0, -0.42, 0).applyQuaternion(upper.quaternion).add(upper.position); bone[f].quaternion.copy(upper.quaternion);
    }
  }

  const PEOPLE = { urgent: 'run', walk: 'walk', flee: 'walk', runin: 'run', climb: 'climb', cling: 'climb', sit: 'sit', wave: 'wave', nap: 'sleep', held: 'climb', fall: 'startled' };
  const JELLY = { urgent: 'walk', walk: 'walk', flee: 'walk', runin: 'run', climb: 'walk', hang: 'walk', wave: 'cheer', nap: 'sleep', fall: 'startled' };

  /** s: the rules' state. view: { pointer (px from the head, y down), sign (text), urgent (number), still }. */
  function draw(s, view, dt) {
    if (!person) setCharacter('mochi');
    time += dt;
    shapes.begin();
    if (view.act && !view.sign) {
      rig.position.set(0, 0, 0); rig.rotation.set(0, 0, 0);
      shade.visible = false; sign.visible = false; zs.forEach((z) => { z.visible = false; }); lastMode = '';
      perform({ ...view.act, worn: view.worn }, dt, view.still);
      renderer.render(scene, camera);
      return;
    }
    // between activities only the character is there
    for (const a of extras.splice(0)) drop(a);
    main.holder.position.set(0, 0, 0); main.pivot.position.set(0, 0, 0); main.pivot.rotation.set(0, 0, 0); main.back.position.set(0, 0, 0); main.holder.visible = true;
    main.s.reset(); if (!slime) person.set({ cup: false, icecream: false, phone: false, file: false, parcel: false });
    const h = main.s; Object.assign(h, { t: time, slime, id: main.id, still: view.still, data: {}, resting: s.mode === 'idle' });
    view.worn?.(h); // what is worn all the time: a form's glow and way of standing
    view.point?.(Object.assign(h, { t: time }));
    const mode = s.mode, p = person, root = p.root, onTop = mode === 'hang' || mode === 'dangle';
    const wall = (mode === 'climb' || mode === 'cling') ? (s.edge === 'left' ? -1 : s.edge === 'right' ? 1 : 0) : 0;
    p.pose = (slime ? JELLY : PEOPLE)[mode] || 'idle';
    p.speed = mode === 'runin' || mode === 'urgent' ? 6 : mode === 'flee' ? 3 : 1.4;
    const eyes = view.pointer && !view.still && mode !== 'nap';
    if (!slime) { if (eyes) { look.set(view.pointer.x / k, -view.pointer.y / k, 5); p.look = look; } else p.look = null; }

    const walking = mode === 'walk' || mode === 'flee' || mode === 'runin' || mode === 'urgent';
    let want = walking ? s.facing * (slime ? 0.6 : 1.2) : !slime && wall ? wall * 0.95 : 0;
    if (slime && eyes && !walking) want = clamp(view.pointer.x / 500, -0.55, 0.55); // Mochi turns to look
    yaw = lastMode === '' || view.still ? want : damp(yaw, want, 10, dt);
    lastMode = mode;

    // where the base goes: the floor, a side of its room, or the top
    rig.position.set(0, 0, 0); rig.rotation.set(0, 0, 0);
    if (onTop) { rig.position.y = UNIT; rig.rotation.z = Math.PI + Math.sin(time * 1.8) * (mode === 'hang' ? 0.12 : 0.07); }
    else if (slime && wall) { rig.position.set(wall * UNIT * 0.4, UNIT / 2, 0); rig.rotation.z = wall * Math.PI / 2; }

    root.rotation.set(slime && eyes && !walking ? clamp(view.pointer.y / 900, -0.2, 0.2) : 0, yaw, 0, 'YXZ'); root.position.set(0, 0, 0);
    let squash = 1;
    if (mode === 'land') squash = 1 - Math.sin(Math.min(1, s.t / 0.55) * Math.PI) * 0.22;
    if (slime && mode === 'sit') squash = 0.8 + Math.sin(time * 2) * 0.025;
    if (slime && mode === 'held') squash = 1.14 + Math.sin(time * 9) * 0.05;
    root.scale.set(grown / Math.sqrt(squash), grown * squash, grown / Math.sqrt(squash));

    if (!slime) for (const n of ['aLU', 'aRU']) bone[n].scale.set(1, 1, 1);
    if (!slime && mode === 'sit') root.position.y = -UNIT * 0.27;
    p.update(Math.min(Math.max(dt, 0.001), 0.1), time);
    if (!slime) {
      if (mode === 'sit') dangle(time, 0.28);
      if (mode === 'held') dangle(time * 3, 0.5);
      if (onTop) armsOut(time);
    }

    shade.visible = s.edge === 'bottom' || (s.edge === 'perch' && slime);
    shade.scale.setScalar(slime ? 1 : 0.7);

    sign.visible = !!view.sign;
    if (sign.visible) {
      paintSign(view.sign, view.urgent || 0);
      // Mochi balances it on its head; the others hold it up in front
      const small = k * UNIT < 80, grow = !small ? 1 : slime ? 1.45 : 0.95; // on a small character the number is drawn larger, so it can be read
      sign.scale.setScalar(grow);
      const y = onTop ? -0.2 : wall ? UNIT + 0.5 : slime ? (small ? 3.9 : 3.55) : 1.15;
      sign.position.set(slime ? 0 : Math.sin(yaw) * 1.1, y + Math.sin(time * 3) * 0.05, 6);
      sign.rotation.z = view.urgent ? Math.sin(time * 11) * 0.07 : 0;
      if (!slime && !onTop && !wall && !view.point) { hold(); p.root.updateMatrixWorld(true); }
    }
    zs.forEach((z, i) => { z.visible = mode === 'nap'; if (z.visible) { const a = (time * 0.35 + i / 3) % 1; z.position.set(0.9 + a * 0.9, 2.2 + a * 1.6, 7); z.scale.setScalar(0.35 + a * 0.4); z.material.opacity = Math.sin(a * Math.PI); } });
    // a hop out of the way leaves a few fading shapes behind
    if (view.dodged) { const d = view.dodged, back = (d.from - d.to) / k; for (let i = 1; i <= 3; i++) shapes.glow([back * i / 4, 1.9, -0.5], 1.6, 3.2, '#dfe8ff', (0.5 - i * 0.12) * (1 - d.t / 0.45)); }
    if (h.ops.length) { scene.updateMatrixWorld(true); flush(shapes, h, handOf(main), 0); }
    renderer.render(scene, camera);
  }

  return {
    setCharacter, resize, draw, cast,
    /** The activity is over: its shapes and guests are thrown away. */
    tidy() { cast([]); shapes.clear(); },
    get id() { return main?.id; }, get slime() { return !!main?.slime; }, get shapes() { return shapes.count; },
    info: () => ({ ...renderer.info.render, ...renderer.info.memory }),
    dispose() { for (const a of [main, ...extras.splice(0)]) if (a) drop(a); main = person = null; shapes.clear(); renderer.dispose(); },
  };
}
