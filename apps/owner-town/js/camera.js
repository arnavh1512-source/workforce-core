// The camera: the closest view that shows every house with its name, sky above, then free pan, zoom and turn.
import * as THREE from 'three';

export function createRig(camera) {
  const goal = { x: 0, z: 6, d: 100, pitch: 0.5, yaw: 0 }, now = { ...goal }, look = new THREE.Vector3(), probe = camera.clone(), v = new THREE.Vector3();
  let W = 1, H = 1, top = 90, lift = 0, liftNow = 0;
  const place = (cam, s, l) => {
    const cp = Math.cos(s.pitch); cam.position.set(s.x + Math.sin(s.yaw) * cp * s.d, 2 + Math.sin(s.pitch) * s.d, s.z + Math.cos(s.yaw) * cp * s.d); cam.lookAt(look.set(s.x, 2, s.z));
    cam.fov = 30; cam.aspect = W / H; cam.near = Math.max(1, s.d * 0.06); cam.far = 1400; cam.setViewOffset(W, H, 0, -l * H / 2, W, H); cam.updateProjectionMatrix(); cam.updateMatrixWorld();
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
      const bounds = () => { let a = 1e9, b = -1e9, c = 1e9, e = -1e9; place(probe, s, l); for (const p of pts) { v.set(p[0], p[1], p[2]).applyMatrix4(probe.matrixWorldInverse); if (v.z > -probe.near) return [-1e7, 1e7, 1e7, 1e7]; /* behind the camera: move back */ v.applyMatrix4(probe.projectionMatrix); const X = (v.x + 1) / 2 * W, Y = (1 - v.y) / 2 * H; a = Math.min(a, X); b = Math.max(b, X); c = Math.min(c, Y); e = Math.max(e, Y); } return [a, b, c, e]; };
      // for a distance, slide along the ground until the group is in the middle of the free space; then find the nearest distance that fits
      const fitsAt = (d) => {
        s.d = d; let lo = z0 - 250, hi = z1 + 250;
        for (let i = 0; i < 22; i++) { s.z = (lo + hi) / 2; const [, , c, e] = bounds(); if ((c + e) / 2 > (room + H - 66) / 2) lo = s.z; else hi = s.z; }
        const [a, b, c, e] = bounds(); return a >= 6 && b <= W - 6 && e - c <= H - room - 66;
      };
      let near = 20, far = 900; for (let i = 0; i < 18; i++) { const mid = (near + far) / 2; if (fitsAt(mid)) far = mid; else near = mid; }
      fitsAt(far);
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
