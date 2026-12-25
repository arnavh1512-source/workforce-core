// The townspeople. One skinned mesh each (one draw call): body, face, hair and
// every prop are in it, props hide by scaling their bone to nothing.
// Arms and legs are two-bone IK, so feet stay planted while the body bounces.
import * as THREE from 'three';
import { Kit, toyMaterial, box, ball as _ball, dome as _dome, rbox, torus as _torus, cyl as _cyl, cone as _cone, lathe as _lathe, capsule as _capsule, puck as _puck, extrude, tube as _tube, heartShape, clamp, smooth, rng } from './build.js';

export const HAIR_STYLES = ['short', 'side', 'quiff', 'spiky', 'curly', 'afro', 'buzz', 'bald', 'bob', 'long', 'ponytail', 'pigtails', 'bun', 'wavy'];
export const EXTRAS = ['glasses', 'cap', 'bun', 'beard', 'bow', 'moustache', 'headset', 'beanie', 'scarf', 'flower', 'freckles', 'roundglasses'];
export const POSES = ['idle', 'walk', 'run', 'sit', 'type', 'phone', 'talk', 'wave', 'cheer', 'dance', 'jump', 'climb', 'slide', 'swing', 'seesaw', 'spin', 'kick', 'eat', 'fly', 'glide', 'drive', 'startled', 'think', 'sleep'];
/** Seats are this high above person.root for all seated poses. */
export const SEAT_HEIGHT = 0.55;
/** Everyone is drawn this much bigger than life, so they read from the opening view. */
const CHAR = 1.24;
const SEATED = ['sit', 'type', 'swing', 'seesaw', 'drive', 'sleep', 'slide'];

const skinMat = toyMaterial({}, 0.16);

// ---- skeleton ------------------------------------------------------------
const B = {}; let nb = 0;
for (const n of ['hips', 'torso', 'head', 'eyes', 'arc', 'mouth', 'smile', 'brow', 'hair', 'tie', 'aLU', 'aLF', 'aRU', 'aRF', 'file', 'phone', 'ice', 'cup', 'parcel', 'jet', 'flame', 'gliderB', 'lLU', 'lLF', 'lRU', 'lRF', 'fL', 'fR']) B[n] = nb++;
const BIND = [];
const bindAt = (n, parent, x, y, z) => { BIND[B[n]] = { n, parent, x, y, z }; };
const SHX = 0.35, SHY = 1.08, A1 = 0.29, A2 = 0.29, LX = 0.17, LY = 0.5, L1 = 0.22, L2 = 0.2, ANK = 0.1;
bindAt('hips', null, 0, 0.55, 0);
bindAt('torso', 'hips', 0, 0.72, 0);
bindAt('head', 'torso', 0, 1.24, 0);
bindAt('eyes', 'head', 0, 1.8, 0);
bindAt('arc', 'head', 0, 1.8, 0);
bindAt('mouth', 'head', 0, 1.6, 0.55);
bindAt('smile', 'head', 0, 1.6, 0.55);
bindAt('brow', 'head', 0, 2.0, 0);
bindAt('hair', 'head', 0, 2.1, -0.45);
bindAt('tie', 'torso', 0, 1.15, 0.3);
bindAt('aLU', 'torso', SHX, SHY, 0); bindAt('aLF', 'torso', SHX, SHY - A1, 0);
bindAt('aRU', 'torso', -SHX, SHY, 0); bindAt('aRF', 'torso', -SHX, SHY - A1, 0);
bindAt('file', 'torso', 0, 1, 0); bindAt('phone', 'torso', 0, 1, 0); bindAt('ice', 'torso', 0, 1, 0); bindAt('cup', 'torso', 0, 1, 0); bindAt('parcel', 'torso', 0, 1, 0);
bindAt('jet', 'torso', 0, 0.95, -0.34); bindAt('flame', 'jet', 0, 0.62, -0.5);
bindAt('gliderB', null, 0, 2.1, 0);
bindAt('lLU', null, LX, LY, 0); bindAt('lLF', null, LX, LY - L1, 0);
bindAt('lRU', null, -LX, LY, 0); bindAt('lRF', null, -LX, LY - L1, 0);
bindAt('fL', null, LX, ANK, 0); bindAt('fR', null, -LX, ANK, 0);
// Left is the character's own left: +x when facing +z.

// ---- pose channels -------------------------------------------------------
let nc = 0; const ch = () => nc++;
const HX = ch(), HY = ch(), HZ = ch(), HRX = ch(), HRY = ch(), HRZ = ch(), SQ = ch(), TX = ch(), TY = ch(), TZ = ch(), NX = ch(), NY = ch(), NZ = ch(),
  LHX = ch(), LHY = ch(), LHZ = ch(), RHX = ch(), RHY = ch(), RHZ = ch(), LEO = ch(), REO = ch(),
  LFX = ch(), LFY = ch(), LFZ = ch(), LFP = ch(), RFX = ch(), RFY = ch(), RFZ = ch(), RFP = ch(),
  EYE = ch(), ARC = ch(), MO = ch(), SM = ch(), BR = ch(), LOOK = ch();
const NCH = nc;

const { sin, cos, abs, max, min, PI } = Math;
function rest(o) {
  o.fill(0);
  o[SQ] = 1; o[EYE] = 1; o[SM] = 1; o[LOOK] = 1;
  o[LHX] = 0.56; o[LHY] = 0.6; o[LHZ] = 0.1; o[RHX] = -0.56; o[RHY] = 0.6; o[RHZ] = 0.1;
  o[LFX] = 0.18; o[LFY] = ANK; o[RFX] = -0.18; o[RFY] = ANK;
}
const L = (o, x, y, z) => { o[LHX] = x; o[LHY] = y; o[LHZ] = z; };
const R = (o, x, y, z) => { o[RHX] = x; o[RHY] = y; o[RHZ] = z; };
const FL = (o, x, y, z, p) => { o[LFX] = x; o[LFY] = y; o[LFZ] = z; o[LFP] = p; };
const FR = (o, x, y, z, p) => { o[RFX] = x; o[RFY] = y; o[RFZ] = z; o[RFP] = p; };
function seated(o, t, kick) {
  o[HY] = 0.12;
  const k = sin(t * 2.3) * kick;
  FL(o, 0.2, 0.3 + max(0, k) * 0.12, 0.47 + k * 0.05, -0.25 - k * 0.35);
  FR(o, -0.2, 0.3 + max(0, -k) * 0.12, 0.47 - k * 0.05, -0.25 + k * 0.35);
}

