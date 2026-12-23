// One anime character on a see-through canvas: the owner town's models and poses, plus the few moves a screen needs
// (hanging from the top, legs dangling from an edge, holding up a number, snoozing). It only draws when asked.
import * as THREE from 'three';
import { toon } from '../../owner-town/js/style.js';
import { createCrawlerPerson } from './cast.js';

const UNIT = 3.6;                       // world units in one character height
const VIEW = { w: 5.2, below: 1.1, above: 4.9 };
/** The canvas for a character `size` pixels tall, and where its feet are on it. */
export function frameOf(size) {
  const k = size / UNIT;
  return { w: Math.ceil(VIEW.w * k), h: Math.ceil((VIEW.below + VIEW.above) * k), footX: Math.ceil(VIEW.w * k) / 2, footY: Math.ceil((VIEW.below + VIEW.above) * k) - VIEW.below * k, k };
}

const Q = new THREE.Quaternion(), E = new THREE.Euler();
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));

function inkMaterial() {
  const m = new THREE.MeshBasicMaterial({ color: '#1b1030', side: THREE.BackSide });
  m.onBeforeCompile = (sh) => { sh.vertexShader = sh.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n transformed += normalize(objectNormal) * 0.022;'); };
  return m;
}

function textTexture(w, h, paint) {
  const c = document.createElement('canvas'); c.width = w; c.height = h; paint(c.getContext('2d'));
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; return t;
}

export function createCharacter(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, powerPreference: 'low-power' });
  renderer.setClearColor(0x000000, 0);
  const scene = new THREE.Scene(), camera = new THREE.OrthographicCamera(-VIEW.w / 2, VIEW.w / 2, VIEW.above, -VIEW.below, 0.1, 100);
  camera.position.set(0, 0, 20);
  scene.add(new THREE.HemisphereLight('#eef4ff', '#d8b8b0', 1.7));
  const sun = new THREE.DirectionalLight('#fff4e0', 1.8); sun.position.set(3, 6, 8); scene.add(sun);
  const ink = inkMaterial(), stage = new THREE.Group(); scene.add(stage);

  // the sign with the number, held in front so the face stays clear
  const sign = new THREE.Group(), board = new THREE.Mesh(new THREE.PlaneGeometry(2.0, 1.28), new THREE.MeshBasicMaterial({ transparent: true }));
  sign.add(board); sign.position.set(0, 1.12, 1.5); sign.visible = false; scene.add(sign);
  let signShown = '';
  function paintSign(text) {
    if (text === signShown) return; signShown = text;
    board.material.map?.dispose();
    board.material.map = textTexture(336, 216, (g) => {
      g.beginPath(); g.roundRect(8, 8, 320, 200, 44); g.fillStyle = '#fffdf6'; g.fill(); g.lineWidth = 16; g.strokeStyle = '#1b1533'; g.stroke();
      g.fillStyle = '#e8246c'; g.font = `900 ${text.length > 2 ? 112 : 146}px system-ui, "Segoe UI", sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 168, 116);
    });
    board.material.needsUpdate = true;
  }
  // little z's while it naps
  const zTex = textTexture(64, 64, (g) => { g.font = '900 52px system-ui, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.lineWidth = 9; g.strokeStyle = '#fff'; g.strokeText('z', 32, 32); g.fillStyle = '#3a46c8'; g.fillText('z', 32, 32); });
  const zs = [0, 1, 2].map(() => { const s = new THREE.Sprite(new THREE.SpriteMaterial({ map: zTex, transparent: true })); s.visible = false; scene.add(s); return s; });

  let person = null, outline = null, bone = {}, id = '', k = 1, yaw = 0, time = 0, lastMode = '';
  const look = new THREE.Vector3();

  function setCharacter(next) {
    if (next === id) return;
    if (person) { outline.removeFromParent(); person.dispose(); }
    id = next; person = createCrawlerPerson(next);
    person.mesh.material = toon; person.mesh.castShadow = false; person.mesh.receiveShadow = false; person.mesh.frustumCulled = false;
    stage.add(person.root);
    // the ink line: the same mesh and bones drawn once more, a little fatter, from behind
    outline = new THREE.SkinnedMesh(person.mesh.geometry, ink); outline.frustumCulled = false;
    person.mesh.parent.add(outline); outline.bind(person.mesh.skeleton, person.mesh.bindMatrix);
    bone = Object.fromEntries(person.mesh.skeleton.bones.map((b) => [b.name, b]));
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

  /** s: the rules' state. view: { pointer (px from the feet, y down), sign (text), still }. */
  function draw(s, view, dt) {
    if (!person) setCharacter('gigi');
    time += dt;
    const mode = s.mode, p = person;
    for (const n of ['aLU', 'aRU']) bone[n].scale.set(1, 1, 1);
    p.pose = { walk: 'walk', flee: 'walk', runin: 'run', climb: 'climb', cling: 'climb', sit: 'sit', wave: 'wave', nap: 'sleep', held: 'climb', fall: 'startled' }[mode] || 'idle';
    p.speed = mode === 'runin' ? 6 : mode === 'flee' ? 3 : 1.4;
    if (view.pointer && !view.still && mode !== 'nap') { look.set(view.pointer.x / k, -view.pointer.y / k, 5); p.look = look; } else p.look = null;
    p.root.rotation.order = 'ZYX';
    const wall = s.edge === 'left' ? -1 : s.edge === 'right' ? 1 : 0;
    const want = mode === 'walk' || mode === 'flee' ? s.facing * 1.15 : mode === 'runin' ? s.facing * 1.25 : wall && (mode === 'climb' || mode === 'cling') ? wall * 0.95 : 0;
    yaw = lastMode === '' || view.still ? want : damp(yaw, want, 10, dt);
    lastMode = mode;
    p.root.rotation.y = yaw; p.root.position.set(0, 0, 0);
    // picked up and set down
    let squash = 1;
    if (mode === 'land') squash = 1 - Math.sin(Math.min(1, s.t / 0.55) * Math.PI) * 0.22;
    p.root.scale.set(1 / Math.sqrt(squash), squash, 1 / Math.sqrt(squash));
    if (mode === 'sit') p.root.position.y = -1.0;
    p.update(Math.min(Math.max(dt, 0.001), 0.1), time);
    if (mode === 'sit') dangle(time, 0.28);
    if (mode === 'held') dangle(time * 3, 0.5);
    // hanging from the top edge: by its feet, upside down, swaying
    if (mode === 'hang' || mode === 'dangle') { armsOut(time); p.root.rotation.z = Math.PI + Math.sin(time * 1.8) * (mode === 'hang' ? 0.12 : 0.07); p.root.position.y = UNIT - 0.1; } else p.root.rotation.z = 0;
    sign.visible = !!view.sign;
    if (sign.visible) { paintSign(view.sign); hold(); sign.position.y = 1.12 + Math.sin(time * 3) * 0.05; sign.position.x = Math.sin(yaw) * 1.2; sign.rotation.y = yaw * 0.35; }
    zs.forEach((z, i) => { z.visible = mode === 'nap'; if (z.visible) { const a = (time * 0.35 + i / 3) % 1; z.position.set(0.9 + a * 0.9, 2.2 + a * 1.6, 2); z.scale.setScalar(0.35 + a * 0.4); z.material.opacity = Math.sin(a * Math.PI); } });
    renderer.render(scene, camera);
  }

  return { setCharacter, resize, draw, get id() { return id; }, info: () => renderer.info.render, dispose() { person?.dispose(); renderer.dispose(); } };
}
