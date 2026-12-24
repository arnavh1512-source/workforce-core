// Everything the character can do by itself. Each activity is data (how long, what room it needs, who can do it) and
// one function that says how it looks at a given moment, using the stage's shapes (see stage.js). No page, no 3D
// here. To add one, add an entry: choosing, timing and manners are the same for all of them.

const PI = Math.PI, TAU = PI * 2;
const { sin, cos, abs, min, max, floor, sign } = Math;
export const clamp = (v, a = 0, b = 1) => min(max(v, a), b);
export const ease = (x) => { const t = clamp(x); return t * t * (3 - 2 * t); };
export const span = (u, a, b) => clamp((u - a) / (b - a));
/** 0 → 1 → 0 across a stretch of the activity. */
export const bell = (u, a = 0, b = 1) => sin(span(u, a, b) * PI);
/** In and out softly: the first and last moments of an activity. */
export const soft = (s, edge = 0.5) => clamp(min(s.t / edge, (s.len - s.t) / edge));
/** 0..1 sawtooth, `every` seconds long. */
export const loop = (t, every) => (t / every) % 1;
export const rnd = (seed, i) => { const v = sin(seed * 91.7 + i * 12.9898) * 43758.5453; return v - floor(v); };

export const WOOD = '#b9803f', DARK = '#2f2b45', WHITE = '#fffaf0', RED = '#e8453c', BLUE = '#3f86d8', GOLD = '#ffc93d', GREEN = '#57b56a', GREY = '#aab2c4', PINK = '#ff8fb0', SKY = '#9fd8ff';
export const SIDE = 1.35; // turned to show a profile

// ---- small things used by several activities ------------------------------------------------------------------------------
export const notes = (s, x, y, n = 3) => { for (let i = 0; i < n; i++) { const a = loop(s.t + i / n * 2, 2); s.text([x + sin(a * 6 + i) * 0.35 + (i - 1) * 0.3, y + a * 1.4, 2], i % 2 ? '♪' : '♫', 0.75, i % 2 ? PINK : SKY, sin(a * PI)); } };
export const zzz = (s, x, y) => { for (let i = 0; i < 3; i++) { const a = loop(s.t * 0.7 + i * 0.66, 2); s.text([x + a * 0.9, y + a * 1.3, 2], 'z', 0.45 + a * 0.45, WHITE, sin(a * PI)); } };
export const sweat = (s, x, y) => { for (const d of [-1, 1]) { const a = loop(s.t + (d > 0 ? 0.4 : 0), 0.9); s.egg([x + d * (0.9 + a * 0.5), y - a * 0.5, 2], [0.09, 0.15, 0.09], SKY, d * 0.5, 1 - a); } };
export const dust = (s, x, k, y = 0.15) => { if (k <= 0 || k >= 1) return; for (let i = 0; i < 6; i++) { const d = i % 2 ? 1 : -1, r = 0.4 + (i >> 1) * 0.45; s.glow([x + d * (0.3 + k * r * 2), y + k * (i >> 1) * 0.18, 1.5], 0.9 - k * 0.3, 0.55 - k * 0.2, '#d9cdb8', 0.85 * (1 - k)); } };
export const stars = (s, x, y, k, n = 6, color = GOLD) => { for (let i = 0; i < n; i++) { const a = i / n * TAU + k * 2; s.text([x + cos(a) * (0.5 + k), y + sin(a) * (0.4 + k * 0.8), 2], '★', 0.5 * (1 - k) + 0.15, color, 1 - k); } };
export const heart = (s, x, y, k) => s.text([x + sin(k * 7) * 0.2, y + k * 1.2, 2], '♥', 0.6, PINK, sin(k * PI));
const lineOf = (s, pts, w, color) => { for (let i = 1; i < pts.length; i++) s.line(pts[i - 1], pts[i], w, color); };

/** A nod and a bow or a happy hop: how every friendly game ends. */
export function goodEnd(s, k, how = 'bow') {
  if (how === 'bow') { s.set({ bend: 0.55 * bell(k), nod: 0.3 * bell(k), happy: 1, eyes: 0 }); s.move({ sq: 1 - 0.1 * bell(k) }); s.arms([0.45, 0.6, 0.25], [-0.45, 0.6, 0.25]); }
  else { s.pose('cheer'); s.set({ happy: 1, eyes: 0 }); }
}

// ---- the catalogue ----------------------------------------------------------------------------------------------------------
export const ACTIVITIES = [];
/**
 * opts: who ('any' | 'human' | 'slime' | a character id), room { side, up }, travel (pixels a second along the floor),
 * path(u, from, world, size) → { x, y, edge } for moving about the screen, open (crosses the screen: only when the
 * person is away from mouse and keyboard), gentle (also in calm mode), two (needs a friend), fps.
 */
export function activity(id, name, len, opts, frame) { const a = { id, name, len, who: 'any', fps: 20, ...opts, frame }; ACTIVITIES.push(a); return a; }

