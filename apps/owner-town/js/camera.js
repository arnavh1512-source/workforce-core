// The camera: the closest view that shows every house with its name, sky above, then free pan, zoom and turn.
import * as THREE from 'three';

export function createRig(camera) {
  const goal = { x: 0, z: 6, d: 100, pitch: 0.5, yaw: 0 }, now = { ...goal }, look = new THREE.Vector3(), probe = camera.clone(), v = new THREE.Vector3();
  let W = 1, H = 1, top = 90, lift = 0, liftNow = 0;
  const place = (cam, s, l) => {
    const cp = Math.cos(s.pitch); cam.position.set(s.x + Math.sin(s.yaw) * cp * s.d, 2 + Math.sin(s.pitch) * s.d, s.z + Math.cos(s.yaw) * cp * s.d); cam.lookAt(look.set(s.x, 2, s.z));
    cam.fov = 30; cam.aspect = W / H; cam.near = Math.max(2, s.d * 0.12); cam.far = 1400; cam.setViewOffset(W, H, 0, -l * H / 2, W, H); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
  };
  // the frame is moved up (not tilted) so the sky stays in the picture and the houses stay upright
  const liftFor = () => 0; // the sky is painted behind the town, so the frame needs no lifting
  const rig = {
    goal, now, atHome: true,
    size(w, h, head) { W = w; H = h; top = head; },
    /** pts: [x,y,z] that must all be in the picture, below the header. */
    fit(pts, rows, zoomOut = 0) {
      const pitch = Math.min(0.95, 0.52 + Math.max(0, rows - 1) * 0.07 + (W / H < 1 ? 0.16 : 0)), l = liftFor(pitch);
      let x0 = 1e9, x1 = -1e9, z0 = 1e9, z1 = -1e9; for (const p of pts) { x0 = Math.min(x0, p[0]); x1 = Math.max(x1, p[0]); z0 = Math.min(z0, p[2]); z1 = Math.max(z1, p[2]); }
      const s = { x: (x0 + x1) / 2, z: (z0 + z1) / 2, d: 30, pitch, yaw: 0 };
      const room = rows < 3 ? Math.max(top, H * 0.2) : top;
      const bounds = () => { let a = 1e9, b = -1e9, c = 1e9, e = -1e9; place(probe, s, l); for (const p of pts) { v.set(p[0], p[1], p[2]).project(probe); const X = (v.x + 1) / 2 * W, Y = (1 - v.y) / 2 * H; a = Math.min(a, X); b = Math.max(b, X); c = Math.min(c, Y); e = Math.max(e, Y); } return [a, b, c, e]; };
      for (let i = 0; i < 60; i++) {
        const [a, b, c, e] = bounds(), mx = 8, availW = W - mx * 2, availH = H - room - 66, k = Math.max((b - a) / availW, (e - c) / availH);
        s.d = THREE.MathUtils.clamp(s.d * (0.4 + 0.6 * k), 20, 900);
        // slide along the ground until the group sits in the middle of the free space
        s.z += ((c + e) / 2 - (room + H - 66) / 2) * s.d * 0.536 / H / Math.max(0.3, Math.sin(pitch)) * 0.7;
      }
      s.d *= 1.01 + zoomOut;
      Object.assign(goal, s); lift = l; rig.atHome = true;
    },
    snap() { Object.assign(now, goal); liftNow = lift; },
    pan(dx, dy) { const k = 0.536 * now.d / H; goal.x = THREE.MathUtils.clamp(goal.x - dx * k, -60, 60); goal.z = THREE.MathUtils.clamp(goal.z - dy * k / Math.max(0.3, Math.sin(now.pitch)), -150, 60); rig.atHome = false; },
    zoom(f) { goal.d = THREE.MathUtils.clamp(goal.d * f, 22, 600); rig.atHome = false; },
    turn(a) { goal.yaw = THREE.MathUtils.clamp(goal.yaw + a, -0.9, 0.9); rig.atHome = false; },
    flyTo(x, z, d, pitch = 0.4) { Object.assign(goal, { x, z, d, pitch }); lift = liftFor(pitch); rig.atHome = false; },
    update(dt) { const k = 1 - Math.exp(-dt * 5); for (const p in goal) now[p] += (goal[p] - now[p]) * k; liftNow += (lift - liftNow) * k; place(camera, now, liftNow); },
  };
  return rig;
}
