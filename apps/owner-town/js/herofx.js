// Pooled effects for the stars' signature moves: aura, lifting stones, a slash, a swirl of stars and after-images.
import * as THREE from 'three';

const additive = (color, opacity) => new THREE.MeshBasicMaterial({ color, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });

export function createHeroFx(scene) {
  const all = [];
  const make = (build) => { const g = new THREE.Group(); build(g); g.visible = false; scene.add(g); const e = { g, used: false }; all.push(e); return e; };
  const pool = (build) => { const list = [make(build), make(build), make(build)]; let i = 0; return () => { const e = list.find((x) => !x.used) || list[i++ % list.length]; e.used = true; e.g.visible = true; return e.g; }; };
  const flame = new THREE.ConeGeometry(0.42, 1.7, 7, 1, true);
  const aura = pool((g) => { for (let i = 0; i < 14; i++) g.add(new THREE.Mesh(flame, additive('#ffd23d', 0.5))); const ring = new THREE.Mesh(new THREE.TorusGeometry(1.9, 0.16, 6, 36), additive('#ffd23d', 0.8)); ring.rotation.x = Math.PI / 2; g.add(ring); });
  const rock = new THREE.DodecahedronGeometry(0.24, 0), stone = new THREE.MeshBasicMaterial({ color: '#8d82a8' });
  const stones = pool((g) => { for (let i = 0; i < 9; i++) g.add(new THREE.Mesh(rock, stone)); });
  const slash = pool((g) => { g.add(new THREE.Mesh(new THREE.RingGeometry(2.1, 3.1, 28, 1, -0.3, Math.PI * 1.15), additive('#bfefff', 0.9))); g.add(new THREE.Mesh(new THREE.RingGeometry(2.7, 2.95, 28, 1, -0.3, Math.PI * 1.15), additive('#ffffff', 1))); });
  const shard = new THREE.OctahedronGeometry(0.22, 0);
  const swirl = pool((g) => { for (let i = 0; i < 44; i++) g.add(new THREE.Mesh(shard, i % 3 ? new THREE.MeshBasicMaterial({ color: i % 2 ? '#4b2a7a' : '#1d1240', transparent: true, opacity: 0.9 }) : additive('#cdb8ff', 1))); });
  const ghost = new THREE.CapsuleGeometry(0.75, 1.9, 4, 10);
  const ghosts = pool((g) => { for (let i = 0; i < 3; i++) g.add(new THREE.Mesh(ghost, additive('#7fb8ff', 0.38 - i * 0.1))); });
  return {
    /** Everything not asked for again this frame goes away. */
    begin() { for (const e of all) { e.used = false; e.g.visible = false; } },
    aura(p, color, k, t) {
      const g = aura(); g.position.copy(p);
      g.children.forEach((m, i) => { m.material.color.set(color); if (i === 14) { m.position.y = 0.15; m.scale.setScalar(0.4 + k * 0.8 + Math.sin(t * 9) * 0.06); m.material.opacity = 0.8 * k; return; } const a = i / 14 * Math.PI * 2 + t * 2, u = (t * 2.2 + i * 0.37) % 1, r = 1.45 - u * 0.5; m.position.set(Math.cos(a) * r, 0.5 + u * 3.6, Math.sin(a) * r * 0.7); m.scale.set(k * (1 - u * 0.5), k * (0.8 + u), k * (1 - u * 0.5)); m.material.opacity = 0.55 * k * (1 - u); });
    },
    stones(p, k, t) { const g = stones(); g.position.copy(p); g.children.forEach((m, i) => { const a = i * 2.4, r = 2 + (i % 3) * 0.5; m.position.set(Math.cos(a) * r, 0.1 + k * (0.7 + (i % 4) * 0.55) + Math.sin(t * 5 + i) * 0.1, Math.sin(a) * r * 0.7); m.rotation.set(t * 2 + i, t + i, 0); m.scale.setScalar(k > 0.02 ? 0.6 + (i % 3) * 0.35 : 0.01); }); },
    slash(p, ry, u) { const g = slash(); g.position.set(p.x, p.y + 2.4, p.z); g.rotation.set(0, ry, 1.2 - u * 3.2); g.translateZ(1.2); g.scale.setScalar(0.6 + u * 0.8); g.children.forEach((m) => { m.material.opacity = Math.sin(Math.min(1, u) * Math.PI); }); },
    swirl(p, k, t) { const g = swirl(); g.position.copy(p); g.children.forEach((m, i) => { const u = i / 44, a = u * 17 + t * 6, r = (0.7 + 1.6 * Math.sin(u * Math.PI)) * (1.6 - k * 0.6); m.position.set(Math.cos(a) * r, u * 5 * Math.min(1, k * 1.6), Math.sin(a) * r * 0.8); m.rotation.set(a, t * 3, 0); m.scale.setScalar(Math.max(0.01, Math.sin(k * Math.PI)) * (i % 3 ? 1.5 : 0.8)); }); },
    ghosts(p, dx, dz, color, k) { const g = ghosts(); g.position.copy(p); g.children.forEach((m, i) => { m.material.color.set(color); m.position.set(-dx * (i + 1) * 1.3, 1.9, -dz * (i + 1) * 1.3); m.material.opacity = (0.4 - i * 0.11) * k; }); },
  };
}
