// slice
import * as THREE from 'three';
import { createInk, createSky, toon } from './style.js';
import { createChar, CAST, carrierSpec } from './chars.js';
import { companyHouse, scenery, playground, petals } from './town.js';
import { layoutFor, plotOf, rowShift, PALETTE } from './layout.js';
import { createRig } from './camera.js';

const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); renderer.setSize(innerWidth, innerHeight, false);
renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap;
const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(30, 1, 2, 1400);
const sky = createSky(scene), ink = createInk(renderer), L = layoutFor(innerWidth / innerHeight);
scene.add(scenery(L, 1), petals(false)); const play = playground(L); scene.add(play.group);
const pts = [];
for (let i = 0; i < 3; i++) { const p = plotOf(L, i), h = companyHouse(i, PALETTE[i]); h.mesh.position.set(p.x + rowShift(L, 3), 0, p.z); scene.add(h.mesh); pts.push([h.mesh.position.x - 5, 0, p.z + 3], [h.mesh.position.x + 5, h.top, p.z]); }
const people = [createChar(CAST.fumi), createChar(CAST.tam), createChar(carrierSpec(0, PALETTE[0]))];
people.forEach((p, i) => { p.root.position.set(-4 + i * 4, 0, 6); scene.add(p.root); });
const rig = createRig(camera); rig.size(innerWidth, innerHeight, 80);
window.slice = (what) => { if (what === 'close') { rig.flyTo(0, 6, 22, 0.13); } else if (what === 'street') { rig.flyTo(0, -2, 62, 0.36); } rig.snap(); };
slice('street');
let t = 0; const sunset = +new URLSearchParams(location.search).get('h') || 10; sky.setHour(sunset); sky.aim(0, 8, 46);
window.frame = (dt = 1 / 30) => { t += dt; toon.userData; import.meta; rig.update(dt); play.update(t); for (const p of people) p.update(dt, t); renderer.shadowMap.needsUpdate = true; ink.render(scene, camera); };
import('../../town/js/build.js').then(({ U }) => { window.frame = ((f) => (dt) => { U.uTime.value += dt || 1 / 30; f(dt); })(window.frame); window.ready = true; document.getElementById('hello').classList.add('gone'); window.frame(); });
window.info = () => renderer.info.render; window.people = people; window.hour = (h) => sky.setHour(h);
