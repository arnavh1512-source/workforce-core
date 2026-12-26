// The town as one object. Contract: see the design; extras are listed in CHANGES at the bottom.
import * as THREE from 'three';
import { U, clamp } from './build.js';
import { createSeason, pathPoints, PARK_SPOT } from './season.js';
import { PLACES, PLAY, PATHS, LOOP, loop, curbOf, nearestS, ringPoints, toWorld, deskXs, SEAT_Z, DESK_Z } from './layout.js';
import { createSky } from './sky.js';
import { createEffects } from './effects.js';
import { createCars } from './cars.js';
import { createBuildings } from './buildings.js';
import { createPark } from './park.js';
import { peopleDetail } from './people.js';
import { createOutcomeHall } from './outcome.js';

const V = THREE.Vector3;

/** The front eave of each house, in its own space: what season.js hangs its lamps and lanterns under. */
const EAVES = { finance: [0, 6.35, 3.5, 18.2], townhall: [0, 6.17, 4.2, 22.6], sales: [0, 5.85, 4.1, 18], invoice: [0, 6.42, 4.1, 18], hr: [0, 4.75, 3.65, 16.8], frontdesk: [0, 5.9, 4.25, 18.1], marketing: [-3.4, 6.05, 4.1, 11], reports: [0, 5.6, 4.1, 18], skyport: [-4.9, 4.28, 4.1, 8.8], support: [0, 4.9, 3.6, 12], legal: [0, 6.68, 3.6, 12.4], it: [0, 3.95, 4.15, 17.9], procurement: [-1.5, 5.05, 4.1, 15], inventory: [0, 5.42, 3.3, 9.8], operations: [0, 4.68, 4.15, 17.9] };

/** Lamp light (rgb) and ground shade (a) for the whole town, baked into one small texture. */
function makeLightMap() {
  const N = 512, W = 156, cx = 0, cz = 11, d = new Float32Array(N * N * 4), px = N / W;
  const splat = (x, z, r, fn) => {
    const i0 = Math.max(0, Math.floor((x - r - cx) * px + N / 2)), i1 = Math.min(N - 1, Math.ceil((x + r - cx) * px + N / 2)), j0 = Math.max(0, Math.floor((z - r - cz) * px + N / 2)), j1 = Math.min(N - 1, Math.ceil((z + r - cz) * px + N / 2));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) fn((j * N + i) * 4, (i + 0.5 - N / 2) / px + cx - x, (j + 0.5 - N / 2) / px + cz - z);
  };
  const c = new THREE.Color();
  return {
    light(x, z, r, color = '#ffc06a', k = 0.6) { c.set(color); splat(x, z, r, (o, dx, dz) => { const q = 1 - Math.min(1, Math.hypot(dx, dz) / r), f = q * q * (3 - 2 * q) * k; d[o] += c.r * f; d[o + 1] += c.g * f; d[o + 2] += c.b * f; }); },
    /** soft dark patch: box of half size hx,hz turned by ry, fading over `soft` metres */
    shade(x, z, hx, hz, ry = 0, k = 0.4, soft = 1.6) { const co = Math.cos(ry), s = Math.sin(ry); splat(x, z, Math.hypot(hx, hz) + soft, (o, dx, dz) => { const lx = Math.abs(dx * co - dz * s) - hx, lz = Math.abs(dx * s + dz * co) - hz, q = clamp(1 - Math.hypot(Math.max(lx, 0), Math.max(lz, 0)) / soft, 0, 1); d[o + 3] = 1 - (1 - d[o + 3]) * (1 - k * q * q); }); },
    bake() {
      const u = new Uint8Array(N * N * 4); for (let i = 0; i < u.length; i++) u[i] = Math.min(255, (i % 4 === 3 ? d[i] : d[i] / (1 + d[i] * 0.35)) * 255);
      const t = new THREE.DataTexture(u, N, N, THREE.RGBAFormat); t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true; U.uLamp.value = t; U.uMap.value.set(cx, cz, W, W); return t;
    },
  };
}