const POSE = {
  idle(o, p, t) {
    const b = sin(t * 2.1), w = sin(t * 0.62 + p.sd);
    o[SQ] = 1 + b * 0.016; o[HX] = w * 0.045; o[HRZ] = -w * 0.045; o[TZ] = w * 0.05; o[NZ] = w * 0.07;
    o[NY] = sin(t * 0.37 + p.sd * 2) * 0.35 * smooth(-0.2, 0.5, sin(t * 0.21 + p.sd)); o[NX] = -0.04 + b * 0.015;
    o[LHY] += b * 0.02; o[RHY] += b * 0.02; o[LHZ] += w * 0.05; o[RHZ] -= w * 0.05;
  },
  walk(o, p, t) { stride(o, p.ph, 0.27, 0.13, 0.055, 0.07, 0.3); },
  run(o, p, t) {
    stride(o, p.ph, 0.4, 0.24, 0.13, 0.22, 0.42);
    const s = sin(p.ph); o[LHY] = 0.86 + s * -0.1; o[RHY] = 0.86 + s * 0.1; o[MO] = 0.25;
  },
  sit(o, p, t) {
    seated(o, t, 1); const b = sin(t * 2);
    o[SQ] = 1 + b * 0.014; o[TX] = -0.04; o[NZ] = sin(t * 0.8 + p.sd) * 0.09; o[NY] = sin(t * 0.33 + p.sd) * 0.3;
    L(o, 0.44, 0.62, 0.24); R(o, -0.44, 0.62, 0.24);
  },
  type(o, p, t) {
    seated(o, t, 0.25);
    const burst = smooth(-0.5, -0.1, sin(t * 0.9 + p.sd)), a = sin(t * 17) * burst, c = sin(t * 13.3 + 1) * burst;
    o[TX] = 0.13 + sin(t * 1.4) * 0.02; o[SQ] = 1 + sin(t * 2.2) * 0.012;
    o[NX] = 0.12 * burst - 0.05 + a * 0.012; o[NY] = (1 - burst) * 0.3 * sin(p.sd * 7); o[NZ] = sin(t * 0.9 + p.sd) * 0.08;
    L(o, 0.2 + c * 0.03, 0.83 + max(0, a) * 0.07, 0.62); R(o, -0.2 + a * 0.03, 0.83 + max(0, -a) * 0.07, 0.62);
    o[LEO] = 0.6; o[REO] = 0.6; o[LOOK] = 0.3;
  },
  phone(o, p, t) {
    POSE.idle(o, p, t);
    const g = sin(t * 2.6 + p.sd), g2 = sin(t * 1.7);
    L(o, 0.76, 1.6, 0.16); o[LEO] = 1;
    o[NZ] = -0.13 + g2 * 0.05; o[NY] = 0.1 + g2 * 0.14; o[NX] = max(0, sin(t * 3.1)) * 0.1;
    R(o, -0.55 - g * 0.05, 0.86 + g * 0.12, 0.34 + g2 * 0.1);
    o[HRY] = g2 * 0.12; o[TY] = -g2 * 0.08; o[SQ] = 1 + sin(t * 4.2) * 0.018;
  },
  talk(o, p, t) {
    POSE.idle(o, p, t);
    const a = sin(t * 2.9 + p.sd), b = sin(t * 2.1 + 1 + p.sd), n = max(0, sin(t * 4.4));
    L(o, 0.55 + b * 0.08, 0.86 + b * 0.16, 0.42 + a * 0.08); R(o, -0.55 - a * 0.08, 0.86 + a * 0.18, 0.42 + b * 0.08);
    o[TX] = 0.05 + a * 0.03; o[NX] = n * 0.12 - 0.04; o[NZ] = b * 0.09; o[SQ] = 1 + sin(t * 4.4) * 0.02; o[BR] = max(0, a) * 0.7;
  },
  wave(o, p, t) {
    POSE.idle(o, p, t);
    const w = sin(t * 9);
    R(o, -0.8 - w * 0.17, 1.72 - abs(w) * 0.05, 0.16); o[REO] = 1;
    o[HRZ] = 0.07; o[TZ] = 0.06 + w * 0.025; o[NZ] = -0.12 + w * 0.03; o[SQ] = 1 + abs(sin(t * 4.5)) * 0.03; o[HY] = abs(w) * 0.02;
    o[LHX] = 0.62; o[LHY] = 0.72; o[MO] = 0.5; o[BR] = 0.6;
  },
  cheer(o, p, t) {
    const c = (t * 1.9) % 1, air = c < 0.62 ? sin(c / 0.62 * PI) : 0, land = c >= 0.62 ? sin((c - 0.62) / 0.38 * PI) : 0;
    o[HY] = air * 0.42 - land * 0.1; o[SQ] = 1 + air * 0.08 - land * 0.13;
    const w = sin(t * 12);
    L(o, 0.62 + w * 0.05, 1.72 + air * 0.1 - land * 0.35, 0.12); R(o, -0.62 + w * 0.05, 1.72 + air * 0.1 - land * 0.35, 0.12);
    FL(o, 0.2 + air * 0.08, ANK + air * 0.36, -air * 0.12, air * 0.5); FR(o, -0.2 - air * 0.08, ANK + air * 0.36, -air * 0.12, air * 0.5);
    o[NX] = -0.16 + land * 0.2; o[NZ] = sin(t * 5.9) * 0.1; o[MO] = 1; o[ARC] = 1; o[EYE] = 0; o[BR] = 1;
  },
  dance(o, p, t) {
    const b = t * 2 * PI, v = Math.floor(p.sd * 3) % 3, s = sin(b), d = abs(sin(b)), h = sin(b / 2);
    o[HX] = s * 0.13; o[HY] = -0.07 + d * 0.09; o[HRZ] = -s * 0.13; o[TZ] = s * 0.22; o[HRY] = h * 0.3; o[SQ] = 0.97 + d * 0.06;
    o[NZ] = -s * 0.2; o[NX] = 0.1 - d * 0.16;
    if (v === 0) { L(o, 0.6, 1.2 + s * 0.45, 0.25); R(o, -0.6, 1.2 - s * 0.45, 0.25); }
    else if (v === 1) { L(o, 0.5 + s * 0.24, 1.6, 0.2); R(o, -0.5 + s * 0.24, 1.6, 0.2); }
    else { L(o, 0.3 + s * 0.3, 0.95, 0.5 + h * 0.1); R(o, -0.3 + s * 0.3, 0.95, 0.5 - h * 0.1); }
    FL(o, 0.22, ANK + max(0, -s) * 0.17, max(0, -s) * 0.1, max(0, -s) * 0.4); FR(o, -0.22, ANK + max(0, s) * 0.17, max(0, s) * 0.1, max(0, s) * 0.4);
    o[ARC] = h > 0.2 ? 1 : 0; o[EYE] = h > 0.2 ? 0 : 1; o[MO] = 0.45; o[BR] = 0.5;
  },
  jump(o, p, t) {
    let air, land = 0, v;
    if (p.still > 0.35) { // nobody moves the root: hop on the spot
      const c = (t * 1.5) % 1; air = c < 0.68 ? sin(c / 0.68 * PI) : 0; land = c >= 0.68 ? sin((c - 0.68) / 0.32 * PI) : 0;
      v = c < 0.68 ? cos(c / 0.68 * PI) * smooth(0, 0.16, c) * (1 - smooth(0.54, 0.68, c)) : 0; o[HY] = air * 0.6 - land * 0.12; o[SQ] = 1 + abs(v) * 0.09 - land * 0.14;
    } else {
      v = clamp(p.vy / 6, -1, 1); air = clamp(p.root.position.y - p.groundY, 0, 1);
      land = clamp(1 - air * 6, 0, 1); o[SQ] = 1 + abs(v) * 0.1 - land * 0.12; o[HY] = -land * 0.1;
    }
    const up = clamp(v, 0, 1), dn = clamp(-v, 0, 1), top = air * (1 - abs(v));
    L(o, 0.72 + top * 0.1, 0.9 + up * 0.75 + dn * 0.5 - land * 0.25, 0.1 + top * 0.2); R(o, -0.72 - top * 0.1, 0.9 + up * 0.75 + dn * 0.5 - land * 0.25, 0.1 + top * 0.2);
    const base = o[HY];
    FL(o, 0.2 + top * 0.14, ANK + max(0, base) + top * 0.18, top * 0.24 - up * 0.1, up * 0.6 - top * 0.3);
    FR(o, -0.2 - top * 0.14, ANK + max(0, base) + top * 0.18, top * 0.24 - up * 0.1, up * 0.6 - top * 0.3);
    o[NX] = -0.12 + dn * 0.2; o[ARC] = air > 0.45 ? 1 : 0; o[EYE] = 1 - o[ARC]; o[MO] = 0.8; o[BR] = 1;
  },
  climb(o, p, t) {
    const s = sin(t * 7), c = cos(t * 7);
    o[HRX] = 0.12; o[HY] = abs(c) * 0.05; o[HRZ] = s * 0.07; o[TZ] = -s * 0.08; o[NX] = -0.3; o[NZ] = s * 0.06;
    L(o, 0.3, 1.35 + s * 0.28, 0.52); R(o, -0.3, 1.35 - s * 0.28, 0.52);
    FL(o, 0.2, 0.24 - s * 0.2, 0.3, 0); FR(o, -0.2, 0.24 + s * 0.2, 0.3, 0);
  },
  slide(o, p, t) {
    o[HY] = 0.12; o[HRX] = -0.28; o[TX] = 0.05; o[NX] = 0.1;
    const w = sin(t * 13);
    L(o, 0.66, 1.65 + w * 0.05, 0.12); R(o, -0.66, 1.65 - w * 0.05, 0.12);
    FL(o, 0.24, 0.52, 0.52, -0.5); FR(o, -0.24, 0.52, 0.52, -0.5);
    o[MO] = 1; o[ARC] = 1; o[EYE] = 0; o[BR] = 1; o[LOOK] = 0.2;
  },
  swing(o, p, t) {
    const f = clamp(p.vf / 2.6, -1, 1); // legs kick out going forward, tuck going back
    o[HY] = 0.12; o[HRX] = -0.2 * f; o[TX] = -0.06 - 0.1 * f; o[NX] = 0.06 + 0.1 * f;
    L(o, 0.5, 1.28, 0.2); R(o, -0.5, 1.28, 0.2); o[LEO] = 0.7; o[REO] = 0.7;
    const y = 0.26 + max(0, f) * 0.26, z = 0.3 + f * 0.22;
    FL(o, 0.19, y, z, -0.2 - f * 0.4); FR(o, -0.19, y, z, -0.2 - f * 0.4);
    o[MO] = 0.6; o[ARC] = f > 0.55 ? 1 : 0; o[EYE] = 1 - o[ARC]; o[LOOK] = 0.4;
  },
  seesaw(o, p, t) {
    const v = clamp(p.vy / 2.2, -1, 1);
    o[HY] = 0.12 + max(0, v) * 0.06; o[TX] = 0.08 - v * 0.08; o[SQ] = 1 + v * 0.06; o[NX] = -0.04 + v * 0.1;
    L(o, 0.2, 0.86, 0.56); R(o, -0.2, 0.86, 0.56); o[LEO] = 0.5; o[REO] = 0.5;
    FL(o, 0.36, 0.16 - v * 0.06, 0.2, v * 0.3); FR(o, -0.36, 0.16 - v * 0.06, 0.2, v * 0.3);
    o[MO] = 0.35 + max(0, v) * 0.6; o[ARC] = v > 0.5 ? 1 : 0; o[EYE] = 1 - o[ARC]; o[BR] = 0.6; o[LOOK] = 0.5;
  },
  spin(o, p, t) { // riding the merry-go-round: one hand on the bar, leaning out
    const w = sin(t * 3.1);
    o[HRZ] = -0.2; o[TZ] = -0.1 + w * 0.04; o[NZ] = 0.2; o[NX] = -0.1;
    L(o, 0.5, 1.02, 0.42); R(o, -0.8, 1.45 + w * 0.12, 0.05 + w * 0.12);
    FL(o, 0.2, ANK, 0.08, 0); FR(o, -0.24, ANK, -0.08, 0);
    o[MO] = 0.8; o[ARC] = 1; o[EYE] = 0; o[BR] = 1; o[SQ] = 1 + sin(t * 6.2) * 0.02;
  },
  kick(o, p, t) {
    const c = p.pt, a = smooth(0, 0.16, c) * (1 - smooth(0.16, 0.3, c)), k = smooth(0.18, 0.32, c) * (1 - smooth(0.42, 0.85, c));
    POSE.idle(o, p, t);
    FR(o, -0.16, ANK + a * 0.24 + k * 0.36, -a * 0.42 + k * 0.6, a * 0.8 - k * 0.5);
    o[HRX] = a * 0.12 - k * 0.24; o[HRY] = a * 0.3 - k * 0.3; o[HY] = k * 0.07; o[NX] = 0.22 * (1 - k);
    L(o, 0.66 + k * 0.08, 0.95, -0.25 * a + 0.4 * a + k * 0.25); R(o, -0.7, 0.95, 0.35 * a - k * 0.35);
    o[SQ] = 1 - a * 0.06 + k * 0.05; o[MO] = k * 0.6;
  },
  eat(o, p, t) {
    POSE.idle(o, p, t);
    const c = (t * 0.42 + p.sd) % 1, u = smooth(0.1, 0.25, c) * (1 - smooth(0.62, 0.8, c)), lick = u * max(0, sin(t * 7));
    R(o, -0.4 + u * 0.24, 0.98 + u * 0.32, 0.5 + u * 0.14); o[REO] = 0.8;
    o[NX] = u * 0.1 + lick * 0.08; o[NY] = -u * 0.1; o[MO] = lick * 0.7; o[ARC] = u > 0.7 ? 1 : 0; o[EYE] = 1 - o[ARC]; o[SQ] = 1 + lick * 0.02;
  },
  fly(o, p, t) {
    const b = sin(t * 3), f = sin(t * 21), v = clamp(p.vf / 9, 0, 1);
    o[HY] = 0.1 + b * 0.07; o[HRX] = 0.18 + v * 0.45; o[NX] = -0.12 - v * 0.38; o[TZ] = sin(t * 1.7) * 0.05; o[SQ] = 1.02 + b * 0.015;
    L(o, 0.76, 0.86 + b * 0.05, -0.12 - v * 0.1); R(o, -0.76, 0.86 - b * 0.05, -0.12 - v * 0.1);
    FL(o, 0.17, 0.14 + b * 0.06, -0.22 - v * 0.3 + f * 0.02, 0.8); FR(o, -0.17, 0.2 + b * 0.06, -0.32 - v * 0.3 - f * 0.02, 0.8);
    o[MO] = 0.35; o[BR] = 0.5;
  },
  glide(o, p, t) {
    const b = sin(t * 1.8), f = sin(t * 5);
    o[HY] = 0.55 + b * 0.05; o[HZ] = -0.45; o[HRX] = 0.95; o[TX] = 0.1; o[NX] = -0.72; o[NZ] = b * 0.06;
    L(o, 0.44, 1.48, 0.55); R(o, -0.44, 1.48, 0.55);
    FL(o, 0.17, 0.62 + f * 0.05, -0.85, 1.4); FR(o, -0.17, 0.66 - f * 0.05, -0.92, 1.4);
    o[MO] = 0.6; o[BR] = 0.8; o[LOOK] = 0.4;
  },
  drive(o, p, t) {
    seated(o, t, 0); const s = sin(t * 1.9 + p.sd) * 0.05, r = p.yawRate * 0.12;
    o[TX] = -0.03; o[SQ] = 1 + sin(t * 9) * 0.008; o[TZ] = -r; o[NZ] = r + s; o[NX] = 0.02;
    L(o, 0.24, 0.98 + s + r, 0.56); R(o, -0.24, 0.98 - s - r, 0.56); o[LEO] = 0.6; o[REO] = 0.6;
    o[MO] = 0.12;
  },
  startled(o, p, t) {
    const c = p.pt, j = c < 0.4 ? sin(c / 0.4 * PI) : 0, a = 1 - smooth(0.7, 1.3, c), s = sin(t * 31) * 0.02 * a;
    o[HY] = j * 0.45; o[SQ] = 1 + j * 0.12 - (c > 0.4 ? sin(clamp((c - 0.4) / 0.25, 0, 1) * PI) * 0.12 : 0);
    L(o, 0.62 + a * 0.16, 0.7 + a * 0.55, 0.14 + a * 0.1 + s); R(o, -0.62 - a * 0.16, 0.7 + a * 0.55, 0.14 + a * 0.1 - s);
    FL(o, 0.22, ANK + j * 0.35, 0, j * 0.5); FR(o, -0.22, ANK + j * 0.35, 0, j * 0.5);
    o[TX] = -0.1 * a; o[NX] = -0.1 * a; o[EYE] = 1 + 0.32 * a; o[BR] = 1.6 * a; o[MO] = 0.75 * a; o[SM] = 1 - a;
  },
  think(o, p, t) {
    POSE.idle(o, p, t);
    const b = sin(t * 1.3 + p.sd);
    R(o, -0.16, 1.17 + sin(t * 5) * 0.012, 0.6); L(o, -0.12, 0.88, 0.48); o[REO] = 0.3; o[LEO] = 0.7;
    o[NZ] = 0.16 + b * 0.04; o[NX] = -0.16; o[NY] = 0.18 + b * 0.16; o[SM] = 0.5; o[BR] = 0.8; o[TZ] = -0.04;
  },
  sleep(o, p, t) {
    seated(o, t, 0); const b = sin(t * 1.25);
    o[TX] = 0.08 + b * 0.02; o[SQ] = 1 + b * 0.03; o[NX] = 0.34 + b * 0.05; o[NZ] = 0.22;
    L(o, 0.18, 0.72, 0.4); R(o, -0.18, 0.72, 0.4); o[LEO] = 0.8; o[REO] = 0.8;
    o[EYE] = 0; o[ARC] = -1; o[SM] = 0.4; o[MO] = 0.16 + b * 0.1; o[LOOK] = 0;
  },
};
function stride(o, ph, A, lift, bounce, lean, arm) {
  const s = sin(ph), c = cos(ph), up = abs(c);
  // feet: planted while going back, lifted while swinging forward
  FL(o, 0.13, ANK + max(0, c) * lift, s * A, s > 0 ? -s * 0.4 * max(0, c + 0.4) : -s * 0.7);
  FR(o, -0.13, ANK + max(0, -c) * lift, -s * A, s < 0 ? s * 0.4 * max(0, 0.4 - c) : s * 0.7);
  o[HY] = -bounce * 0.55 + up * bounce * 1.5; o[SQ] = 0.975 + up * 0.055;
  o[HX] = c * 0.045; o[HRZ] = -c * 0.06; o[HRY] = -s * 0.16; o[TY] = s * 0.3; o[TZ] = c * 0.07; o[HRX] = lean; o[TX] = lean * 0.2;
  o[NX] = -lean * 0.8 + (0.5 - up) * 0.09; o[NY] = -s * 0.12; o[NZ] = -c * 0.045;
  L(o, 0.55, 0.68 + abs(s) * 0.08, 0.08 - s * arm); R(o, -0.55, 0.68 + abs(s) * 0.08, 0.08 + s * arm);
}

// ---- geometry ------------------------------------------------------------
const HEAD = { x: 0.7, y: 0.65, z: 0.65, cy: 1.86 };
const onHead = (x, y, out = 0) => { // point on the face surface in front
  const u = x / HEAD.x, v = (y - HEAD.cy) / HEAD.y;
  return HEAD.z * Math.sqrt(max(0, 1 - u * u - v * v)) + out;
};
const dark = (c, k) => '#' + new THREE.Color(c).multiplyScalar(k).getHexString();
const mixc = (a, b, k) => '#' + new THREE.Color(a).lerp(new THREE.Color(b), k).getHexString();

function limb(k, x, yTop, l1, l2, r0, r1, colTop, colLow, split, bU, bF, taper = 1) {
  // a smooth sleeve from yTop down, bending around the joint
  const total = l1 + l2, rows = q(5, 3), pts = [];
  pts.push([0.001, -total - r1 * 0.6]);
  for (let i = 0; i <= rows; i++) { const u = i / rows; pts.push([(r1 + (r0 - r1) * u) * taper, -total + total * u]); }
  pts.push([r0 * 0.7, r0 * 0.62]); pts.push([0.001, r0 * 0.9]);
  const g = lathe(pts, 7), jy = yTop - l1;
  const weigh = (vx, vy) => [bU, bF, 1 - smooth(jy - 0.09, jy + 0.09, vy)];
  if (split === undefined) k.add(g, colTop, { p: [x, yTop, 0], weigh });
  else k.add(g, colTop, { p: [x, yTop, 0], weigh });
}

// Hair is one shell whose edge (the hairline) is drawn per style: angle from the crown for each way round.
const LINES = {
  plain: (a, m) => 1.06, buzz: (a, m) => 1.02,
  short: (a, m) => 1.1 + 0.13 * abs(sin(a * 4.2 + 0.4)),
  bangs: (a, m) => 1.27 + 0.05 * abs(sin(a * 5)) - m * 0.05,
  side: (a, m) => a > -0.42 ? 0.93 + 0.36 * smooth(-0.42, 0.75, a) : 0.93 + 0.3 * smooth(0.42, 0.75, -a),
  part: (a, m) => 0.9 + 0.36 * smooth(0.05, 0.85, m),
  zig: (a, m) => 1.02 + 0.2 * abs(((a * 1.9 + 100) % 1) - 0.5) * 2,
  up: (a, m) => 0.96 + 0.08 * m,
  beard: (a, m) => 1.1 + 0.2 * smooth(0.1, 0.34, m) + 0.32 * smooth(0.5, 1.15, m) - 1.05 * smooth(1.35, 1.9, m),
};
const shells = new Map();
function shell(line) {
  let g = shells.get(line + Q); if (g) return g;
  const n = q(34), rows = q(6), pos = [], nor = [], idx = [], f = LINES[line];
  for (let i = 0; i <= n; i++) {
    const u = i / n * 2 - 1, a = u * PI * (0.52 + 0.48 * u * u), m = abs(a); // denser in front
    const th = line === 'beard' ? f(a, m) : f(a, m) * (1 - smooth(0.75, 1.15, m)) + 1.62 * smooth(0.75, 1.15, m) + 0.42 * smooth(1.6, 2.4, m);
    for (let j = 0; j <= rows + 1; j++) { const t = th * min(j, rows) / rows, r = j > rows ? 0.92 : 1, x = sin(a) * sin(t), y = cos(t), z = cos(a) * sin(t); pos.push(x * r, y * r, z * r); nor.push(x, j > rows ? y - 0.5 : y, z); }
  }
  const w = rows + 2; for (let i = 0; i < n; i++) for (let j = 0; j < w - 1; j++) { const p = i * w + j; if (j) idx.push(p, p + 1, p + w); idx.push(p + 1, p + w + 1, p + w); }
  g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setIndex(idx); shells.set(line + Q, g); return g;
}

