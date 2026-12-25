// Seasons and festivals in the town (ADR-0083). One entry: set({ season, festival, night }), plain ids chosen
// elsewhere. Each known id is one entry in a table below; an unknown one does nothing. Winter is the pattern:
// what it shows is made here, what it recolours is a shared dial in build.js, and nothing moves for a
// person who asked for less movement.
import * as THREE from 'three';
import { U } from './build.js';

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Soft snowfall: one set of points, moved entirely on the graphics card. */
function snowfall(mobile) {
  const n = mobile ? 350 : 900, at = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) { const r = (k) => { const v = Math.sin((i + 1) * k) * 43758.5453; return v - Math.floor(v); }; at.set([r(12.9898) * 150 - 75, r(78.233) * 40, r(39.425) * 140 - 58, r(4.1414)], i * 4); }
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3)); g.setAttribute('flake', new THREE.BufferAttribute(at, 4));
  const material = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, uniforms: { uTime: { value: 0 }, uNight: U.uNight },
    vertexShader: `attribute vec4 flake; uniform float uTime; void main() {
      vec3 p = flake.xyz; p.y = mod(flake.y - uTime * (1.6 + flake.w * 1.4), 40.0); p.x += sin(uTime * 0.6 + flake.w * 6.28) * 1.4; p.z += cos(uTime * 0.4 + flake.w * 6.28);
      vec4 mv = modelViewMatrix * vec4(p, 1.0); gl_Position = projectionMatrix * mv; gl_PointSize = clamp((230.0 + flake.w * 190.0) / -mv.z, 1.5, 7.0); }`,
    fragmentShader: `uniform float uNight; void main() { float d = length(gl_PointCoord - 0.5); if (d > 0.5) discard; gl_FragColor = vec4(vec3(1.0 - 0.2 * uNight), smoothstep(0.5, 0.15, d) * 0.85); }`,
  });
  const points = new THREE.Points(g, material); points.frustumCulled = false; points.renderOrder = 21; points.name = 'snow';
  return points;
}

/** Each season: what it adds, and what it gives back when it ends. A season without an entry only clears the last one. */
const SEASONS = {
  winter(scene, ctx) {
    U.uSnow.value = 1;
    const snow = still() ? null : snowfall(ctx.mobile); if (snow) scene.add(snow);
    return {
      update(time) { if (snow) snow.material.uniforms.uTime.value = time; },
      end() { U.uSnow.value = 0; if (snow) { scene.remove(snow); snow.geometry.dispose(); snow.material.dispose(); } },
    };
  },
};
const KNOWN = ['spring', 'summer', 'monsoon', 'autumn', 'winter'];

export function createSeason(scene, ctx) {
  let now = null, id = null;
  const api = {
    night: false,
    set({ season, night } = {}) {
      if (typeof night === 'boolean') api.night = night;
      // `festival` is taken and not yet drawn: add a table like SEASONS for the first one.
      if (season === undefined || season === id || !(season === null || KNOWN.includes(season))) return;
      now?.end(); id = season; now = SEASONS[season]?.(scene, ctx) || null;
    },
    update(time) { now?.update(time); },
  };
  return api;
}
