// The camera's road, shared by the 3D render and the graphics on top of it.
(function (g) {
  const c = (x) => Math.min(1, Math.max(0, x)), glide = (p) => 1 - (1 - c(p)) ** 3.4, inout = (p) => { p = c(p); return p < .5 ? 8 * p ** 4 : 1 - (-2 * p + 2) ** 4 / 2; };
  const mix = (a, b, e) => { const o = {}; for (const k in a) o[k] = k === "d" ? a.d * (b.d / a.d) ** e : a[k] + (b[k] - a[k]) * e; return o; };
  const S = {
    s1: { sec: 4.2, hour: 9.6, at: (t) => mix({ x: -6, z: 2, yaw: -.32, pitch: .62, d: 132 }, { x: -53, z: -35, yaw: .52, pitch: .3, d: 47 }, glide(t / 4.6)) },
    s2: { sec: 4.8, hour: 10, at: (t) => mix({ x: -34, z: -34, yaw: .24, pitch: .4, d: 46 }, { x: 0, z: 14, yaw: -.05, pitch: .83, d: 150 }, inout((t + .35) / 3.1) * .97 + .03 * c(t / 4.8)) },
    s3: { sec: 3.6, hour: 10.6, at: (t) => mix({ x: 6, z: 18, yaw: -.42, pitch: .6, d: 104 }, { x: 0, z: 58, yaw: .06, pitch: .36, d: 50 }, glide(t / 4.1)) },
    s4: { sec: 6, hour: 19.3, at: (t) => mix({ x: 0, z: 6, yaw: .16, pitch: .6, d: 112 }, { x: 0, z: 10, yaw: -.1, pitch: .7, d: 146 }, c(t / 6.4)) },
  };
  // World point to picture point, 1920 x 1080, fov 32.
  const project = (n, t, x, y, z) => { const v = S[n].at(t), cp = Math.cos(v.pitch), sp = Math.sin(v.pitch), sy = Math.sin(v.yaw), cy = Math.cos(v.yaw);
    const dx = x - v.x, dy = y - 1.4, dz = z - v.z, right = dx * cy - dz * sy, back = dx * sy + dz * cy, up = dy * cp - back * sp, depth = v.d - (back * cp + dy * sp), f = 540 / Math.tan(16 * Math.PI / 180);
    return [960 + right / depth * f, 540 - up / depth * f, depth]; };
  g.ROAD = { S, project };
})(typeof window === "undefined" ? globalThis : window);