function hairDo(k, style, c, R_) {
  const lt = mixc(c, '#ffffff', 0.13), h = B.head, hy = HEAD.cy;
  const cap = (line, s = 1.07) => k.add(shell(line), dark(c, 0.86), { p: [0, hy, -0.012], s: [HEAD.x * s, HEAD.y * s * 1.03, HEAD.z * s * 1.01], top: mixc(c, lt, 0.7), bone: h, gloss: 0.2 });
  const blob = (x, y, z, s, o = {}) => k.add(ball(8, 5), dark(c, 0.9), { p: [x, y, z], s, top: lt, bone: h, gloss: 0.2, ...o });
  switch (style) {
    case 'bald': k.add(ball(6, 4), '#ffffff', { p: [0.22, 2.42, 0.28], s: [0.09, 0.03, 0.06], r: [0.4, 0, -0.35], bone: h }); break;
    case 'buzz': cap('buzz', 1.03); break;
    case 'spiky':
      cap('zig', 1.06);
      for (let i = 0; i < 9; i++) { const a = i / 9 * PI * 2, rr = i % 2 ? 0.42 : 0.3; k.add(cone(0.17, 0.42, 7), c, { p: [sin(a) * rr, 2.46 + (i % 2 ? -0.06 : 0.05), cos(a) * rr - 0.06], r: [cos(a) * 0.65, 0, -sin(a) * 0.65], top: lt, bone: i % 3 ? h : B.hair }); }
      k.add(cone(0.18, 0.5, 7), c, { p: [0, 2.6, -0.04], r: [0.1, 0, 0], top: lt, bone: B.hair });
      break;
    case 'curly': case 'afro': {
      const big = style === 'afro' ? 1.18 : 1;
      cap('plain', 1.05);
      for (let i = 0; i < 15; i++) {
        const y = 1 - i / 15 * 1.05, rr = Math.sqrt(1 - y * y), a = i * 2.4;
        const X = sin(a) * rr, Z = cos(a) * rr; if (Z > 0.45 && y < 0.55) continue;
        blob(X * 0.62 * big, hy + 0.1 + y * 0.6 * big, Z * 0.58 * big - 0.05, (0.24 + (i % 3) * 0.03) * big, { bone: i < 4 ? B.hair : h });
      }
      break;
    }
    case 'bob':
      cap('bangs', 1.09);
      for (const s of [-1, 1]) k.add(capsule(0.2, 0.42, 3, 8), dark(c, 0.92), { p: [s * 0.6, 1.72, -0.06], s: [0.75, 1, 1.45], r: [0, 0, s * 0.06], top: lt, bone: h, gloss: 0.2 });
      k.add(rbox(1.18, 0.7, 0.5, 0.22, 1), dark(c, 0.92), { p: [0, 1.68, -0.4], bone: h });
      break;
    case 'long': case 'wavy':
      cap('part', 1.09);
      k.add(rbox(1.16, 1.15, 0.42, 0.2, 2), dark(c, 0.9), { p: [0, 1.4, -0.44], top: c, weigh: (x, y) => [h, B.hair, 0.8 * (1 - smooth(1.05, 1.75, y))] });
      for (const s of [-1, 1]) {
        k.add(capsule(0.17, 0.75, 3, 8), c, { p: [s * 0.6, 1.52, -0.06], r: [0, 0, s * 0.05], top: lt, weigh: (x, y) => [h, B.hair, 0.7 * (1 - smooth(1.05, 1.75, y))], gloss: 0.2 });
        if (style === 'wavy') for (let i = 0; i < 3; i++) blob(s * (0.62 + (i % 2) * 0.05), 1.75 - i * 0.3, -0.04, 0.19);
      }
      break;
    case 'ponytail':
      cap('side');
      k.add(torus(0.12, 0.06, 5, 10), '#ff6b5e', { p: [0, 2.22, -0.62], r: [0.6, 0, 0], bone: B.hair });
      k.add(capsule(0.19, 0.5, 4, 9), c, { p: [0, 1.86, -0.86], r: [0.32, 0, 0], s: [1, 1, 0.9], top: lt, bone: B.hair, gloss: 0.2 });
      break;
    case 'pigtails':
      cap('bangs');
      for (const s of [-1, 1]) {
        k.add(torus(0.1, 0.05, 5, 9), '#ffd34d', { p: [s * 0.68, 2.12, -0.2], r: [0, PI / 2, 0], bone: h });
        k.add(ball(10, 8), c, { p: [s * 0.88, 1.98, -0.22], s: [0.22, 0.31, 0.22], r: [0, 0, s * 0.35], top: lt, bone: B.hair, gloss: 0.2 });
      }
      break;
    case 'bun':
      cap('part');
      blob(0, 2.62, -0.2, 0.25, { bone: B.hair }); k.add(torus(0.16, 0.05, 5, 12), '#ffffff', { p: [0, 2.47, -0.16], r: [PI / 2 - 0.2, 0, 0], bone: h });
      break;
    case 'quiff':
      cap('up', 1.05); blob(0, 2.4, 0.36, [0.4, 0.23, 0.26], { r: [-0.4, 0, 0] }); blob(0.14, 2.52, 0.3, [0.25, 0.18, 0.2], { bone: B.hair });
      break;
    case 'boss':
      cap('part', 1.07);
      blob(0.1, 2.38, 0.36, [0.4, 0.17, 0.22], { r: [-0.35, 0, -0.18], gloss: 0.35 }); blob(-0.18, 2.42, 0.26, [0.26, 0.13, 0.22], { r: [-0.2, 0, 0.25], gloss: 0.35 });
      for (const s of [-1, 1]) k.add(ball(8, 6), '#ffffff', { p: [s * 0.65, 1.92, 0.02], s: [0.09, 0.22, 0.2], bone: h });
      break;
    case 'side':
      cap('side', 1.08);
      break;
    default: // short
      cap('short');
  }
}

const GLIDER_COLS = ['#ff6b5e', '#ffd34d', '#4cc9a6', '#4aa8ff', '#ff8fc0', '#ff9d3d'];
function delta(x0, x1) { // one coloured panel of the hang glider, tip forward
  const zf = (x) => 1.25 - abs(x) * 0.62, zb = (x) => -0.85 - abs(x) * 0.12 + (abs(x) > 0.1 ? 0.12 * cos(x * 4.2) : 0.1), y = (x, u) => 0.34 - abs(x) * 0.13 + sin(u * PI) * 0.16;
  const n = 5, pos = [], idx = [];
  for (let i = 0; i <= n; i++) for (const x of [x0, x1]) { const u = i / n; pos.push(x, y(x, u), zf(x) + (zb(x) - zf(x)) * u); }
  for (let i = 0; i < n; i++) { const a = i * 2; idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2); }
  const m = pos.length / 3; for (let i = 0; i < m; i++) pos.push(pos[i * 3], pos[i * 3 + 1] - 0.025, pos[i * 3 + 2]);
  const l = idx.length; for (let i = 0; i < l; i += 3) idx.push(idx[i] + m, idx[i + 2] + m, idx[i + 1] + m);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setIndex(idx); g.computeVertexNormals(); return g;
}

// lower detail for people seen from far away: fewer sides, no tiny parts
let Q = 1; const q = (n, lo = 4) => Q === 1 ? n : max(lo, Math.round(n * Q));
const ball = (a, b) => _ball(q(a, 5), q(b, 3)), torus = (R, r, a, b, c) => _torus(R, r, q(a, 3), q(b, 6), c), cyl = (a, b, c, n) => _cyl(a, b, c, q(n, 5)), cone = (a, b, n) => _cone(a, b, q(n, 4)), dome = (a, b, c) => _dome(q(a, 8), q(b, 3), c), lathe = (p, n) => _lathe(p, q(n, 5)), capsule = (a, b, c, d) => _capsule(a, b, q(c, 1), q(d, 5)), tube = (p, r, n, m) => _tube(p, r, q(n, 2), q(m, 3)), puck = (r, h, b, n) => Q === 1 ? _puck(r, h, b, n) : _cyl(r, r, h, 7);

