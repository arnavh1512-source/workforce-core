// The anime look: cel-shaded material, ink outlines drawn from the depth picture, and the painted sky.
import * as THREE from 'three';
import { toy, U, rng, clamp, lerp, smooth } from '../../town/js/build.js';

// three hard steps of light
const steps = new THREE.DataTexture(new Uint8Array([168, 168, 168, 255, 212, 212, 212, 255, 255, 255, 255, 255]), 3, 1, THREE.RGBAFormat);
steps.minFilter = steps.magFilter = THREE.NearestFilter; steps.needsUpdate = true;
/** The town's toy material (night windows, swaying leaves, lamp light) with cel shading. */
export const toon = new THREE.MeshToonMaterial({ vertexColors: true, gradientMap: steps });
toon.onBeforeCompile = toy.onBeforeCompile;
toon.customProgramCacheKey = () => 'owner-toon';

const FULL = 'varying vec2 vUv; void main(){ vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }';
/** Draws the scene, then inks every silhouette and step in depth. One extra draw call however big the town is. */
export function createInk(renderer) {
  const target = new THREE.WebGLRenderTarget(4, 4, { samples: 4, type: THREE.HalfFloatType, depthTexture: new THREE.DepthTexture(4, 4, THREE.UnsignedIntType) });
  const uniforms = { map: { value: target.texture }, depth: { value: target.depthTexture }, px: { value: new THREE.Vector2() }, near: { value: 1 }, far: { value: 1000 }, flash: { value: new THREE.Vector4(0, 0, 0, 0) }, time: U.uTime };
  const tri = new THREE.BufferGeometry(); tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const quad = new THREE.Mesh(tri, new THREE.ShaderMaterial({ uniforms, vertexShader: FULL, depthTest: false, depthWrite: false,
    fragmentShader: `varying vec2 vUv; uniform sampler2D map, depth; uniform vec2 px; uniform float near, far, time; uniform vec4 flash;
      float D(vec2 o){ return texture2D(depth, vUv + o * px).x; }
      void main(){
        float c = D(vec2(0.0)), l = D(vec2(-1.0, 0.0)), r = D(vec2(1.0, 0.0)), u = D(vec2(0.0, 1.0)), d = D(vec2(0.0, -1.0));
        float m = min(c, min(min(l, r), min(u, d)));
        float z = near * far / (far - m * (far - near)), B = near * far / (far - near);
        float e = (abs(l + r - 2.0 * c) + abs(u + d - 2.0 * c)) * z / B;
        float ink = smoothstep(0.0022, 0.0055, e) * (1.0 - smoothstep(170.0, 380.0, z) * 0.75);
        vec3 col = texture2D(map, vUv).rgb;
        float lum = dot(col, vec3(0.3, 0.55, 0.15));
        col = max(mix(vec3(lum), col, 1.14), 0.0);
        col = mix(col, vec3(0.012, 0.007, 0.033), ink * 0.92);
        if (flash.z > 0.0) { // speed lines rushing in on a happy moment
          vec2 q = (vUv - flash.xy) * vec2(px.y / px.x, 1.0); float a = atan(q.y, q.x), R = length(q);
          float k = floor(a * 38.0); float n = fract(sin(k * 91.7 + floor(time * 14.0) * 3.1) * 4375.5);
          float line = step(0.68, n) * smoothstep(0.5, 0.0, abs(fract(a * 38.0) - 0.5) - 0.12) * smoothstep(0.13 + 0.2 * n, 0.55, R);
          col = mix(col, vec3(1.0), line * flash.z);
        }
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }` }));
  quad.frustumCulled = false; const post = new THREE.Scene(); post.add(quad); const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const size = new THREE.Vector2();
  return {
    flash: uniforms.flash.value,
    render(scene, camera, to = null) {
      if (to) size.set(to.width, to.height); else renderer.getDrawingBufferSize(size);
      if (target.width !== size.x || target.height !== size.y) target.setSize(size.x, size.y);
      uniforms.px.value.set(Math.max(1, renderer.getPixelRatio() * 0.8) / size.x, Math.max(1, renderer.getPixelRatio() * 0.8) / size.y);
      uniforms.near.value = camera.near; uniforms.far.value = camera.far;
      renderer.info.autoReset = false; renderer.info.reset();
      renderer.setRenderTarget(target); renderer.render(scene, camera);
      renderer.setRenderTarget(to); renderer.render(post, cam); renderer.setRenderTarget(null);
    },
  };
}

