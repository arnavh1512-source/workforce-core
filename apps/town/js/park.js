import * as THREE from 'three';
import { Kit, rbox, puck, flat } from './build.js';
import { PLAY, BENCHES, PICNICS, RING, ringPoints } from './layout.js';
import { islandEdge } from './sky.js';
export function createPark(scene, ctx) {
  const k = new Kit(), isl = []; for (let i = 0; i < 90; i++) isl.push(islandEdge(i / 90 * Math.PI * 2));
  k.add(flat(isl), '#8fd05a', { p: [0, -0.15, 0] }); k.add(flat(ringPoints(3.5), [ringPoints(-3.5)]), '#5b6078', { p: [0, -0.05, 0] });
  k.add(puck(5, 0.4), '#bfe6ff', {}); k.add(puck(PLAY.pond.r, 0.02, 0.01), '#4ab4e8', { p: [PLAY.pond.x, 0, PLAY.pond.z] });
  scene.add(k.mesh({ cast: false }));
  return { update() {}, ball: new THREE.Object3D(), toys: null };
}
