// The town in its own colours, under one matte material (ADR-0097). What works at a moment is lit: brighter, with
// a warm rim, while the rest goes a little quieter.
import * as THREE from 'three';

/** Gives the page its turn between the heavy steps. */
export const breathe = () => new Promise((done) => setTimeout(done, 0));

const shapes = () => new Promise((done, failed) => {
  const worker = new Worker(new URL('./model-worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = ({ data }) => { worker.terminate(); data.error ? failed(new Error(data.error)) : done(data.shapes); };
  worker.onerror = (e) => { worker.terminate(); failed(new Error(e.message || 'the model could not be built')); };
});

/**
 * The base of the model is a rounded block, cut where the shot ends: `uCut` is its middle and half sizes, `uCutN`
 * how square its corners are. What stands outside is not drawn; a house or a tree goes or stays whole.
 */
/** The town is drawn onto the page by a wave that starts at its near left corner: how far a point is behind its front. */
export const WAVE = { x: -70, z: 78 };
export const WAVE_GLSL = `uniform float uWave; float waveAt(vec2 p) { return uWave - distance(p, vec2(${WAVE.x.toFixed(1)}, ${WAVE.z.toFixed(1)})) + sin(p.x * 0.21) * 2.2 + sin(p.y * 0.17 + p.x * 0.06) * 2.6; }`;
export const CUT_GLSL = `float cutAt(vec2 p, vec4 c, float n) { vec2 q = abs(p - c.xy) / c.zw; return pow(pow(q.x, n) + pow(q.y, n), 1.0 / n) - 1.0; }`;

/** Puts the cut into a material. `own` is the middle of the thing when it is one house; a merged part carries it per vertex. */
function cutInto(shader, cut, own, merged) {
  Object.assign(shader.uniforms, cut, { uOwn: own });
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${merged ? 'attribute vec3 anchor;' : 'uniform vec3 uOwn;'} varying vec2 vCut;`)
    .replace('#include <project_vertex>', `#include <project_vertex>\n{ vec3 own = ${merged ? 'anchor' : 'uOwn'}; vCut = own.z > 0.5 ? own.xy : (modelMatrix * vec4(transformed, 1.0)).xz; }`);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>\nvarying vec2 vCut; uniform vec4 uCut; uniform float uCutN;\n${CUT_GLSL}`)
    .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nif (cutAt(vCut, uCut, uCutN) > 0.0) discard;');
}

export async function createModel() {
  const data = await shapes();
  const G = {
    uQuiet: { value: 0 }, uWave: { value: 1e4 }, uNight: { value: 0 }, uShade: { value: null },
    uRect: { value: new THREE.Vector4(...data.rect) }, uRim: { value: new THREE.Color('#ffffff') },
  };
  /** the cut of the base, as it is seen; and the cut the shadows were last worked out for */
  const cut = { uCut: { value: new THREE.Vector4(0, 11, 1e3, 1e3) }, uCutN: { value: 4 } };
  const shadowCut = { uCut: { value: new THREE.Vector4(0, 11, 1e3, 1e3) }, uCutN: { value: 4 } };
  const map = new THREE.DataTexture(data.shade, 512, 512, THREE.RGBAFormat);
  map.magFilter = map.minFilter = THREE.LinearFilter; map.needsUpdate = true;
  G.uShade.value = map;

  /** One material per thing that can take colour; they share one compiled program. */
  function porcelain(hue = '#3d5a9e', opts = {}, { at = null, merged = false, tint = 0 } = {}) {
    const own = { uTrue: { value: 0 }, uTint: { value: tint }, uHue: { value: new THREE.Color(hue) }, uLit: { value: 1 }, uTone: { value: 1 } };
    const m = new THREE.MeshLambertMaterial({ vertexColors: true, dithering: true, ...opts });
    const middle = { value: new THREE.Vector3(at?.[0] || 0, at?.[1] || 0, at ? 1 : 0) };
    m.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, G, own);
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec3 fx; varying vec3 vFx; varying vec3 vWP;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvFx = fx; vWP = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
          varying vec3 vFx; varying vec3 vWP;
          uniform vec3 uHue, uRim; uniform float uTrue, uTint, uQuiet, uNight, uLit, uTone; uniform sampler2D uShade; uniform vec4 uRect;
          ${WAVE_GLSL}`)
        .replace('#include <clipping_planes_fragment>', '#include <clipping_planes_fragment>\nfloat behind = waveAt(vWP.xz); if (behind < 0.0) discard;')
        .replace('#include <color_fragment>', `
          float luma = dot(vColor.rgb, vec3(0.2126, 0.7152, 0.0722));
          vec3 quiet = mix(vColor.rgb, vec3(luma * 0.8 + 0.12) * vec3(0.97, 0.99, 1.06), 0.62);
          vec3 work = mix(vColor.rgb, uHue * mix(0.75, 1.5, luma), uTint) * 1.1;
          diffuseColor.rgb = mix(mix(vColor.rgb, quiet, uQuiet), work, uTrue);
          vec4 lm = texture2D(uShade, (vWP.xz - uRect.xy) / uRect.zw + 0.5);
          float hy = max(vWP.y, 0.0);
          diffuseColor.rgb *= 1.0 - lm.a * exp(-hy * 1.3) * 0.62;
          diffuseColor.rgb *= (0.9 + 0.1 * smoothstep(-0.2, 3.5, vWP.y)) * uTone;`)
        .replace('#include <emissivemap_fragment>', `
          totalEmissiveRadiance += vec3(1.0, 0.86, 0.6) * exp(-behind * 0.22) * 1.6;
          float fr = 1.0 - saturate(dot(normal, normalize(vViewPosition)));
          totalEmissiveRadiance += uRim * fr * fr * fr * 0.07;
          totalEmissiveRadiance += vec3(1.0, 0.74, 0.36) * fr * fr * fr * uTrue * (1.0 - uNight) * 0.22;
          totalEmissiveRadiance += diffuseColor.rgb * lm.rgb * uNight * exp(-hy * 0.22) * 1.5;
          if (vFx.x < 0.0) totalEmissiveRadiance += vec3(1.0, 0.58, 0.24) * min(-vFx.x, 1.1) * uNight * uLit * 0.95;
          totalEmissiveRadiance += uHue * uTrue * uNight * 0.16;`);
      cutInto(sh, cut, middle, merged);
    };
    m.customProgramCacheKey = () => (merged ? 'porcelain-merged' : 'porcelain');
    m.userData = own;
    own.middle = middle;
    // the shadows it throws are cut the same way, by the cut they are worked out for
    const depth = new THREE.MeshDepthMaterial({ side: opts.side ?? THREE.FrontSide });
    depth.onBeforeCompile = (sh) => cutInto(sh, shadowCut, middle, merged);
    depth.customProgramCacheKey = () => (merged ? 'cut-merged' : 'cut');
    m.userData.depth = depth;
    return m;
  }

  const scene = new THREE.Scene();
  const mesh = (part, material, parent) => {
    const g = new THREE.BufferGeometry();
    for (const name of ['position', 'normal', 'color', 'fx', 'anchor']) if (part[name]) g.setAttribute(name, new THREE.BufferAttribute(part[name], 3));
    g.setIndex(new THREE.BufferAttribute(part.index, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    const m = new THREE.Mesh(g, material);
    m.castShadow = m.receiveShadow = true;
    m.customDepthMaterial = material.userData.depth;
    parent.add(m);
    return m;
  };
  const group = (place) => {
    const g = new THREE.Group();
    g.position.set(place.x, 0, place.z); g.rotation.y = place.ry; scene.add(g);
    return g;
  };

  const rest = porcelain('#3d5a9e', {}, { merged: true }), floor = porcelain();
    await breathe();
  for (const [i, part] of data.park.entries()) {
    const m = mesh(part, i === 0 ? floor : rest, scene);
    m.position.fromArray(part.at);
    if (i === 0) m.castShadow = false;
    await breathe();
  }

  // what moves by itself: the cars on the ring road, the clouds and a balloon. None throws a shadow that is worked out.
  const lively = { cars: [], clouds: [], balloon: null };
  const loose = (piece, material, parent) => { const m = mesh(piece, material, parent); m.castShadow = false; return m; };
  const metal = porcelain(), under = new THREE.MeshBasicMaterial({ color: '#0b1430', transparent: true, opacity: 0.22, depthWrite: false });
  const spot = new THREE.CircleGeometry(1.9, 20).rotateX(-Math.PI / 2).scale(0.85, 1, 1.35);
  for (const body of data.cars) {
    const car = new THREE.Group();
    loose(body, metal, car);
    const shade = new THREE.Mesh(spot, under); shade.position.y = 0.06; car.add(shade);
    if (lively.cars.length) for (const o of car.children) o.userData.like = true; // made ready with the first car
    scene.add(car); lively.cars.push(car);
  }
  const fleece = new THREE.MeshLambertMaterial({ color: '#ffffff', emissive: '#8f9fb8', dithering: true });
  fleece.userData.depth = undefined;
  for (const at of [[-62, 34, -58, 1.15], [58, 40, -70, 1.4], [88, 26, 10, 0.95], [-96, 24, 30, 0.9]]) {
    // one shape for all of them
    const m = lively.clouds.length ? lively.clouds[0].clone() : loose(data.cloud, fleece, scene); scene.add(m); m.receiveShadow = false; m.userData = {}; m.position.set(at[0], at[1], at[2]); m.scale.setScalar(at[3]); m.userData.from = at; lively.clouds.push(m);
  }
  lively.balloon = loose(data.balloon, new THREE.MeshLambertMaterial({ vertexColors: true, dithering: true }), scene);
  lively.balloon.receiveShadow = false; lively.balloon.scale.setScalar(1.35);
  await breathe();

  const houses = {};
  for (const { place, body, lid } of [...data.houses, data.hall]) {
    const own = { at: [place.x, place.z], tint: place.id === 'outcome' ? 0.42 : 0 };
    // the one that opens is seen from inside as well
    const material = porcelain(place.color, lid ? { side: THREE.DoubleSide } : {}, own);
    const house = { place, group: group(place), material, mats: [material], lid: null };
    mesh(body, material, house.group);
    if (lid) { // this one opens
      const roof = porcelain(place.color, { transparent: true }, own);
      house.mats.push(roof);
      house.lid = new THREE.Group(); house.group.add(house.lid);
      mesh(lid, roof, house.lid);
      const inner = porcelain(place.color, {}, own);
      house.mats.push(inner);
      mesh(data.cabinets, inner, house.group).castShadow = false;
    }
    house.group.traverse((o) => (o.userData.id = place.id));
    houses[place.id] = house;
    await breathe();
  }
  return { scene, houses, lively, G, cut, shadowCut };
}