// ---- the sky ---------------------------------------------------------------------------------------------------------
/** Big layered clouds painted once: red = lit or shaded side, alpha = cloud. 2048 px is half a turn, 256 px 0.26 rad up. */
function paintClouds() {
  const W = 2048, H = 256, c = document.createElement('canvas'); c.width = W; c.height = H; const g = c.getContext('2d'), rnd = rng(31);
  const cloud = (x, base, s, lit, shade) => {
    const puffs = [[-1.55, 0.18, 0.42], [-1.0, 0.42, 0.66], [-0.3, 0.86, 0.95], [0.48, 0.7, 0.8], [1.12, 0.38, 0.62], [1.62, 0.16, 0.4], [-0.62, 0.34, 0.7], [0.2, 0.28, 0.85], [0.86, 0.22, 0.6]];
    const one = (px) => {
      const t = document.createElement('canvas'); t.width = W; t.height = H; const q = t.getContext('2d');
      const circle = (cx, cy, r) => { q.beginPath(); q.ellipse(cx, cy, r, r * 1.3, 0, 0, 7); q.fill(); };
      q.fillStyle = shade; for (const [dx, dy, r] of puffs) circle(px + dx * s, base - dy * s * 1.3, r * s);
      q.fillRect(px - 1.6 * s, base - 0.28 * s, 3.2 * s, 0.5 * s);
      q.globalCompositeOperation = 'source-atop'; q.fillStyle = lit;
      for (const [dx, dy, r] of puffs) circle(px + dx * s - r * s * 0.14, base - dy * s * 1.3 - r * s * 0.34, r * s * 0.82);
      q.globalCompositeOperation = 'destination-out'; q.fillRect(0, base + s * 0.12, W, H); // flat underside
      g.drawImage(t, 0, 0);
    };
    one(x); if (x < 2 * s) one(x + W); if (x > W - 2 * s) one(x - W);
  };
  for (let i = 0; i < 11; i++) cloud(rnd() * W, 205 + rnd() * 20, 22 + rnd() * 18, '#b4b4b4', '#808080');
  for (const [x, b, s] of [[150, 200, 62], [640, 140, 34], [1010, 214, 82], [1530, 128, 40], [1850, 204, 66]]) cloud(x, b, s, '#ffffff', '#5a5a5a');
  const t = new THREE.CanvasTexture(c); t.wrapS = THREE.RepeatWrapping; t.colorSpace = THREE.NoColorSpace; t.generateMipmaps = false; t.minFilter = THREE.LinearFilter; return t;
}

// hour, zenith, horizon, cloud lit, cloud shade, far hills, near hills, sun, sun strength, sky light, ground light, sky strength, night
const KEYS = [
  [0, '#0d1452', '#3b3f9e', '#6f73c4', '#3a3d86', '#2b2d74', '#20245e', '#9db4ff', 0.9, '#8592ee', '#4b4a8c', 1.7, 1],
  [4.8, '#141a5e', '#56479f', '#8a76c0', '#443e88', '#332f78', '#262762', '#9db4ff', 0.8, '#8c90e6', '#4e4a88', 1.7, 1],
  [6.2, '#4f79d8', '#ffb3a0', '#fff0e0', '#c794c4', '#9b8ac4', '#6f7fb4', '#ffd2a0', 1.6, '#d8c8ff', '#a88890', 1.6, 0.15],
  [8.5, '#1d8cf5', '#a6ecff', '#ffffff', '#a9c4f2', '#7fc4ea', '#5cb8b0', '#fff2d8', 2.1, '#d6ecff', '#c0c49a', 1.55, 0],
  [15.5, '#2286ee', '#b4ecff', '#ffffff', '#a9c2f0', '#7cc0ea', '#58b4ac', '#fff0cc', 2.1, '#d6e8ff', '#c6c096', 1.55, 0],
  [17.6, '#4a62cc', '#ffb05c', '#ffe2a8', '#e0708c', '#c4648c', '#8a5288', '#ffb055', 2.3, '#e8c8f0', '#c08a80', 1.45, 0.05],
  [18.8, '#2f3596', '#ff6f6a', '#ffb08a', '#9c4a9a', '#8c428c', '#57356f', '#ff8058', 1.7, '#cbaaf0', '#96708c', 1.7, 0.45],
  [20.2, '#141c66', '#5a52ac', '#8d86d0', '#454494', '#363684', '#282b6c', '#9db4ff', 0.85, '#8a94ec', '#4c4c90', 1.7, 1],
  [24, '#0d1452', '#3b3f9e', '#6f73c4', '#3a3d86', '#2b2d74', '#20245e', '#9db4ff', 0.9, '#8592ee', '#4b4a8c', 1.7, 1],
].map((k) => k.map((v) => typeof v === 'string' ? new THREE.Color(v) : v));

