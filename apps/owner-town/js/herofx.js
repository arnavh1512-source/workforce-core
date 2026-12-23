// Pooled effects for the stars' signature moves, all made of soft glowing light: aura, lifting stones, a sweep of light,
// a swirl of shadow and stars, and after-images.
import * as THREE from 'three';

function glow(inner = 0.0) {
  const n = 64, d = new Uint8Array(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const q = Math.max(0, 1 - Math.hypot(x + 0.5 - n / 2, y + 0.5 - n / 2) / (n / 2)); d.set([255, 255, 255, Math.round(255 * Math.min(1, q ** 1.7 + inner * q))], (y * n + x) * 4); }
  const t = new THREE.DataTexture(d, n, n); t.magFilter = t.minFilter = THREE.LinearFilter; t.needsUpdate = true; return t;
}

export function createHeroFx(scene) {
  const all = [], soft = glow(), core = glow(0.6);
  const sprite = (color, map = soft, add = true) => new THREE.Sprite(new THREE.SpriteMaterial({ map, color, transparent: true, depthWrite: false, blending: add ? THREE.AdditiveBlending : THREE.NormalBlending, toneMapped: false }));
  const pool = (count, build) => { const list = []; let i = 0; return () => { let e = list.find((x) => !x.used); if (!e && list.length < count) { const g = new THREE.Group(); build(g); scene.add(g); e = { g }; list.push(e); all.push(e); } e ||= list[i++ % list.length]; e.used = true; e.g.visible = true; return e.g; }; };
  const many = (g, n, fn) => { for (let i = 0; i < n; i++) g.add(fn(i)); };
  const aura = pool(3, (g) => many(g, 18, (i) => sprite('#ffd23d', i ? soft : core)));
  const rock = new THREE.DodecahedronGeometry(0.22, 1), stone = new THREE.MeshLambertMaterial({ color: '#b4a58f' });
  const stones = pool(2, (g) => many(g, 9, () => new THREE.Mesh(rock, stone)));
  const slash = pool(2, (g) => many(g, 22, (i) => sprite(i % 3 ? '#bfefff' : '#ffffff')));
  const swirl = pool(3, (g) => many(g, 40, (i) => (i % 3 ? sprite(i % 2 ? '#3a1d68' : '#170f36', soft, false) : sprite('#d9c8ff', core))));
  const ghosts = pool(2, (g) => many(g, 9, () => sprite('#7fb8ff')));
  return {
    /** Everything not asked for again this frame goes away. */
    begin() { for (const e of all) { e.used = false; e.g.visible = false; } },
    aura(p, color, k, t) {
      const g = aura(); g.position.copy(p);
      g.children.forEach((m, i) => { m.material.color.set(color); if (i === 0) { m.position.set(0, 1.9, 0); m.scale.set(5.2 * k + 0.01, 6 * k + 0.01, 1); m.material.opacity = 0.5 * k; return; } const a = i / 17 * Math.PI * 2 + t * 1.6, u = (t * 1.5 + i * 0.37) % 1, r = 1.35 - u * 0.5; m.position.set(Math.cos(a) * r, 0.3 + u * 3.8, Math.sin(a) * r * 0.7); m.scale.set(1.1 * k * (1 - u) + 0.01, 1.9 * k * (1 - u * 0.6) + 0.01, 1); m.material.opacity = 0.7 * k * (1 - u); });
    },
    stones(p, k, t) { const g = stones(); g.position.copy(p); g.children.forEach((m, i) => { const a = i * 2.4, r = 1.8 + (i % 3) * 0.4; m.position.set(Math.cos(a) * r, 0.1 + k * (0.6 + (i % 4) * 0.45) + Math.sin(t * 5 + i) * 0.1, Math.sin(a) * r * 0.7); m.rotation.set(t * 2 + i, t + i, 0); m.scale.setScalar(k > 0.02 ? 0.6 + (i % 3) * 0.3 : 0.01); }); },
    slash(p, ry, u) { const g = slash(), v = Math.min(1, u); g.position.set(p.x + Math.sin(ry) * 1.1, p.y + 2, p.z + Math.cos(ry) * 1.1); g.rotation.set(0, ry, 0); g.children.forEach((m, i) => { const q = i / 21, a = -0.4 + q * 3.6 * v, r = 2.4; m.position.set(Math.cos(a) * r, Math.sin(a) * r * 0.8, 0); m.scale.setScalar(0.25 + q * 1.1); m.material.opacity = Math.sin(v * Math.PI) * q; }); },
    swirl(p, k, t) { const g = swirl(); g.position.copy(p); g.children.forEach((m, i) => { const u = i / 40, a = u * 17 + t * 6, r = (0.6 + 1.4 * Math.sin(u * Math.PI)) * (1.5 - k * 0.6), s = Math.max(0.01, Math.sin(k * Math.PI)); m.position.set(Math.cos(a) * r, u * 4.6 * Math.min(1, k * 1.6), Math.sin(a) * r * 0.8); m.scale.setScalar(s * (i % 3 ? 1.5 : 0.55)); m.material.opacity = i % 3 ? 0.55 * s : s; }); },
    ghosts(p, dx, dz, color, k) { const g = ghosts(); g.position.copy(p); g.children.forEach((m, i) => { const c = (i / 3) | 0; m.material.color.set(color); m.position.set(-dx * (c + 1) * 1.2, 0.7 + (i % 3) * 0.9, -dz * (c + 1) * 1.2); m.scale.set(1.8, 1.8, 1); m.material.opacity = (0.34 - c * 0.09) * k; }); },
  };
}