function makeGeometry(o) {
  const k = new Kit({ skin: true }); Q = 1; bodyParts(k, o); const near = k.idx.length;
  props(k, o); const P = k.marks, propIdx = k.idx.slice(near);
  const farStart = k.idx.length, add = k.add; Q = 0.46;
  k.add = (g, c, x = {}) => { if (!g.boundingSphere) g.computeBoundingSphere(); const s = x.s === undefined ? 1 : typeof x.s === 'number' ? x.s : max(...x.s); return g.boundingSphere.radius * s < 0.088 && x.bone !== B.brow && x.bone !== B.eyes ? k : add.call(k, g, c, x); };
  bodyParts(k, o); k.add = add; Q = 1; const far = k.idx.length; for (const i of propIdx) k.idx.push(i);
  P.farStart = farStart; P.farProps = far - near; // add to a near mark to get the same mark in the far copy
  P.near = near; P.gliderFar = P.jetpack + P.farProps; standIn(k, o); P.end = k.idx.length;
  return k;
}
function bodyParts(k, o) {
  const role = o.role, skin = o.skin, sk2 = mixc(skin, '#ff7d6b', 0.18), ex = o.extras, has = (n) => ex.includes(n);
  const boss = role === 'boss', mgr = role === 'manager';
  const top = boss ? '#2c3350' : o.shirt, pants = o.pants, sleeve = boss ? '#2c3350' : o.shirt;
  const bodyW = (x, y) => [B.hips, B.torso, smooth(0.58, 0.86, y)];
  // body: soft pear
  k.add(lathe([[0.001, 0.4], [0.2, 0.41], [0.33, 0.47], [0.385, 0.56], [0.395, 0.63]], 13), pants, { s: [1, 1, 0.86], weigh: bodyW });
  k.add(lathe([[0.404, 0.6], [0.412, 0.64], [0.404, 0.68]], 13), dark(pants, 0.6), { s: [1, 1, 0.86], weigh: bodyW });
  k.add(lathe([[0.398, 0.66], [0.4, 0.76], [0.385, 0.9], [0.345, 1.03], [0.27, 1.14], [0.17, 1.22], [0.12, 1.28]], 13), dark(top, 0.93), { s: [1, 1, 0.86], top: mixc(top, '#ffffff', 0.08), weigh: bodyW });
  const onBody = (y) => 0.86 * (y > 1.03 ? 0.345 - (y - 1.03) * 0.68 : y > 0.9 ? 0.385 - (y - 0.9) * 0.3 : 0.4 - Math.max(0, y - 0.76) * 0.1);
  k.add(cyl(0.05, 0.05, 0.015, 8), '#ffd76a', { p: [0, 0.64, 0.35], r: [PI / 2, 0, 0], bone: B.hips, gloss: 0.6 });
  if (boss) {
    // white shirt wedge, lapels, buttons, pocket square, tails
    k.add(extrude('wedge', (s) => { s.moveTo(-0.17, 0.27); s.lineTo(0.17, 0.27); s.lineTo(0, -0.24); }, 0.05, 0.012), '#ffffff', { p: [0, 0.96, 0.325], r: [-0.34, 0, 0], bone: B.torso });
    for (const s of [-1, 1]) {
      k.add(rbox(0.12, 0.42, 0.05, 0.02), '#3d466b', { p: [s * 0.135, 1.0, 0.335], r: [-0.36, s * 0.3, s * -0.34], bone: B.torso });
      k.add(rbox(0.13, 0.22, 0.3, 0.05), dark('#2c3350', 0.9), { p: [s * 0.2, 0.55, -0.2], bone: B.hips });
    }
    k.add(ball(6, 4), '#ffd76a', { p: [0, 0.74, 0.35], s: 0.03, bone: B.torso, gloss: 0.8 });
    k.add(rbox(0.12, 0.07, 0.03, 0.01), '#ff5a4f', { p: [0.24, 1.0, 0.285], r: [-0.3, 0.6, 0.1], bone: B.torso });
  } else {
    if (mgr) { // waistcoat over a shirt
      const v = o.vest;
      k.add(lathe([[0.412, 0.64], [0.418, 0.76], [0.404, 0.9], [0.366, 1.03], [0.31, 1.11]], 16), v, { s: [1, 1, 0.87], weigh: bodyW });
      k.add(extrude('wedge', (s) => { s.moveTo(-0.17, 0.27); s.lineTo(0.17, 0.27); s.lineTo(0, -0.24); }, 0.05, 0.012), '#ffffff', { p: [0, 1.0, 0.31], r: [-0.42, 0, 0], bone: B.torso });
      for (let i = 0; i < 2; i++) k.add(ball(6, 4), '#fff3d0', { p: [0, 0.71 + i * 0.08, 0.362], s: 0.022, bone: B.torso });
    }
    k.add(rbox(0.11, 0.1, 0.02, 0.008), mixc(mgr ? o.vest : top, '#ffffff', 0.25), { p: [0.2, 0.93, onBody(0.93) * 0.885], r: [-0.2, 0.5, 0], bone: B.torso });
  }
  // collar wings and tie
  for (const s of [-1, 1]) k.add(rbox(0.17, 0.09, 0.05, 0.02), '#ffffff', { p: [s * 0.1, 1.17, 0.2], r: [-0.5, s * 0.5, s * 0.5], bone: B.torso });
  if (!has('scarf')) {
    k.add(rbox(0.11, 0.09, 0.08, 0.03), dark(o.tie, 0.9), { p: [0, 1.135, boss || mgr ? 0.3 : 0.27], r: [-0.5, 0, 0], bone: B.tie });
    k.add(extrude('tie', (s) => { s.moveTo(-0.035, 0); s.lineTo(0.035, 0); s.lineTo(0.085, -0.34); s.lineTo(0, -0.44); s.lineTo(-0.085, -0.34); }, 0.045, 0.012), o.tie, { p: [0, 1.11, boss || mgr ? 0.33 : 0.3], r: [-0.2, 0, 0], bone: B.tie, top: mixc(o.tie, '#ffffff', 0.12), gloss: 0.15 });
    if (boss || mgr) for (let i = 0; i < 2; i++) k.add(rbox(0.11, 0.025, 0.02, 0.008), mixc(o.tie, '#ffffff', 0.55), { p: [0, 0.98 - i * 0.1, 0.348 + i * 0.016], r: [-0.2, 0, 0.5], bone: B.tie });
  }
  // arms: sleeve, cuff, hand
  for (const [s, u, f] of [[1, B.aLU, B.aLF], [-1, B.aRU, B.aRF]]) {
    limb(k, s * SHX, SHY, A1, A2 - 0.05, 0.13, 0.105, sleeve, sleeve, undefined, u, f);
    k.add(cyl(0.108, 0.113, 0.05, 9), '#ffffff', { p: [s * SHX, SHY - A1 - A2 + 0.07, 0], bone: f });
    k.add(ball(8, 5), skin, { p: [s * SHX, SHY - A1 - A2 - 0.02, 0], s: [0.115, 0.125, 0.125], bone: f });
  }
  // legs and shoes
  for (const [s, u, f, ft] of [[1, B.lLU, B.lLF, B.fL], [-1, B.lRU, B.lRF, B.fR]]) {
    limb(k, s * LX, LY, L1, L2 - 0.03, 0.165, 0.135, pants, pants, undefined, u, f);
    k.add(ball(10, 6), o.shoes, { p: [s * LX, ANK + 0.005, 0.07], s: [0.145, 0.115, 0.235], bone: ft, gloss: boss ? 0.6 : 0.2 });
    k.add(cyl(1, 0.96, 0.05, 11), boss ? '#1c1f30' : '#ffffff', { p: [s * LX, 0.027, 0.07], s: [0.155, 1, 0.245], bone: ft });
  }
  // head
  k.add(ball(20, 12), mixc(skin, '#e2684f', 0.1), { p: [0, HEAD.cy, 0], s: [HEAD.x, HEAD.y, HEAD.z], top: mixc(skin, '#ffffff', 0.06), bone: B.head });
  for (const s of [-1, 1]) {
    k.add(ball(7, 5), skin, { p: [s * 0.69, 1.8, -0.02], s: [0.1, 0.15, 0.11], bone: B.head });
    k.add(ball(6, 4), sk2, { p: [s * 0.75, 1.8, 0.03], s: [0.05, 0.085, 0.06], bone: B.head });
    const ez = onHead(0.25, 1.8);
    const lookOut = s * 0.36;
    k.add(ball(10, 7), '#241a2b', { p: [s * 0.25, 1.8, ez - 0.004], r: [0, lookOut, 0], s: [0.098, 0.14, 0.045], bone: B.eyes, gloss: 0.4 });
    k.add(cyl(1, 1, 1, 10), '#ffffff', { p: [s * 0.25 + 0.03, 1.855, ez + 0.036], r: [PI / 2 - 0.2, 0, -lookOut * 0.8], s: [0.036, 0.02, 0.042], bone: B.eyes, glow: 0.2 });
    k.add(cyl(1, 1, 1, 7), '#ffffff', { p: [s * 0.25 - 0.034, 1.745, ez + 0.033], r: [PI / 2 + 0.2, 0, -lookOut * 0.8], s: [0.018, 0.02, 0.02], bone: B.eyes, glow: 0.2 });
    k.add(torus(0.09, 0.024, 5, 9, PI), '#241a2b', { p: [s * 0.25, 1.765, ez + 0.02], r: [0, lookOut, 0], bone: B.arc });
    k.add(ball(8, 5), mixc(skin, '#ff5a6b', 0.5), { p: [s * 0.42, 1.635, onHead(0.42, 1.635, -0.008)], r: [0.2, s * 0.72, 0], s: [0.105, 0.065, 0.022], bone: B.head });
    k.add(capsule(0.024, 0.11, 2, 6), dark(o.browC, 0.8), { p: [s * 0.255, 2.0, onHead(0.255, 2.0, 0.012)], r: [0.2, lookOut, PI / 2 - s * 0.12], bone: B.brow });
  }
  k.add(ball(8, 6), sk2, { p: [0, 1.715, onHead(0, 1.715, 0.012)], s: [0.05, 0.042, 0.045], bone: B.head });
  const mz = onHead(0, 1.6, 0.0);
  k.add(torus(0.095, 0.02, 5, 9, PI * 0.86), '#5a2430', { p: [0, 1.635, mz - 0.005], r: [0.32, 0, PI + PI * 0.07], bone: B.smile });
  k.add(ball(10, 7), '#7a2233', { p: [0, 1.575, mz - 0.012], s: [0.1, 0.095, 0.04], r: [0.3, 0, 0], bone: B.mouth });
  k.add(ball(8, 5), '#ff8b8b', { p: [0, 1.535, mz + 0.008], s: [0.06, 0.04, 0.026], r: [0.3, 0, 0], bone: B.mouth });
  // hair and extras
  const cap = has('cap') || has('beanie');
  if (o.style?.hair) o.style.hair(k, o, { B, HEAD, onHead, shell }); else hairDo(k, cap && !['long', 'bob', 'ponytail', 'pigtails', 'wavy'].includes(o.hair) ? 'buzz' : o.hair, o.hairColor);
  if (has('bun') && o.hair !== 'bun') { k.add(ball(9, 7), o.hairColor, { p: [0, 2.6, -0.24], s: 0.24, bone: B.hair }); }
  const acc = o.accent;
  if (has('cap')) {
    k.add(dome(18, 7, PI * 0.5), acc, { p: [0, 1.98, -0.03], r: [-0.12, 0, 0], s: [0.78, 0.64, 0.74], top: mixc(acc, '#ffffff', 0.15), bone: B.head });
    k.add(puck(0.42, 0.06, 0.03, 16), dark(acc, 0.88), { p: [0, 2.02, 0.68], r: [0.16, 0, 0], s: [1.05, 1, 0.9], bone: B.head });
    k.add(ball(7, 5), '#ffffff', { p: [0, 2.62, -0.1], s: [0.07, 0.04, 0.07], bone: B.head });
    k.add(cyl(0.13, 0.13, 0.03, 12), '#ffffff', { p: [0, 2.28, 0.63], r: [PI / 2 - 0.42, 0, 0], bone: B.head });
  }
  if (has('beanie')) {
    k.add(dome(18, 7, PI * 0.5), acc, { p: [0, 2.0, -0.04], r: [-0.18, 0, 0], s: [0.79, 0.7, 0.75], top: mixc(acc, '#ffffff', 0.2), bone: B.head });
    k.add(torus(0.74, 0.09, 6, 20), mixc(acc, '#ffffff', 0.55), { p: [0, 2.03, -0.03], r: [PI / 2 - 0.18, 0, 0], s: [1.02, 0.97, 1.1], bone: B.head });
    k.add(ball(9, 7), '#ffffff', { p: [0, 2.74, -0.18], s: 0.17, bone: B.hair });
  }
  if (has('glasses') || has('roundglasses') || boss) {
    const gc = boss ? '#22263a' : has('roundglasses') ? '#e0a83c' : '#3a2b3f';
    for (const s of [-1, 1]) {
      k.add(torus(0.165, 0.021, 5, 14), gc, { p: [s * 0.25, 1.8, 0.665], r: [0, s * 0.26, 0], bone: B.head, gloss: 0.5 });
      k.add(tube([[s * 0.41, 1.82, 0.625], [s * 0.6, 1.83, 0.38], [s * 0.72, 1.84, 0.02]], 0.017, 5, 4), gc, { bone: B.head });
    }
    k.add(capsule(0.017, 0.12, 2, 5), gc, { p: [0, 1.82, 0.7], r: [0, 0, PI / 2], bone: B.head });
  }
  if (has('beard')) {
    k.add(shell('beard'), mixc(o.hairColor, skin, 0.34), { p: [0, HEAD.cy, 0.0], r: [PI, 0, 0], s: [HEAD.x * 1.05, HEAD.y * 1.07, HEAD.z * 1.06], top: mixc(o.hairColor, skin, 0.2), bone: B.head });
    for (const s of [-1, 1]) k.add(ball(7, 5), mixc(o.hairColor, skin, 0.15), { p: [s * 0.085, 1.668, 0.645], s: [0.11, 0.042, 0.04], r: [0, s * 0.25, s * -0.2], bone: B.head });
  }
  if (has('moustache') || boss) for (const s of [-1, 1]) k.add(ball(9, 6), boss ? mixc(o.hairColor, '#ffffff', 0.35) : dark(o.hairColor, 0.9), { p: [s * 0.1, 1.665, 0.66], s: [0.135, 0.062, 0.05], r: [0, s * 0.25, s * -0.22], bone: B.head });
  if (has('headset') || mgr) {
    k.add(torus(0.735, 0.042, 5, 20, PI), '#2f3550', { p: [0, 1.82, -0.05], bone: B.head });
    for (const s of [-1, 1]) k.add(puck(0.17, 0.13, 0.05, 14), '#ff6b5e', { p: [s * 0.68, 1.82, -0.02], r: [0, 0, -s * PI / 2], bone: B.head });
    k.add(tube([[-0.74, 1.74, 0.06], [-0.68, 1.6, 0.36], [-0.4, 1.52, 0.6]], 0.022, 8, 5), '#2f3550', { bone: B.head });
    k.add(ball(7, 5), '#ff6b5e', { p: [-0.37, 1.515, 0.62], s: 0.055, bone: B.head });
  }
  if (has('bow')) {
    for (const s of [-1, 1]) k.add(cone(0.15, 0.27, 8), acc, { p: [0.36 + s * 0.13, 2.45, 0.1], r: [0, 0, s * PI / 2 - 0.4], s: [1, 1, 0.6], bone: B.head });
    k.add(ball(7, 5), dark(acc, 0.85), { p: [0.36, 2.45, 0.12], s: 0.075, bone: B.head });
  }
  if (has('flower')) {
    for (let i = 0; i < 5; i++) { const a = i / 5 * PI * 2; k.add(ball(7, 5), '#ffffff', { p: [0.47 + cos(a) * 0.11, 2.27 + sin(a) * 0.11, 0.4], s: [0.075, 0.075, 0.04], bone: B.head }); }
    k.add(ball(7, 5), '#ffc83d', { p: [0.47, 2.27, 0.43], s: 0.06, bone: B.head });
  }
  if (has('freckles')) for (const [x, y] of [[0.33, 1.7], [0.42, 1.72], [0.5, 1.69]]) for (const s of [-1, 1]) k.add(ball(5, 3), mixc(skin, '#9b4a2c', 0.55), { p: [s * x, y, onHead(x, y, 0.004)], s: 0.016, bone: B.head });
  if (has('scarf')) {
    k.add(torus(0.26, 0.1, 7, 16), acc, { p: [0, 1.17, 0.02], r: [PI / 2, 0, 0], s: [1.05, 0.95, 1], bone: B.torso });
    k.add(rbox(0.16, 0.42, 0.07, 0.03), dark(acc, 0.88), { p: [0.13, 0.95, 0.35], r: [-0.15, 0, 0.1], bone: B.tie });
  }
  o.style?.extra?.(k, o, { B, HEAD }); // opt.style: a caller's own hair and clothes
  gearParts(k, o);
}
// ---- outfits and the one prop that tells each new character apart --------
/** Each draws on the body; hands are bones aLF (left) and aRF, so held things move with the arm. */
function gearParts(k, o) {
  const g = o.gear; if (!g.length) return;
  const has = (n) => g.includes(n), T = B.torso, H = B.head, HP = B.hips, LH = B.aLF, acc = o.accent;
  const hand = [SHX + 0.04, SHY - A1 - A2 - 0.04, 0.1];
  const strap = (x0, y0, x1, y1, z, c, w = 0.07) => { const dx = x1 - x0, dy = y1 - y0; k.add(rbox(w, Math.hypot(dx, dy), 0.035, 0.012), c, { p: [(x0 + x1) / 2, (y0 + y1) / 2, z], r: [-0.22, 0, Math.atan2(-dx, dy)], bone: T }); };
  if (has('sortcap')) { // a tall round-topped cap with a band and two arrows
    k.add(dome(18, 7, PI * 0.5), '#1a46e0', { p: [0, 2.17, -0.04], r: [-0.1, 0, 0], s: [0.76, 0.98, 0.72], top: '#4a72ff', bone: H });
    k.add(torus(0.71, 0.1, 6, 24), '#ffcf45', { p: [0, 2.19, -0.03], r: [PI / 2 - 0.1, 0, 0], s: [1.03, 0.98, 1], bone: H, gloss: 0.5 });
    k.add(ball(10, 7), '#ffcf45', { p: [0, 3.17, -0.14], s: 0.16, bone: H });
    for (const s of [-1, 1]) k.add(cone(0.14, 0.25, 6), '#ffffff', { p: [s * 0.19, 2.55, 0.62], r: [0.5, 0, -s * PI / 2], s: [1, 1, 0.4], bone: H, glow: 0.2 });
  }
  if (has('satchel')) { // an enormous satchel, stuffed with papers that stick out
    k.add(rbox(0.52, 0.78, 0.84, 0.14, 2), '#a9662f', { p: [0.72, 0.66, 0.02], r: [0, 0, 0.12], bone: HP }); k.add(rbox(0.56, 0.3, 0.88, 0.1), '#c98446', { p: [0.73, 0.92, 0.02], r: [0, 0, 0.12], bone: HP });
    k.add(rbox(0.1, 0.16, 0.18, 0.03), '#ffcf45', { p: [1.02, 0.78, 0.06], bone: HP, gloss: 0.6 });
    for (const [x, y, z, rz, c] of [[0.62, 1.42, 0.24, 0.02, '#ffffff'], [0.8, 1.55, 0.0, -0.22, '#ffd23f'], [0.7, 1.36, -0.24, 0.28, '#ffffff'], [0.95, 1.3, 0.14, -0.45, '#bfe0ff']]) k.add(box(0.07, 0.72, 0.34), c, { p: [x, y, z], r: [0, 0.35, rz], bone: HP, glow: 0.15 });
    strap(-0.26, 1.17, 0.42, 0.74, 0.37, '#7a451d', 0.13);
  }
  if (has('guideflag')) { // a tall flag from the back: the first thing you see
    k.add(cyl(0.05, 0.05, 3.3, 6), '#ffffff', { p: [-0.42, 2.55, -0.42], bone: T }); k.add(ball(8, 6), '#ffcf45', { p: [-0.42, 4.26, -0.42], s: 0.13, bone: T });
    k.add(extrude('gflag', (s) => { s.moveTo(0, 0); s.lineTo(1.75, -0.5); s.lineTo(0, -1.1); }, 0.08, 0.01), '#ff1a8c', { p: [-0.39, 4.18, -0.42], bone: T, glow: 0.45 });
    k.add(ball(10, 7), '#ffffff', { p: [0.14, 3.72, -0.37], s: [0.13, 0.13, 0.05], bone: T, glow: 0.4 }); k.add(rbox(0.15, 0.3, 0.05, 0.02), '#ffffff', { p: [0.14, 3.42, -0.37], bone: T, glow: 0.4 });
    k.add(rbox(0.46, 0.56, 0.2, 0.08), '#c4106a', { p: [0, 0.95, -0.39], bone: T });
    strap(-0.2, 1.18, 0.16, 0.7, 0.36, '#ffffff', 0.1);
  }
  if (has('bulb')) { // the bright idea: a big glowing bulb held high above the head
    k.add(cyl(0.035, 0.035, 2.5, 6), '#7a1fd6', { p: [0.46, 2.15, -0.45], r: [0, 0, -0.06], bone: T });
    k.add(cyl(0.18, 0.15, 0.24, 10), '#8b93ad', { p: [0.54, 3.48, -0.45], bone: T }); k.add(ball(14, 10), '#ffe23a', { p: [0.55, 3.98, -0.45], s: [0.46, 0.5, 0.46], bone: T, glow: 1.3, gloss: 0.8 });
    for (let i = 0; i < 5; i++) { const a = -0.3 + i / 4 * (PI + 0.6); k.add(capsule(0.04, 0.18, 2, 5), '#ffc400', { p: [0.55 + Math.cos(a) * 0.76, 3.98 + Math.sin(a) * 0.76, -0.45], r: [0, 0, a - PI / 2], bone: T, glow: 1.3 }); }
  }
  if (has('pointer')) { // a long pointer held up, red tip
    const [x, y, z] = hand; k.add(cyl(0.045, 0.06, 2.5, 7), '#a9662f', { p: [x + 0.72, y + 1, z + 0.14], r: [0, 0, -0.64], bone: LH });
    k.add(ball(9, 7), '#e3101f', { p: [x + 1.47, y + 2, z + 0.14], s: 0.17, bone: LH, glow: 0.6 });
  }
  if (has('badge')) { k.add(puck(0.15, 0.05, 0.02, 16), '#ffffff', { p: [0.17, 0.96, 0.33], r: [PI / 2 - 0.2, 0, 0], bone: T, glow: 0.2 }); k.add(ball(8, 6), '#2464b4', { p: [0.17, 0.965, 0.385], s: [0.07, 0.07, 0.03], bone: T }); }
  if (has('toolbelt')) {
    k.add(lathe([[0.415, 0.55], [0.44, 0.6], [0.44, 0.7], [0.415, 0.74]], 16), '#5a3a22', { s: [1, 1, 0.9], bone: HP });
    for (const [x, z, c] of [[0.4, 0.16, '#8a5a30'], [-0.4, 0.16, '#8a5a30'], [0.2, 0.37, '#a9662f']]) k.add(rbox(0.19, 0.24, 0.12, 0.04), c, { p: [x, 0.52, z], r: [0, x, 0], bone: HP });
    k.add(cyl(0.028, 0.028, 0.3, 6), '#c9ced8', { p: [-0.44, 0.7, 0.2], r: [0, 0, 0.2], bone: HP, gloss: 0.8 }); k.add(torus(0.07, 0.028, 5, 8, PI * 1.4), '#c9ced8', { p: [-0.475, 0.87, 0.2], r: [0, 0, 1.9], bone: HP, gloss: 0.8 });
    k.add(cyl(0.028, 0.028, 0.2, 6), '#ff5148', { p: [0.44, 0.72, 0.2], bone: HP });
  }
  if (has('plug')) { // a great big plug in the hand, its cable over the shoulder
    const [x, y, z] = hand; k.add(rbox(0.34, 0.3, 0.3, 0.09), '#ffffff', { p: [x + 0.06, y - 0.06, z + 0.06], bone: LH, gloss: 0.5 }); for (const s of [-1, 1]) k.add(rbox(0.055, 0.24, 0.07, 0.015), '#ffcf45', { p: [x + 0.06 + s * 0.08, y - 0.31, z + 0.06], bone: LH, gloss: 0.9 });
    k.add(cyl(0.06, 0.09, 0.14, 8), '#2f3550', { p: [x + 0.06, y + 0.12, z + 0.06], bone: LH });
    k.add(torus(0.34, 0.05, 5, 16), '#ffb02e', { p: [-0.12, 0.98, -0.4], r: [0, 0, 0.3], bone: T }); k.add(torus(0.27, 0.05, 5, 16), '#ffb02e', { p: [-0.08, 0.94, -0.44], r: [0, 0, -0.4], bone: T });
  }
  if (has('hardhat')) {
    const c = o.hat || '#ffcf2e'; k.add(dome(18, 7, PI * 0.5), c, { p: [0, 2.12, -0.02], r: [-0.08, 0, 0], s: [0.73, 0.62, 0.72], bone: H, gloss: 0.6 });
    k.add(puck(0.8, 0.07, 0.03, 22), c, { p: [0, 2.12, 0.02], r: [-0.06, 0, 0], s: [1, 1, 1.05], bone: H, gloss: 0.6 });
    k.add(rbox(0.16, 0.1, 1.3, 0.05), dark(c, 0.85), { p: [0, 2.72, -0.06], bone: H });
  }
  if (has('hivis')) for (const s of [-1, 1]) { k.add(rbox(0.2, 0.56, 0.05, 0.02), '#d8f23f', { p: [s * 0.22, 0.9, 0.34], r: [-0.22, s * 0.45, 0], bone: T, glow: 0.35 }); k.add(rbox(0.21, 0.06, 0.055, 0.015), '#ffffff', { p: [s * 0.23, 0.8, 0.37], r: [-0.22, s * 0.45, 0], bone: T, glow: 0.5 }); k.add(rbox(0.24, 0.6, 0.05, 0.02), '#d8f23f', { p: [s * 0.14, 0.9, -0.35], r: [0.2, 0, 0], bone: T, glow: 0.3 }); }
  if (has('scanner')) { const [x, y, z] = hand; k.add(rbox(0.2, 0.34, 0.14, 0.05), '#2a2c3d', { p: [x + 0.07, y - 0.02, z + 0.1], r: [-0.3, 0, 0], bone: LH }); k.add(rbox(0.34, 0.24, 0.34, 0.08), '#ffcf2e', { p: [x + 0.08, y + 0.2, z + 0.18], bone: LH, gloss: 0.5 }); k.add(rbox(0.26, 0.09, 0.03, 0.01), '#ff3b3b', { p: [x + 0.08, y + 0.2, z + 0.36], bone: LH, glow: 1.6 }); }
  if (has('crate')) { k.add(rbox(0.78, 0.5, 0.48, 0.04), '#d9a25c', { p: [0, 0.74, 0.58], bone: T }); for (const s of [-1, 1]) k.add(rbox(0.82, 0.09, 0.52, 0.02), '#a5713a', { p: [0, 0.74 + s * 0.19, 0.58], bone: T }); k.add(box(0.1, 0.42, 0.5), '#a5713a', { p: [0, 0.74, 0.58], r: [0, 0, 0.95], bone: T }); for (const [bx, c] of [[-0.2, '#ff7a5c'], [0.04, '#57c08a'], [0.24, '#4aa8ff']]) k.add(rbox(0.2, 0.24, 0.22, 0.05), c, { p: [bx, 1.07, 0.55], r: [0, 0, bx * 0.5], bone: T }); }
  if (has('checkboard')) { const [x, y, z] = hand; k.add(rbox(0.66, 0.84, 0.06, 0.03), '#2f9e78', { p: [x + 0.2, y + 0.2, z + 0.16], r: [0, 0.25, -0.1], bone: LH }); k.add(rbox(0.56, 0.72, 0.03, 0.01), '#ffffff', { p: [x + 0.2, y + 0.19, z + 0.2], r: [0, 0.25, -0.1], bone: LH, glow: 0.2 }); for (let i = 0; i < 3; i++) { const yy = y + 0.4 - i * 0.2, xx = x + 0.07 - i * 0.02; k.add(box(0.1, 0.1, 0.012), i < 2 ? '#2fae7d' : '#c9cfe0', { p: [xx, yy, z + 0.255], r: [0, 0.25, -0.1], bone: LH }); k.add(box(0.24, 0.045, 0.012), '#8fa0bb', { p: [xx + 0.22, yy - 0.022, z + 0.2], r: [0, 0.25, -0.1], bone: LH }); } }
  if (has('beret')) { const c = o.hat || '#e8454a'; k.add(dome(18, 6, PI * 0.5), c, { p: [0.1, 2.33, -0.02], r: [-0.06, 0, -0.24], s: [0.82, 0.36, 0.76], bone: H }); k.add(torus(0.6, 0.06, 5, 22), dark(c, 0.8), { p: [0.04, 2.3, -0.02], r: [PI / 2 - 0.06, -0.2, 0], bone: H }); k.add(cyl(0.035, 0.035, 0.14, 6), dark(c, 0.8), { p: [0.18, 2.74, -0.05], r: [0, 0, -0.3], bone: H }); }
  if (has('radio')) { const [x, y, z] = hand; k.add(rbox(0.24, 0.46, 0.16, 0.05), '#2a2c3d', { p: [x + 0.09, y + 0.08, z + 0.1], bone: LH }); k.add(cyl(0.028, 0.028, 0.4, 6), '#2a2c3d', { p: [x + 0.16, y + 0.5, z + 0.1], bone: LH }); k.add(ball(6, 4), '#ff5148', { p: [x + 0.16, y + 0.72, z + 0.1], s: 0.06, bone: LH, glow: 1 }); k.add(box(0.14, 0.1, 0.02), '#8fe3ff', { p: [x + 0.09, y + 0.18, z + 0.19], bone: LH, glow: 0.9 }); }
  if (has('clipboard')) {
    const [x, y, z] = hand; k.add(rbox(0.4, 0.54, 0.05, 0.02), '#a9662f', { p: [x + 0.1, y + 0.08, z + 0.12], r: [0, 0.25, -0.12], bone: LH }); k.add(rbox(0.32, 0.42, 0.02, 0.006), '#ffffff', { p: [x + 0.1, y + 0.06, z + 0.15], r: [0, 0.25, -0.12], bone: LH, glow: 0.15 });
    k.add(rbox(0.16, 0.07, 0.04, 0.012), '#59607e', { p: [x + 0.13, y + 0.33, z + 0.15], r: [0, 0.25, -0.12], bone: LH });
    for (let i = 0; i < 3; i++) k.add(box(0.2, 0.025, 0.01), i ? '#8fa0bb' : '#2fae7d', { p: [x + 0.09 - i * 0.012, y + 0.16 - i * 0.1, z + 0.168], r: [0, 0.25, -0.12], bone: LH });
  }
  if (has('whistle')) { for (const s of [-1, 1]) strap(s * 0.2, 1.2, 0, 0.86, 0.36, '#2f3550', 0.035); k.add(cyl(0.13, 0.13, 0.2, 12), '#dfe4f2', { p: [0.02, 0.82, 0.42], r: [0, 0, PI / 2], bone: T, gloss: 1 }); k.add(rbox(0.2, 0.11, 0.11, 0.03), '#dfe4f2', { p: [0.18, 0.86, 0.42], bone: T, gloss: 1 }); }
  if (has('sweatband')) { k.add(torus(0.71, 0.075, 6, 24), '#ffffff', { p: [0, 2.18, -0.02], r: [PI / 2 - 0.22, 0, 0], s: [1.01, 0.96, 1], bone: H }); k.add(torus(0.715, 0.03, 4, 24), '#ff5148', { p: [0, 2.19, -0.02], r: [PI / 2 - 0.22, 0, 0], s: [1.02, 0.97, 1], bone: H }); }
  if (has('stripes')) for (const s of [-1, 1]) { limb(k, s * (SHX + 0.035), SHY, A1, A2 - 0.08, 0.11, 0.085, '#ffffff', '#ffffff', undefined, s > 0 ? B.aLU : B.aRU, s > 0 ? B.aLF : B.aRF, 0.9); k.add(rbox(0.06, 0.55, 0.05, 0.02), '#ffffff', { p: [s * 0.3, 0.86, 0.25], r: [-0.18, s * 0.8, 0], bone: T }); }
  if (has('binoculars')) {
    for (const s of [-1, 1]) { k.add(cyl(0.13, 0.155, 0.34, 12), '#2a2c3d', { p: [s * 0.15, 0.86, 0.48], r: [PI / 2 - 0.25, 0, 0], bone: T, gloss: 0.5 }); k.add(cyl(0.1, 0.1, 0.03, 12), '#8fe3ff', { p: [s * 0.15, 0.9, 0.65], r: [PI / 2 - 0.25, 0, 0], bone: T, gloss: 1, glow: 0.4 }); strap(s * 0.24, 1.22, s * 0.16, 0.96, 0.36, '#2a2c3d', 0.045); }
    k.add(rbox(0.14, 0.09, 0.14, 0.03), '#4b5170', { p: [0, 0.87, 0.46], bone: T });
  }
  if (has('trench')) { k.add(lathe([[0.45, 0.3], [0.43, 0.5], [0.415, 0.66]], 16), o.shirt, { s: [1, 1, 0.9], weigh: () => [HP, HP, 0] }); for (const s of [-1, 1]) k.add(rbox(0.14, 0.34, 0.05, 0.02), dark(o.shirt, 0.82), { p: [s * 0.17, 1.02, 0.34], r: [-0.34, s * 0.35, s * -0.4], bone: T }); k.add(torus(0.42, 0.035, 5, 18), dark(o.shirt, 0.65), { p: [0, 0.66, 0], r: [PI / 2, 0, 0], s: [1, 0.87, 1], bone: HP }); }
  if (has('ideasboard')) { // a little board of ideas carried high on the back
    for (const s of [-1, 1]) k.add(cyl(0.03, 0.03, 1.9, 6), '#a9662f', { p: [s * 0.46, 1.9, -0.45], bone: T });
    k.add(rbox(1.3, 0.92, 0.07, 0.03), '#a9662f', { p: [0, 3.25, -0.62], bone: T }); k.add(rbox(1.18, 0.8, 0.09, 0.02), '#fffdf4', { p: [0, 3.25, -0.62], bone: T, glow: 0.2 });
    for (const [x, y, c] of [[-0.38, 3.42, '#ffd23f'], [0.0, 3.4, '#ff8fc0'], [0.38, 3.44, '#7dd8f0'], [-0.2, 3.1, '#8fdc62'], [0.22, 3.08, '#ffb13d']]) for (const s of [-1, 1]) k.add(box(0.28, 0.24, 0.02), c, { p: [x, y, -0.62 + s * 0.055], r: [0, 0, x * 0.2], bone: T, glow: 0.3 });
  }
  if (has('backpack')) {
    const c = o.pack || acc; k.add(rbox(0.66, 0.72, 0.36, 0.16, 2), c, { p: [0, 0.94, -0.47], bone: T }); k.add(rbox(0.46, 0.3, 0.14, 0.06), dark(c, 0.82), { p: [0, 0.8, -0.68], bone: T }); k.add(torus(0.12, 0.035, 5, 10, PI), dark(c, 0.7), { p: [0, 1.3, -0.47], bone: T });
    for (const s of [-1, 1]) { strap(s * 0.3, 1.14, s * 0.24, 0.66, 0.33, dark(c, 0.85), 0.085); k.add(rbox(0.085, 0.06, 0.6, 0.02), dark(c, 0.85), { p: [s * 0.29, 1.17, -0.08], r: [0.12, 0, 0], bone: T }); }
  }
  if (has('lanyard')) { for (const s of [-1, 1]) strap(s * 0.14, 1.2, 0, 0.9, 0.365, '#2464b4', 0.045); k.add(rbox(0.22, 0.27, 0.035, 0.012), '#ffffff', { p: [0, 0.77, 0.4], r: [-0.2, 0, 0], bone: T, glow: 0.2 }); k.add(box(0.16, 0.06, 0.012), '#2464b4', { p: [0, 0.85, 0.412], r: [-0.2, 0, 0], bone: T }); k.add(ball(6, 4), '#ffb38a', { p: [0, 0.74, 0.425], s: [0.045, 0.045, 0.012], bone: T }); }
  if (has('tags')) for (let i = 0; i < 3; i++) k.add(rbox(0.13, 0.19, 0.04, 0.015), ['#ff5148', '#ffc52e', '#3fbf6a'][i], { p: [-0.34 + i * 0.01, 1.08 - i * 0.2, 0.3], r: [-0.15, -0.5, 0.12], bone: T, glow: 0.3 });
  if (has('keyboard')) { k.add(rbox(0.82, 0.34, 0.08, 0.03), '#eef1fb', { p: [0.02, 0.66, 0.5], r: [-0.35, 0, 0.12], bone: T }); for (let r = 0; r < 3; r++) for (let i = 0; i < 6; i++) k.add(box(0.09, 0.07, 0.02), '#59607e', { p: [-0.27 + i * 0.116 + r * 0.01, 0.57 + r * 0.088 + i * 0.012, 0.565 - r * 0.031], r: [-0.35, 0, 0.12], bone: T }); }
  if (has('calendar')) { const [x, y, z] = hand; k.add(rbox(0.52, 0.56, 0.07, 0.025), '#ffffff', { p: [x + 0.14, y + 0.06, z + 0.14], r: [0, 0.3, -0.1], bone: LH, glow: 0.15 }); k.add(rbox(0.53, 0.14, 0.08, 0.02), '#e8454a', { p: [x + 0.165, y + 0.27, z + 0.14], r: [0, 0.3, -0.1], bone: LH }); for (let r = 0; r < 2; r++) for (let i = 0; i < 3; i++) k.add(box(0.09, 0.09, 0.015), r === 1 && i === 1 ? '#2fae7d' : '#b9c4d6', { p: [x + 0.01 + i * 0.13 - r * 0.01, y + 0.08 - r * 0.14 - i * 0.012, z + 0.21 - i * 0.04], r: [0, 0.3, -0.1], bone: LH }); }
  if (has('magnifier')) { const [x, y, z] = hand; k.add(cyl(0.035, 0.045, 0.3, 7), '#8a5428', { p: [x + 0.06, y + 0.04, z + 0.12], r: [0, 0, -0.5], bone: LH }); k.add(torus(0.23, 0.045, 6, 20), '#ffcf45', { p: [x + 0.25, y + 0.36, z + 0.12], bone: LH, gloss: 0.9 }); k.add(cyl(0.2, 0.2, 0.025, 18), '#bfeaff', { p: [x + 0.25, y + 0.36, z + 0.12], r: [PI / 2, 0, 0], bone: LH, gloss: 1, glow: 0.3 }); }
  if (has('clock')) { const [x, y, z] = hand; k.add(cyl(0.22, 0.22, 0.14, 18), '#ff5148', { p: [x + 0.1, y - 0.02, z + 0.14], r: [PI / 2, 0, 0], bone: LH }); k.add(cyl(0.17, 0.17, 0.03, 18), '#ffffff', { p: [x + 0.1, y - 0.02, z + 0.215], r: [PI / 2, 0, 0], bone: LH, glow: 0.2 }); k.add(box(0.03, 0.12, 0.02), '#2a2c3d', { p: [x + 0.1, y + 0.03, z + 0.235], bone: LH }); k.add(box(0.09, 0.03, 0.02), '#2a2c3d', { p: [x + 0.135, y - 0.02, z + 0.235], bone: LH }); for (const s of [-1, 1]) k.add(ball(7, 5), '#ffcf45', { p: [x + 0.1 + s * 0.15, y + 0.2, z + 0.14], s: 0.085, bone: LH }); }
  if (has('overalls')) {
    const d = o.pants; k.add(rbox(0.46, 0.4, 0.07, 0.03), d, { p: [0, 0.9, 0.325], r: [-0.22, 0, 0], bone: T }); k.add(rbox(0.22, 0.15, 0.03, 0.01), mixc(d, '#ffffff', 0.18), { p: [0, 0.87, 0.375], r: [-0.22, 0, 0], bone: T });
    for (const s of [-1, 1]) { strap(s * 0.24, 1.17, s * 0.18, 1.02, 0.31, d, 0.1); k.add(rbox(0.1, 0.06, 0.55, 0.02), d, { p: [s * 0.23, 1.19, -0.02], bone: T }); strap(s * 0.22, 1.18, -s * 0.12, 0.7, -0.34, d, 0.1); k.add(ball(6, 4), '#ffcf45', { p: [s * 0.18, 1.04, 0.365], s: 0.045, bone: T, gloss: 0.8 }); }
    k.add(lathe([[0.415, 0.6], [0.42, 0.68], [0.405, 0.76]], 16), d, { s: [1, 1, 0.88], weigh: (x, y) => [HP, T, smooth(0.58, 0.86, y)] });
  }
  if (has('blueprint')) { k.add(cyl(0.14, 0.14, 1.45, 12), '#2f6fd0', { p: [0.02, 1.3, -0.5], r: [0, 0, -0.85], bone: T }); for (const s of [-1, 1]) { k.add(cyl(0.15, 0.15, 0.1, 12), '#ffffff', { p: [0.02 + s * 0.53, 1.3 + s * 0.47, -0.5], r: [0, 0, -0.85], bone: T }); } k.add(torus(0.145, 0.025, 5, 12), '#ffffff', { p: [0.02, 1.3, -0.5], r: [PI / 2, -0.85, 0], bone: T }); strap(-0.24, 1.18, 0.3, 0.74, 0.36, '#8a5428', 0.07); }
  if (has('strawhat')) { k.add(puck(1.02, 0.07, 0.03, 28), '#f2cf6a', { p: [0, 2.2, -0.04], r: [-0.14, 0, 0], bone: H }); k.add(dome(18, 7, PI * 0.5), '#f7dc85', { p: [0, 2.23, -0.05], r: [-0.14, 0, 0], s: [0.64, 0.56, 0.62], bone: H }); k.add(torus(0.63, 0.09, 6, 24), '#7a1fd6', { p: [0, 2.31, -0.06], r: [PI / 2 - 0.14, 0, 0], s: [1.02, 0.97, 1], bone: H }); }
  if (has('apron')) { k.add(lathe([[0.43, 0.32], [0.425, 0.5], [0.412, 0.66]], 16), '#5a12a8', { s: [1, 1, 0.9], weigh: () => [HP, HP, 0] }); k.add(rbox(0.44, 0.4, 0.06, 0.02), '#5a12a8', { p: [0, 0.88, 0.33], r: [-0.22, 0, 0], bone: T }); k.add(rbox(0.3, 0.14, 0.03, 0.01), '#fff4df', { p: [0, 0.5, 0.395], bone: HP }); for (const s of [-1, 1]) strap(s * 0.14, 1.2, s * 0.2, 1.05, 0.32, '#5a12a8', 0.05); }
  if (has('sugbox')) { // the suggestion box, held in front
    k.add(rbox(0.66, 0.52, 0.42, 0.06), '#ffb13d', { p: [0, 0.74, 0.55], bone: T }); k.add(rbox(0.7, 0.09, 0.46, 0.03), '#e98a12', { p: [0, 1.02, 0.55], bone: T }); k.add(box(0.32, 0.02, 0.06), '#3a2a1a', { p: [0, 1.072, 0.55], bone: T });
    k.add(rbox(0.26, 0.2, 0.025, 0.008), '#ffffff', { p: [0.04, 1.13, 0.55], r: [0, 0, 0.16], bone: T, glow: 0.2 }); k.add(extrude('heart', heartShape, 0.3, 0.05), '#ffffff', { p: [0, 0.73, 0.775], s: [0.14, 0.14, 0.08], bone: T, glow: 0.3 });
  }
  if (has('robe')) { k.add(lathe([[0.48, 0.14], [0.45, 0.4], [0.42, 0.66], [0.405, 0.9], [0.35, 1.08], [0.26, 1.17]], 18), '#26222f', { s: [1, 1, 0.9], weigh: (x, y) => [HP, T, smooth(0.58, 0.86, y)] }); for (const s of [-1, 1]) { k.add(rbox(0.12, 0.34, 0.05, 0.02), '#ffffff', { p: [s * 0.072, 0.99, 0.375], r: [-0.26, 0, s * 0.1], bone: T }); limb(k, s * SHX, SHY, A1, A2 - 0.1, 0.145, 0.14, '#26222f', '#26222f', undefined, s > 0 ? B.aLU : B.aRU, s > 0 ? B.aLF : B.aRF, 1); k.add(rbox(0.09, 0.8, 0.05, 0.02), o.tie, { p: [s * 0.24, 0.72, 0.385], r: [-0.04, s * 0.45, 0], bone: T }); } }
  if (has('gavel')) { const [x, y, z] = hand; k.add(cyl(0.04, 0.045, 0.56, 7), '#8a5428', { p: [x + 0.12, y + 0.14, z + 0.14], r: [0, 0, -0.55], bone: LH }); k.add(cyl(0.14, 0.14, 0.36, 12), '#a9662f', { p: [x + 0.28, y + 0.4, z + 0.14], r: [0, 0, PI / 2 - 0.55], bone: LH, gloss: 0.6 }); for (const s of [-1, 1]) k.add(cyl(0.15, 0.15, 0.05, 12), '#ffcf45', { p: [x + 0.28 + s * 0.12, y + 0.4 - s * 0.072, z + 0.14], r: [0, 0, PI / 2 - 0.55], bone: LH, gloss: 0.8 }); }
  if (has('lawbook')) { k.add(rbox(0.5, 0.62, 0.22, 0.04), '#b8303f', { p: [0.06, 0.82, 0.5], r: [-0.15, 0, -0.1], bone: T }); k.add(rbox(0.44, 0.56, 0.17, 0.02), '#fff4df', { p: [0.085, 0.82, 0.5], r: [-0.15, 0, -0.1], bone: T }); k.add(rbox(0.5, 0.62, 0.05, 0.015), '#b8303f', { p: [0.06, 0.84, 0.61], r: [-0.15, 0, -0.1], bone: T }); k.add(extrude('wedge', (s) => { s.moveTo(-0.17, 0.27); s.lineTo(0.17, 0.27); s.lineTo(0, -0.24); }, 0.05, 0.012), '#ffcf45', { p: [0.06, 0.87, 0.64], s: [0.5, 0.45, 0.6], bone: T, gloss: 0.7 }); }
  if (has('hood')) { k.add(torus(0.34, 0.15, 7, 18), o.shirt, { p: [0, 1.2, -0.14], r: [PI / 2 + 0.25, 0, 0], bone: T }); k.add(ball(12, 8), dark(o.shirt, 0.88), { p: [0, 1.22, -0.45], s: [0.34, 0.3, 0.2], bone: T }); for (const s of [-1, 1]) k.add(cyl(0.02, 0.02, 0.28, 5), '#ffffff', { p: [s * 0.08, 0.99, 0.37], r: [-0.22, 0, 0], bone: T }); }
  if (has('laptop')) { const [x, y, z] = hand; k.add(rbox(0.62, 0.44, 0.07, 0.025), '#c9cfe0', { p: [x + 0.1, y + 0.08, z + 0.08], r: [0, 0.5, -0.08], bone: LH, gloss: 0.6 }); k.add(cyl(0.09, 0.09, 0.02, 12), '#38b6c8', { p: [x + 0.117, y + 0.08, z + 0.115], r: [PI / 2, 0, -0.5], bone: LH, glow: 0.8 }); }
  if (has('carton')) { const [x, y, z] = hand; k.add(rbox(0.56, 0.48, 0.46, 0.05), '#e3ad66', { p: [x + 0.17, y + 0.1, z + 0.14], r: [0, 0.3, -0.06], bone: LH }); k.add(box(0.58, 0.1, 0.48), '#fff0c8', { p: [x + 0.17, y + 0.1, z + 0.14], r: [0, 0.3, -0.06], bone: LH }); k.add(box(0.12, 0.5, 0.48), '#fff0c8', { p: [x + 0.17, y + 0.1, z + 0.14], r: [0, 0.3, -0.06], bone: LH }); k.add(torus(0.11, 0.035, 5, 10, PI * 0.9), '#2fae7d', { p: [x + 0.17, y + 0.34, z + 0.2], r: [-1.2, 0, 0.3], bone: LH, glow: 0.4 }); }
  if (has('heartpin')) k.add(extrude('heart', heartShape, 0.3, 0.05), '#ff4f72', { p: [-0.19, 0.95, 0.35], s: [0.13, 0.13, 0.09], r: [-0.2, -0.4, 0], bone: T, glow: 0.3 });
  if (has('tophat')) { k.add(puck(0.66, 0.07, 0.03, 24), o.hat || '#2a2c3d', { p: [0, 2.32, -0.04], r: [-0.1, 0, 0], bone: H }); k.add(cyl(0.4, 0.43, 0.5, 18), o.hat || '#2a2c3d', { p: [0, 2.62, -0.07], r: [-0.1, 0, 0], bone: H }); k.add(cyl(0.44, 0.44, 0.12, 18), '#e8454a', { p: [0, 2.44, -0.05], r: [-0.1, 0, 0], bone: H }); }
}
function props(k, o) {
  const marks = { body: k.idx.length };
  // --- props, built around their bone (0,1,0) ---
  k.add(rbox(0.44, 0.56, 0.07, 0.025), '#ffc94d', { p: [0, 1.06, 0.12], bone: B.file });
  k.add(rbox(0.2, 0.1, 0.07, 0.025), '#ffc94d', { p: [-0.1, 1.36, 0.12], bone: B.file });
  k.add(rbox(0.38, 0.5, 0.04, 0.01), '#ffffff', { p: [0.025, 1.1, 0.165], bone: B.file, glow: 0.15 });
  k.add(rbox(0.44, 0.5, 0.035, 0.012), '#ffb02e', { p: [0, 1.03, 0.2], bone: B.file });
  k.add(rbox(0.2, 0.1, 0.012, 0.005), '#ffffff', { p: [0, 1.1, 0.222], bone: B.file });
  marks.file = k.idx.length;
  k.add(rbox(0.13, 0.32, 0.055, 0.025), '#2f3550', { p: [0, 1.04, 0], bone: B.phone, gloss: 0.4 });
  k.add(rbox(0.105, 0.23, 0.01, 0.004), '#8fe3ff', { p: [0, 1.06, -0.03], bone: B.phone, glow: 1 });
  marks.phone = k.idx.length;
  k.add(cone(0.105, 0.3, 9), '#e8a95a', { p: [0, 1.02, 0], r: [PI, 0, 0], bone: B.ice });
  k.add(ball(10, 7), o.scoop, { p: [0, 1.23, 0], s: 0.145, bone: B.ice }); k.add(ball(9, 6), '#fff3dc', { p: [0.01, 1.38, 0], s: 0.115, bone: B.ice });
  k.add(ball(6, 4), '#ff4d4d', { p: [0.02, 1.5, 0], s: 0.045, bone: B.ice });
  marks.icecream = k.idx.length;
  k.add(cyl(0.12, 0.095, 0.24, 12), '#ffffff', { p: [0, 1.1, 0], bone: B.cup }); k.add(cyl(0.125, 0.115, 0.07, 12), '#e8454a', { p: [0, 1.09, 0], bone: B.cup }); k.add(cyl(0.1, 0.1, 0.02, 12), '#6b3f22', { p: [0, 1.22, 0], bone: B.cup }); k.add(torus(0.07, 0.022, 5, 10, PI), '#ffffff', { p: [0.12, 1.1, 0], r: [0, 0, -PI / 2], bone: B.cup });
  marks.cup = k.idx.length;
  k.add(rbox(0.62, 0.46, 0.46, 0.05), '#d9a25c', { p: [0, 1.0, 0], bone: B.parcel }); k.add(box(0.64, 0.1, 0.48), '#fff0c8', { p: [0, 1.0, 0], bone: B.parcel }); k.add(box(0.12, 0.48, 0.48), '#fff0c8', { p: [0, 1.0, 0], bone: B.parcel }); k.add(box(0.2, 0.14, 0.02), '#ffffff', { p: [0.17, 1.1, 0.24], bone: B.parcel });
  marks.parcel = k.idx.length;
  // jetpack
  for (const s of [-1, 1]) {
    k.add(lathe([[0.001, 0], [0.09, 0], [0.13, 0.05], [0.155, 0.14], [0.155, 0.46], [0.11, 0.6], [0.001, 0.68]], 12), '#ff5f52', { p: [s * 0.18, 0.68, -0.5], top: '#ff8d6e', bone: B.jet, gloss: 0.6 });
    k.add(cyl(0.157, 0.157, 0.08, 12), '#ffffff', { p: [s * 0.18, 1.02, -0.5], bone: B.jet });
    k.add(cyl(0.085, 0.12, 0.1, 10), '#59607e', { p: [s * 0.18, 0.65, -0.5], bone: B.jet });
    k.add(rbox(0.07, 0.6, 0.05, 0.02), '#59607e', { p: [s * 0.27, 0.99, 0.02], r: [0, 0, 0], s: [1, 0.5, 14], bone: B.jet });
    k.add(cone(0.12, 0.6, 9), '#ffb02e', { p: [s * 0.18, 0.31, -0.5], r: [PI, 0, 0], bone: B.flame, glow: 1.2 });
    k.add(cone(0.065, 0.36, 7), '#fff2b0', { p: [s * 0.18, 0.45, -0.5], r: [PI, 0, 0], s: [1.3, 1, 1.3], bone: B.flame, glow: 1.4 });
  }
  k.add(rbox(0.3, 0.34, 0.12, 0.04), '#59607e', { p: [0, 0.95, -0.4], bone: B.jet });
  marks.jetpack = k.idx.length;
  // hang glider in root space, bone at (0,2.1,0)
  const gc = o.glider; const xs = [-2.5, -1.6, -0.8, 0, 0.8, 1.6, 2.5];
  for (let i = 0; i < 6; i++) k.add(delta(xs[i], xs[i + 1]), gc[min(i, 5 - i)], { p: [0, 3, 0], bone: B.gliderB });
  for (const s of [-1, 1]) { k.add(tube([[0, 3.42, 0.15], [s * 1.12, 1.12, 0.64]], 0.03, 1, 5), '#59607e', { bone: B.gliderB }); k.add(tube([[0, 3.37, 1.2], [s * 2.4, 3.05, -0.25]], 0.035, 1, 5), '#59607e', { bone: B.gliderB }); }
  k.add(tube([[-1.12, 1.12, 0.64], [1.12, 1.12, 0.64]], 0.045, 1, 6), '#59607e', { bone: B.gliderB });
  marks.glider = k.idx.length; k.marks = marks;
}
function standIn(k, o) {
  const skin = o.skin, top = o.role === 'boss' ? '#2c3350' : o.shirt, pants = o.pants, bodyW = (x, y) => [B.hips, B.torso, smooth(0.58, 0.86, y)];
  k.marks.stand = k.idx.length;
  // --- a plain stand-in that only casts the shadow ---
  k.add(ball(9, 6), skin, { p: [0, HEAD.cy + 0.03, -0.02], s: [HEAD.x * 1.06, HEAD.y * 1.1, HEAD.z * 1.06], bone: B.head });
  k.add(lathe([[0.001, 0.4], [0.38, 0.5], [0.39, 0.8], [0.25, 1.15], [0.001, 1.28]], 8), top, { s: [1, 1, 0.86], weigh: bodyW });
  for (const [x, y, l1, l2, r, u, f] of [[SHX, SHY, A1, A2 + 0.1, 0.12, B.aLU, B.aLF], [-SHX, SHY, A1, A2 + 0.1, 0.12, B.aRU, B.aRF], [LX, LY, L1, L2, 0.15, B.lLU, B.lLF], [-LX, LY, L1, L2, 0.15, B.lRU, B.lRF]]) for (const [b, y0, l] of [[u, y, l1], [f, y - l1, l2]]) k.add(cyl(r, r, l + 0.06, 5), top, { p: [x, y0 - l / 2, 0], bone: b });
  for (const [s, b] of [[1, B.fL], [-1, B.fR]]) k.add(box(0.25, 0.17, 0.4), pants, { p: [s * LX, 0.09, 0.06], bone: b });
}