export function createSky(scene, { mobile = false } = {}) {
  const col = () => ({ value: new THREE.Color() });
  const uniforms = { top: col(), hor: col(), lit: col(), shade: col(), hill1: col(), hill2: col(), sunC: col(), sunP: { value: new THREE.Vector2(0.3, 0.14) }, night: U.uNight, time: U.uTime, clouds: { value: paintClouds() }, view: { value: new THREE.Vector3(1.6, 0.5, 0) } };
  // a painted backdrop rather than a globe: the sky always sits above the far edge of the town, whatever the camera does
  const tri = new THREE.BufferGeometry(); tri.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
  const dome = new THREE.Mesh(tri, new THREE.ShaderMaterial({ depthWrite: false, uniforms,
    vertexShader: 'varying vec2 vN; void main(){ vN = position.xy; gl_Position = vec4(position.xy, 1.0, 1.0); }',
    fragmentShader: `varying vec2 vN; uniform vec3 top, hor, lit, shade, hill1, hill2, sunC, view; uniform vec2 sunP; uniform float night, time; uniform sampler2D clouds;
      float h1(vec2 p){ return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5); }
      void main(){
        // view = (aspect, horizon in clip space, turn). el: screen heights above the horizon; az: screen heights across
        float el = (vN.y - view.y) * 0.5, az = vN.x * view.x * 0.5 + view.z;
        vec3 c = mix(hor, top, smoothstep(0.0, 0.28, el));
        if (night > 0.3) { vec2 g = vec2(az, el) * 26.0, id = floor(g), f = fract(g) - 0.5; float n = h1(id);
          if (n > 0.86) { f += (vec2(h1(id + 3.1), h1(id + 7.7)) - 0.5) * 0.5; float s = max(0.0, 1.0 - length(f) * 9.0) + max(0.0, 1.0 - abs(f.x) * 30.0) * max(0.0, 1.0 - abs(f.y) * 5.0) + max(0.0, 1.0 - abs(f.y) * 30.0) * max(0.0, 1.0 - abs(f.x) * 5.0);
            c += vec3(1.0, 0.95, 0.8) * s * (0.55 + 0.45 * sin(time * 2.0 + n * 90.0)) * smoothstep(0.3, 1.0, night) * step(0.03, el); } }
        // sun or moon, with long streaks
        vec2 q = vec2(az - view.z - sunP.x * view.x * 0.5, el - sunP.y); float R = length(q), disc = smoothstep(0.047, 0.044, R);
        if (night < 0.6) { float a = atan(q.y, q.x); float ray = pow(max(0.0, sin(a * 9.0 + time * 0.12)), 6.0) + 0.6 * pow(max(0.0, sin(a * 14.0 - time * 0.09)), 8.0);
          c += sunC * (ray * 0.45 * smoothstep(0.55, 0.05, R) + 0.6 * smoothstep(0.17, 0.03, R)) * (1.0 - night);
          c = mix(c, vec3(1.0, 0.98, 0.86), disc); }
        else { float cut = smoothstep(0.043, 0.04, length(q - vec2(0.022, 0.012))); c += vec3(0.2, 0.24, 0.55) * smoothstep(0.18, 0.0, R); c = mix(c, vec3(1.0, 0.95, 0.72), disc * (1.0 - cut)); }
        // clouds, painted: two tones and a hard edge
        if (el > -0.01 && el < 0.3) { vec4 t = texture2D(clouds, vec2(az / 2.4 + time * 0.0024, el / 0.3)); float cover = smoothstep(0.35, 0.65, t.a);
          c = mix(c, mix(shade, lit, smoothstep(0.42, 1.0, t.r / max(t.a, 0.001))), cover * 0.97); }
        // two bands of far hills with a little town on the nearer one
        float peak = abs(fract(az * 1.15 + 0.2) - 0.5) * 2.0; float a1 = 0.035 + 0.09 * peak * peak + 0.005 * sin(az * 29.0), a2 = 0.018 + 0.012 * sin(az * 8.0 + 2.0) + 0.007 * sin(az * 21.0);
        if (el < a1) c = (a1 > 0.085 && el > a1 - 0.03 + 0.006 * sin(az * 90.0)) ? mix(lit, hill1, 0.12) : hill1; // mountains with snow on the peaks
        float k = floor(az * 38.0), tall = a2 + 0.03 * step(0.6, h1(vec2(k, 3.0))) * h1(vec2(k, 7.0)) * step(0.14, fract(az * 38.0));
        if (el < tall) { c = hill2; if (night > 0.4 && el > a2 - 0.02 && h1(floor(vec2(az * 220.0, el * 220.0))) > 0.86) c = vec3(1.0, 0.72, 0.3); }
        gl_FragColor = vec4(c, 1.0);
        #include <colorspace_fragment>
      }` }));
  dome.renderOrder = 10; dome.frustumCulled = false; scene.add(dome);
  const hemi = new THREE.HemisphereLight(); scene.add(hemi);
  const sun = new THREE.DirectionalLight(); sun.castShadow = true; const S = mobile ? 1024 : 2048; sun.shadow.mapSize.set(S, S); sun.shadow.bias = -0.0008; sun.shadow.normalBias = 0.06; sun.shadow.intensity = 0.75; scene.add(sun, sun.target);
  const sky = {
    sun, night: 0, horizon: uniforms.hor.value,
    setHour(h) {
      h = ((h % 24) + 24) % 24; let i = 0; while (KEYS[i + 1][0] < h) i++;
      const a = KEYS[i], b = KEYS[i + 1], t = (h - a[0]) / (b[0] - a[0]), mix = (out, j) => out.copy(a[j]).lerp(b[j], t);
      mix(uniforms.top.value, 1); mix(uniforms.hor.value, 2); mix(uniforms.lit.value, 3); mix(uniforms.shade.value, 4); mix(uniforms.hill1.value, 5); mix(uniforms.hill2.value, 6); mix(uniforms.sunC.value, 7);
      mix(sun.color, 7); sun.intensity = lerp(a[8], b[8], t); mix(hemi.color, 9); mix(hemi.groundColor, 10); hemi.intensity = lerp(a[11], b[11], t); sky.night = lerp(a[12], b[12], t);
      U.uNight.value = sky.night; U.uSunC.value.copy(sun.color).multiplyScalar(0.5); U.uSkyC.value.copy(hemi.color).lerp(uniforms.top.value, 0.35).multiplyScalar(lerp(0.55, 0.42, sky.night));
      // where the sun or moon sits: low enough to be in the picture
      const day = h >= 6 && h < 19.4, k = day ? (h - 6) / 13.4 : ((h + 24 - 19.4) % 24) / 10.6;
      uniforms.sunP.value.set(-0.72 + k * 1.44, day ? 0.06 + Math.sin(k * Math.PI) * 0.13 : 0.17);
      return sky.night;
    },
    /** Puts the painted horizon where the far edge of the ground is on screen. */
    frame(aspect, horizon, yaw) { uniforms.view.value.set(aspect, horizon, -yaw * 1.2); },
    /** Keeps the shadow box round the part of town in view. */
    aim(x, z, span) {
      const c = sun.shadow.camera; if (c.right !== span) { c.left = c.bottom = -span; c.right = c.top = span; c.near = 10; c.far = 420; c.updateProjectionMatrix(); }
      sun.target.position.set(x, 0, z); sun.position.set(x + 55, 120, z + 75); sun.target.updateMatrixWorld();
    },
  };
  return sky;
}