export function createWorld(renderer, { mobile = false } = {}) {
  renderer.shadowMap.enabled = true; renderer.shadowMap.type = THREE.PCFShadowMap; renderer.toneMapping = THREE.NeutralToneMapping; renderer.toneMappingExposure = 1; renderer.outputColorSpace = THREE.SRGBColorSpace;
  const scene = new THREE.Scene(), size = new THREE.Vector2(); renderer.getSize(size);
  const camera = new THREE.PerspectiveCamera(32, size.x / Math.max(1, size.y), 1, 900); camera.position.set(0, 86, 122); camera.lookAt(0, 0, 6);
  const map = makeLightMap(), obstacles = [], ctx = { mobile, obstacles, light: map.light, shade: map.shade };

  const sky = createSky(scene, camera, ctx), fx = createEffects(scene, ctx), cars = createCars(scene, fx, ctx);
  const houses = createBuildings(scene, ctx), park = createPark(scene, ctx), outcome = createOutcomeHall(scene, ctx); map.bake();

  const buildings = {}, seatOf = (p, x, z = SEAT_Z) => ({ pos: toWorld(p, x, 0, z), ry: p.ry, desk: toWorld(p, x, 1.08, z + DESK_Z - SEAT_Z), building: p.id });
  for (const p of PLACES) {
    const front = toWorld(p, 0, 0, 13);
    buildings[p.id] = {
      post: houses.posts[p.id] || null, setParcels: (states) => houses.setParcels(p.id, states),
      id: p.id, name: p.name, color: p.color, x: p.x, z: p.z, ry: p.ry, w: p.w, d: 9, h: p.h, curb: nearestS(front.x, front.z), door: toWorld(p, 0, 0, 5.4), gate: toWorld(p, 0, 0, 9.4),
      seats: deskXs(p.id).map((x) => seatOf(p, x)), roof: toWorld(p, 0, p.h, 0), labelPos: toWorld(p, 0, p.h + (p.id === 'townhall' ? 7.5 : 4.6), 0), busy: 0,
      setBusy(n) { this.busy = n; houses.setBusy(p.id, n); },
      closed: false, setClosed(on) { this.closed = on; houses.setClosed(p.id, on); },
    };
  }
  const hall = PLACES.find((p) => p.id === 'townhall');
  const boxes = PLACES.map((p) => { const a = toWorld(p, -p.w / 2, 0, -4.6), b = toWorld(p, p.w / 2, p.h + 2.5, 9); return { id: p.id, box: new THREE.Box3().setFromPoints([a, b]) }; });

  // soft spots under people who are too far away for a real shadow
  const spot = (() => { const n = 64, d = new Uint8Array(n * n * 4); for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const q = Math.max(0, 1 - Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2) / (n / 2)); d[(y * n + x) * 4 + 3] = Math.min(1, q * 1.8) * 140; } const t = new THREE.DataTexture(d, n, n); t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true; return t; })();
  const blobs = new THREE.InstancedMesh(new THREE.PlaneGeometry(1.7, 1.7).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ map: spot, transparent: true, depthWrite: false }), 64); blobs.count = 0; blobs.frustumCulled = false; blobs.renderOrder = 1; scene.add(blobs);

  const front = PLACES.map((p) => { const [x, y, z, w] = EAVES[p.id]; return { x: p.x, z: p.z, ry: p.ry, k: 1, door: houses.doors[p.id], eave: { x, y, z, w }, gap: houses.fronts[p.id] }; });
  const season = createSeason(scene, { mobile, obstacles, trees: park.trees, park: PARK_SPOT, paths: pathPoints(PATHS), edge: ringPoints(-5.4, 1.1), street: [...ringPoints(4.3, 2.2), ...ringPoints(-4.3, 2.2)], houses: () => front, burst: (at, kind) => fx.burst(at, kind) });
  let tick = false; const ray = new THREE.Raycaster(), ndc = new THREE.Vector2(), hit = new V(), a = new V(), b = new V();
  const world = {
    scene, camera, mobile, hour: 10, night: 0, buildings, bossSpot: seatOf(hall, -3.6), managerSpot: seatOf(hall, 3.6),
    loopLength: LOOP, loop, curbOf, obstacles, play: park.play || {}, cars: cars.cars, takeCar: cars.takeCar, freeCar: cars.freeCar,
    links: fx.links, link: fx.link, fx: { burst: fx.burst, jet: fx.jet }, sky, outcome,
    setHour(h) { world.hour = ((h % 24) + 24) % 24; world.night = sky.setHour(season.night ? 22 : world.hour); season.grade(sky); },
    /** The one way in for seasons and festivals: plain ids, `{ season, festival, night }`. What is unknown does nothing. */
    setSeason(ids) { season.set(ids); world.setHour(world.hour); },
    /** What idle characters may join in today (play.js). */
    get party() { return season.party(); },
    /** The day's one small thing in the park: whether a screen point is on it, and doing one step of it. */
    today: () => season.activity(),
    onToday(x, y) { ndc.set(x, y); ray.setFromCamera(ndc, camera); return season.hit(ray.ray); },
    update(dt, time) {
      dt = Math.min(dt, 0.1); U.uTime.value = time;
      sky.update(dt, time); season.update(time); if (sky.wide()) { renderer.shadowMap.autoUpdate = false; if ((tick = !tick)) renderer.shadowMap.needsUpdate = true; } else renderer.shadowMap.autoUpdate = true; // far away, shadows at half rate are enough
      houses.update(dt, time, world.night, world.hour, camera); outcome.update(dt, time); park.update(dt, time, world.night, size.y * renderer.getPixelRatio()); cars.update(dt, world.night); fx.update(dt, time, camera);
      peopleDetail(camera, size.y * Math.min(renderer.getPixelRatio(), 1.5), blobs);
      renderer.getSize(size); sky.flyM.uniforms.px.value = size.y * renderer.getPixelRatio();
    },
    pick(x, y, people, touch = mobile) {
      renderer.getSize(size); const W = size.x / 2, H = size.y / 2, px = x * W, py = y * H; let best = -1, bd = 1e9; camera.updateMatrixWorld();
      for (let i = 0; i < people.length; i++) {
        const r = (people[i].person || people[i]).root; if (!r || !r.visible) continue;
        r.getWorldPosition(a); b.copy(a); b.y += 2.6; a.y += 0.3; a.project(camera); b.project(camera); if (b.z > 1 || b.z < -1) continue;
        const ax = a.x * W, ay = a.y * H, bx = b.x * W, by = b.y * H, dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy || 1, t = clamp(((px - ax) * dx + (py - ay) * dy) / l2, 0, 1);
        const d = Math.hypot(px - ax - dx * t, py - ay - dy * t), body = Math.sqrt(l2) * 0.3, reach = Math.max(touch ? 38 : 30, body + 10);
        if (d < reach) { const score = Math.max(0, d - body) + b.z * 4; if (score < bd) { bd = score; best = i; } }
      }
      return best;
    },
    pickOutcome(x, y) { ndc.set(x, y); ray.setFromCamera(ndc, camera); return !!ray.ray.intersectBox(outcome.box, hit); },
    pickBuilding(x, y) { ndc.set(x, y); ray.setFromCamera(ndc, camera); let id = null, bd = 1e9; for (const k of boxes) { if (ray.ray.intersectBox(k.box, hit)) { const d = hit.distanceTo(ray.ray.origin); if (d < bd) { bd = d; id = k.id; } } } return id; },
    /** Where a screen point meets the ground. */
    ground(x, y, out = new V()) { ndc.set(x, y); ray.setFromCamera(ndc, camera); const k = -ray.ray.origin.y / ray.ray.direction.y; return out.copy(ray.ray.direction).multiplyScalar(k > 0 ? k : 0).add(ray.ray.origin); },
  };
  world.setHour(10);
  return world;
}
