// The little companion: a soft jelly with star pupils, a tiny tie and a leaf. Its own small module with no town code in
// it, so it can walk on other screens later. It answers to the same calls as a person from people.js.
import * as THREE from 'three';

/** material: a vertex-coloured material (the town passes its cel material). skin: colours and face. */
export function createSlime({ material, color = '#5fe3b0', deep = '#23a878', leaf = true, tie = true, pupils = 'star', size = 1 } = {}) {
  const mat = material || new THREE.MeshLambertMaterial({ vertexColors: true });
  const paint = (g, c) => { const q = new THREE.Color(c), n = g.attributes.position.count, col = new Float32Array(n * 3), fx = new Float32Array(n * 3); for (let i = 0; i < n; i++) col.set([q.r, q.g, q.b], i * 3); g.setAttribute('color', new THREE.BufferAttribute(col, 3)); g.setAttribute('fx', new THREE.BufferAttribute(fx, 3)); return g; };
  const geos = [], mesh = (g, c, parent, p = [0, 0, 0], s = [1, 1, 1]) => { const geo = paint(g, c); geos.push(geo); const m = new THREE.Mesh(geo, mat); m.position.set(...p); m.scale.set(...s); parent.add(m); return m; };
  const root = new THREE.Group(), body = new THREE.Group(); root.add(body); body.scale.setScalar(size);
  const star = (r) => { const sh = new THREE.Shape(); for (let i = 0; i < 10; i++) { const a = i / 10 * Math.PI * 2, q = i % 2 ? r * 0.45 : r; sh[i ? 'lineTo' : 'moveTo'](Math.sin(a) * q, Math.cos(a) * q); } return new THREE.ShapeGeometry(sh); };
  const blob = () => {
    const g = new THREE.Group(), jelly = new THREE.Group(); g.add(jelly);
    const dome = new THREE.SphereGeometry(1, 24, 16), at = dome.attributes.position; // flat underneath, a soft tip on top
    for (let i = 0; i < at.count; i++) { let y = at.getY(i); if (y < -0.45) y = -0.45 + (y + 0.45) * 0.15; const tip = Math.max(0, y - 0.7); at.setY(i, y + tip * tip * 2.2); }
    dome.computeVertexNormals(); mesh(dome, color, jelly, [0, 0.62, 0], [1.25, 1.15, 1.15]);
    mesh(new THREE.SphereGeometry(1, 10, 8), '#e4fff3', jelly, [-0.5, 1.35, 0.72], [0.2, 0.14, 0.08]);
    const open = new THREE.Group(), shut = new THREE.Group(); jelly.add(open, shut);
    for (const s of [-1, 1]) {
      mesh(new THREE.SphereGeometry(1, 14, 10), '#ffffff', open, [s * 0.42, 0.9, 1.02], [0.25, 0.3, 0.1]);
      mesh(pupils === 'star' ? star(0.17) : new THREE.CircleGeometry(0.12, 14), '#241440', open, [s * 0.42, 0.89, 1.14]);
      mesh(new THREE.CircleGeometry(0.045, 8), '#ffffff', open, [s * 0.42 - 0.05, 0.97, 1.15]);
      mesh(new THREE.TorusGeometry(0.19, 0.045, 6, 12, Math.PI), '#241440', shut, [s * 0.42, 0.86, 1.13]);
      mesh(new THREE.CircleGeometry(0.13, 12), '#ff8fb0', jelly, [s * 0.76, 0.6, 1.0], [1, 0.6, 1]).rotation.y = s * 0.6;
    }
    const mouth = mesh(new THREE.SphereGeometry(1, 12, 8), '#8e1f3a', jelly, [0, 0.58, 1.14], [0.12, 0.08, 0.05]);
    if (tie) { const t = new THREE.Shape(); t.moveTo(-0.08, 0); t.lineTo(0.08, 0); t.lineTo(0.15, -0.3); t.lineTo(0, -0.42); t.lineTo(-0.15, -0.3); mesh(new THREE.ShapeGeometry(t), '#e8333a', jelly, [0, 0.46, 1.19]); mesh(new THREE.SphereGeometry(0.09, 8, 6), '#b91c2c', jelly, [0, 0.46, 1.17], [1.3, 0.8, 0.6]); }
    if (leaf) { mesh(new THREE.CylinderGeometry(0.035, 0.035, 0.35, 6), deep, jelly, [0, 1.95, 0]); const l = mesh(new THREE.SphereGeometry(1, 12, 8), '#7ed957', jelly, [0.27, 2.12, 0], [0.34, 0.07, 0.2]); l.rotation.z = 0.4; }
    return { g, jelly, open, shut, mouth };
  };
  const one = blob(), two = blob(); body.add(one.g, two.g); two.g.visible = false;
  // letters floating inside
  const inside = new THREE.Group(); one.jelly.add(inside);
  const letters = [0, 1, 2].map((i) => { const e = new THREE.Group(); mesh(new THREE.BoxGeometry(0.55, 0.36, 0.06), '#fffaf2', e); mesh(new THREE.CircleGeometry(0.08, 8), '#ff3f80', e, [0, 0, 0.04]); e.visible = false; inside.add(e); return e; });
  const state = { letters: 0, split: 0 };
  const me = {
    root, mesh: one.g, pose: 'idle', speed: 0, talking: false, look: null, scale: size, role: 'slime', options: {},
    set(p) { if ('letters' in p) state.letters = p.letters; if ('split' in p) state.want = p.split ? 1 : 0; if (p.file !== undefined) state.file = p.file; return me; },
    has: (k) => (k === 'file' ? !!state.file : false),
    headWorld(out) { return out.set(0, 2.2 * size, 0).add(root.position); },
    setFar() {},
    dispose() { root.removeFromParent(); geos.forEach((g) => g.dispose()); },
    update(dt, t) {
      const moving = me.pose === 'run' || me.pose === 'walk' || me.pose === 'drive' || me.pose === 'fly', asleep = me.pose === 'sleep', happy = me.pose === 'cheer' || me.pose === 'dance' || me.pose === 'jump', wow = me.pose === 'startled';
      state.split += ((state.want || 0) - state.split) * Math.min(1, dt * 4); two.g.visible = state.split > 0.05;
      [one, two].forEach((b, i) => {
        const ph = t * (moving ? 11 : happy ? 8 : 2.4) + i * 1.7, hop = moving || happy ? Math.abs(Math.sin(ph / 2)) : 0;
        let sy = 1 + Math.sin(ph) * (moving || happy ? 0.16 : 0.045), sx = 1 / Math.sqrt(sy);
        if (asleep) { sy = 0.34 + Math.sin(t * 1.6) * 0.02; sx = 1.5; }
        if (wow) { sy = 1.35; sx = 0.85; }
        b.jelly.scale.set(sx, sy, sx); b.g.position.y = hop * (happy ? 1.3 : 0.7);
        const k = i ? state.split : 1; b.g.scale.setScalar(1 - 0.3 * state.split * 1); b.g.position.x = (i ? 1 : -1) * state.split * 1.1; if (i) b.g.scale.multiplyScalar(k);
        b.open.visible = !(asleep || happy); b.shut.visible = asleep || happy;
        const m = me.talking || wow || happy ? 1.5 + Math.abs(Math.sin(t * 9)) * 0.6 : 0.8; b.mouth.scale.set(0.12 * Math.min(1.4, m), 0.07 * m, 0.05);
      });
      letters.forEach((e, i) => { e.visible = i < state.letters; if (!e.visible) return; e.position.set(Math.sin(t * 1.3 + i * 2.1) * 0.5, 0.3 + i * 0.06 + Math.sin(t * 2 + i) * 0.08, 1.08 - i * 0.02); e.rotation.z = Math.sin(t + i) * 0.35; e.scale.setScalar(0.8); });
    },
  };
  root.userData.person = me; root.name = 'slime';
  return me;
}
