// One character on a see-through canvas, drawn as the towns draw: their own models, their soft shaded material, the
// same daylight and colour mapping, and a soft shadow under the feet. Plus the few moves a screen needs (stuck to a
// side, hanging from the top, sitting on an edge, holding up a number, snoozing). It only draws when asked.
import * as THREE from 'three';
import { U } from '../../town/js/build.js';
import { createCrawlerPerson } from './cast.js';

const UNIT = 3.6;                       // world units in the height the character is given
const VIEW = { w: 5.6, below: 1.6, above: 5.4 };
/** The canvas for a character `size` pixels tall, and where its feet are on it. */
export function frameOf(size) {
  const k = size / UNIT;
  return { w: Math.ceil(VIEW.w * k), h: Math.ceil((VIEW.below + VIEW.above) * k), footX: Math.ceil(VIEW.w * k) / 2, footY: Math.ceil((VIEW.below + VIEW.above) * k) - VIEW.below * k, k };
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

  let person = null, slime = false, grown = 1, bone = {}, id = '', k = 1, yaw = 0, time = 0, lastMode = '';
  const look = new THREE.Vector3();

  function setCharacter(next) {
    if (next === id) return;
    person?.dispose();
    id = next; person = createCrawlerPerson(next); slime = person.role === 'slime';
    person.root.traverse((o) => { if (o.isMesh) { o.castShadow = false; o.receiveShadow = false; o.frustumCulled = false; } });
    // everyone fills the same room, whatever size they are in their town
    person.update(0.016, 0);
    grown = slime ? 0.92 : (UNIT * 0.83) / (person.headWorld(V).y + 0.2);
    person.root.scale.setScalar(grown); rig.add(person.root);
    bone = slime ? {} : Object.fromEntries(person.mesh.skeleton.bones.map((b) => [b.name, b]));
  }

  function resize(size, dpr = 1) {
    const f = frameOf(size); k = f.k;
    renderer.setPixelRatio(Math.min(dpr, 2)); renderer.setSize(f.w, f.h, true);
    return f;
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

  const PEOPLE = { walk: 'walk', flee: 'walk', runin: 'run', climb: 'climb', cling: 'climb', sit: 'sit', wave: 'wave', nap: 'sleep', held: 'climb', fall: 'startled' };
  const JELLY = { walk: 'walk', flee: 'walk', runin: 'run', climb: 'walk', hang: 'walk', wave: 'cheer', nap: 'sleep', fall: 'startled' };

  /** s: the rules' state. view: { pointer (px from the head, y down), sign (text), urgent (number), still }. */
  function draw(s, view, dt) {
    if (!person) setCharacter('mochi');
    time += dt;
    const mode = s.mode, p = person, root = p.root, onTop = mode === 'hang' || mode === 'dangle';
    const wall = (mode === 'climb' || mode === 'cling') ? (s.edge === 'left' ? -1 : s.edge === 'right' ? 1 : 0) : 0;
    p.pose = (slime ? JELLY : PEOPLE)[mode] || 'idle';
    p.speed = mode === 'runin' ? 6 : mode === 'flee' ? 3 : 1.4;
    const eyes = view.pointer && !view.still && mode !== 'nap';
    if (!slime) { if (eyes) { look.set(view.pointer.x / k, -view.pointer.y / k, 5); p.look = look; } else p.look = null; }

    const walking = mode === 'walk' || mode === 'flee' || mode === 'runin';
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
      if (!slime && !onTop && !wall) { hold(); p.root.updateMatrixWorld(true); }
    }
    zs.forEach((z, i) => { z.visible = mode === 'nap'; if (z.visible) { const a = (time * 0.35 + i / 3) % 1; z.position.set(0.9 + a * 0.9, 2.2 + a * 1.6, 7); z.scale.setScalar(0.35 + a * 0.4); z.material.opacity = Math.sin(a * Math.PI); } });
    renderer.render(scene, camera);
  }

  return { setCharacter, resize, draw, get id() { return id; }, info: () => renderer.info.render, dispose() { person?.dispose(); renderer.dispose(); } };
}
