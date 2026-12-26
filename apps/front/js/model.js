// The town as an architect's model: one matte porcelain material over all of it, each house able to take its
// department's colour, and everything far from what is being looked at gone quietly into the paper.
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
    uClay: { value: new THREE.Color('#ebe7e0') }, uNight: { value: 0 }, uShade: { value: null },
    uRect: { value: new THREE.Vector4(...data.rect) }, uRim: { value: new THREE.Color('#ffffff') },
  };
  /** the cut of the base, as it is seen; and the cut the shadows were last worked out for */
  const cut = { uCut: { value: new THREE.Vector4(0, 11, 1e3, 1e3) }, uCutN: { value: 4 } };
  const shadowCut = { uCut: { value: new THREE.Vector4(0, 11, 1e3, 1e3) }, uCutN: { value: 4 } };
  const map = new THREE.DataTexture(data.shade, 512, 512, THREE.RGBAFormat);
  map.magFilter = map.minFilter = THREE.LinearFilter; map.needsUpdate = true;
  G.uShade.value = map;

  /** One material per thing that can take colour; they share one compiled program. */
  function porcelain(hue = '#3d5a9e', opts = {}, { at = null, merged = false } = {}) {
    const own = { uTrue: { value: 0 }, uHue: { value: new THREE.Color(hue) }, uLit: { value: 1 }, uTone: { value: 1 } };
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
          uniform vec3 uClay, uHue, uRim; uniform float uTrue, uNight, uLit, uTone; uniform sampler2D uShade; uniform vec4 uRect;`)
        .replace('#include <color_fragment>', `
          float luma = dot(vColor.rgb, vec3(0.2126, 0.7152, 0.0722));
          float tone = smoothstep(0.02, 0.62, luma);
          vec3 clay = uClay * mix(0.79, 1.05, tone);
          vec3 work = uHue * mix(0.72, 1.5, tone);
          work = mix(work, uClay * 1.08, smoothstep(0.74, 0.92, luma));
          diffuseColor.rgb = mix(clay, work, uTrue);
          vec4 lm = texture2D(uShade, (vWP.xz - uRect.xy) / uRect.zw + 0.5);
          float hy = max(vWP.y, 0.0);
          diffuseColor.rgb *= 1.0 - lm.a * exp(-hy * 1.3) * 0.62;
          diffuseColor.rgb *= (0.9 + 0.1 * smoothstep(-0.2, 3.5, vWP.y)) * uTone;`)
        .replace('#include <emissivemap_fragment>', `
          float fr = 1.0 - saturate(dot(normal, normalize(vViewPosition)));
          totalEmissiveRadiance += uRim * fr * fr * fr * 0.07;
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
  floor.userData.uTone.value = 0.86; // the ground a shade darker, so that what stands on it reads
  await breathe();
  for (const [i, part] of data.park.entries()) {
    const m = mesh(part, i === 0 ? floor : rest, scene);
    m.position.fromArray(part.at);
    if (i === 0) m.castShadow = false;
    await breathe();
  }

  const houses = {};
  for (const { place, body, lid } of [...data.houses, data.hall]) {
    const own = { at: [place.x, place.z] };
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
  return { scene, houses, G, cut, shadowCut };
}