// ---- runtime -------------------------------------------------------------
const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _a = new THREE.Vector3(), _b = new THREE.Vector3(), DOWN = new THREE.Vector3(0, -1, 0);
const tgt = new Float32Array(NCH);

// A caller may adjust a pose before it is blended (person.override): hands, feet and any channel, in the pose's own units.
let penAt = tgt;
const NAMED = { squat: HY, shift: HX, lean: HRX, roll: HRZ, turn: HRY, bend: TX, twist: TY, side: TZ, nod: NX, shake: NY, tilt: NZ, stretch: SQ, eyes: EYE, happy: ARC, mouth: MO, smile: SM, brow: BR, look: LOOK };
const PEN = {
  arm(left, x, y, z, open) { const i = left ? LHX : RHX; penAt[i] = x; penAt[i + 1] = y; penAt[i + 2] = z; if (open !== undefined) penAt[left ? LEO : REO] = open; },
  foot(left, x, y, z, pitch = 0) { const i = left ? LFX : RFX; penAt[i] = x; penAt[i + 1] = y; penAt[i + 2] = z; penAt[i + 3] = pitch; },
  set(name, v) { if (name in NAMED) penAt[NAMED[name]] = v; },
};
/** Two-bone IK; all points in the space of the bones' parent. Limbs stretch a little like rubber. */
function ik(up, lo, sx, sy, sz, tx, ty, tz, l1, l2, px, py, pz, maxS) {
  let dx = tx - sx, dy = ty - sy, dz = tz - sz, d = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1e-4;
  const full = (l1 + l2) * 0.995; let st = 1;
  if (d > full) st = min(d / full, maxS);
  const a1 = l1 * st, a2 = l2 * st; const dd = clamp(d, abs(a1 - a2) + 0.03, (a1 + a2) * 0.9999);
  dx /= d; dy /= d; dz /= d;
  const a = (a1 * a1 - a2 * a2 + dd * dd) / (2 * dd), h0 = Math.sqrt(max(0, a1 * a1 - a * a));
  const pd = px * dx + py * dy + pz * dz; px -= pd * dx; py -= pd * dy; pz -= pd * dz;
  const pl = Math.sqrt(px * px + py * py + pz * pz) || 1; px /= pl; py /= pl; pz /= pl;
  const h = h0 * smooth(0, 0.45, pl); // when the limb points along its bend direction the joint passes through the middle, never flips
  const ex = sx + dx * a + px * h, ey = sy + dy * a + py * h, ez = sz + dz * a + pz * h;
  const hx = sx + dx * dd, hy = sy + dy * dd, hz = sz + dz * dd;
  up.position.set(sx, sy, sz); _v.set(ex - sx, ey - sy, ez - sz); const u = _v.length() || 1e-4; _v.divideScalar(u); up.quaternion.setFromUnitVectors(DOWN, _v); up.scale.set(1, max(0.5, u / l1), 1);
  lo.position.set(ex, ey, ez); _v.set(hx - ex, hy - ey, hz - ez); const w = _v.length() || 1e-4; _v.divideScalar(w); lo.quaternion.setFromUnitVectors(DOWN, _v); lo.scale.set(1, max(0.5, w / l2), 1);
}
const spring = (s, to, k, c, dt) => { s.v += ((to - s.x) * k - s.v * c) * dt; s.x += s.v * dt; return s.x; };
const damp = (a, b, k, dt) => a + (b - a) * (1 - Math.exp(-k * dt));

