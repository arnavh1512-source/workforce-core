// Bursts, jets and call lines. Two instanced meshes, fixed pools.
import * as THREE from 'three';
import { U } from './build.js';

const TILES = { soft: 0, square: 1, heart: 2, note: 3, star: 4, puff: 5, drop: 6, dot: 7 };
function atlas() {
  const c = document.createElement('canvas'); c.width = 512; c.height = 256; const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.strokeStyle = '#fff'; g.lineJoin = 'round';
  const at = (i, f) => { g.save(); g.translate((i % 4) * 128 + 64, (i >> 2) * 128 + 64); f(); g.restore(); };
  const radial = (stops) => { const r = g.createRadialGradient(0, 0, 0, 0, 0, 60); stops.forEach(([o, a]) => r.addColorStop(o, `rgba(255,255,255,${a})`)); g.fillStyle = r; g.fillRect(-64, -64, 128, 128); };
  at(0, () => radial([[0, 1], [0.3, 0.6], [1, 0]]));
  at(1, () => { g.beginPath(); g.roundRect(-40, -28, 80, 56, 10); g.fill(); });
  at(2, () => { g.beginPath(); g.moveTo(0, 48); g.bezierCurveTo(-70, 2, -52, -50, -22, -46); g.bezierCurveTo(-8, -44, 0, -32, 0, -24); g.bezierCurveTo(0, -32, 8, -44, 22, -46); g.bezierCurveTo(52, -50, 70, 2, 0, 48); g.fill(); });
  at(3, () => { g.beginPath(); g.ellipse(-14, 32, 20, 15, -0.3, 0, 7); g.fill(); g.lineWidth = 9; g.beginPath(); g.moveTo(3, 28); g.lineTo(3, -40); g.quadraticCurveTo(32, -30, 28, -2); g.stroke(); });
  at(4, () => { g.beginPath(); for (let i = 0; i < 8; i++) { const a = i / 8 * Math.PI * 2, r = i % 2 ? 15 : 54; g[i ? 'lineTo' : 'moveTo'](Math.sin(a) * r, -Math.cos(a) * r); } g.closePath(); g.fill(); });
  at(5, () => { radial([[0, 0.95], [0.55, 0.85], [0.8, 0.35], [1, 0]]); });
  at(6, () => { g.beginPath(); g.moveTo(0, -46); g.bezierCurveTo(12, -16, 30, 2, 30, 20); g.arc(0, 20, 30, 0, Math.PI); g.bezierCurveTo(-30, 2, -12, -16, 0, -46); g.fill(); });
  at(7, () => { g.beginPath(); g.arc(0, 0, 50, 0, 7); g.fill(); });
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.NoColorSpace; t.anisotropy = 2; return t;
}

const CONF = ['#ff5f6d', '#ffc83d', '#4cc9a6', '#4aa8ff', '#ff8fc0', '#ffffff'].map((c) => new THREE.Color(c));
const COL = { dust: new THREE.Color('#f0dfc0'), spark: new THREE.Color('#ffe27a'), water: new THREE.Color('#bfeaff'), heart: new THREE.Color('#ff5f7d'), white: new THREE.Color('#ffffff'), fire: new THREE.Color('#ffb63d'), smoke: new THREE.Color('#f2f4fa') };
const NOTE = ['#ff6b5e', '#4aa8ff', '#ffb300', '#c86be0'].map((c) => new THREE.Color(c));

