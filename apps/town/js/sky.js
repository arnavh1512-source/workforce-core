// Time of day: sky dome, sun, moon, stars, clouds, birds, balloon, sea, boat, fireflies, key light.
import * as THREE from 'three';
import { U, Kit, toy, toyMaterial, ball, rbox, cyl, cone, lathe, torus, puck, rng, clamp, lerp, smooth } from './build.js';

export const ISLAND = { x: 0, z: 11, hx: 74, hz: 77 };
/** Island edge: 1 on the shore, less inside. Same formula as in the sea shader. */
export function islandEdge(a) { // point on the shore at angle a
  const c = Math.cos(a), s = Math.sin(a), k = 1 / Math.pow(c ** 4 + s ** 4, 0.25) * (1 + 0.018 * Math.sin(a * 5 + 1) + 0.012 * Math.sin(a * 9));
  return [ISLAND.x + c * k * ISLAND.hx, ISLAND.z + s * k * ISLAND.hz];
}

// hour, zenith, horizon, key light, strength, hemi sky, hemi ground, strength, sea deep, sea shallow, night 0..1, stars
const KEYS = [
  [0, '#0f1c4d', '#34508f', '#9db8ff', 1.05, '#7088d8', '#3a4a78', 1.5, '#122c62', '#2f6fa6', 1, 1],
  [4.6, '#142457', '#4a5d9c', '#9db8ff', 0.95, '#7088d8', '#3f4a78', 1.45, '#14306a', '#3373a8', 1, 1],
  [5.6, '#3f5aa8', '#f2a08e', '#ffb9a0', 0.15, '#a9a0d8', '#75627e', 1.75, '#3a62a0', '#6fb0c4', 0.6, 0.35],
  [6.6, '#6fa3e6', '#ffd0ae', '#ffcaa0', 2.0, '#cfd6ff', '#a58c86', 1.7, '#4a93c8', '#8fd6d0', 0.12, 0],
  [8.5, '#4aa6f2', '#cdeefc', '#fff0d2', 2.9, '#d8ecff', '#a8b48a', 1.75, '#2f9fdc', '#7fe3dc', 0, 0],
  [12, '#389cf2', '#c2ebff', '#fff6e2', 3.1, '#dcf0ff', '#a9b88c', 1.75, '#2a9ade', '#7ce6de', 0, 0],
  [15.5, '#4aa3ee', '#d2ecfa', '#fff0cf', 3.0, '#dcecff', '#b0b088', 1.7, '#2f9bd8', '#80e0d8', 0, 0],
  [17.3, '#6da4e2', '#ffe0ae', '#ffd08a', 3.0, '#e6dcf2', '#b89a7c', 1.55, '#4a93c6', '#a0d8c4', 0.05, 0],
  [18.5, '#6c80cc', '#ffb48a', '#ffa066', 2.7, '#dcc6e6', '#a88480', 1.95, '#5b86c0', '#a9c6cc', 0.36, 0.05],
  [19.3, '#4a5fb0', '#f28e88', '#ff9478', 0.2, '#a898dc', '#6e5f86', 1.8, '#46609f', '#a98cae', 0.78, 0.35],
  [20.4, '#1f3274', '#6470b0', '#9db8ff', 0.8, '#7c8cd8', '#46507e', 1.6, '#1c3a78', '#3f7fb2', 1, 0.9],
  [24, '#0f1c4d', '#34508f', '#9db8ff', 1.05, '#7088d8', '#3a4a78', 1.5, '#122c62', '#2f6fa6', 1, 1],
].map((k) => k.map((v) => typeof v === 'string' ? new THREE.Color(v) : v));