const PROPS = ['file', 'phone', 'icecream', 'cup', 'parcel', 'jetpack', 'glider'];
const all = new Set(), _d = new THREE.Vector3();
/** Small on screen means the simple body; the world calls this every frame. */
export function peopleDetail(camera, pixels, blobs) {
  const k = 2.7 * pixels / (2 * Math.tan(camera.fov * PI / 360)); let n = 0;
  for (const p of all) {
    const h = k * p.scale / max(0.1, _d.copy(p.root.position).distanceTo(camera.position)); p.setFar(h < (p.wasFar ? 74 : 64)); p.wasFar = h < 70;
    // from far away one soft spot on the ground stands in for each shadow: one drawing for everybody
    p.mesh.castShadow = !p.wasFar;
    if (blobs && p.wasFar && p.root.visible && n < blobs.instanceMatrix.count) { const q = p.root.position, s = p.scale * max(0.35, 1 - q.y * 0.08); _m.makeScale(s, 1, s).setPosition(q.x, q.y < 1.5 ? max(0.03, q.y - 0.02) : 0.05, q.z); blobs.setMatrixAt(n++, _m); }
  }
  if (blobs) { blobs.count = n; blobs.instanceMatrix.needsUpdate = true; }
}
const _m = new THREE.Matrix4();
let made = 0;
const hash = (s) => { let h = 2166136261; for (const c of String(s)) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };

