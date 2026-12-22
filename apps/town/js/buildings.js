import * as THREE from 'three';
import { Kit, rbox } from './build.js';
import { PLACES, SEAT_Z, DESK_Z, deskXs } from './layout.js';
export function createBuildings(scene) {
  for (const p of PLACES) { const k = new Kit(); k.at(p.x, 0, p.z, p.ry, () => { k.add(rbox(p.w, p.h, 9, 0.4), p.color, { p: [0, p.h / 2, 0] }); for (const x of deskXs(p.id)) { k.add(rbox(2, 0.1, 1, 0.04), '#d9a066', { p: [x, 1.02, DESK_Z] }); k.add(rbox(0.8, 0.5, 0.7, 0.05), '#fff', { p: [x, 0.28, SEAT_Z - 0.05] }); } }); scene.add(k.mesh()); }
  return { setBusy() {}, update() {} };
}