export function createSky(scene, camera, { mobile = false, hill = false } = {}) { // hill: a town on land, with no sea
  const st = { top: new THREE.Color(), hor: new THREE.Color(), key: new THREE.Color(), keyI: 1, hs: new THREE.Color(), hg: new THREE.Color(), hI: 1, deep: new THREE.Color(), shal: new THREE.Color(), night: 0, stars: 0 };
  const hemi = new THREE.HemisphereLight('#fff', '#888', 1); scene.add(hemi);
  const sun = new THREE.DirectionalLight('#fff', 3); sun.castShadow = true; const S = mobile ? 1024 : 2048; sun.shadow.mapSize.set(S, S); sun.shadow.bias = -0.0006; sun.shadow.normalBias = 0.05; sun.shadow.radius = mobile ? 2 : 3.2; sun.shadow.intensity = 0.82;
  scene.add(sun, sun.target);
  scene.fog = new THREE.Fog('#cfeaff', 150, 420);

  // dome
  const domeU = { top: { value: st.top }, hor: { value: st.hor }, sunD: { value: new THREE.Vector3() }, moonD: { value: new THREE.Vector3() }, key: { value: st.key }, night: U.uNight, sunV: { value: 1 } };
  const dome = new THREE.Mesh(new THREE.SphereGeometry(1, 32, 20), new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false, uniforms: domeU,
    vertexShader: 'varying vec3 vD; void main(){ vD = position; vec4 p = projectionMatrix * vec4(mat3(viewMatrix) * position * 100.0, 1.0); gl_Position = p; }',
    fragmentShader: `varying vec3 vD; uniform vec3 top, hor, sunD, moonD, key; uniform float night, sunV;
      void main(){ vec3 d = normalize(vD); float h = max(d.y, 0.0); vec3 c = mix(hor, top, 1.0 - pow(1.0 - h, 3.2));
      float s = max(dot(d, sunD), 0.0); c += key * sunV * (0.28 * pow(s, 10.0) + 0.35 * pow(s, 90.0)); c = mix(c, vec3(1.0, 0.96, 0.8), sunV * smoothstep(0.9981, 0.9986, s));
      float m = max(dot(d, moonD), 0.0); c += vec3(0.5, 0.6, 1.0) * night * (0.12 * pow(m, 24.0) + 0.2 * pow(m, 200.0));
      vec3 q = normalize(moonD + vec3(0.024, 0.012, 0.0)); float disc = smoothstep(0.9984, 0.9988, m); float cut = smoothstep(0.9984, 0.9989, dot(d, q));
      c = mix(c, vec3(1.0, 0.97, 0.86), night * disc * (1.0 - 0.9 * cut));
      gl_FragColor = vec4(c, 1.0);
      #include <colorspace_fragment>
      }`,
  })); dome.renderOrder = -10; dome.frustumCulled = false; scene.add(dome);

  // stars
  const rnd = rng(7), SN = 420, sp = new Float32Array(SN * 3), ss = new Float32Array(SN);
  for (let i = 0; i < SN; i++) { const a = rnd() * 6.283, y = Math.pow(rnd(), 1.4) * 0.95 + 0.02, r = Math.sqrt(1 - y * y); sp.set([Math.cos(a) * r, y, Math.sin(a) * r], i * 3); ss[i] = 1.2 + rnd() * rnd() * 3.4; }
  const sg = new THREE.BufferGeometry(); sg.setAttribute('position', new THREE.BufferAttribute(sp, 3)); sg.setAttribute('sz', new THREE.BufferAttribute(ss, 1));
  const starM = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: THREE.AdditiveBlending, uniforms: { uTime: U.uTime, a: { value: 0 } },
    vertexShader: 'attribute float sz; uniform float uTime; varying float v; void main(){ v = 0.6 + 0.4 * sin(uTime * (0.7 + sz * 0.5) + position.x * 90.0); gl_Position = projectionMatrix * vec4(mat3(viewMatrix) * position * 100.0, 1.0); gl_PointSize = sz * 1.6; }',
    fragmentShader: 'uniform float a; varying float v; void main(){ float d = length(gl_PointCoord - 0.5); gl_FragColor = vec4(1.0, 0.97, 0.88, a * v * smoothstep(0.5, 0.1, d)); }' });
  const stars = new THREE.Points(sg, starM); stars.frustumCulled = false; stars.renderOrder = -9; scene.add(stars);

  // sea
  const seaU = { uTime: U.uTime, deep: { value: st.deep }, shal: { value: st.shal }, hor: { value: st.hor }, key: { value: st.key }, night: U.uNight, sunD: domeU.sunD, moonD: domeU.moonD, fogR: { value: new THREE.Vector2(200, 480) }, isl: { value: new THREE.Vector4(ISLAND.x, ISLAND.z, ISLAND.hx, ISLAND.hz) }, sunV: domeU.sunV };
  const sea = new THREE.Mesh(new THREE.CircleGeometry(620, 48).rotateX(-Math.PI / 2), new THREE.ShaderMaterial({
    uniforms: seaU,
    vertexShader: 'varying vec3 w; void main(){ vec4 p = modelMatrix * vec4(position,1.0); w = p.xyz; gl_Position = projectionMatrix * viewMatrix * p; }',
    fragmentShader: `varying vec3 w; uniform float uTime, night, sunV; uniform vec3 deep, shal, hor, key, sunD, moonD; uniform vec4 isl; uniform vec2 fogR;
      float wave(vec2 p){ p += 3.0*vec2(sin(p.y*0.061+uTime*0.11), sin(p.x*0.053-uTime*0.09)) + 1.3*vec2(sin(p.y*0.173), sin(p.x*0.157)); return sin(p.x*0.12+p.y*0.05+uTime*0.4)*sin(p.y*0.23-uTime*0.42) + 0.6*sin(p.x*0.07-p.y*0.19+uTime*0.33); }
      void main(){ vec2 p = (w.xz - isl.xy) / isl.zw; float a = atan(p.y, p.x); float e = pow(pow(abs(p.x),4.0)+pow(abs(p.y),4.0),0.25) / (1.0+0.018*sin(a*5.0+1.0)+0.012*sin(a*9.0));
      float d = (e - 1.0) * 62.0; float wv = wave(w.xz);
      vec3 c = mix(shal, deep, smoothstep(0.0, 34.0, d + wv * 2.0));
      float far = distance(cameraPosition, w); float fine = 1.0 - smoothstep(60.0, 260.0, far); c += (0.02 + 0.03*fine) * smoothstep(0.7, 1.3, wave(w.xz * 1.7 + 7.0));
      float f1 = 1.0 - smoothstep(0.0, 1.1, abs(d - 1.1 - 0.6*sin(uTime*0.7) - 0.35*sin(a*34.0+uTime*0.6) ));
      float f2 = 1.0 - smoothstep(0.0, 0.5, abs(d - 4.6 - 1.2*sin(uTime*0.5+a*3.0) - 0.4*sin(a*26.0-uTime*0.5)));
      vec3 foam = mix(vec3(1.0), vec3(0.55,0.68,0.95), night); c = mix(c, foam, clamp(f1*0.85 + f2*0.4*smoothstep(-0.2,0.6,sin(a*22.0+uTime*0.2)), 0.0, 1.0)*0.8);
      vec3 V = normalize(cameraPosition - w); float w1 = wave(w.xz*1.3), w2 = wave(w.zx*1.9+31.0); vec3 n = normalize(vec3(0.05*w1, 1.0, 0.07*w2));
      vec3 r = reflect(-V, n); float fres = pow(1.0 - max(V.y,0.0), 3.0); c = mix(c, hor, fres * 0.55);
      c += key * sunV * pow(max(dot(r, sunD),0.0), 60.0) * 0.16 * (0.7+0.5*w1) + vec3(0.7,0.8,1.0) * night * pow(max(dot(r, moonD),0.0), 40.0) * (0.06 + 0.2*fine) * (0.7+0.5*w1);
      c = mix(c, hor, smoothstep(fogR.x, fogR.y, far));
      gl_FragColor = vec4(c, 1.0);
      #include <colorspace_fragment>
      }`,
  })); sea.position.y = -1.5; if (!hill) scene.add(sea);

  // clouds: puffs in one mesh per layer, drifting
  const cloudMat = new THREE.MeshLambertMaterial({ vertexColors: true, fog: false, transparent: true, opacity: 0.96 });
  const clouds = [];
  const ck = new Kit(); const puffs = [[0, 0, 0, 5, 3.4, 4], [4.6, -0.5, 0.6, 3.8, 2.6, 3.2], [-4.8, -0.6, 0.3, 4, 2.6, 3.4], [8, -1.1, 0, 2.5, 1.7, 2.3], [-8.2, -1.2, -0.3, 2.6, 1.7, 2.3], [1.8, 1.4, -0.8, 3.2, 2.5, 2.8]];
  for (const p of puffs) ck.add(ball(12, 7), '#dfe6f7', { p: [p[0], p[1], p[2]], s: [p[3], p[4], p[5]], top: '#ffffff' });
  const cg = ck.build();
  for (const [x, y, z, s, v] of [[-110, 42, -120, 1.5, 0.9], [-30, 52, -150, 1.9, 0.7], [60, 40, -130, 1.6, 0.8], [130, 48, -110, 1.3, 1], [-150, 36, -60, 1.2, 0.8], [150, 34, -40, 1.1, 0.7], [20, 30, -112, 0.9, 1.1]]) {
    const m = new THREE.Mesh(cg, cloudMat); m.position.set(x, y, z); m.scale.setScalar(s); m.userData.v = v; m.castShadow = false; scene.add(m); clouds.push(m);
  }

  // hot-air balloon
  const bk = new Kit(), gores = ['#ff6b5e', '#fff3dc', '#ffc42e', '#4cc9a6', '#fff3dc', '#4aa8ff'];
  { const prof = [[0.35, -4.2], [1.4, -3.2], [2.9, -1.2], [3.45, 0.8], [3.0, 2.5], [1.6, 3.6], [0.01, 4]].map((p) => new THREE.Vector2(p[0], p[1]));
    for (let i = 0; i < 12; i++) bk.add(new THREE.LatheGeometry(prof, 2, i / 12 * Math.PI * 2, Math.PI / 6), gores[i % 6], { p: [0, 7.5, 0], glow: 0.35 }); }
  bk.add(rbox(1.7, 1.2, 1.7, 0.25, 2), '#b9783f', { p: [0, 0.4, 0] }); bk.add(rbox(1.9, 0.25, 1.9, 0.1), '#8a5428', { p: [0, 1, 0] });
  for (const x of [-1, 1]) for (const z of [-1, 1]) bk.add(cyl(0.04, 0.04, 2.5, 4), '#8a5428', { p: [x * 0.6, 2.2, z * 0.6] });
  const balloon = bk.mesh({ receive: false, cast: false }); scene.add(balloon);

  // boat
  const kb = new Kit();
  kb.add(lathe([[0.01, -0.7], [0.9, -0.55], [1.35, 0], [1.5, 0.6], [1.36, 0.62], [1.1, 0.1], [0.01, 0.05]], 16), '#ff6b5e', { s: [1, 1, 2.1] }); kb.add(torus(1.45, 0.12, 6, 20), '#fff7e8', { p: [0, 0.6, 0], r: [Math.PI / 2, 0, 0], s: [1, 2.1, 1] });
  kb.add(cyl(0.09, 0.11, 6, 8), '#a56a3c', { p: [0, 3.2, 0.2] });
  { const sail = (pts, c) => { const g = new THREE.BufferGeometry(); const [a, b, d] = pts; g.setAttribute('position', new THREE.Float32BufferAttribute([...a, ...b, ...d, ...a, ...d, ...b], 3)); g.computeVertexNormals(); kb.add(g, c); }; sail([[0, 1.1, 0], [0, 6, 0.1], [0.5, 1.2, -2.7]], '#ffffff'); sail([[0, 1.3, 0.4], [0.4, 1.3, 2.7], [0, 5.4, 0.4]], '#ffd34d'); }
  const boat = kb.mesh({ receive: false, cast: false }); if (!hill) scene.add(boat);

  // birds: instanced v shapes, wings flap in the shader-free matrix scale
  const birdG = new THREE.BufferGeometry(); birdG.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0.35, 0, 0, -0.3, 1.1, 0.35, -0.15, 0, 0, 0.35, -1.1, 0.35, -0.15, 0, 0, -0.3], 3)); birdG.computeVertexNormals();
  const birds = new THREE.InstancedMesh(birdG, new THREE.MeshBasicMaterial({ color: '#ffffff', side: THREE.DoubleSide, fog: false }), 9); birds.frustumCulled = false; scene.add(birds);

  // fireflies
  const FN = mobile ? 40 : 70, fp = new Float32Array(FN * 3); for (let i = 0; i < FN; i++) fp.set([(rnd() - 0.5) * 50, 0.7 + rnd() * 3, -17 + rnd() * 56], i * 3);
  const fg = new THREE.BufferGeometry(); fg.setAttribute('position', new THREE.BufferAttribute(fp, 3)); fg.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 10), 60);
  const flyM = new THREE.ShaderMaterial({ transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, uniforms: { uTime: U.uTime, uNight: U.uNight, px: { value: 600 } },
    vertexShader: 'uniform float uTime, uNight, px; varying float v; void main(){ vec3 p = position; float k = position.x * 3.1 + position.z; p += vec3(sin(uTime*0.5+k)*1.6, sin(uTime*0.8+k*2.0)*0.5, cos(uTime*0.43+k)*1.6); v = uNight * smoothstep(0.1, 0.9, sin(uTime*1.4 + k*5.0)); vec4 m = viewMatrix * vec4(p,1.0); gl_Position = projectionMatrix * m; gl_PointSize = 0.5 * px / -m.z; }',
    fragmentShader: 'varying float v; void main(){ float d = length(gl_PointCoord-0.5)*2.0; float a = smoothstep(1.0,0.0,d); gl_FragColor = vec4(1.0,0.92,0.45, v*(a*a*0.7 + smoothstep(0.35,0.1,d))); }' });
  const flies = new THREE.Points(fg, flyM); flies.renderOrder = 8; scene.add(flies);

  const lightDir = new THREE.Vector3(), c1 = new THREE.Color(), focus = new THREE.Vector3(), look = new THREE.Vector3(), mx = new THREE.Matrix4(), up = new THREE.Vector3(0, 1, 0), rt = new THREE.Vector3(), u2 = new THREE.Vector3();
  const cl = (out, a, b, t) => out.copy(a).lerp(b, t);
  function setHour(h) {
    h = ((h % 24) + 24) % 24; let i = 0; while (KEYS[i + 1][0] < h) i++;
    const a = KEYS[i], b = KEYS[i + 1], t = (h - a[0]) / (b[0] - a[0]);
    cl(st.top, a[1], b[1], t); cl(st.hor, a[2], b[2], t); cl(st.key, a[3], b[3], t); st.keyI = lerp(a[4], b[4], t); cl(st.hs, a[5], b[5], t); cl(st.hg, a[6], b[6], t); st.hI = lerp(a[7], b[7], t); cl(st.deep, a[8], b[8], t); cl(st.shal, a[9], b[9], t); st.night = lerp(a[10], b[10], t); st.stars = lerp(a[11], b[11], t);
    const day = h > 5.6 && h < 19.3, sa = clamp((h - 5.4) / 13.9, 0, 1) * Math.PI;
    if (day) lightDir.set(Math.cos(sa) * 0.85, Math.max(0.24, Math.sin(sa) * 0.95), 0.5).normalize();
    else { const n = ((h < 12 ? h + 24 : h) - 19.3) / 10.3; lightDir.set(0.55 - n * 0.9, 0.9, 0.45).normalize(); }
    domeU.sunD.value.set(Math.cos(sa) * 0.95, Math.sin(sa) * 0.62 - 0.03, -0.75).normalize(); domeU.sunV.value = smooth(5.2, 5.9, h) * (1 - smooth(19, 19.6, h));
    const mn = ((h < 12 ? h + 24 : h) - 18.5) / 12; domeU.moonD.value.set(0.75 - mn * 1.4, 0.14 + Math.sin(clamp(mn, 0, 1) * Math.PI) * 0.16, -0.85).normalize();
    hemi.color.copy(st.hs); hemi.groundColor.copy(st.hg); hemi.intensity = st.hI; sun.color.copy(st.key); sun.intensity = st.keyI;
    U.uNight.value = st.night; U.uSunC.value.copy(st.key).multiplyScalar(Math.min(1, st.keyI / 2.5)); U.uSkyC.value.copy(st.hs).lerp(st.top, 0.35).multiplyScalar(lerp(1, 0.55, st.night));
    scene.fog.color.copy(st.hor); starM.uniforms.a.value = st.stars; stars.visible = st.stars > 0.01;
    cloudMat.color.setRGB(1, 1, 1).lerp(c1.copy(st.hor), 0.25 + st.night * 0.4); cloudMat.emissive.copy(st.hor).lerp(st.top, 0.3).multiplyScalar(0.1 + st.night * 0.25);
    birds.visible = st.night < 0.5; flies.visible = st.night > 0.05;
    return st.night;
  }
  let lvl = 0;
  function update(dt, time) {
    dome.position.set(0, 0, 0);
    // shadow box follows what the camera looks at, tighter when close
    camera.updateMatrixWorld(); camera.getWorldDirection(look);
    const cd = look.y < -0.05 ? Math.min(camera.position.y / -look.y, 400) : 200; focus.copy(camera.position).addScaledVector(look, cd); focus.y = 0; focus.x = clamp(focus.x, -40, 40); focus.z = clamp(focus.z, -36, 42);
    const span = cd * Math.tan(camera.fov * Math.PI / 360) * Math.max(1, camera.aspect) * 1.25; const want = span < 16 ? 20 : span < 30 ? 36 : span < 44 ? 52 : 80; if (want !== lvl) { lvl = want; const c = sun.shadow.camera; c.left = c.bottom = -want; c.right = c.top = want; c.near = 20; c.far = 320; c.updateProjectionMatrix(); }
    if (lvl === 80) focus.set(0, 0, 2);
    rt.crossVectors(up, lightDir).normalize(); u2.crossVectors(lightDir, rt); const tx = lvl * 2 / sun.shadow.mapSize.x, x = Math.round(focus.dot(rt) / tx) * tx, y = Math.round(focus.dot(u2) / tx) * tx;
    sun.target.position.copy(rt).multiplyScalar(x).addScaledVector(u2, y); sun.position.copy(sun.target.position).addScaledVector(lightDir, 170); sun.target.updateMatrixWorld();
    U.uSunV.value.copy(lightDir).transformDirection(camera.matrixWorldInverse);
    const dist = camera.position.distanceTo(focus); scene.fog.near = dist + 60; scene.fog.far = dist + 330; seaU.fogR.value.set(dist + 40, dist + 330);
    for (const c of clouds) { c.position.x += c.userData.v * dt; if (c.position.x > 190) c.position.x = -190; }
    const b = time * 0.028; balloon.position.set(Math.cos(b) * 62 - 6, 27 + Math.sin(time * 0.23) * 1.8, -62 + Math.sin(b) * 16); balloon.rotation.set(Math.sin(time * 0.5) * 0.03, time * 0.06, Math.cos(time * 0.41) * 0.03);
    const s = 0.55 + time * 0.012; boat.position.set(Math.cos(s) * 92, -1.35 + Math.sin(time * 1.1) * 0.14, 4 + Math.sin(s) * 82); boat.rotation.set(Math.sin(time * 0.9) * 0.05, Math.atan2(-Math.sin(s) * 92, Math.cos(s) * 82), Math.sin(time * 1.3) * 0.06, 'YXZ');
    if (birds.visible) { const M = birds.instanceMatrix.array; for (let i = 0; i < 9; i++) { const row = (i + 1) >> 1, sd = i % 2 ? 1 : -1, a = time * 0.085 - row * 0.035, r = 52 + sd * row * 1.7, f = Math.sin(time * 6.5 + i) * 0.9, dx = Math.sin(a), dz = -Math.cos(a), o = i * 16, z = 1.15; /* tangent of the circle */
      M[o] = Math.cos(a) * z; M[o + 1] = 0; M[o + 2] = Math.sin(a) * z; M[o + 4] = 0; M[o + 5] = f * z; M[o + 6] = 0; M[o + 8] = dx * z; M[o + 9] = 0; M[o + 10] = dz * z; M[o + 12] = Math.cos(a) * r; M[o + 13] = 24 + Math.sin(time * 0.4 + i) * 0.7; M[o + 14] = -18 + Math.sin(a) * r * 0.55; M[o + 15] = 1; } birds.instanceMatrix.needsUpdate = true; }
  }
  return { wide: () => lvl > 50, setHour, update, state: st, sun, hemi, flyM };
}