export function createPerson(opt = {}) {
  const n = made++, rnd = rng(n * 977 + 13), pick = (l) => l[Math.floor(rnd() * l.length)];
  const role = opt.role || 'worker';
  let hair = opt.hair || (role === 'boss' ? 'boss' : pick(HAIR_STYLES));
  if (hair !== 'boss' && !HAIR_STYLES.includes(hair)) hair = HAIR_STYLES[hash(hair) % HAIR_STYLES.length];
  if (role === 'boss' && (hair === 'short' || hair === 'side')) hair = 'boss';
  const hairColor = opt.hairColor || (role === 'boss' ? '#c9ced8' : pick(['#3a2620', '#1f1a24', '#a8562a', '#e3b04b', '#6b4226', '#d9643a']));
  const shirt = opt.shirt || (role === 'manager' ? '#f4f7ff' : pick(['#4aa8ff', '#ff8f5a', '#4cc9a6', '#ffcf4a', '#ff8fc0', '#8ed15a']));
  const o = {
    role, hair, hairColor, shirt, skin: opt.skin || pick(['#ffd9b8', '#f3bd92', '#d99a6c', '#a86a42', '#7a4a30']),
    tie: opt.tie || (role === 'boss' ? '#e8333a' : role === 'manager' ? '#ff8a3c' : pick(['#e8333a', '#2f5fd0', '#ffb300', '#1f9e78', '#c44fd0'])),
    extras: [].concat(opt.extra || []), pants: opt.pants || (role === 'boss' ? '#2c3350' : pick(['#3f4a73', '#5a4a52', '#40627a', '#6b5a48', '#4d4a66'])),
    shoes: opt.shoes || (role === 'boss' ? '#171a28' : pick(['#ff6b5e', '#ffffff', '#4aa8ff', '#5c3b2e', '#ffd34d', '#4cc9a6'])),
    vest: opt.vest || '#2a8f8a', accent: opt.accent || pick(['#ff5f6d', '#4aa8ff', '#ffc83d', '#4cc9a6', '#ff8a3c']),
    gear: opt.gear || [], hat: opt.hat, pack: opt.pack, style: opt.style,
    browC: hair === 'bald' ? '#5a4034' : hairColor, scoop: pick(['#ff9ec4', '#a5e6c8', '#c98b5a', '#ffe27a']),
    glider: (() => { const i = n % 6; return [GLIDER_COLS[i], GLIDER_COLS[(i + 1) % 6], GLIDER_COLS[(i + 3) % 6]]; })(),
  };
  const root = new THREE.Group(), body = new THREE.Group();
  root.name = 'person'; root.rotation.order = 'YXZ';
  const kit = makeGeometry(o), geo = kit.build();
  const bones = BIND.map((b) => { const x = new THREE.Bone(); x.name = b.n; return x; });
  BIND.forEach((b, i) => {
    const pr = b.parent ? BIND[B[b.parent]] : { x: 0, y: 0, z: 0 };
    bones[i].position.set(b.x - pr.x, b.y - pr.y, b.z - pr.z);
    (b.parent ? bones[B[b.parent]] : body).add(bones[i]);
  });
  const mesh = new THREE.SkinnedMesh(geo, skinMat);
  mesh.castShadow = true; mesh.receiveShadow = true;
  body.add(mesh); body.updateMatrixWorld(true);
  // draw only the props in use; the shadow uses the stand-in (which sits right behind the far copy of the glider)
  const mk = kit.marks; let shadowFrom = mk.stand, from = 0, drawn = mk.body, far = false;
  mesh.onBeforeShadow = () => geo.setDrawRange(shadowFrom, mk.end - shadowFrom); mesh.onAfterShadow = () => geo.setDrawRange(from, drawn - from);
  const skel = new THREE.Skeleton(bones); mesh.bind(skel, mesh.matrixWorld);
  mesh.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.7, 0), 3.2);
  const own = opt.scale || (role === 'boss' ? 1.16 : role === 'manager' ? 1.07 : 0.95 + rnd() * 0.1), S = own * CHAR * (opt.junior ? 0.86 : 1);
  body.scale.setScalar(S); root.add(body);

  const cur = new Float32Array(NCH), prev = new Float32Array(NCH), off = new Float32Array(NCH), ov = new Float32Array(NCH);
  const props = {}; for (const k of PROPS) props[k] = { on: false, x: 0, v: 0 };
  const tieS = { x: 0, v: 0 }, tieZ = { x: 0, v: 0 }, hairX = { x: 0, v: 0 }, hairZ = { x: 0, v: 0 };
  const last = new THREE.Vector3(NaN, 0, 0);
  let active = null, first = true, blink = 1 + rnd() * 3, talkW = 0, fileW = 0, parcelW = 0, phoneW = 0, lookY = 0, lookX = 0, lastYaw = 0, lastHipV = 0, eyeS = 1, arcS = 0, time0 = rnd() * 50;

  const person = {
    root, mesh, options: o, role, scale: S, pose: 'idle', speed: 0, talking: false, look: null,
    // read by the poses
    sd: rnd() * 6.28, ph: rnd() * 6.28, pt: 0, vy: 0, vf: 0, yawRate: 0, still: 1, groundY: 0,
    set(p) { for (const k in p) if (props[k]) { if (p[k] && !props[k].on) props[k].v = 6; props[k].on = !!p[k]; } return person; },
    has(k) { return !!(props[k] && props[k].on); },
    headWorld(out) { const h = bones[B.head]; h.updateWorldMatrix(true, false); return out.set(0, 0.62, 0).applyMatrix4(h.matrixWorld); },
    setFar(v) { far = v; },
    dispose() { all.delete(person); geo.dispose(); skel.dispose(); root.removeFromParent(); },
    update(dt, time) {
      dt = min(dt, 0.1); if (dt <= 0) dt = 1e-4;
      const t = time + time0, pos = root.position;
      // how the root is being moved
      if (Number.isNaN(last.x)) { last.copy(pos); lastYaw = root.rotation.y; }
      const mx = (pos.x - last.x) / dt, my = (pos.y - last.y) / dt, mz = (pos.z - last.z) / dt; last.copy(pos);
      const tele = mx * mx + my * my + mz * mz > 3600, yaw = root.rotation.y;
      const fwd = mx * sin(yaw) + mz * cos(yaw); let dy = yaw - lastYaw; lastYaw = yaw; dy = Math.atan2(sin(dy), cos(dy));
      if (!tele) { const k = 1 - Math.exp(-14 * dt); person.vf += (fwd - person.vf) * k; person.vy += (my - person.vy) * k; person.yawRate += (clamp(dy / dt, -6, 6) - person.yawRate) * (1 - Math.exp(-6 * dt)); }
      if (abs(my) > 0.05) person.still = 0; else person.still += dt;
      if (person.still > 0.35) person.groundY = pos.y; else person.groundY = min(person.groundY, pos.y);

      const name = POSE[person.pose] ? person.pose : 'idle', changed = name !== active;
      if (changed) { active = name; person.pt = 0; } else person.pt += dt;
      const spd = max(abs(person.speed) || abs(person.vf) || 2, 0.5) / S;
      if (name === 'walk') person.ph += dt * PI * 2 * spd / 1.35 * (spd > 3 ? 0.8 : 1);
      else if (name === 'run') person.ph += dt * PI * 2 * min(spd / 2.2, 3.1);
      rest(tgt); POSE[name](tgt, person, t);
      if (person.override) { penAt = tgt; person.override(PEN, t); }

      // blend: keep where we were and how fast we moved, let it melt into the new pose
      if (first) { cur.set(tgt); prev.set(tgt); first = false; }
      else {
        const w = name === 'startled' || name === 'kick' ? 20 : 11;
        for (let i = 0; i < NCH; i++) {
          if (changed) { off[i] = cur[i] - tgt[i]; ov[i] = clamp((cur[i] - prev[i]) / dt, -6, 6); }
          else { const e = Math.exp(-w * dt), a = ov[i] + w * off[i]; ov[i] = (ov[i] - w * a * dt) * e; off[i] = (off[i] + a * dt) * e; }
          prev[i] = cur[i]; cur[i] = tgt[i] + off[i];
        }
      }
      const c = cur;

      // seats are a fixed height, so a bigger body sits a little lower in them
      body.position.y = damp(body.position.y, SEATED.includes(name) ? -SEAT_HEIGHT * (S - 1) : 0, 14, dt);

      // props pop in and out
      const seatedWork = name === 'type';
      for (const k in props) { const p = props[k], on = p.on || (k === 'phone' && name === 'phone') || (k === 'glider' && name === 'glide') || (k === 'jetpack' && name === 'fly' && !props.glider.on); spring(p, on ? 1 : 0, on ? 300 : 500, on ? 19 : 40, min(dt, 0.033)); if (p.x < 0.002 && !on) p.x = 0; }
      const free = name === 'idle' || name === 'walk' || name === 'run' || name === 'talk' || name === 'phone' || name === 'think' || name === 'fly' || name === 'startled';
      fileW = damp(fileW, props.file.on && (free || name === 'wave' || name === 'sit') ? 1 : 0, 12, dt);
      phoneW = damp(phoneW, props.phone.on && name !== 'phone' && name !== 'type' && name !== 'drive' && name !== 'glide' && name !== 'climb' ? 1 : 0, 12, dt);
      const bob = sin(person.ph * 2) * (name === 'walk' || name === 'run' ? 0.03 : 0.008);
      let lhx = c[LHX], lhy = c[LHY], lhz = c[LHZ], rhx = c[RHX], rhy = c[RHY], rhz = c[RHZ], leo = c[LEO], reo = c[REO];
      if (fileW > 0.001) { rhx += (-0.3 - rhx) * fileW; rhy += (0.78 + bob - rhy) * fileW; rhz += (0.46 - rhz) * fileW; reo += (0.8 - reo) * fileW; }
      if (phoneW > 0.001) { lhx += (0.76 - lhx) * phoneW; lhy += (1.6 + bob - lhy) * phoneW; lhz += (0.16 - lhz) * phoneW; leo += (1 - leo) * phoneW; }

      parcelW = damp(parcelW, props.parcel.on && (free || name === 'sit') ? 1 : 0, 12, dt);
      if (parcelW > 0.001) { lhx += (0.34 - lhx) * parcelW; lhy += (0.8 + bob - lhy) * parcelW; lhz += (0.6 - lhz) * parcelW; rhx += (-0.34 - rhx) * parcelW; rhy += (0.8 + bob - rhy) * parcelW; rhz += (0.6 - rhz) * parcelW; }

      // speech
      talkW = damp(talkW, person.talking ? 1 : 0, 14, dt);
      const say = talkW * clamp(0.45 + 0.4 * sin(t * 13.1) + 0.35 * sin(t * 7.7 + 1), 0, 1);
      // look
      let ly = 0, lx = 0;
      if (person.look) {
        const ex = person.look.x - pos.x, ez = person.look.z - pos.z, ey = person.look.y - pos.y - 1.8 * S;
        ly = Math.atan2(ex, ez) - yaw; ly = Math.atan2(sin(ly), cos(ly)); lx = -Math.atan2(ey, Math.hypot(ex, ez) + 0.3);
        if (abs(ly) > 2.4) ly = 0; ly = clamp(ly, -1.2, 1.2); lx = clamp(lx, -0.6, 0.4);
      }
      lookY = damp(lookY, ly * c[LOOK], 7, dt); lookX = damp(lookX, lx * c[LOOK], 7, dt);
      const gone = abs(lookY) > 0.02 ? 0.25 : 1;

      // body
      const mv = name === 'walk' || name === 'run' || name === 'fly' || name === 'glide', lean = mv ? clamp(-person.yawRate * 0.07, -0.3, 0.3) : 0;
      const hips = bones[B.hips], torso = bones[B.torso], head = bones[B.head], sq = c[SQ], sw = 1 / Math.sqrt(sq);
      hips.position.set(c[HX], 0.55 + c[HY], c[HZ]); hips.rotation.set(c[HRX], c[HRY], c[HRZ] + lean); hips.scale.set(sw, sq, sw);
      torso.rotation.set(c[TX], c[TY] + lookY * 0.18, c[TZ]);
      head.rotation.set(c[NX] * (0.4 + 0.6 * gone) + lookX - say * 0.05, c[NY] * gone + lookY * 0.75, c[NZ] + lookY * -0.06 + talkW * sin(t * 3.3) * 0.05, 'YXZ');

      // arms, in torso space
      const by = 0.72;
      ik(bones[B.aLU], bones[B.aLF], SHX, SHY - by, 0, lhx, lhy - by, lhz, A1, A2, 0.5 + leo, -0.8 + leo * 0.2, -0.9 + leo * 0.7, 1.4);
      ik(bones[B.aRU], bones[B.aRF], -SHX, SHY - by, 0, rhx, rhy - by, rhz, A1, A2, -0.5 - reo, -0.8 + reo * 0.2, -0.9 + reo * 0.7, 1.4);
      // legs, in body space, hanging from the moving hips
      _q.copy(hips.quaternion); _a.set(LX * sw, -0.05 * sq, 0).applyQuaternion(_q).add(hips.position); _b.set(-LX * sw, -0.05 * sq, 0).applyQuaternion(_q).add(hips.position);
      _v.set(0, 0.25, 1).applyQuaternion(_q); const kx = _v.x, ky = _v.y, kz = _v.z;
      ik(bones[B.lLU], bones[B.lLF], _a.x, _a.y, _a.z, c[LFX], c[LFY], c[LFZ], L1, L2, kx + 0.25, ky, kz, 1.45);
      ik(bones[B.lRU], bones[B.lRF], _b.x, _b.y, _b.z, c[RFX], c[RFY], c[RFZ], L1, L2, kx - 0.25, ky, kz, 1.45);
      foot(bones[B.fL], bones[B.lLF], c[LFP], 0.1); foot(bones[B.fR], bones[B.lRF], c[RFP], -0.1);

      // things that lag behind
      const hv = (c[HY] - prev[HY]) / dt, ha = clamp((hv - lastHipV) / dt, -60, 60); lastHipV = hv; const sdt = min(dt, 0.033);
      spring(tieS, clamp(-person.vf * 0.05 - ha * 0.012, -0.9, 0.15) - (c[HRX] + c[TX]) * 0.8, 160, 11, sdt); spring(tieZ, clamp(-person.yawRate * 0.12 - c[HRZ] - c[TZ], -0.6, 0.6), 120, 9, sdt);
      const tie = bones[B.tie]; tie.rotation.set(min(tieS.x, 0.02), 0, tieZ.x);
      spring(hairX, clamp(person.vf * 0.045 + ha * 0.01, -0.35, 0.5), 150, 9, sdt); spring(hairZ, clamp(person.yawRate * 0.09 - c[NZ] * 0.5, -0.4, 0.4), 140, 9, sdt);
      const hr = bones[B.hair]; hr.rotation.set(hairX.x, 0, hairZ.x); hr.scale.y = 1 + clamp(hairX.v * 0.02, -0.12, 0.12);

      // props follow the hands
      const file = bones[B.file], ph = bones[B.phone], ice = bones[B.ice], jet = bones[B.jet], gl = bones[B.gliderB], fl = bones[B.flame];
      if (seatedWork) { file.position.set(-0.78, 0.1, 0.72); file.rotation.set(-PI / 2 - 0.13, 0, 0.25); } else { file.position.set(rhx + 0.05, rhy - by, rhz + 0.02); file.rotation.set(-0.12, 0.15, 0.1 + bob); }
      sc(file, props.file.x); ph.position.set(lhx - 0.02, lhy - by + 0.04, lhz); ph.rotation.set(0.12, 0.2 + PI / 2, 0, 'YXZ'); sc(ph, props.phone.x);
      ice.position.set(rhx, rhy - by + 0.1, rhz + 0.06); ice.rotation.set(0.15, 0, -0.1); sc(ice, props.icecream.x);
      const cup = bones[B.cup], parcel = bones[B.parcel]; cup.position.set(rhx, rhy - by + 0.02, rhz + 0.08); cup.rotation.set(0.12, 0, -0.08); sc(cup, props.cup.x);
      parcel.position.set(0, 0.2 + bob, 0.66); parcel.rotation.set(0, 0, 0); sc(parcel, props.parcel.x);
      sc(jet, props.jetpack.x); const burn = props.jetpack.x > 0.01 && (name === 'fly' || pos.y > person.groundY + 0.4) ? 1 : 0; fl.scale.set(burn * (0.9 + 0.15 * sin(t * 47)), max(0.001, burn * (0.85 + 0.3 * sin(t * 39) * sin(t * 23) + clamp(person.vy * 0.08, -0.2, 0.5))), burn * (0.9 + 0.15 * sin(t * 53))); if (!burn) fl.scale.setScalar(0.0001);
      sc(gl, props.glider.x); gl.rotation.set(-0.06 + sin(t * 1.8) * 0.03, 0, lean * 1.4 + sin(t * 1.3) * 0.03); gl.position.set(0, 2.1 + sin(t * 1.8) * 0.04, 0);

      from = far ? mk.farStart : 0; drawn = mk.body; for (const k of PROPS) if (props[k].x > 0) drawn = mk[k]; if (far) drawn += mk.farProps; geo.setDrawRange(from, drawn - from); shadowFrom = props.glider.x > 0.3 ? mk.gliderFar : mk.stand;
      // face
      blink -= dt; let lid = 1; if (blink < 0.15) { lid = abs(blink - 0.075) / 0.075; if (blink <= 0) { blink = rnd() < 0.2 ? 0.28 : 1.6 + rnd() * 3.6; lid = 1; } }
      const wantArc = tgt[ARC]; arcS = damp(arcS, wantArc, 26, dt); eyeS = damp(eyeS, tgt[EYE], 26, dt);
      const eyes = bones[B.eyes], arc = bones[B.arc]; eyes.scale.set(1 + max(0, eyeS - 1) * 0.5, max(0.04, eyeS * (0.08 + 0.92 * clamp(lid, 0, 1))), eyeS < 0.15 ? 0.001 : 1); eyes.position.x = lookY * 0.035;
      arc.scale.set(abs(arcS) < 0.1 ? 0.001 : 1, abs(arcS) < 0.1 ? 0.001 : arcS, abs(arcS) < 0.1 ? 0.001 : 1); arc.position.y = 0.56 + (arcS < 0 ? 0.0 : 0);
      const open = clamp(max(c[MO], say), 0, 1.1), mo = bones[B.mouth], sm = bones[B.smile];
      mo.scale.set(open < 0.06 ? 0.001 : 0.62 + open * 0.42, open < 0.06 ? 0.001 : 0.18 + open * 0.95, open < 0.06 ? 0.001 : 1);
      const smv = open < 0.06 ? 1 : 0.001; sm.scale.set(smv, smv * clamp(c[SM], 0.15, 1), smv);
      const br = bones[B.brow]; br.position.y = 0.76 + c[BR] * 0.055 + (person.talking ? sin(t * 2.7) * 0.015 : 0); br.position.z = -c[BR] * 0.02;
      // breathing in the shoulders keeps nobody frozen
    },
  };
  const sc = (b, x) => b.scale.setScalar(max(x, 0.0001));
  function foot(f, shin, pitch, turn) { _v.set(0, -L2, 0).multiply(shin.scale).applyQuaternion(shin.quaternion).add(shin.position); f.position.copy(_v); f.rotation.set(pitch, turn, 0, 'YXZ'); }
  root.userData.person = person;
  person.triangles = mk.body / 3; person.farTriangles = (mk.body + mk.farProps - mk.farStart) / 3; person.shadowTriangles = (mk.end - mk.stand) / 3; all.add(person);
  person.update(0.016, 0);
  return person;
}
