// Finding a way round the town on foot: a one-unit grid, A* and a string-pulled path.
const BODY = 0.55;            // how wide a character is, for walking round things
const DIAG = Math.SQRT2;

export function createNav(world) {
  const X0 = -60, Z0 = -52, W = 121, H = 133;
  const cost = new Float32Array(W * H);      // 0 = blocked
  const L = world.loopLength, ring = [], tmp = {};
  for (let i = 0; i < 360; i++) {
    const a = world.loop(i / 360 * L, 1, tmp), ax = a.x, az = a.z, b = world.loop(i / 360 * L, -1, tmp);
    ring.push([(ax + b.x) / 2, (az + b.z) / 2]);
  }
  const cell = (x, z) => {
    const i = Math.round(x) - X0, j = Math.round(z) - Z0;
    return i < 0 || j < 0 || i >= W || j >= H ? -1 : j * W + i;
  };
  function ringDist(x, z) {
    let d = 1e9;
    for (const p of ring) { const q = (p[0] - x) ** 2 + (p[1] - z) ** 2; if (q < d) d = q; }
    return Math.sqrt(d);
  }
  function insideRing(x, z) {
    let c = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i], b = ring[j];
      if ((a[1] > z) !== (b[1] > z) && x < (b[0] - a[0]) * (z - a[1]) / (b[1] - a[1]) + a[0]) c = !c;
    }
    return c;
  }
  const boxes = Object.values(world.buildings);
  function terrace(x, z) {               // 1 on the terrace in front of a building, -1 in its body
    for (const b of boxes) {
      const dx = x - b.x, dz = z - b.z, c = Math.cos(b.ry), s = Math.sin(b.ry);
      const lx = dx * c - dz * s, lz = dx * s + dz * c;
      if (Math.abs(lx) < 9.6 && lz > -5 && lz < 4.9) return -1;
      if (Math.abs(lx) < 10.5 && lz >= 4.9 && lz < 12) return 1;
    }
    return 0;
  }
  function build() {
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const x = i + X0, z = j + Z0, rd = ringDist(x, z), t = terrace(x, z);
      let c = t < 0 ? 0 : insideRing(x, z) || rd < 6.2 || t > 0 || (z > 46 && z <= 78 && Math.abs(x) <= 42) ? 1 : 0; // the lawn round the south houses
      if (c && rd < 3.9) c = 2.6;            // roads: cross them, do not stroll along them
      cost[j * W + i] = c;
    }
    for (const o of world.obstacles) {
      const r = o.r + BODY, R = Math.ceil(r + 1);
      for (let z = Math.round(o.z) - R; z <= o.z + R; z++) for (let x = Math.round(o.x) - R; x <= o.x + R; x++) {
        const k = cell(x, z); if (k < 0) continue;
        const d = Math.hypot(x - o.x, z - o.z);
        if (d < r) cost[k] = 0; else if (d < r + 0.8 && cost[k]) cost[k] += 0.5;
      }
    }
    // Keep only the part everyone can reach, so nobody is ever sent into a closed pocket.
    const seen = new Uint8Array(W * H), stack = [];
    let start = cell(0, 8); for (let r = 0; r < 20 && !cost[start]; r++) start = cell(0, 8 + r);
    stack.push(start); seen[start] = 1;
    while (stack.length) {
      const k = stack.pop();
      for (const n of [k - 1, k + 1, k - W, k + W]) if (n >= 0 && n < W * H && cost[n] && !seen[n]) { seen[n] = 1; stack.push(n); }
    }
    for (let k = 0; k < W * H; k++) if (!seen[k]) cost[k] = 0;
  }
  build();

  const free = (x, z) => { const k = cell(x, z); return k >= 0 && cost[k] > 0; };
  const onRoad = (x, z) => { const k = cell(x, z); return k >= 0 && cost[k] >= 2.5; };
  function nearestFree(x, z, { road = true, max = 40 } = {}) {
    const ok = (k) => k >= 0 && cost[k] > 0 && (road || cost[k] < 2.5);
    if (ok(cell(x, z))) { for (const o of world.obstacles) if (Math.hypot(o.x - x, o.z - z) < o.r + 0.4) return { x: Math.round(x), z: Math.round(z) }; return { x, z }; }
    let best = null, bd = 1e9; const cx = Math.round(x), cz = Math.round(z);
    for (let r = 1; r < max; r++) {
      for (let i = -r; i <= r; i++) for (const [a, b] of [[i, -r], [i, r], [-r, i], [r, i]]) {
        if (!ok(cell(cx + a, cz + b))) continue;
        const d = (cx + a - x) ** 2 + (cz + b - z) ** 2;
        if (d < bd) { bd = d; best = { x: cx + a, z: cz + b }; }
      }
      if (best && r * r > bd) break;
    }
    return best || { x: 0, z: 9 };
  }
  // Cost of walking straight from a to b, or Infinity if something is in the way.
  function straight(ax, az, bx, bz) {
    const d = Math.hypot(bx - ax, bz - az), n = Math.max(1, Math.ceil(d / 0.5)); let sum = 0;
    for (let i = 0; i <= n; i++) {
      const k = cell(ax + (bx - ax) * i / n, az + (bz - az) * i / n);
      if (k < 0 || !cost[k]) return Infinity;
      sum += cost[k];
    }
    return sum / (n + 1) * d;
  }
  const g = new Float32Array(W * H), from = new Int32Array(W * H), mark = new Uint32Array(W * H), done = new Uint32Array(W * H);
  let stamp = 0; const heap = [], hf = [];
  function push(k, f) { let i = heap.length; heap.push(k); hf.push(f); while (i) { const p = (i - 1) >> 1; if (hf[p] <= f) break; heap[i] = heap[p]; hf[i] = hf[p]; i = p; } heap[i] = k; hf[i] = f; }
  function pop() {
    const k = heap[0], lk = heap.pop(), lf = hf.pop(), n = heap.length;
    if (n) { let i = 0; for (;;) { let c = 2 * i + 1; if (c >= n) break; if (c + 1 < n && hf[c + 1] < hf[c]) c++; if (hf[c] >= lf) break; heap[i] = heap[c]; hf[i] = hf[c]; i = c; } heap[i] = lk; hf[i] = lf; }
    return k;
  }
  // A path as a flat array [x,z,x,z...] ending at the free point nearest to the target; null if there is none.
  function path(ax, az, bx, bz) {
    const A = nearestFree(ax, az), B = nearestFree(bx, bz);
    const s = cell(A.x, A.z), e = cell(B.x, B.z), ex = e % W, ez = (e / W) | 0;
    if (s === e || straight(A.x, A.z, B.x, B.z) < Math.hypot(A.x - B.x, A.z - B.z) * 1.15) return [B.x, B.z];
    stamp++; heap.length = 0; hf.length = 0;
    g[s] = 0; mark[s] = stamp; from[s] = -1; push(s, 0);
    while (heap.length) {
      const k = pop(); if (done[k] === stamp) continue; done[k] = stamp;
      if (k === e) break;
      const kx = k % W, kz = (k / W) | 0;
      for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dz) continue;
        const nx = kx + dx, nz = kz + dz; if (nx < 0 || nz < 0 || nx >= W || nz >= H) continue;
        const n = nz * W + nx; if (!cost[n] || done[n] === stamp) continue;
        if (dx && dz && (!cost[kz * W + nx] || !cost[nz * W + kx])) continue;
        const ng = g[k] + (dx && dz ? DIAG : 1) * (cost[n] + cost[k]) / 2;
        if (mark[n] === stamp && ng >= g[n]) continue;
        mark[n] = stamp; g[n] = ng; from[n] = k;
        const hx = Math.abs(nx - ex), hz = Math.abs(nz - ez);
        push(n, ng + Math.max(hx, hz) + 0.414 * Math.min(hx, hz));
      }
    }
    if (done[e] !== stamp) return null;
    const pts = []; for (let k = e; k >= 0; k = from[k]) pts.push([k % W + X0, ((k / W) | 0) + Z0, g[k]]);
    pts.reverse(); pts[0][0] = A.x; pts[0][1] = A.z; pts[pts.length - 1][0] = B.x; pts[pts.length - 1][1] = B.z;
    const out = []; let i = 0;
    while (i < pts.length - 1) {
      let j = Math.min(pts.length - 1, i + 40);
      for (; j > i + 1; j--) if (straight(pts[i][0], pts[i][1], pts[j][0], pts[j][1]) <= (pts[j][2] - pts[i][2]) * 1.03 + 0.1) break;
      out.push(pts[j][0], pts[j][1]); i = j;
    }
    return out.length ? out : [B.x, B.z];
  }
  return { free, onRoad, nearestFree, path, straight, ringDist, rebuild: build, BODY };
}