export function createEffects(scene, { mobile = false } = {}) {
  const N = mobile ? 420 : 720;
  const g = new THREE.InstancedBufferGeometry(); const q = new THREE.PlaneGeometry(1, 1);
  g.index = q.index; g.setAttribute('position', q.attributes.position); g.setAttribute('uv', q.attributes.uv);
  const A = new Float32Array(N * 4), Bt = new Float32Array(N * 4), C = new Float32Array(N * 4);
  const aA = new THREE.InstancedBufferAttribute(A, 4), aB = new THREE.InstancedBufferAttribute(Bt, 4), aC = new THREE.InstancedBufferAttribute(C, 4);
  for (const a of [aA, aB, aC]) a.setUsage(THREE.DynamicDrawUsage);
  g.setAttribute('iA', aA); g.setAttribute('iB', aB); g.setAttribute('iC', aC); g.instanceCount = 0;
  const mat = new THREE.ShaderMaterial({
    transparent: true, depthWrite: false, fog: false,
    uniforms: { map: { value: atlas() }, uNight: U.uNight },
    vertexShader: `attribute vec4 iA, iB, iC; varying vec2 vUv; varying vec4 vC; varying float vL;
      void main(){ vec4 mv = viewMatrix * vec4(iA.xyz, 1.0); float c = cos(iB.x), s = sin(iB.x);
      vec2 p = position.xy * iA.w * vec2(iB.z, 1.0); mv.xy += vec2(c*p.x - s*p.y, s*p.x + c*p.y);
      vUv = (uv + vec2(mod(iB.y, 4.0), 1.0 - floor(iB.y / 4.0))) * vec2(0.25, 0.5); vC = iC; vL = iB.w; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform sampler2D map; uniform float uNight; varying vec2 vUv; varying vec4 vC; varying float vL;
      void main(){ float a = texture2D(map, vUv).a * vC.a; if (a < 0.01) discard;
      gl_FragColor = vec4(vC.rgb * mix(1.0, mix(0.5, 1.0, vL), uNight), a); 
      #include <colorspace_fragment>
      }`,
  });
  const mesh = new THREE.Mesh(g, mat); mesh.frustumCulled = false; mesh.renderOrder = 20; scene.add(mesh);
  const P = Array.from({ length: N }, () => ({ life: 0, max: 1, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, g: 0, drag: 0, s0: 1, s1: 1, rot: 0, vr: 0, tile: 0, flip: 0, lit: 0, a: 1, c: CONF[0], floor: false }));
  let head = 0;
  const R = (a, b) => a + Math.random() * (b - a);
  function put(x, y, z, vx, vy, vz, life, s0, s1, tile, c, gr = 0, drag = 0, lit = 0, a = 1) {
    const p = P[head]; head = (head + 1) % N;
    p.x = x; p.y = y; p.z = z; p.vx = vx; p.vy = vy; p.vz = vz; p.life = p.max = life; p.s0 = s0; p.s1 = s1; p.tile = tile; p.c = c; p.g = gr; p.drag = drag; p.lit = lit; p.a = a;
    p.rot = 0; p.vr = 0; p.flip = 0; p.floor = false; return p;
  }
  function burst(pos, kind) {
    const { x, y, z } = pos; let i, p, a, v;
    switch (kind) {
      case 'confetti':
        for (i = 0; i < 46; i++) { a = R(0, 6.28); v = R(1, 4.6); p = put(x, y, z, Math.cos(a) * v, R(4, 9.5), Math.sin(a) * v, R(1.7, 3), R(0.2, 0.34), 0.2, TILES.square, CONF[i % CONF.length], -8, 1.5, 0.3); p.rot = R(0, 6); p.vr = R(-6, 6); p.flip = R(5, 14); p.floor = true; } break;
      case 'sparkle':
        for (i = 0; i < 13; i++) { a = R(0, 6.28); v = R(0.8, 2.6); p = put(x + Math.cos(a) * 0.3, y + R(-0.3, 0.5), z + Math.sin(a) * 0.3, Math.cos(a) * v, R(0.4, 2.8), Math.sin(a) * v, R(0.5, 1.05), R(0.3, 0.6), 0, TILES.star, i % 3 ? COL.spark : COL.white, -1, 2, 1); p.vr = R(-3, 3); } break;
      case 'splash':
        for (i = 0; i < 18; i++) { a = R(0, 6.28); v = R(0.6, 2.4); put(x, y, z, Math.cos(a) * v, R(2, 5), Math.sin(a) * v, R(0.45, 0.85), R(0.14, 0.28), 0.08, TILES.drop, COL.water, -11, 0.3); }
        for (i = 0; i < 5; i++) put(x + R(-0.4, 0.4), y + 0.1, z + R(-0.4, 0.4), 0, 0.5, 0, 0.5, 0.5, 1.2, TILES.puff, COL.white, 0, 0, 0, 0.5); break;
      case 'hearts':
        for (i = 0; i < 6; i++) { p = put(x + R(-0.5, 0.5), y + R(0, 0.4), z + R(-0.3, 0.3), R(-0.3, 0.3), R(1, 1.8), 0, R(1, 1.7), R(0.34, 0.6), 0.2, TILES.heart, COL.heart, 0, 0.4, 0.7); p.rot = R(-0.35, 0.35); p.vr = R(-0.6, 0.6); } break;
      case 'notes':
        for (i = 0; i < 3; i++) { p = put(x + R(-0.7, 0.7), y + R(0, 0.4), z + R(-0.3, 0.3), R(-0.5, 0.5), R(0.9, 1.6), 0, R(1.1, 1.8), R(0.5, 0.72), 0.4, TILES.note, NOTE[(Math.random() * 4) | 0], 0, 0.3, 0.7); p.rot = R(-0.3, 0.3); p.vr = R(-0.7, 0.7); } break;
      default: // dust
        for (i = 0; i < 6; i++) { a = R(0, 6.28); v = R(0.5, 1.5); put(x + Math.cos(a) * 0.2, y + 0.12, z + Math.sin(a) * 0.2, Math.cos(a) * v, R(0.2, 0.7), Math.sin(a) * v, R(0.35, 0.65), R(0.24, 0.4), R(0.5, 0.8), TILES.puff, COL.dust, 0, 3, 0, 0.6); }
    }
  }
  function jet(pos) {
    if (Math.random() > 0.55) return;
    put(pos.x + R(-0.15, 0.15), pos.y, pos.z + R(-0.15, 0.15), R(-0.3, 0.3), R(-3, -1.6), R(-0.3, 0.3), R(0.5, 0.9), 0.26, R(0.7, 1.1), TILES.puff, Math.random() < 0.35 ? COL.fire : COL.smoke, 1.4, 1.5, 0.4, 0.55);
  }

  // --- call lines: dots that travel from the caller to the called ---
  const LN = mobile ? 6 : 10, DOTS = 34;
  const dots = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 10, 7), new THREE.MeshBasicMaterial({ toneMapped: false }), LN * DOTS);
  dots.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(LN * DOTS * 3), 3);
  dots.count = 0; dots.frustumCulled = false; dots.castShadow = false; scene.add(dots);
  const links = Array.from({ length: LN }, () => ({ on: false, w: 0, a: null, b: null, t: 0, col: new THREE.Color(), pa: new THREE.Vector3(), pb: new THREE.Vector3(), id: 0 }));
  const va = new THREE.Vector3(), vb = new THREE.Vector3(), M = dots.instanceMatrix.array;
  let serial = 0;
  function link(getA, getB, color = '#ff6b5e') {
    let l = links.find((k) => !k.on && k.w <= 0.01) || links.find((k) => !k.on);
    if (!l) { l = links.reduce((m, k) => k.id < m.id ? k : m); }
    l.on = true; l.w = 0; l.t = 0; l.a = getA; l.b = getB; l.col.set(color); l.id = ++serial; const id = l.id;
    return { end() { if (l.id === id) l.on = false; }, get active() { return l.id === id && l.on; } };
  }
  function read(fn, tmp, out) { if (!fn) return; const r = typeof fn === 'function' ? fn(tmp) : fn; const v = r && r.x !== undefined ? r : tmp; out.set(v.x, v.y, v.z); }

  function update(dt, time, camera) {
    let n = 0;
    for (let i = 0; i < N; i++) {
      const p = P[i]; if (p.life <= 0) continue; p.life -= dt; if (p.life <= 0) continue;
      const d = Math.max(0, 1 - p.drag * dt); p.vx *= d; p.vz *= d; p.vy = p.vy * (p.g < 0 ? Math.max(0, 1 - p.drag * 0.6 * dt) : d) + p.g * dt;
      p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt; p.rot += p.vr * dt;
      if (p.floor && p.y < 0.08) { p.y = 0.08; p.vx = p.vz = p.vr = 0; p.vy = 0; p.flip = 0; }
      const k = 1 - p.life / p.max, j = n * 4, grow = Math.min(1, k * 9);
      A[j] = p.x; A[j + 1] = p.y; A[j + 2] = p.z; A[j + 3] = (p.s0 + (p.s1 - p.s0) * k) * (0.3 + 0.7 * grow);
      Bt[j] = p.rot; Bt[j + 1] = p.tile; Bt[j + 2] = p.flip ? 0.25 + 0.75 * Math.abs(Math.cos(p.life * p.flip)) : 1; Bt[j + 3] = p.lit;
      C[j] = p.c.r; C[j + 1] = p.c.g; C[j + 2] = p.c.b; C[j + 3] = p.a * Math.min(1, (1 - k) * 3.2); n++;
    }
    g.instanceCount = n; mesh.visible = n > 0;
    if (n) for (const a of [aA, aB, aC]) { a.clearUpdateRanges(); a.addUpdateRange(0, n * 4); a.needsUpdate = true; }

    let m = 0; const IC = dots.instanceColor.array;
    for (const l of links) {
      l.w += ((l.on ? 1 : 0) - l.w) * (1 - Math.exp(-(l.on ? 5 : 9) * dt)); if (!l.on && l.w < 0.01) { l.w = 0; l.a = l.b = null; continue; }
      l.t += dt; read(l.a, va, l.pa); read(l.b, vb, l.pb);
      const big = camera ? Math.min(2.7, Math.max(1, Math.hypot(camera.position.x - (l.pa.x + l.pb.x) / 2, camera.position.y - 3, camera.position.z - (l.pa.z + l.pb.z) / 2) / 38)) : 1; // stays readable from far away
      const { pa, pb } = l, dist = Math.hypot(pa.x - pb.x, pa.z - pb.z), h = 1.6 + dist * 0.2, reach = Math.min(1, l.t * 2.2);
      for (let i = 0; i < DOTS; i++) {
        const u = ((i / DOTS + l.t * 0.16) % 1); if (u > reach) continue;
        const wv = (u * 3 - l.t * 1.5) % 1, wave = Math.max(0, 1 - Math.abs(((wv + 1) % 1) - 0.5) * 5); // bright packets run to the called one
        const ends = Math.min(1, u * 7, (1 - u) * 7), s = (0.1 + wave * 0.17) * ends * l.w * big;
        const y = pa.y + (pb.y - pa.y) * u + 0.85 + 4 * h * u * (1 - u) + Math.sin(u * 14 - time * 5) * 0.08, o = m * 16;
        M[o] = s; M[o + 5] = s; M[o + 10] = s; M[o + 15] = 1; M[o + 1] = M[o + 2] = M[o + 3] = M[o + 4] = M[o + 6] = M[o + 7] = M[o + 8] = M[o + 9] = M[o + 11] = 0;
        M[o + 12] = pa.x + (pb.x - pa.x) * u; M[o + 13] = y; M[o + 14] = pa.z + (pb.z - pa.z) * u;
        const w = wave * 0.45, c = m * 3; IC[c] = l.col.r + (1 - l.col.r) * w; IC[c + 1] = l.col.g + (1 - l.col.g) * w; IC[c + 2] = l.col.b + (1 - l.col.b) * w; m++;
      }
    }
    dots.count = m; dots.visible = m > 0; if (m) { dots.instanceMatrix.needsUpdate = true; dots.instanceColor.needsUpdate = true; }
  }
  return { burst, jet, link, links, update, alive: () => P.reduce((a, p) => a + (p.life > 0), 0) };
}
