// Small round open cars: four kinds, any colour, two draw calls each.
import * as THREE from 'three';
import { Kit, toy, shadowRange, lathe, cone, rbox, ball, cyl, torus, puck, capsule, dome } from './build.js';

const PAINT = '#ffffff', WHEEL_R = 0.42;
export const CAR_COLORS = ['#ff5f52', '#ffc42e', '#38b6ff', '#4cc98a', '#ff8fc0', '#ff9a3d', '#9b7be8', '#f7f3ea'];

export function body(kind) {
  const k = new Kit(), paint = []; k.minShadow = 0.45;
  const P = (g, o) => { const a = k.pos.length / 3; k.add(g, PAINT, { gloss: 0.7, ...o }); paint.push([a, k.pos.length / 3]); };
  const len = kind === 'jeep' ? 3.9 : kind === 'pickup' ? 4.4 : 4.1, w = 2.15, y = 0.62;
  P(rbox(w, 0.62, len, 0.28, 2), { p: [0, y, 0] });
  k.add(rbox(w + 0.12, 0.2, len + 0.14, 0.09, 1), '#f7f3ea', { p: [0, 0.4, 0] });
  if (kind === 'beetle') { P(ball(14, 9), { p: [0, 0.8, 1.15], s: [0.86, 0.48, 0.86] }); P(ball(14, 9), { p: [0, 0.8, -1.3], s: [0.9, 0.5, 0.72] }); }
  else if (kind === 'jeep') { P(rbox(1.7, 0.5, 1.2, 0.18, 2), { p: [0, 1.0, 1.15] }); for (let i = -2; i <= 2; i++) k.add(rbox(0.1, 0.28, 0.06, 0.02), '#4b5170', { p: [i * 0.2, 0.92, 1.95] }); k.add(puck(0.44, 0.26, 0.09, 14), '#353a52', { p: [0, 1.0, -2.0], r: [-Math.PI / 2, 0, 0] }); k.add(puck(0.2, 0.05, 0.02, 10), '#ffffff', { p: [0, 1.0, -2.25], r: [-Math.PI / 2, 0, 0] }); }
  else if (kind === 'pickup') { P(rbox(1.85, 0.42, 1.2, 0.18, 2), { p: [0, 0.98, 1.45] }); for (const s of [-1, 1]) P(rbox(0.18, 0.5, 1.6, 0.08, 1), { p: [s * 0.94, 1.02, -1.3] }); P(rbox(2.02, 0.5, 0.18, 0.08, 1), { p: [0, 1.02, -2.1] }); k.add(rbox(1.7, 0.08, 1.5, 0.03), '#b98a5a', { p: [0, 0.94, -1.3] });
    k.add(rbox(0.8, 0.6, 0.7, 0.05), '#dba766', { p: [-0.3, 1.25, -1.45] }); k.add(rbox(0.84, 0.62, 0.14, 0.03), '#ffe9c4', { p: [-0.3, 1.25, -1.45] }); k.add(rbox(0.55, 0.42, 0.5, 0.05), '#c98f52', { p: [0.48, 1.16, -1.3], r: [0, 0.3, 0] }); }
  else { P(rbox(1.75, 0.4, 1.5, 0.19, 2), { p: [0, 0.92, 1.05] }); P(rbox(1.75, 0.4, 0.9, 0.19, 2), { p: [0, 0.92, -1.45] }); k.add(rbox(0.36, 0.03, 3.95, 0.01), '#ffffff', { p: [0, 0.945, 0], s: [1, 6.2, 0.98] }); }
  // cockpit, seat, dash, wheel, windscreen
  k.add(rbox(1.5, 0.3, 1.45, 0.12), '#4a3b46', { p: [0, 0.8, -0.2] });
  k.add(rbox(1.42, 0.24, 0.8, 0.1), '#c97a54', { p: [0, 0.94, -0.3] }); k.add(rbox(1.42, 0.86, 0.26, 0.12, 2), '#d98a62', { p: [0, 1.28, -0.78], r: [-0.12, 0, 0] });
  for (const s of [-1, 1]) P(rbox(0.22, 0.42, 1.7, 0.1, 1), { p: [s * 0.95, 0.96, -0.15] });
  k.add(torus(0.24, 0.045, 6, 14), '#33364d', { p: [0, 1.32, 0.36], r: [-0.9, 0, 0] }); k.add(capsule(0.035, 0.3, 2, 6), '#33364d', { p: [0, 1.2, 0.5], r: [0.75, 0, 0] });
  k.add(rbox(1.6, 0.09, 0.09, 0.03), '#f7f3ea', { p: [0, 1.62, 0.66] }); for (const s of [-1, 1]) k.add(rbox(0.09, 0.62, 0.09, 0.03), '#f7f3ea', { p: [s * 0.76, 1.34, 0.72], r: [-0.1, 0, 0] });
  k.add(rbox(1.46, 0.06, 0.03, 0.01), '#d8f3ff', { p: [0, 1.2, 0.74], s: [1, 2, 1], gloss: 1 });
  // lights, grille smile, plates, mudguards
  const fz = len / 2;
  for (const s of [-1, 1]) {
    k.add(ball(10, 7), '#fff6cf', { p: [s * 0.68, 0.8, fz - 0.05], s: [0.22, 0.22, 0.13], glow: 1.6, gloss: 0.7 }); k.add(torus(0.22, 0.045, 5, 14), '#ffffff', { p: [s * 0.68, 0.8, fz - 0.03] });
    k.add(rbox(0.3, 0.16, 0.08, 0.03), '#ff4438', { p: [s * 0.76, 0.76, -fz - 0.01], glow: 1.1, gloss: 0.5 });
    for (const z of [1.25, -1.25]) P(dome(12, 4, Math.PI / 2), { p: [s * 0.98, 0.42, z], s: [0.27, 0.58, 0.62] });
  }
  k.add(torus(0.3, 0.035, 5, 10, Math.PI * 0.7), '#4b5170', { p: [0, 0.78, fz + 0.02], r: [0, 0, Math.PI * 1.15] }); k.add(rbox(0.6, 0.18, 0.04, 0.02), '#ffffff', { p: [0, 0.5, -fz - 0.07] });
  k.minShadow = 0; const g = k.build(); g.userData.paint = paint; g.userData.kind = kind; return g;
}
export function wheels() {
  const k = new Kit();
  for (const s of [-1, 1]) {
    k.add(lathe([[0.18, 0], [0.36, 0], [WHEEL_R, 0.07], [WHEEL_R, 0.23], [0.34, 0.3], [0.001, 0.3]], 14), '#33364d', { p: [s * 0.82, 0, 0], r: [0, 0, -s * Math.PI / 2] }); k.add(cone(0.24, 0.06, 10), '#ffffff', { p: [s * 1.14, 0, 0], r: [0, 0, -s * Math.PI / 2] });
    for (let i = 0; i < 3; i++) k.add(rbox(0.03, 0.4, 0.06, 0.01), '#aab0c8', { p: [s * 1.13, 0, 0], r: [i * Math.PI / 3, 0, 0] });
  }
  k.add(cyl(0.06, 0.06, 1.6, 6), '#33364d', { r: [0, 0, Math.PI / 2] });
  return k.build();
}
function beamTexture() {
  const n = 64, d = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const u = (x + 0.5) / n * 2 - 1, v = (y + 0.5) / n, w = 0.42 + v * 0.58, a = Math.max(0, 1 - Math.abs(u) / w) ** 1.3 * (1 - v) ** 1.5 * Math.min(1, v * 14); const i = (y * n + x) * 4; d[i] = d[i + 1] = d[i + 2] = d[i + 3] = a * 255; }
  const t = new THREE.DataTexture(d, n, n); t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true; return t;
}