// ---- sport ------------------------------------------------------------------------------------------------------------------
activity('jog', 'Jog', [8, 14], { travel: 75 }, (s) => {
  s.pose('run', 3); s.move({ ry: s.data.dir * SIDE }); s.set({ mouth: 0.25 });
  if (s.slime) s.pose('run'); sweat(s, 0, 3.2);
  for (let i = 0; i < 3; i++) { const a = loop(s.t * 2 + i / 3, 1); s.glow([-s.data.dir * (0.9 + a * 1.4), 0.2 + a * 0.3, 0.5], 0.5 + a * 0.5, 0.35, '#d9cdb8', 0.7 * (1 - a)); }
});
activity('pushups', 'Push-ups', [8, 13], { room: { side: 1 } }, (s) => {
  const dip = (1 - cos(s.t * TAU / 1.3)) / 2 * soft(s);
  if (s.slime) { s.move({ sq: 1 - dip * 0.45 }); s.set({}); s.text([0, 3.1, 2], String(floor(s.t / 1.3) + 1), 0.8, WHITE); return; }
  s.pose('idle'); s.move({ ry: SIDE, rz: -(1.24 + dip * 0.22), pivot: 0, x: -1.7, y: 0.66 - dip * 0.14 });
  s.arms([0.4, 1.02, 0.85 - dip * 0.45], [-0.4, 1.02, 0.85 - dip * 0.45]); s.legs([0.15, 0.1, -0.05, 1], [-0.15, 0.1, -0.05, 1]);
  s.set({ nod: -0.55, mouth: dip * 0.5, look: 0 });
  s.text([1.3, 2.4, 2], String(floor(s.t / 1.3) + 1), 0.75, WHITE); sweat(s, 1.3, 1.6);
});
activity('situps', 'Sit-ups', [8, 13], { room: { side: 1.2 } }, (s) => {
  const up = (1 - cos(s.t * TAU / 1.6)) / 2 * soft(s);
  s.box([0.6, 0.06, 0], [4.4, 0.12, 0.8], BLUE);
  if (s.slime) { s.move({ rz: 0.7 - up * 0.7, pivot: 0.4, sq: 0.85, x: 0.6, y: (1 - up) * 0.55 }); return; }
  s.move({ ry: SIDE, rz: 1.45 - up * 1.05, pivot: 0.75, x: 1.2, y: -0.15 + (1 - up) * 0.55 });
  s.legs([0.18, 0.25, 0.55, -0.3], [-0.18, 0.25, 0.55, -0.3]); s.arms([0.62, 1.78, 0.05], [-0.62, 1.78, 0.05]);
  s.set({ bend: up * 0.5, nod: up * 0.15, mouth: up * 0.4, look: 0 }); sweat(s, 0.3, 2.4);
});
activity('stretch', 'Stretch', [6, 9], { gentle: true }, (s) => {
  const p = s.u * 3;
  if (p < 1) { const k = bell(p); s.arms([0.56 - k * 0.3, 0.6 + k * 1.75, 0.1], [-0.56 + k * 0.3, 0.6 + k * 1.75, 0.1]); s.move({ sq: 1 + k * 0.12 }); s.set({ happy: k > 0.5 ? 1 : 0, eyes: k > 0.5 ? 0 : 1, mouth: k * 0.5 }); }
  else if (p < 2) { const k = sin((p - 1) * TAU); s.arms([0.3 + k * 0.5, 2.0 - abs(k) * 0.3, 0.1], [-0.3 + k * 0.5, 2.0 - abs(k) * 0.3, 0.1]); s.set({ side: k * 0.45, tilt: k * 0.2 }); s.move({ rz: -k * (s.slime ? 0.4 : 0.08), pivot: 0 }); }
  else { const k = bell(p - 2); s.set({ bend: k * 0.9, nod: k * 0.2 }); s.arms([0.3, 0.6 - k * 0.35, 0.1 + k * 0.6], [-0.3, 0.6 - k * 0.35, 0.1 + k * 0.6]); s.move({ sq: 1 - k * 0.12 }); }
});
activity('jacks', 'Jumping jacks', [6, 10], {}, (s) => {
  const k = (1 - cos(s.t * TAU / 0.9)) / 2;
  s.arms([0.56 + k * 0.2, 0.6 + k * 1.45, 0.1], [-0.56 - k * 0.2, 0.6 + k * 1.45, 0.1]);
  s.legs([0.18 + k * 0.25, 0.1, 0, 0], [-0.18 - k * 0.25, 0.1, 0, 0]); s.move({ y: bell(loop(s.t, 0.45)) * 0.25, sq: s.slime ? 1 + (k - 0.5) * 0.5 : 1 }); s.set({ mouth: 0.4, squat: -k * 0.05 });
});
activity('skiprope', 'Skipping rope', [7, 12], { room: { up: 0.6 } }, (s) => {
  const a = s.t * TAU / 0.75, hop = max(0, cos(a + PI)) ** 0.6;
  s.arms([0.82, 0.72, 0.2], [-0.82, 0.72, 0.2]); s.move({ y: hop * 0.55, sq: 1 + hop * 0.06 }); s.legs([0.16, 0.1 + hop * 0.15, 0, hop * 0.5], [-0.16, 0.1 + hop * 0.15, 0, hop * 0.5]);
  s.set({ happy: 1, eyes: 0, mouth: 0.3 });
  const pts = []; for (let i = 0; i <= 10; i++) { const q = i / 10, w = sin(q * PI); pts.push(['L', 0, 0, 0]); pts[i] = [(q * 2 - 1) * (1.25 + w * 0.35), max(0.06, 1.45 + w * 2.55 * cos(a) - (1 - w) * 0.1), 0.3 + w * 1.6 * sin(a)]; }
  lineOf(s, pts, 0.06, '#e2533f');
});
activity('juggle', 'Juggling', [8, 12], { room: { up: 1 } }, (s) => {
  const cols = [RED, BLUE, GOLD], n = 3, T = 1.5, drop = s.u > 0.88;
  for (let i = 0; i < n; i++) {
    const a = loop(s.t + i * T / n, T), dir = floor((s.t + i * T / n) / T * 2) % 2 ? 1 : -1;
    const x = (a * 2 - 1) * 1.1 * dir, y = 1.5 + sin(a * PI) * 3.2;
    s.ball(drop ? [(i - 1) * 1.1, max(0.25, 2.4 - (s.u - 0.88) * 60), 1.6] : [x, y, 1.6], 0.27, cols[i]);
  }
  const k = sin(s.t * TAU / (T / n));
  s.arms([0.62, 0.85 + k * 0.14, 0.45], [-0.62, 0.85 - k * 0.14, 0.45]); s.set({ nod: -0.25, mouth: 0.3 }); s.move({ sq: s.slime ? 1 + k * 0.08 : 1 });
  if (drop) s.set({ eyes: 0, happy: 1, mouth: 0.7 });
});
activity('keepyup', 'Keeping the ball up', [8, 12], { room: { side: 0.4, up: 0.8 } }, (s) => {
  const T = 0.95, n = floor(s.t / T), a = loop(s.t, T), side = n % 2 ? -1 : 1, head = n % 4 === 3;
  s.ball([(head ? 0 : side * 0.45) * (1 - sin(a * PI)) + side * sin(a * PI) * 0.15, head ? 4.05 + sin(a * PI) * 1 : 0.75 + sin(a * PI) * 2.1, 1.7], 0.36, WHITE);
  const kick = max(0, 1 - a * 4) + max(0, a * 4 - 3);
  if (!head) s.legs(side > 0 ? [0.2, 0.1 + kick * 0.45, kick * 0.45, -kick * 0.5] : undefined, side < 0 ? [-0.2, 0.1 + kick * 0.45, kick * 0.45, -kick * 0.5] : undefined);
  s.arms([0.85, 0.95, 0.1], [-0.85, 0.95, 0.1]); s.set({ nod: head ? -0.4 : 0.2 }); s.move({ sq: s.slime ? 1 - kick * 0.25 : 1, y: head ? kick * 0.3 : 0 });
  s.text([1.7, 3.6, 2], String(n + 1), 0.75, WHITE);
});
activity('dribble', 'Dribbling', [8, 12], {}, (s) => {
  const a = loop(s.t, 0.6), y = abs(cos(a * PI)), sw = floor(s.t / 3) % 2 ? -1 : 1;
  s.ball([sw * 1.35, 0.34 + y * 1.1, 1.7], 0.36, '#f08a24');
  s.ring([sw * 1.35, 0.34 + y * 1.1, 1.7], 0.36, DARK, [0, s.t, 0]);
  s.arms(sw > 0 ? [0.78, 0.72 + y * 0.22, 0.35] : [0.56, 0.7, 0.1], sw < 0 ? [-0.78, 0.72 + y * 0.22, 0.35] : [-0.56, 0.7, 0.1]);
  s.set({ squat: -0.06, bend: 0.12, shake: sw * 0.25, side: -sw * 0.08 }); s.move({ x: -sw * 0.25, sq: s.slime ? 1 - (1 - y) * 0.2 : 1 });
});
const wheels = (s, x, y, r, t) => { s.ring([x, y, 0.9], r, DARK); s.line([x - cos(t) * r, y - sin(t) * r, 0.9], [x + cos(t) * r, y + sin(t) * r, 0.9], 0.04, GREY); s.line([x - sin(t) * r, y + cos(t) * r, 0.9], [x + sin(t) * r, y - cos(t) * r, 0.9], 0.04, GREY); };
activity('skateboard', 'Skateboard', [7, 12], { travel: 95, room: { up: 0.6 } }, (s) => {
  const d = s.data.dir, ollie = bell(loop(s.t, 3.5), 0.7, 1);
  const y = ollie * 0.9;
  s.move({ ry: d * 0.75, y: y + 0.38, rz: -d * ollie * 0.12 }); s.set({ squat: -0.08 + ollie * -0.06, happy: ollie > 0.3 ? 1 : 0, eyes: ollie > 0.3 ? 0 : 1, mouth: ollie });
  s.legs([0.34, 0.16, 0.1, 0], [-0.34, 0.16, -0.1, 0]); s.arms([0.95, 1.05 + sin(s.t * 3) * 0.1, 0.1], [-0.95, 1.0 - sin(s.t * 3) * 0.1, 0.1]);
  s.box([0, y + 0.27, 0.9], [2.3, 0.16, 0.8], '#e2533f', d * ollie * 0.35);
  for (const w of [-0.75, 0.75]) s.ball([w, y + 0.13 + w * d * ollie * 0.3, 1.1], 0.15, GOLD);
});
activity('scooter', 'Scooter', [7, 12], { travel: 80 }, (s) => {
  const d = s.data.dir, push = bell(loop(s.t, 1.1), 0, 0.6);
  s.move({ ry: d * SIDE, y: 0.34 });
  s.legs([0.14, 0.1, 0.1, 0], [-0.2, 0.1 - push * 0.18, -push * 0.55, push]); s.arms([0.25, 1.02, 0.6], [-0.25, 1.02, 0.6]); s.set({ bend: 0.1 + push * 0.12, happy: 1, eyes: 0 });
  s.box([0, 0.26, 0.6], [2.0, 0.14, 0.5], BLUE); wheels(s, -0.95, 0.24, 0.24, -d * s.t * 12); wheels(s, 0.95, 0.24, 0.24, -d * s.t * 12);
  s.line([d * 0.95, 0.3, 0.9], [d * 0.85, 1.75, 0.9], 0.08, GREY); s.line([d * 0.85 - 0.35, 1.75, 1.2], [d * 0.85 + 0.35, 1.75, 0.6], 0.09, DARK);
});
activity('bicycle', 'Little bicycle', [8, 13], { travel: 90, room: { side: 0.3, up: 0.3 } }, (s) => {
  const d = s.data.dir, a = s.t * 7;
  s.move({ ry: d * SIDE, y: 0.62, sq: s.slime ? 1 + sin(a * 2) * 0.05 : 1 });
  s.legs([0.22, 0.14 + sin(a) * 0.14, 0.14 + cos(a) * 0.14, 0], [-0.22, 0.14 - sin(a) * 0.14, 0.14 - cos(a) * 0.14, 0]);
  s.arms([0.26, 1.02, 0.62], [-0.26, 1.02, 0.62]); s.set({ bend: 0.22, nod: -0.15, mouth: 0.2 });
  wheels(s, -1.15, 0.62, 0.6, -d * s.t * 9); wheels(s, 1.15, 0.62, 0.6, -d * s.t * 9);
  lineOf(s, [[-d * 1.15, 0.62, 1], [-d * 0.2, 0.55, 1], [d * 0.75, 1.3, 1], [d * 1.15, 0.62, 1]], 0.08, RED); lineOf(s, [[-d * 1.15, 0.62, 1], [-d * 0.45, 1.2, 1], [d * 0.75, 1.3, 1]], 0.08, RED); s.line([-d * 0.45, 1.2, 1], [-d * 0.2, 0.55, 1], 0.08, RED);
  s.line([d * 0.75, 1.3, 1], [d * 0.65, 1.8, 1], 0.07, GREY); s.line([d * 0.65 - 0.3, 1.8, 1.3], [d * 0.65 + 0.3, 1.8, 0.7], 0.08, DARK); s.egg([-d * 0.5, 1.27, 1], [0.35, 0.12, 0.3], DARK);
  s.line([-d * 0.2 - cos(a) * 0.3, 0.55 - sin(a) * 0.3, 1.25], [-d * 0.2 + cos(a) * 0.3, 0.55 + sin(a) * 0.3, 1.25], 0.06, DARK);
});
activity('handstand', 'Balance on one hand', [6, 10], { room: { side: 0.5, up: 0.4 } }, (s) => {
  const up = ease(min(s.t / 1.2, (s.len - s.t) / 1.0)), wob = sin(s.t * 3.1) * 0.08 * up;
  s.move({ rz: up * PI + wob, pivot: 1.85, y: sin(min(up, 1) * PI / 2) * (s.slime ? 0.3 : 1.15) });
  s.arms([0.34, 0.6 + up * 1.95, 0.1], [-0.56 - up * 0.4, 0.6 + up * 0.55, 0.1]);
  s.legs([0.18 + up * 0.2, 0.1 + abs(sin(s.t * 2)) * 0.06, sin(s.t * 1.7) * 0.15, 0], [-0.18 - up * 0.2, 0.1, -sin(s.t * 1.7) * 0.15, 0]);
  s.set({ mouth: 0.4 * up, brow: 0.6, look: 0 }); if (up > 0.95) sweat(s, 0, 1.3);
});
activity('cartwheel', 'Cartwheels', [5, 6], { room: { side: 2.4, up: 0.8 } }, (s) => {
  const p = s.u < 0.5 ? span(s.u, 0.05, 0.45) : span(s.u, 0.55, 0.95), back = s.u >= 0.5;
  const x = back ? 2.1 - p * 4.2 : -2.1 + p * 4.2, spin = p > 0 && p < 1;
  s.move({ x: s.u < 0.05 ? -2.1 * ease(s.u / 0.05) : s.u > 0.95 ? -2.1 * (1 - ease(span(s.u, 0.95, 1))) : x, rz: (back ? 1 : -1) * ease(p) * TAU, pivot: 1.75, y: sin(p * PI) * 1.3 });
  if (spin) { s.arms([0.9, 1.9, 0.1], [-0.9, 1.9, 0.1]); s.legs([0.55, 0.12, 0, 0], [-0.55, 0.12, 0, 0]); s.set({ happy: 1, eyes: 0, mouth: 0.6 }); }
  else if (s.u > 0.95 || (p >= 1 && !back)) goodEnd(s, 0.5, 'hop');
});
activity('somersault', 'Somersault', [3.5, 4.5], { room: { side: 1.2, up: 1.6 } }, (s) => {
  const p = span(s.u, 0.22, 0.72), crouch = bell(s.u, 0.05, 0.28) + bell(s.u, 0.7, 0.88);
  s.move({ ry: SIDE * 0.9 * bell(s.u), rz: -ease(p) * TAU, pivot: 1.6, y: sin(p * PI) * 2.3, sq: 1 - crouch * 0.18, x: sin(p * PI) * 0.4 });
  if (p > 0.1 && p < 0.9) { s.legs([0.18, 0.45, 0.35, 0], [-0.18, 0.45, 0.35, 0]); s.arms([0.35, 0.75, 0.6], [-0.35, 0.75, 0.6]); s.set({ happy: 1, eyes: 0 }); }
  if (s.u > 0.72) { dust(s, 0, span(s.u, 0.72, 1)); s.arms([0.9, 1.5, 0.2], [-0.9, 1.5, 0.2]); s.set({ happy: 1, eyes: 0, mouth: 0.8 }); stars(s, 0, 3.6, span(s.u, 0.75, 1), 4); }
});
activity('boxing', 'Shadow boxing', [6, 10], { room: { side: 0.5 } }, (s) => {
  const a = loop(s.t, 0.5), hand = floor(s.t / 0.5) % 2 ? 1 : -1, p = bell(a, 0, 0.7), d = s.data.dir;
  s.move({ ry: d * 0.8, x: sin(s.t * 2) * 0.3, y: abs(sin(s.t * 8)) * 0.1, sq: s.slime ? 1 + p * 0.15 : 1, sw: s.slime ? 1 + p * 0.15 : 1 });
  s.arms(hand > 0 ? [0.3 - p * 0.1, 1.2, 0.35 + p * 0.55] : [0.36, 1.15, 0.35], hand < 0 ? [-0.3 + p * 0.1, 1.2, 0.35 + p * 0.55] : [-0.36, 1.15, 0.35]);
  s.set({ squat: -0.05, brow: 0.2, mouth: p * 0.3, twist: hand * p * 0.3 });
  if (p > 0.85) s.text([d * 1.6, 2.1, 2], '✦', 0.55, WHITE);
});
activity('lifting', 'Lifting weights', [8, 12], { who: 'human', room: { up: 0.5 } }, (s) => {
  const k = ease((1 - cos(s.t * TAU / 2.2)) / 2);
  s.arms([0.6 - k * 0.1, 0.95 + k * 1.4, 0.35 - k * 0.2], [-0.6 + k * 0.1, 0.95 + k * 1.4, 0.35 - k * 0.2]); s.set({ squat: -(1 - k) * 0.07, mouth: (1 - k) * 0.4, brow: 0.5, eyes: k > 0.9 ? 0 : 1, happy: k > 0.9 ? 1 : 0 });
  s.line(['L', 0.55, 0, 0], ['R', -0.55, 0, 0], 0.08, GREY);
  for (const [h, d] of [['L', 0.55], ['R', -0.55]]) { s.egg([h, d, 0, 0], [0.16, 0.5, 0.45], DARK); s.egg([h, d * 1.3, 0, 0], [0.12, 0.34, 0.32], RED); }
  sweat(s, 0, 3);
});
// ---- the screen's edges and top ----------------------------------------------------------------------------------------------
activity('climbslide', 'Climb up and slide down', [13, 17], {
  path(u, from, w, size) {
    const side = from.x > w.w / 2 ? w.w - size * 0.4 : size * 0.4, high = max(size * 1.2, w.h * 0.42);
    if (u < 0.15) return { x: from.x + (side - from.x) * (u / 0.15), y: w.h, edge: 'bottom' };
    if (u < 0.7) return { x: side, y: w.h - (w.h - high) * ((u - 0.15) / 0.55), edge: 'air' };
    return { x: side, y: high + (w.h - high) * span(u, 0.75, 0.92) ** 2, edge: u > 0.92 ? 'bottom' : 'air' };
  },
}, (s) => {
  const d = s.data.side;
  if (s.u < 0.15) { s.pose('walk', 2); s.move({ ry: d * 1.2 }); }
  else if (s.u < 0.7) { s.pose('climb'); s.move({ ry: d * 0.95 }); }
  else if (s.u < 0.92) { s.pose('slide'); s.move({ ry: d * 0.3 }); if (s.u > 0.77) for (let i = 0; i < 4; i++) s.glow([d * 0.9, 1.5 + i * 0.8, 0.5], 0.25, 0.9, WHITE, 0.6 - i * 0.1); }
  else { goodEnd(s, 0.5, 'hop'); dust(s, 0, span(s.u, 0.92, 1)); }
});
activity('pullups', 'Pull-ups', [8, 12], { room: { up: 1.4 } }, (s) => {
  const k = ease((1 - cos(s.t * TAU / 1.8)) / 2) * soft(s), bar = 5.0;
  s.line([-1.9, bar, 0.2], [1.9, bar, 0.2], 0.13, GREY); s.line([-1.9, bar, 0.2], [-1.9, 6.8, 0.2], 0.07, DARK); s.line([1.9, bar, 0.2], [1.9, 6.8, 0.2], 0.07, DARK);
  s.move({ y: (s.slime ? 1.9 : 0.65) + k * 0.85 });
  s.arms([0.72, 2.3 - k * 0.55, 0.15], [-0.72, 2.3 - k * 0.55, 0.15]); s.legs([0.16, 0.16 + k * 0.1, 0.05 + k * 0.1, 0.4], [-0.16, 0.14 + k * 0.1, 0.05, 0.5]);
  s.set({ mouth: k * 0.4, brow: 0.5, happy: k > 0.95 ? 1 : 0, eyes: k > 0.95 ? 0 : 1 }); s.text([2.3, 3.4, 2], String(floor(s.t / 1.8) + 1), 0.7, WHITE);
});
activity('ropeswing', 'Swing on a rope', [10, 14], {
  open: true, room: { side: 2.8, up: 3 },
  path(u, from, w, size) { const top = min(w.h - size * 1.6, size * 3); const y = u < 0.12 ? w.h - (w.h - top) * (u / 0.12) : u > 0.9 ? top + (w.h - top) * ((u - 0.9) / 0.1) ** 2 : top; return { x: from.x, y, edge: u > 0.985 ? 'bottom' : 'air' }; },
}, (s) => {
  const hang = s.u > 0.12 && s.u < 0.9, a = hang ? sin((s.t - s.len * 0.12) * 2.1) * 0.55 * bell(s.u, 0.12, 0.9) : 0, top = 8.6, len = 6.2;
  const hx = sin(a) * len, hy = top - cos(a) * len;
  if (hang) { s.box([0, top - 0.05, 0.3], [1.6, 0.3, 0.3], DARK); s.line([0, top, 0.2], [hx, hy, 0.2], 0.08, WOOD); s.line([hx, hy, 0.2], [sin(a) * (len + 1.6), top - cos(a) * (len + 1.6), 0.2], 0.08, WOOD); }
  s.move({ x: hang ? sin(a) * len : 0, y: hang ? (1 - cos(a)) * 2.5 : 0, rz: a * 0.8, pivot: 2.4 });
  s.arms([0.18, 2.1, 0.35], [-0.18, 1.75, 0.4]); s.legs([0.14, 0.3, 0.2, 0], [-0.14, 0.24, 0.1, 0]); s.set({ happy: 1, eyes: 0, mouth: 0.8 });
  if (!hang) s.pose(s.u < 0.5 ? 'climb' : 'startled');
});
activity('parachute', 'Parachute', [9, 11], {
  open: true, room: { side: 2.6, up: 3 },
  path(u, from, w, size) { const top = max(size * 4.2, w.h * 0.25); if (u < 0.04) return { x: from.x, y: w.h, edge: 'bottom' }; if (u < 0.85) { const k = span(u, 0.04, 0.85); return { x: from.x + sin(k * 9) * size * 0.5, y: top + (w.h - top) * k, edge: 'air' }; } return { x: from.x, y: w.h, edge: 'bottom' }; },
}, (s) => {
  const fly = s.u > 0.04 && s.u < 0.85, fold = span(s.u, 0.85, 1), sway = sin(s.u * 25) * 0.1;
  if (fly || fold < 1) {
    const cy = fly ? 5.6 : 5.6 - fold * 5.2, cx = fly ? -sway * 3 : fold * 3;
    s.dome([cx, cy, -0.2], [2.3, 1.5 * (1 - fold * 0.8), 1.6], RED, 0); for (const k of [-1.2, 0, 1.2]) s.dome([cx + k * 0.6, cy + 0.02, -0.1], [0.55, 1.55 * (1 - fold * 0.8), 1.65], WHITE);
    for (const k of [-2.1, -0.8, 0.8, 2.1]) s.line([cx + k, cy, 0.3], k < 0 ? 'R' : 'L', 0.03, DARK);
  }
  if (fly) { s.move({ rz: sway, pivot: 3.4 }); s.arms([0.66, 2.0, 0.1], [-0.66, 2.0, 0.1]); s.legs([0.16, 0.18 + sin(s.t * 3) * 0.08, 0.1, 0.3], [-0.16, 0.18 - sin(s.t * 3) * 0.08, 0, 0.3]); s.set({ happy: 1, eyes: 0 }); }
  else if (s.u >= 0.85) { dust(s, 0, fold * 1.4); goodEnd(s, fold, 'hop'); }
});
// ---- outdoors and games -------------------------------------------------------------------------------------------------------
activity('kite', 'Flying a kite', [12, 18], { gentle: true, room: { side: 2.6, up: 2.4 } }, (s) => {
  const up = ease(min(s.t / 2, (s.len - s.t) / 1.5)), d = s.data.dir;
  const kx = d * (1.4 + up * 2.4 + sin(s.t * 1.3) * 0.5), ky = 1.6 + up * 4.8 + sin(s.t * 2.1) * 0.35;
  s.tri([kx, ky + 0.15, 0.4], [0.75, 0.75, 1], RED, PI / 2); s.tri([kx, ky - 0.2, 0.4], [0.75, 0.75, 1], GOLD, -PI / 2);
  const tail = []; for (let i = 0; i < 6; i++) tail.push([kx - d * i * 0.28 + sin(s.t * 4 - i) * 0.12, ky - 0.6 - i * 0.3, 0.4]);
  lineOf(s, tail, 0.03, DARK); for (const p of tail.slice(1)) s.ball(p, 0.11, BLUE);
  s.line(d > 0 ? 'L' : 'R', [kx, ky, 0.4], 0.02, WHITE);
  s.arms(d > 0 ? [0.8, 1.2, 0.35] : [0.45, 0.8, 0.4], d < 0 ? [-0.8, 1.2, 0.35] : [-0.45, 0.8, 0.4]); s.set({ nod: -0.35, shake: d * 0.35, happy: s.u > 0.6 ? 1 : 0, eyes: s.u > 0.6 ? 0 : 1, mouth: 0.3 }); s.gaze = [kx, ky, 5];
});
activity('umbrella', 'A little rain cloud', [10, 14], { gentle: true, room: { up: 1.6 } }, (s) => {
  const come = ease(s.t / 1.5), go = ease(span(s.t, s.len - 2, s.len - 0.3)), rain = s.t > 1.5 && s.t < s.len - 2, open = s.t > 2.8 && s.t < s.len - 1.4;
  const cx = -1.4 + come * 1.4 + go * 1.4, cy = 5.85, here = min(come, 1 - go);
  for (const [dx, dy, r] of [[-0.75, 0, 0.6], [0, 0.25, 0.85], [0.8, 0, 0.6], [0.1, -0.15, 0.7]]) s.ball([cx + dx, cy + dy, 0.3], r, '#c3ccdf', here);
  if (rain) for (let i = 0; i < 12; i++) { const a = loop(s.t + i * 0.137, 0.8), x = (rnd(s.seed, i) - 0.5) * 2.6, floorY = open && abs(x - 0.25) < 1.8 ? 4.75 : 0.1; const y = 5.6 - a * 5.6; if (y > floorY) s.egg([x, y, 1], [0.05, 0.17, 0.05], BLUE); }
  if (open) { s.line('L', [0.35, 4.55, 1], 0.06, GREY); s.dome([0.35, 4.35, 0.4], [1.95, 0.85, 1.4], RED); s.cone([0.35, 5.3, 0.4], 0.08, 0.3, GOLD); s.arms([0.5, 1.6, 0.3]); s.set({ happy: 1, eyes: 0 }); }
  else if (rain) { s.pose('startled'); s.arms([0.45, 1.9, 0.3], [-0.45, 1.9, 0.3]); s.set({ eyes: 0, mouth: 0.5 }); }
  else s.set({ nod: -0.3, shake: sign(cx) * 0.3 });
});
activity('fishing', 'Fishing', [14, 22], { gentle: true, fps: 12, room: { side: 1.8 } }, (s) => {
  const d = s.data.dir, bite = s.u > 0.66 && s.u < 0.76, caught = s.u >= 0.76;
  s.egg([d * 3.1, 0.06, 0.6], [1.4, 0.16, 0.8], BLUE); s.egg([d * 3.1, 0.12, 0.7], [1.05, 0.12, 0.55], SKY);
  s.pose('sit'); s.move({ ry: d * 0.6, x: -d * 0.4, sq: s.slime ? 0.82 : 1 }); s.arms([0.2, 0.9, 0.6], [-0.2, 0.9, 0.6]);
  const pull = ease(span(s.u, 0.76, 0.84)), hand = d > 0 ? 'L' : 'R', tip = [d * 2.7, 2.6 + pull * 1.2, 1.4];
  s.line(hand, tip, 0.05, WOOD);
  const bob = [d * 3.1 - d * pull * 1.2, 0.2 + sin(s.t * (bite ? 22 : 2)) * (bite ? 0.12 : 0.04) + pull * 2, 1.6];
  s.line(tip, bob, 0.015, WHITE); s.ball(bob, 0.13, RED);
  if (bite) s.text([0, 4.4, 2], '!', 1, GOLD);
  if (caught) { const p = [bob[0], bob[1] - 0.45, 1.8]; s.egg(p, [0.45, 0.24, 0.2], '#ff9d3d', sin(s.t * 14) * 0.5); s.tri([p[0] + d * 0.5, p[1], p[2]], [0.28, 0.28, 1], '#ff9d3d', d > 0 ? PI : 0); s.ball([p[0] - d * 0.2, p[1] + 0.05, 2.1], 0.06, DARK); s.set({ happy: 1, eyes: 0, mouth: 0.8 }); stars(s, p[0], p[1], span(s.u, 0.8, 1), 5); }
});
const bowl = (s, p, color = RED) => { s.dome([p[0], p[1] + 0.02, p[2]], [0.55, 0.42, 0.5], color, PI); s.egg([p[0], p[1] + 0.04, p[2]], [0.54, 0.07, 0.48], WHITE); };
const steam = (s, x, y) => { for (let i = 0; i < 3; i++) { const a = loop(s.t + i * 0.5, 1.5); s.glow([x + sin(a * 7 + i) * 0.18, y + a * 1.1, 2], 0.25 + a * 0.3, 0.4 + a * 0.2, WHITE, 0.7 * (1 - a)); } };
activity('noodles', 'Noodles', [11, 16], { gentle: true, fps: 14 }, (s) => {
  const a = loop(s.t, 1.8), lift = bell(a, 0.05, 0.75), done = s.u > 0.85;
  s.pose('sit'); s.move({ sq: s.slime ? 0.85 + lift * 0.08 : 1 });
  if (done) { s.arms([0.3, 0.75, 0.55], [-0.3, 0.75, 0.55]); s.set({ happy: 1, eyes: 0 }); heart(s, 0.8, 3.4, span(s.u, 0.85, 1)); bowl(s, [0, 0.9, 2.1]); return; }
  s.arms([0.3, 0.82, 0.55], [-0.2, 0.95 + lift * 0.55, 0.62]);
  bowl(s, [0.2, 1.2, 2.1]); steam(s, 0.2, 1.4);
  s.line(['R', 0.1, 0.05, 0.1], [0.25, 1.45 + lift * 1.0, 2.3], 0.045, WOOD);
  for (const k of [-0.1, 0.08]) s.line([0.2 + k, 1.3, 2.3], [0.2 + k + sin(s.t * 9) * 0.05 * lift, 1.35 + lift * 1.0, 2.3], 0.045, '#ffdf8a');
  s.set({ nod: lift * 0.15, mouth: lift > 0.6 ? 0.7 : 0.1, happy: lift > 0.85 ? 1 : 0, eyes: lift > 0.85 ? 0 : 1 });
});
activity('tea', 'Tea', [10, 15], { gentle: true, fps: 10 }, (s) => {
  const sip = bell(loop(s.t, 4), 0.35, 0.8);
  s.pose('sit'); s.hold('cup'); s.move({ sq: s.slime ? 0.82 : 1 });
  s.arms([0.45, 0.66, 0.3], [-0.28 + sip * 0.12, 0.9 + sip * 0.55, 0.55]);
  s.set({ happy: sip > 0.5 ? 1 : 0, eyes: sip > 0.5 ? 0 : 1, nod: -sip * 0.2 });
  if (s.slime) { s.cyl([1.3, 0.55, 1.4], 0.25, 0.45, WHITE); s.ring([1.55, 0.55, 1.4], 0.14, WHITE); steam(s, 1.3, 0.8); } else steam(s, -0.45 + sip * 0.2, 1.5 + sip * 0.8);
  s.egg([-1.6, 0.4, 1.2], [0.48, 0.38, 0.4], BLUE); s.egg([-1.6, 0.76, 1.2], [0.25, 0.08, 0.2], WHITE); s.ball([-1.6, 0.86, 1.2], 0.09, GOLD); s.line([-1.25, 0.35, 1.3], [-0.9, 0.72, 1.3], 0.08, BLUE); s.ring([-2.05, 0.42, 1.2], 0.2, BLUE);
});
activity('book', 'A book', [14, 22], { gentle: true, fps: 10 }, (s) => {
  const turn = bell(loop(s.t, 4.5), 0.85, 1), y = s.slime ? 0.55 : 1.15;
  s.pose('sit'); s.move({ sq: s.slime ? 0.82 : 1 }); s.arms([0.33, 0.9, 0.62], [-0.33, 0.9, 0.62]);
  for (const d of [-1, 1]) { s.box([d * 0.42, y, 2.0], [0.85, 0.95, 0.07], '#7a4bd0', [0.15, -d * 0.3, 0]); s.box([d * 0.38, y + 0.03, 2.08], [0.72, 0.82, 0.04], WHITE, [0.15, -d * 0.3, 0]); for (let i = 0; i < 3; i++) s.box([d * 0.38, y + 0.25 - i * 0.2, 2.16], [0.5, 0.045, 0.02], GREY, [0.15, -d * 0.3, 0]); }
  if (turn) s.box([0.38 * cos(span(loop(s.t, 4.5), 0.85, 1) * PI), y + 0.05 + turn * 0.3, 2.2], [0.7 * abs(cos(span(loop(s.t, 4.5), 0.85, 1) * PI)) + 0.05, 0.8, 0.02], WHITE);
  s.set({ nod: 0.22, shake: sin(s.t * 1.4) * 0.15, look: 0.2, smile: 1 });
  if (loop(s.t, 9) > 0.8) s.set({ happy: 1, eyes: 0, mouth: 0.5 });
});
activity('nap', 'Hammock nap', [18, 30], { gentle: true, fps: 8, room: { side: 2 } }, (s) => {
  const sway = sin(s.t * 1.2) * 0.14 * soft(s, 2);
  for (const d of [-1, 1]) { s.line([d * 4.1, 0, 0], [d * 4.1, 3.6, 0], 0.16, WOOD); s.line([d * 4.1, 3.0, 0.4], [d * 2.2 + sway, 1.35, 0.6], 0.04, WHITE); }
  const pts = []; for (let i = 0; i <= 10; i++) { const x = -2.2 + i * 0.44; pts.push([x + sway, 1.35 - (1 - (x / 2.2) ** 2) * 0.75, 1.2]); }
  s.move({ rz: s.slime ? 0 : 1.38 + sway * 0.1, pivot: 1.6, y: s.slime ? 0.55 : -0.55, x: sway + (s.slime ? 0 : 0.1), sq: s.slime ? 0.6 : 1 });
  s.arms([0.2, 0.8, 0.4], [-0.2, 0.8, 0.4]); s.legs([0.14, 0.14, 0.02, 0], [-0.1, 0.18, 0.06, 0]); s.set({ eyes: 0, happy: -1, smile: 0.5, mouth: 0.12 + sin(s.t * 1.3) * 0.08, look: 0 });
  lineOf(s, pts.map((p) => [p[0], p[1], 2.2]), 0.14, RED); lineOf(s, pts.map((p) => [p[0], p[1] - 0.2, 2.1]), 0.1, GOLD);
  zzz(s, -1.2, 2.4);
});
activity('sweep', 'Sweeping', [10, 14], { gentle: true, fps: 14, room: { side: 1 } }, (s) => {
  const d = s.data.dir, a = sin(s.t * 4), gone = ease(span(s.u, 0.75, 0.9));
  s.move({ ry: d * 0.6, x: -d * 0.4 + d * a * 0.15 }); s.set({ bend: 0.2, nod: 0.25, twist: a * 0.2 });
  s.arms([d > 0 ? 0.1 : 0.4, 1.0, 0.6], [d > 0 ? -0.4 : -0.1, 0.75, 0.6]);
  const bx = d * (1.5 + a * 0.55);
  s.line(['R', 0, 0.2, 0.2], [bx, 0.4, 2], 0.07, WOOD); s.cone([bx, 0.28, 2], 0.45, 0.55, GOLD, d * 0.15);
  for (let i = 0; i < 5; i++) s.ball([d * (2.1 + i * 0.2 + gone * 3) + max(0, a) * d * 0.3, 0.12 + max(0, a) * 0.15 * (i % 2), 1.8], 0.11, GREY, 1 - gone);
  if (s.u > 0.9) { goodEnd(s, 0.5, 'hop'); stars(s, d * 1.5, 0.6, span(s.u, 0.9, 1), 4, WHITE); }
});
activity('plant', 'Watering the plant', [10, 14], { gentle: true, fps: 14, room: { side: 1, up: 0.7 } }, (s) => {
  const d = s.data.dir, pour = s.u > 0.2 && s.u < 0.75, g = s.data.grown, px = d * 2.4;
  s.cyl([px, 0.35, 1], 0.45, 0.7, '#c9653a'); s.cyl([px, 0.72, 1], 0.52, 0.14, '#a84f2c');
  const h = 0.3 + g * 1.7; s.line([px, 0.75, 1], [px, 0.75 + h, 1], 0.07, GREEN);
  for (let i = 0; i < 1 + floor(g * 4); i++) { const y = 0.95 + i * h / 5, k = i % 2 ? 1 : -1; s.egg([px + k * 0.35, y, 1.1], [0.36, 0.15, 0.1], GREEN, k * 0.4); }
  if (g > 0.75) { for (let i = 0; i < 6; i++) s.ball([px + cos(i * 1.05) * 0.27, 0.85 + h + sin(i * 1.05) * 0.27, 1.1], 0.17, PINK); s.ball([px, 0.85 + h, 1.3], 0.15, GOLD); }
  else s.ball([px, 0.8 + h, 1.1], 0.14, GREEN);
  const hx = d * 1.25, tilt = pour ? -d * 0.45 : 0;
  if (s.u < 0.8) {
    s.move({ ry: d * 0.7 }); s.arms(d > 0 ? [0.6, 1.15, 0.55] : undefined, d < 0 ? [-0.6, 1.15, 0.55] : undefined); s.set({ nod: 0.2, smile: 1 });
    s.cyl([hx, 1.7, 2], 0.36, 0.62, BLUE, tilt); s.line([hx + d * 0.3, 1.65, 2], [hx + d * 0.95, 1.95 + (pour ? -0.25 : 0), 2], 0.09, BLUE); s.arc([hx - d * 0.05, 2.05, 2], 0.3, BLUE, 0);
    if (pour) for (let i = 0; i < 6; i++) { const a = loop(s.t + i * 0.1, 0.6); s.ball([hx + d * (1.0 + a * 0.45), 1.65 - a * a * 1.2 * (1.9 - h) - a * 0.2, 2], 0.07, SKY); }
  } else { goodEnd(s, 0.5, 'hop'); heart(s, px, 1.2 + h, span(s.u, 0.8, 1)); }
});
activity('guitar', 'Guitar, very quietly', [12, 18], { gentle: true, fps: 14 }, (s) => {
  const strum = sin(s.t * 9), y = s.slime ? 0.8 : 1.15;
  s.move({ x: sin(s.t * 2.2) * 0.15, rz: sin(s.t * 2.2) * 0.05, pivot: 0, sq: s.slime ? 1 + abs(sin(s.t * 4)) * 0.07 : 1 });
  s.arms([0.72, 1.12, 0.45], [-0.18, 0.82 + strum * 0.09, 0.66]); s.set({ tilt: sin(s.t * 2.2) * 0.2, happy: loop(s.t, 6) > 0.5 ? 1 : 0, eyes: loop(s.t, 6) > 0.5 ? 0 : 1, mouth: 0.3 + strum * 0.15 });
  s.egg([-0.4, y - 0.12, 1.8], [0.68, 0.6, 0.16], '#c9762f'); s.egg([0.18, y + 0.05, 1.85], [0.46, 0.42, 0.15], '#c9762f'); s.disc([-0.25, y - 0.08, 2.0], 0.2, DARK);
  s.line([0.3, y + 0.1, 2.0], [1.75, y + 0.75, 2.0], 0.09, '#6b3a22'); s.box([1.88, y + 0.81, 2.0], [0.34, 0.26, 0.1], DARK, 0.42); s.line([-0.65, y - 0.25, 2.05], [1.7, y + 0.72, 2.05], 0.012, WHITE);
  notes(s, 0.4, 3.2);
});
const DANCE = [
  ['dance-wave', 'Dance: the wave', (s, b) => { const k = sin(b); s.arms([0.85, 1.2 + k * 0.55, 0.15], [-0.85, 1.2 - k * 0.55, 0.15]); s.set({ side: k * 0.2, shift: k * 0.12, tilt: -k * 0.25 }); s.move({ rz: s.slime ? k * 0.25 : 0, pivot: 0 }); }],
  ['dance-disco', 'Dance: disco', (s, b) => { const k = floor(b / PI) % 2; s.arms(k ? [0.95, 2.05, 0.1] : [-0.1, 0.7, 0.55], k ? [-0.5, 0.75, 0.3] : [-0.95, 2.05, 0.1]); s.set({ shift: k ? -0.16 : 0.16, turn: k ? 0.3 : -0.3, side: k ? 0.18 : -0.18, squat: -abs(sin(b)) * 0.1 }); s.move({ sq: s.slime ? 1 + abs(sin(b)) * 0.2 : 1, x: s.slime ? (k ? 0.3 : -0.3) : 0 }); if (abs(sin(b)) < 0.3) s.text([k ? 1.9 : -1.9, 3.3, 2], '★', 0.55, GOLD); }],
  ['dance-spin', 'Dance: twirl', (s, b) => { const t = loop(b / TAU, 2); s.move({ ry: t < 0.5 ? t * 2 * TAU : 0, y: abs(sin(b)) * 0.3 }); s.arms([0.95, 1.25, 0.1], [-0.95, 1.25, 0.1]); if (t >= 0.5) { s.arms([0.6, 1.9, 0.2], [-0.6, 1.9, 0.2]); s.set({ tilt: sin(b) * 0.3 }); } }],
  ['dance-hop', 'Dance: bunny hop', (s, b) => { const k = sin(b / 2) > 0 ? 1 : -1, hop = abs(sin(b)); s.move({ x: sin(b / 2) * 0.9, y: hop * 0.6, rz: -k * 0.12 * hop, sq: 1 + hop * 0.08 }); s.arms([0.82, 1.8, 0.25], [-0.82, 1.8, 0.25]); s.legs([0.16, 0.1 + hop * 0.25, -hop * 0.1, hop], [-0.16, 0.1 + hop * 0.25, -hop * 0.1, hop]); }],
];
for (const [id, name, move] of DANCE) activity(id, name, [8, 12], { room: { side: 0.8, up: 0.7 } }, (s) => { s.set({ happy: 1, eyes: 0, mouth: 0.6, look: 0 }); move(s, s.t * TAU / 0.9); notes(s, 0, 3.6, 2); });
activity('easel', 'Painting', [14, 20], { gentle: true, fps: 12, room: { side: 1.6, up: 0.3 } }, (s) => {
  const d = s.data.dir, ex = d * 2.5, done = s.u > 0.86;
  for (const k of [-0.9, 0.9]) s.line([ex + k, 0, 0.3], [ex, 3.6, 0.3], 0.08, WOOD);
  s.box([ex, 2.2, 0.8], [2.3, 1.9, 0.1], WOOD); s.box([ex, 2.2, 0.9], [2.05, 1.65, 0.06], WHITE);
  const dabs = floor(span(s.u, 0.05, 0.82) * 22);
  for (let i = 0; i < dabs; i++) { const sky = i < 8, sun = i >= 18; const p = sun ? [ex + 0.5 + cos(i * 1.7) * 0.12, 2.65 + sin(i * 1.7) * 0.12] : [ex - 0.85 + rnd(s.seed, i) * 1.7, sky ? 2.35 + rnd(s.seed, i + 30) * 0.55 : 1.55 + rnd(s.seed, i + 30) * 0.5]; s.egg([p[0], p[1], 1.0], sun ? [0.2, 0.2, 0.05] : [0.34, 0.16, 0.05], sun ? GOLD : sky ? SKY : GREEN, rnd(s.seed, i + 60) - 0.5); }
  if (!done) {
    const a = s.t * 6; s.move({ ry: d * 0.85 }); s.arms(d > 0 ? [0.45 + sin(a) * 0.12, 1.25 + cos(a * 0.7) * 0.3, 0.7] : [0.4, 0.75, 0.4], d < 0 ? [-0.45 + sin(a) * 0.12, 1.25 + cos(a * 0.7) * 0.3, 0.7] : [-0.4, 0.75, 0.4]);
    const hand = d > 0 ? 'L' : 'R'; s.line(hand, [hand, d * 0.55, 0.3, 0.1], 0.05, DARK); s.ball([hand, d * 0.6, 0.33, 0.1], 0.1, s.u < 0.35 ? SKY : s.u < 0.65 ? GREEN : GOLD);
  } else { s.move({ ry: -d * 0.2 }); s.arms([0.9, 1.4, 0.2], [-0.9, 1.4, 0.2]); s.set({ happy: 1, eyes: 0, mouth: 0.8 }); stars(s, ex, 2.3, span(s.u, 0.86, 1), 7); }
});
activity('tower', 'A little tower', [12, 15], { fps: 14, room: { side: 2.4, up: 1 } }, (s) => {
  const d = s.data.dir, n = min(7, floor(span(s.u, 0, 0.68) * 8)), fall = span(s.u, 0.74, 0.9), cols = [RED, BLUE, GOLD, GREEN, PINK, SKY, RED];
  for (let i = 0; i < n; i++) { const y = 0.3 + i * 0.55, x = d * 2.2 + (rnd(s.seed, i) - 0.5) * 0.18; const fx = x + fall * d * (i - 2) * 0.55, fy = max(0.28, y - fall * fall * y * 1.6); s.box([fx, fy, 1.6], [0.72 - i * 0.03, 0.52, 0.6], cols[i], fall * (i % 2 ? 3 : -3.6)); }
  if (s.u < 0.68) { const a = loop(s.u, 0.085); s.move({ ry: d * 0.8 }); s.arms(d > 0 ? [0.55, 0.7 + a * 1.3, 0.6] : undefined, d < 0 ? [-0.55, 0.7 + a * 1.3, 0.6] : undefined); s.set({ squat: -0.05, bend: 0.15 }); s.box([d > 0 ? 'L' : 'R', d * 0.15, 0.2, 0], [0.62, 0.45, 0.5], cols[n % 7]); }
  else if (s.u < 0.74) s.set({ happy: 1, eyes: 0, smile: 1 });
  else { s.pose('startled'); if (s.u > 0.86) { s.pose('idle'); s.set({ happy: 1, eyes: 0, mouth: 0.8 }); s.move({ x: sin(s.t * 14) * 0.05 }); } dust(s, d * 2.2, fall); }
});
activity('butterfly', 'A butterfly', [10, 15], { gentle: true, room: { side: 2.4, up: 2 } }, (s) => {
  const p = (t) => [sin(t * 0.9) * 2.6 + sin(t * 2.3) * 0.5, 3.6 + sin(t * 1.7) * 1.1, 2];
  const b = p(s.t), flap = 0.25 + abs(sin(s.t * 14)) * 0.75, out = span(s.u, 0.85, 1);
  b[1] += out * 2.2;
  for (const d of [-1, 1]) { s.egg([b[0] + d * 0.24 * flap, b[1] + 0.1, 2], [0.26 * flap, 0.22, 0.05], PINK, d * 0.5); s.egg([b[0] + d * 0.18 * flap, b[1] - 0.14, 2], [0.18 * flap, 0.15, 0.05], GOLD, -d * 0.4); }
  s.egg(b, [0.05, 0.26, 0.05], DARK);
  const me = p(s.t - 0.9)[0] * 0.62, v = cos((s.t - 0.9) * 0.9);
  s.move({ x: me * soft(s, 1), ry: sign(v) * 0.8, y: abs(sin(s.t * 3)) * (abs(b[0] - me) < 1 ? 0.7 : 0.1) });
  s.arms([0.7, 1.55 + sin(s.t * 5) * 0.2, 0.5], [-0.7, 1.55 - sin(s.t * 5) * 0.2, 0.5]); s.set({ nod: -0.3, mouth: 0.5, smile: 1 }); if (!s.slime) s.pose('walk', 2); s.gaze = b;
});
const cat = (s, x, d, tail, pose) => {
  const c = '#f0a35a', sit = pose === 'sit';
  s.egg([x, sit ? 0.55 : 0.6, 1.2], sit ? [0.42, 0.55, 0.4] : [0.66, 0.4, 0.38], c);
  const hx = x + d * (sit ? 0.12 : 0.6), hy = sit ? 1.25 : 1.0;
  s.ball([hx, hy, 1.4], 0.38, c); for (const k of [-1, 1]) s.cone([hx + k * 0.23, hy + 0.36, 1.4], 0.14, 0.28, c, -k * 0.25);
  for (const k of [-1, 1]) s.egg([hx + k * 0.14 + d * 0.04, hy + 0.04, 1.76], [0.055, pose === 'happy' ? 0.015 : 0.08, 0.04], DARK);
  s.ball([hx + d * 0.04, hy - 0.11, 1.77], 0.045, PINK);
  for (const k of [-0.3, 0.3]) s.egg([x + k, 0.14, 1.5], [0.17, 0.14, 0.2], WHITE);
  s.line([x - d * 0.55, 0.65, 1], [x - d * 0.95, 1.15 + tail * 0.3, 1], 0.1, c); s.line([x - d * 0.95, 1.15 + tail * 0.3, 1], [x - d * 0.8 + tail * 0.25, 1.65 + tail * 0.2, 1], 0.09, c);
};
activity('cat', 'Playing with a cat', [14, 20], { gentle: true, room: { side: 2 } }, (s) => {
  const d = s.data.dir, come = ease(s.t / 2), leave = ease(span(s.u, 0.88, 1)), pat = s.u > 0.55 && s.u < 0.85;
  const x = d * (4.5 - come * 2.6 + leave * 3 + (pat ? -0.3 : sin(s.t * 1.6) * 0.3));
  cat(s, x, leave ? d : -d, sin(s.t * 3), pat ? 'happy' : s.u < 0.15 || leave ? 'walk' : 'sit');
  if (!pat && s.u > 0.12 && s.u < 0.55) { const w = sin(s.t * 3.4); s.move({ ry: d * 0.6 }); s.arms(d > 0 ? [0.85, 0.95 + w * 0.2, 0.4] : undefined, d < 0 ? [-0.85, 0.95 + w * 0.2, 0.4] : undefined); const h = d > 0 ? 'L' : 'R'; const end = [d * (1.55 + w * 0.3), 1.1 + w * 0.35, 1.8]; s.line(h, end, 0.02, WHITE); s.ball(end, 0.17, RED); s.set({ squat: -0.08, happy: 1, eyes: 0 }); }
  if (pat) { s.move({ ry: d * 0.9, x: d * 0.3 }); s.set({ squat: -0.13, bend: 0.3, nod: 0.2, happy: 1, eyes: 0 }); s.arms(d > 0 ? [0.7, 0.75 + sin(s.t * 6) * 0.08, 0.75] : undefined, d < 0 ? [-0.7, 0.75 + sin(s.t * 6) * 0.08, 0.75] : undefined); heart(s, x, 1.8, loop(s.t, 1.6)); }
});
activity('binoculars', 'Looking around', [9, 13], { gentle: true, fps: 12, room: { side: 0.5 } }, (s) => {
  const look = sin(s.t * 0.9) * soft(s, 1), found = s.u > 0.72 && s.u < 0.86;
  s.move({ ry: look * 0.9, sq: s.slime ? 1 + abs(look) * 0.08 : 1 });
  s.arms([0.34, 1.55, 0.6], [-0.34, 1.55, 0.6]); s.set({ nod: -0.05, look: 0 });
  const y = s.slime ? 1.35 : 2.72;
  for (const d of [-1, 1]) { const x = d * 0.34 * cos(look * 0.9) + sin(look * 0.9) * 1.25; s.cyl([x, y, 2.3], 0.3, 0.55, DARK, [PI / 2, 0, -look * 0.9]); s.disc([x + sin(look * 0.9) * 0.28, y, 2.6], 0.22, SKY); }
  s.box([sin(look * 0.9) * 1.25, y, 2.2], [0.4, 0.14, 0.3], DARK);
  if (found) { s.text([1.6, 4, 2], '!', 0.9, GOLD); s.set({ mouth: 0.7, brow: 1 }); }
});
activity('laptop', 'A tiny laptop', [14, 20], { gentle: true, fps: 12 }, (s) => {
  const burst = sin(s.t * 1.1) > -0.4, y = s.slime ? 0.35 : 0.75, a = sin(s.t * 18) * (burst ? 1 : 0);
  s.pose('sit'); s.move({ sq: s.slime ? 0.82 + abs(a) * 0.03 : 1 });
  s.arms([0.26, 0.82 + max(0, a) * 0.08, 0.7], [-0.26, 0.82 + max(0, -a) * 0.08, 0.7]);
  s.box([0, y, 2.1], [1.45, 0.11, 0.8], GREY); s.box([0, y + 0.5, 2.55], [1.45, 0.95, 0.08], GREY, [0.12, 0, 0]); s.disc([0, y + 0.52, 2.64], 0.14, SKY);
  s.glow([0, y + 0.9, 1.9], 1.7, 1.1, SKY, 0.35);
  s.set({ nod: burst ? 0.12 : -0.15, shake: burst ? 0 : 0.3, look: 0.3 });
  if (!burst) s.text([1.2, 3.9, 2], '?', 0.7, WHITE, bell(loop(s.t, 2)));
  if (s.u > 0.88) { s.arms([0.85, 1.6, 0.2], [-0.85, 1.6, 0.2]); s.set({ happy: 1, eyes: 0, mouth: 0.8 }); s.text([1.3, 3.8, 2], '✔', 0.9, GREEN); }
});
activity('bubbles', 'Blowing bubbles', [10, 14], { gentle: true, fps: 14, room: { side: 1.6, up: 1.6 } }, (s) => {
  const d = s.data.dir, blow = loop(s.t, 2.4) < 0.45 && s.u < 0.85;
  s.move({ ry: d * 0.55 }); s.arms(d > 0 ? [0.3, 1.5, 0.65] : undefined, d < 0 ? [-0.3, 1.5, 0.65] : undefined);
  const hand = d > 0 ? 'L' : 'R'; s.line(hand, [hand, d * 0.2, 0.45, 0], 0.05, PINK); s.ring([hand, d * 0.25, 0.6, 0], 0.2, PINK);
  s.set({ mouth: blow ? 0.4 : 0, happy: blow ? 0 : 1, eyes: blow ? 1 : 0 });
  for (let i = 0; i < 11; i++) { const born = i * 0.75 + 0.3, a = (s.t - born) / 3.2; if (a <= 0 || a >= 1 || born > s.len * 0.85) continue; const p = [d * (1.1 + a * 2.6) + sin(a * 8 + i) * 0.35, 2.7 + a * (1.5 + rnd(s.seed, i) * 2.2), 2], r = 0.16 + rnd(s.seed, i + 9) * 0.22; if (a > 0.93) { stars(s, p[0], p[1], (a - 0.93) * 14, 4, SKY); continue; } s.disc(p, r, SKY, 0.4); s.ring(p, r, WHITE); s.ball([p[0] - r * 0.35, p[1] + r * 0.4, p[2] + 0.1], r * 0.18, WHITE); }
});
activity('paperplane', 'Paper plane', [7, 9], { room: { side: 3, up: 1.6 } }, (s) => {
  const d = s.data.dir, fly = span(s.u, 0.2, 0.85), wind = bell(s.u, 0, 0.22);
  s.move({ ry: d * 0.8 }); s.arms(d > 0 ? [0.6 - wind * 0.5, 1.5 + wind * 0.3, 0.3 + (fly > 0 ? 0.5 : -wind * 0.6)] : undefined, d < 0 ? [-0.6 + wind * 0.5, 1.5 + wind * 0.3, 0.3 + (fly > 0 ? 0.5 : -wind * 0.6)] : undefined);
  let p = [d > 0 ? 'L' : 'R', d * 0.3, 0.1, 0.2];
  const loopy = bell(fly, 0.3, 0.75);
  if (fly > 0) p = [d * (1.2 + sin(fly * PI) * 3.6) - d * loopy * sin(fly * 14) * 0.8, 2.6 + sin(fly * PI * 0.9) * 2 + loopy * (1 - cos(fly * 14)) * 0.6 - span(s.u, 0.75, 0.85) * 0.5, 2];
  if (s.u < 0.9) { s.tri(p, [0.62, 0.26, 1], WHITE, d > 0 ? 0.15 + sin(fly * 7) * 0.25 : PI - 0.15); s.tri(p, [0.45, 0.12, 1], GREY, d > 0 ? -0.2 : PI + 0.2); }
  if (fly > 0 && fly < 1) { s.set({ shake: d * 0.3, nod: -0.25, mouth: 0.5 }); s.gaze = p; }
  if (s.u > 0.85) goodEnd(s, 0.5, 'hop');
});
activity('yoyo', 'Yo-yo', [8, 12], {}, (s) => {
  const down = (1 - cos(s.t * TAU / 1.4)) / 2, trick = s.u > 0.65, a = s.t * 7;
  s.arms([0.85, 1.2 - down * 0.2, 0.45]);
  const p = trick ? ['L', cos(a) * 1.1, sin(a) * 1.1, 0.2] : ['L', 0, -0.25 - down * 1.25, 0.2];
  s.line(['L', 0, 0, 0.2], p, 0.02, WHITE); s.ball(p, 0.24, RED); s.ball([p[0], p[1], p[2], 0.45], 0.09, GOLD);
  s.set({ shake: 0.25, nod: trick ? -0.1 : 0.2, happy: trick ? 1 : 0, eyes: trick ? 0 : 1, mouth: trick ? 0.6 : 0 }); s.move({ sq: s.slime ? 1 - down * 0.1 : 1 });
});
activity('hoop', 'Hula hoop', [8, 12], { room: { side: 0.5 } }, (s) => {
  const a = s.t * 9, stop = span(s.u, 0.86, 1);
  s.ring([cos(a) * 0.28 * (1 - stop), (s.slime ? 0.8 : 1.05) - stop * stop * 0.95, 0.4 + sin(a) * 0.3], 1.55, PINK, [PI / 2 + sin(a) * 0.13, cos(a) * 0.13, 0]);
  s.set({ shift: sin(a) * 0.13 * (1 - stop), side: -sin(a) * 0.1, happy: 1, eyes: 0, mouth: 0.4 }); s.arms([0.9, 1.5, 0.1], [-0.9, 1.5, 0.1]); s.move({ x: sin(a) * (s.slime ? 0.25 : 0.08) * (1 - stop), rz: sin(a) * 0.04, pivot: 0 });
});
// ---- moments ---------------------------------------------------------------------------------------------------------------------
activity('welcome', 'Welcome back', [4, 5], { moment: true, room: { up: 0.6 } }, (s) => {
  s.pose('wave'); s.move({ y: abs(sin(s.t * 6)) * 0.4 * soft(s) }); s.set({ happy: 1, eyes: 0, mouth: 0.8 }); heart(s, -1, 3.6, loop(s.t, 1.5)); s.text([1.5, 4.2, 2], '!', 0.8, GOLD, soft(s));
});
activity('yawn', 'Yawn', [5, 7], { gentle: true, night: true, fps: 12 }, (s) => {
  const k = bell(s.u, 0.1, 0.65);
  s.arms([0.56 + k * 0.3, 0.6 + k * 1.3, 0.1], [-0.3 + k * 0.1, 0.6 + k * 0.95, 0.1 + k * 0.6]); s.set({ mouth: k, eyes: k > 0.4 ? 0 : 1, happy: k > 0.4 ? -1 : 0, nod: -k * 0.3 }); s.move({ sq: 1 + k * 0.1 });
  if (s.u > 0.6) { s.arms([0.56, 0.6, 0.1], [-0.2, 1.55, 0.6]); s.set({ eyes: 0.4, nod: 0.15 }); zzz(s, 0.8, 3.4); }
});
activity('celebrate', 'Candles and confetti', [12, 16], { moment: true, room: { side: 1.2, up: 1.4 } }, (s) => {
  const blow = s.u > 0.6 && s.u < 0.7, after = s.u >= 0.7;
  s.cyl([0, 0.5, 2.2], 1.0, 0.75, '#ffd9b0'); s.cyl([0, 0.92, 2.2], 1.02, 0.14, PINK);
  for (let i = 0; i < 5; i++) { const x = -0.6 + i * 0.3; s.cyl([x, 1.22, 2.4], 0.06, 0.45, [SKY, GOLD, GREEN, PINK, BLUE][i]); if (!after) { s.egg([x, 1.56 + (blow ? 0 : sin(s.t * 3 + i) * 0.02), 2.4], [0.08, blow ? 0.07 : 0.15, 0.07], '#ffb02e', blow ? -0.9 : 0); s.glow([x, 1.56, 2.6], 0.5, 0.6, GOLD, 0.45); } }
  if (s.u < 0.6) { s.pose('cheer'); }
  else if (blow) { s.set({ bend: 0.45, nod: 0.2, mouth: 0.5 }); }
  else { s.pose('cheer'); s.set({ happy: 1, eyes: 0 }); }
  const n = after ? 40 : 16;
  for (let i = 0; i < n; i++) { const a = loop(s.t * (0.7 + rnd(s.seed, i) * 0.6) + rnd(s.seed, i + 50) * 2.4, 2.4); s.box([(rnd(s.seed, i + 100) - 0.5) * 7 + sin(a * 9 + i) * 0.3, 6.4 - a * 6.3, i % 2 ? 2.8 : 0.2], [0.18, 0.11, 0.03], [RED, BLUE, GOLD, GREEN, PINK][i % 5], a * 14 + i); }
});
/** Gathering strength for another form: s.data.color lights up around it, stones lift, and it changes half way. */
activity('transform', 'Change form', [3.2, 3.6], { moment: true, fps: 24, room: { side: 0.8, up: 1.2 } }, (s) => {
  const k = bell(s.u, 0, 1), before = s.u < 0.55, c = s.data.color || GOLD, shake = before ? sin(s.t * 40) * 0.035 * k : 0;
  s.glow([0, 1.9, -0.8], 3 + k * 2.4, 4 + k * 3, c, 0.85 * k);
  for (let i = 0; i < 9; i++) { const a = loop(s.t * 1.6 + i * 0.13, 1), x = (i % 2 ? 1 : -1) * (0.5 + (i % 4) * 0.35); s.glow([x * (1 - a * 0.3), 0.3 + a * 4.2, i % 3 ? -0.5 : 1.6], 0.3 * k + 0.05, 1.4 * k * (1 - a) + 0.1, c, 0.8 * k * (1 - a)); }
  if (before) { for (let i = 0; i < 5; i++) s.ball([(i - 2) * 0.75 + (i === 2 ? 1.9 : 0), 0.15 + k * (0.3 + (i % 3) * 0.45) + sin(s.t * 6 + i) * 0.08, 1.4], 0.11 + (i % 2) * 0.05, '#9a8d7c'); }
  s.move({ x: shake, sq: before ? 1 - k * 0.08 : 1 + bell(s.u, 0.55, 0.75) * 0.08 });
  s.arms([0.72, 0.78, 0.2], [-0.72, 0.78, 0.2]); s.legs([0.3, 0.1, 0, 0], [-0.3, 0.1, 0, 0]);
  s.set({ squat: before ? -0.1 * k : 0, brow: 0.1, mouth: before ? k : 0.2, nod: before ? k * 0.15 : -0.1 });
  if (s.u > 0.55) { s.ring([0, 1.8, 1], 0.5 + span(s.u, 0.55, 0.8) * 2.6, WHITE, 0, 0.8 * (1 - span(s.u, 0.55, 0.8))); dust(s, 0, span(s.u, 0.55, 0.9)); }
});
/** Back to its usual self, with a small drop of the shoulders. */
activity('calm-down', 'Back to usual', [2.6, 3], { moment: true, room: { up: 0.4 } }, (s) => {
  const drop = ease(span(s.u, 0.3, 0.6));
  s.glow([0, 1.9, -0.8], 4 * (1 - drop), 5 * (1 - drop), s.data.color || GOLD, 0.6 * (1 - drop));
  s.arms([0.56 - drop * 0.06, 0.66 - drop * 0.16, 0.12], [-0.56 + drop * 0.06, 0.66 - drop * 0.16, 0.12]); s.set({ squat: -0.05 * drop, nod: 0.25 * drop, eyes: s.u > 0.35 && s.u < 0.8 ? 0 : 1, mouth: bell(s.u, 0.35, 0.7) * 0.5 }); s.move({ sq: 1 - bell(s.u, 0.3, 0.75) * 0.07 });
  if (s.u > 0.4) s.glow([0.8, 1.9 + span(s.u, 0.4, 1) * 0.3, 2], 0.5 + span(s.u, 0.4, 1) * 0.5, 0.35, WHITE, 0.7 * (1 - span(s.u, 0.4, 1)));
});
/** Pointing at the sign while something waits: used by the helper itself, not chosen at random. */
export function pointAtSign(s) { const tap = abs(sin(s.t * 6)); s.arms([0.75, 1.5 + tap * 0.12, 0.5]); s.set({ brow: 0.8, mouth: 0.4 }); }
/** A result is ready: a golden folder, held up. */
activity('golden-folder', 'A result is ready', [6, 8], { moment: true, room: { up: 1.6 } }, (s) => {
  const up = ease(min(s.t / 0.8, (s.len - s.t) / 0.6)), y = 2.4 + up * 3.2;
  s.arms([0.6, 0.6 + up * 1.6, 0.35], [-0.6, 0.6 + up * 1.6, 0.35]); s.set({ happy: 1, eyes: 0, mouth: 0.8 }); s.move({ y: abs(sin(s.t * 5)) * 0.25 * up });
  s.glow([0, y, 0.4], 3.6, 2.8, GOLD, 0.6 * up); s.box([-0.45, y + 0.62, 1.6], [0.65, 0.28, 0.14], '#e9a61d'); s.box([0, y, 1.6], [1.75, 1.2, 0.16], '#f2b423'); s.box([0, y - 0.1, 1.75], [1.75, 1.0, 0.1], GOLD); s.text([0, y - 0.1, 2], '★', 0.6, WHITE);
  stars(s, 0, y, loop(s.t, 1.4), 6);
});