export function createCars(scene, fx, { mobile = false } = {}) {
  const kinds = ['roadster', 'beetle', 'jeep', 'pickup'], geos = {}, wheelGeo = wheels(); for (const k of kinds) geos[k] = body(k);
  const beamGeo = new THREE.PlaneGeometry(5.2, 8.5); beamGeo.rotateX(-Math.PI / 2); beamGeo.rotateY(Math.PI); beamGeo.translate(0, 0, 0);
  const beamMat = new THREE.MeshBasicMaterial({ color: '#ffe2a0', map: beamTexture(), blending: THREE.AdditiveBlending, transparent: true, depthWrite: false, opacity: 0, fog: false, toneMapped: false });
  const MAX = 14, cars = [], _c = new THREE.Color();
  function make(kind) {
    const root = new THREE.Group(), chassis = new THREE.Group(), g = geos[kind].clone(); g.userData = geos[kind].userData;
    const m = new THREE.Mesh(g, toy); m.castShadow = m.receiveShadow = true; shadowRange(m, 0, g.userData.casters); chassis.add(m); chassis.position.y = -0.08; root.add(chassis);
    const axles = [1.25, -1.25].map((z) => { const a = new THREE.Mesh(wheelGeo, toy); a.position.set(0, WHEEL_R - 0.1, z); a.receiveShadow = false; a.castShadow = false; root.add(a); return a; });
    const seat = new THREE.Object3D(); seat.position.set(0, 0.5, -0.24); chassis.add(seat);
    const beam = new THREE.Mesh(beamGeo, beamMat); beam.position.set(0, -0.03, 6.1); beam.renderOrder = 5; root.add(beam);
    root.visible = false; scene.add(root);
    let honk = 0, t = Math.random() * 9, lastY = 0, pop = 0;
    const car = {
      root, seat, kind, speed: 0, inUse: false, color: null, beam,
      setSpeed(v) { car.speed = v; },
      horn() { honk = 0.5; root.updateWorldMatrix(true, false); fx.burst(new THREE.Vector3(0, 1.5, 2.2).applyMatrix4(root.matrixWorld), 'notes'); },
      paint(color) { car.color = color; _c.set(color); const a = g.attributes.color; for (const [i, j] of g.userData.paint) for (let v = i; v < j; v++) a.setXYZ(v, _c.r, _c.g, _c.b); a.needsUpdate = true; },
      begin() { pop = 0; lastY = root.rotation.y; car.speed = 0; },
      update(dt) {
        t += dt; honk = Math.max(0, honk - dt); pop = Math.min(1, pop + dt * 4); const turn = Math.atan2(Math.sin(root.rotation.y - lastY), Math.cos(root.rotation.y - lastY)) / Math.max(dt, 1e-3); lastY = root.rotation.y;
        for (const a of axles) a.rotation.x += car.speed / WHEEL_R * dt; axles[0].rotation.order = 'YXZ'; axles[0].rotation.y += (THREE.MathUtils.clamp(turn * 0.35, -0.45, 0.45) - axles[0].rotation.y) * Math.min(1, dt * 8);
        const mv = Math.min(1, Math.abs(car.speed) / 6), h = honk > 0 ? Math.sin(honk * 40) * honk * 0.16 : 0;
        chassis.position.y = -0.08 + Math.sin(t * 11) * 0.018 * (0.4 + mv) + h * 0.5; chassis.rotation.z += (THREE.MathUtils.clamp(turn * 0.05, -0.09, 0.09) - chassis.rotation.z) * Math.min(1, dt * 6); chassis.rotation.x = Math.sin(t * 7.3) * 0.007 * mv + h * 0.1;
        const e = 1 - (1 - pop) ** 3; root.scale.setScalar(0.4 + 0.6 * e + Math.sin(pop * Math.PI) * 0.1);
      },
    };
    cars.push(car); return car;
  }
  let turn = 0;
  function takeCar(color) {
    const want = kinds[turn++ % kinds.length]; let car = cars.find((c) => !c.inUse && c.kind === want) || cars.find((c) => !c.inUse && cars.length >= MAX) || (cars.length < MAX ? make(want) : null);
    if (!car) return null; car.inUse = true; car.root.visible = true; car.paint(color || CAR_COLORS[turn % CAR_COLORS.length]); car.begin(); return car;
  }
  function freeCar(car) { if (!car || !car.inUse) return; car.inUse = false; car.root.visible = false; car.speed = 0; }
  return { cars, takeCar, freeCar, update(dt, night) { beamMat.opacity = night * 0.62; for (const c of cars) if (c.inUse) { c.update(dt); c.beam.visible = night > 0.05; } } };
}
