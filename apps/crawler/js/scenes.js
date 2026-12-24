// Two friends together. Same kind of function as the activities: s is the first, s.other the second. The first stands
// at x = 0 of its own place, the friend s.data.gap * 2 to the right, and each is asked about itself. Every game is
// friendly and ends with a bow, a laugh or a snack; who wins changes by chance (s.data.win).
import { activity, ease, span, bell, loop, rnd, soft, notes, sweat, dust, stars, heart, goodEnd, zzz, WOOD, DARK, WHITE, RED, BLUE, GOLD, GREEN, GREY, PINK, SKY, SIDE } from './activities.js';

const { sin, cos, abs, min, max, floor, PI } = Math;
export const pair = (s) => [s, s.other];
/** Both look at each other: -1 and 1 turned towards the friend. */
export const faceUp = (s, k = 1) => { for (const a of pair(s)) a.move({ ry: a.toward * k }); };
export const walkIn = (s, u0 = 0.1) => { if (s.u >= u0) return false; const k = 1 - ease(s.u / u0); const b = s.other; b.pose('walk', 2); b.move({ x: k * 2.5, ry: -SIDE }); s.pose('wave'); return true; };
/** Winner hops, the other takes it well, then both bow. */
export function ending(s, from, how = 'bow') {
  const k = span(s.u, from, 1), [w, l] = s.data.win ? [s.other, s] : [s, s.other];
  faceUp(s, 0.55);
  if (k < 0.45) { w.pose('cheer'); l.set({ happy: 1, eyes: 0, mouth: 0.6, nod: -0.1 }); l.arms([0.5, 0.9, 0.4], [-0.5, 0.9, 0.4]); stars(w, 0, 4, k * 2, 4); }
  else for (const a of pair(s)) goodEnd(a, span(k, 0.45, 1), how);
}
export const SCENES = [];
export const scene = (id, name, len, opts, frame) => { const a = activity(id, name, len, { two: true, gap: 1.6, fps: 16, ...opts }, frame); a.room ||= { side: a.gap + 1, up: 0.4 }; a.places ||= [-a.gap, a.gap]; SCENES.push(a); return a; };

scene('highfive', 'High five', [4, 5], { gap: 1.8, fps: 20 }, (s) => {
  const g = s.data.gap, hit = span(s.u, 0.42, 0.5), k = bell(s.u, 0.2, 0.75);
  faceUp(s, 0.8);
  for (const a of pair(s)) { const inward = a.toward > 0; a.move({ x: a.toward * k * (g - 0.95), y: bell(s.u, 0.32, 0.62) * 0.7 }); a.arms(inward ? [0.5 + k * 0.45, 0.8 + k * 1.3, 0.2] : undefined, !inward ? [-0.5 - k * 0.45, 0.8 + k * 1.3, 0.2] : undefined); a.set({ mouth: k * 0.6, happy: s.u > 0.45 ? 1 : 0, eyes: s.u > 0.45 ? 0 : 1 }); if (s.u > 0.75) a.pose('cheer'); }
  if (hit > 0 && hit < 1 || (s.u > 0.5 && s.u < 0.68)) stars(s, g, 3.2, span(s.u, 0.45, 0.68), 7);
});
scene('spar', 'Sparring', [13, 17], { gap: 1.9, fps: 18, fight: true }, (s) => {
  if (walkIn(s, 0.08)) return;
  if (s.u > 0.78) return ending(s, 0.78);
  const g = s.data.gap, round = floor(s.t / 1.4), a = loop(s.t, 1.4), who = round % 2 ? 1 : 0;
  pair(s).forEach((c, i) => {
    const attack = i === who, p = bell(a, 0.3, 0.75), d = c.toward;
    c.move({ ry: d * 0.95, x: d * (attack ? p * (g - 1.0) : -p * 0.45), y: abs(sin(s.t * 9 + i * 2)) * 0.12 + (round % 3 === 2 ? bell(a, 0.25, 0.8) * 0.9 : 0) });
    const front = d > 0;
    if (attack) { c.arms(front ? [0.25, 1.2, 0.4 + p * 0.55] : [0.4, 1.2, 0.3], front ? [-0.4, 1.2, 0.3] : [-0.25, 1.2, 0.4 + p * 0.55]); c.set({ brow: 0.2, mouth: p * 0.6 }); if (round % 2 === 0 && round % 4) c.legs(front ? [0.2, 0.1 + p * 0.55, p * 0.65, -p] : undefined, !front ? [-0.2, 0.1 + p * 0.55, p * 0.65, -p] : undefined); }
    else { c.arms([0.22, 1.35, 0.55], [-0.22, 1.35, 0.55]); c.set({ squat: -p * 0.08, eyes: p > 0.6 ? 0 : 1, happy: p > 0.6 ? 1 : 0 }); }
    if (attack && p > 0.6) for (let j = 1; j < 4; j++) c.glow([-d * j * 0.75 + d * p * (g - 1.0), 1.7, 0.2], 1.1, 2.6, SKY, 0.4 - j * 0.1);
  });
  if (a > 0.45 && a < 0.65) { s.text([g + (who ? -0.6 : 0.6), 2.3, 2.5], '✦', 1.1, WHITE); }
  dust(s, g, loop(s.t, 1.4));
});
scene('race', 'A race', [9, 11], { gap: 1.8, travel: 110, fps: 20, room: { side: 3.6 } }, (s) => {
  const [w, l] = s.data.win ? [s.other, s] : [s, s.other], d = s.data.dir;
  if (s.u < 0.14) { for (const a of pair(s)) { a.move({ ry: d * SIDE }); a.set({ squat: -0.12, bend: 0.45 }); a.arms([0.45, 0.6, 0.4], [-0.45, 0.6, 0.4]); } s.text([s.data.gap, 4.4, 2], String(3 - floor(s.u / 0.047)), 1, WHITE); return; }
  if (s.u > 0.8) return ending(s, 0.8, 'hop');
  const k = span(s.u, 0.14, 0.8);
  for (const a of pair(s)) { a.pose('run', 4); a.move({ ry: d * SIDE, x: d * (a === w ? 1 : 0.35) * sin(k * PI) * 1.6 }); sweat(a, 0, 3.2); }
  l.set({ mouth: 0.8, brow: 1 });
});
scene('share', 'Sharing food', [12, 15], { gap: 1.65, fps: 12 }, (s) => {
  if (walkIn(s, 0.12)) { s.other.hold('parcel'); return; }
  const g = s.data.gap, breakIt = s.u > 0.3;
  faceUp(s, 0.35);
  pair(s).forEach((a, i) => { const bite = bell(loop(s.t + i, 2.2), 0.2, 0.75); a.pose('sit'); a.arms(a.toward > 0 ? [0.35, breakIt ? 0.9 + bite * 0.6 : 0.95, 0.6] : undefined, a.toward < 0 ? [-0.35, breakIt ? 0.9 + bite * 0.6 : 0.95, 0.6] : undefined); if (breakIt) { const hand = a.toward > 0 ? 'L' : 'R', size = 0.34 * (1 - span(s.u, 0.35, 0.85) * 0.75); a.ball([hand, 0, 0.12, 0.1], size, '#fff3d6'); a.box([hand, 0, -0.02, 0.35], [size * 1.1, size * 0.9, 0.1], '#2f4a3a'); a.set({ mouth: bite > 0.6 ? abs(sin(s.t * 9)) * 0.6 : 0, happy: bite > 0.6 ? 1 : 0, eyes: bite > 0.6 ? 0 : 1 }); } });
  if (!breakIt) { s.ball([g, 1.3, 2], 0.45, '#fff3d6'); s.box([g, 1.1, 2.4], [0.45, 0.35, 0.1], '#2f4a3a'); }
  if (s.u > 0.85) { heart(s, g, 3.2, span(s.u, 0.85, 1)); for (const a of pair(s)) a.set({ happy: 1, eyes: 0, mouth: 0.6 }); }
});
scene('armwrestle', 'Arm wrestling', [11, 14], { gap: 1.45, fps: 16, fight: true }, (s) => {
  if (walkIn(s, 0.1)) return;
  if (s.u > 0.76) return ending(s, 0.76);
  const g = s.data.gap, sway = sin(s.t * 2.6) * 0.5 * (1 - span(s.u, 0.6, 0.76)) + (s.data.win ? -1 : 1) * ease(span(s.u, 0.55, 0.76)), jig = sin(s.t * 31) * 0.025;
  s.box([g, 1.02, 1.3], [2.3, 0.18, 0.9], WOOD); for (const k of [-0.85, 0.85]) s.box([g + k, 0.5, 1.2], [0.18, 1, 0.2], WOOD);
  const hx = g + sway * 0.75, hy = 1.95 - abs(sway) * 0.55;
  s.line([g - 0.45, 1.15, 2], [hx + jig, hy, 2], 0.14, '#ffd3ac'); s.line([g + 0.45, 1.15, 2], [hx + jig, hy, 2], 0.14, '#ffd3ac'); s.ball([hx + jig, hy, 2.1], 0.24, '#ffd3ac');
  faceUp(s, 0.7);
  for (const a of pair(s)) { a.move({ x: a.toward * 0.15 }); a.set({ bend: 0.3, squat: -0.1, brow: 0.3, mouth: 0.5, eyes: loop(s.t, 2) > 0.7 ? 0 : 1, shake: jig * 6 }); a.arms(a.toward > 0 ? [0.2, 1.05, 0.75] : [0.5, 0.9, 0.5], a.toward > 0 ? [-0.5, 0.9, 0.5] : [-0.2, 1.05, 0.75]); sweat(a, 0, 3.1); }
});
scene('tag', 'Tag', [11, 14], { gap: 2, travel: 90, fps: 20, room: { side: 4.2, up: 1 } }, (s) => {
  if (walkIn(s, 0.08)) return;
  const d = s.data.dir, k = sin(s.t * 1.6), g = s.data.gap;
  if (s.u > 0.82) return ending(s, 0.82, 'hop');
  const chaserFirst = floor(s.t / 3.9) % 2 === 0;
  pair(s).forEach((a, i) => { const chase = (i === 0) === chaserFirst; a.pose('run', 4); const v = cos(s.t * 1.6); a.move({ ry: (v > 0 ? 1 : -1) * SIDE, x: k * 1.8 + (chase ? -0.5 : 0.5) * (v > 0 ? 1 : -1) + (i ? -g : g), y: !chase && loop(s.t, 1.3) > 0.75 ? bell(loop(s.t, 1.3), 0.75, 1) * 0.8 : 0 }); if (chase) a.arms([0.5, 1.2, 0.85], undefined); else a.set({ happy: 1, eyes: 0, mouth: 0.7 }); });
  if (loop(s.t, 3.9) < 0.18) s.text([g + k * 1.8, 4.3, 2], '!', 0.9, GOLD);
});
scene('football', 'Football', [12, 15], { gap: 2.4, fps: 20 }, (s) => {
  if (walkIn(s, 0.08)) return;
  if (s.u > 0.8) return ending(s, 0.8, 'hop');
  const g = s.data.gap, a = loop(s.t, 1.5), back = floor(s.t / 1.5) % 2, x = back ? 1 - a : a, high = floor(s.t / 1.5) % 3 === 2;
  faceUp(s, 0.75);
  s.ball([0.6 + x * (g * 2 - 1.2), 0.36 + abs(sin(a * PI)) * (high ? 2.8 : 0.5), 2], 0.36, WHITE); s.ball([0.6 + x * (g * 2 - 1.2), 0.36 + abs(sin(a * PI)) * (high ? 2.8 : 0.5), 2.35], 0.12, DARK);
  pair(s).forEach((c, i) => { const mine = (back ? 1 : 0) === i ? max(0, 1 - a * 4) : max(0, a * 4 - 3); c.legs(c.toward > 0 ? [0.2, 0.1 + mine * 0.4, mine * 0.6, -mine * 0.5] : undefined, c.toward < 0 ? [-0.2, 0.1 + mine * 0.4, mine * 0.6, -mine * 0.5] : undefined); c.arms([0.8, 0.95, 0.1], [-0.8, 0.95, 0.1]); if (mine > 0.3) c.set({ mouth: 0.5 }); });
});
scene('eating', 'Eating contest', [13, 16], { gap: 1.7, fps: 14 }, (s) => {
  if (walkIn(s, 0.08)) return;
  const g = s.data.gap;
  if (s.u > 0.78) { const [w, l] = s.data.win ? [s.other, s] : [s, s.other]; for (const a of pair(s)) a.pose('sit'); w.pose('cheer'); l.move({ rz: -l.toward * 0.25 * ease(span(s.u, 0.78, 0.9)), pivot: 0 }); l.set({ eyes: 0, happy: -1, mouth: 0.3 }); heart(s, g, 3.4, span(s.u, 0.82, 1)); }
  else faceUp(s, 0.3);
  pair(s).forEach((a, i) => {
    const speed = (s.data.win === i) ? 1 : 1.3, n = min(6, floor(span(s.u, 0.08, 0.78) * 7 / speed)), x = -a.toward * 0.9;
    for (let j = 0; j < n; j++) a.dome([x + (j % 2) * 0.07, 0.28 + j * 0.27, 2.2], [0.5, 0.3, 0.45], j % 2 ? RED : BLUE, PI);
    if (s.u <= 0.78) { const c = loop(s.t + i * 0.2, 0.6); a.pose('sit'); a.arms(a.toward > 0 ? [0.25, 0.85, 0.65] : [0.3, 1.05 + c * 0.4, 0.6], a.toward > 0 ? [-0.3, 1.05 + c * 0.4, 0.6] : [-0.25, 0.85, 0.65]); a.set({ mouth: c > 0.5 ? 0.7 : 0.15, nod: 0.15 }); a.dome([a.toward * 0.55, 1.35, 2.3], [0.52, 0.36, 0.48], RED, PI); a.egg([a.toward * 0.55, 1.42, 2.3], [0.48, 0.12, 0.42], WHITE); }
  });
});
scene('cards', 'A card game', [13, 17], { gap: 1.8, fps: 10 }, (s) => {
  if (walkIn(s, 0.1)) return;
  const g = s.data.gap, turn = floor(s.t / 1.6) % 2;
  if (s.u > 0.8) return ending(s, 0.8);
  faceUp(s, 0.45);
  s.box([g, 0.75, 1.4], [1.9, 0.14, 0.9], '#2f8a5a'); for (let i = 0; i < min(6, floor(s.t / 1.6)); i++) s.box([g - 0.15 + rnd(s.seed, i) * 0.3, 0.86 + i * 0.015, 2], [0.42, 0.04, 0.52], i % 2 ? WHITE : '#ffe4e4', [1.1, rnd(s.seed, i + 4) - 0.5, 0]);
  pair(s).forEach((a, i) => { a.pose('sit'); const play = turn === i ? bell(loop(s.t, 1.6), 0.3, 0.9) : 0, h = a.toward > 0 ? 'L' : 'R'; a.arms([0.3 + (a.toward > 0 ? play * 0.35 : 0), 1.0, 0.55 + (a.toward > 0 ? play * 0.35 : 0)], [-0.3 - (a.toward < 0 ? play * 0.35 : 0), 1.0, 0.55 + (a.toward < 0 ? play * 0.35 : 0)]); for (let j = -1; j <= 1; j++) a.box([h, j * 0.17, 0.22 - abs(j) * 0.05, 0.1], [0.3, 0.45, 0.03], j ? WHITE : '#ffd9d9', -j * 0.3); a.set({ look: 0.3, shake: turn === i ? 0 : a.toward * 0.15, brow: turn === i ? 0.4 : 0, happy: play > 0.8 ? 1 : 0, eyes: play > 0.8 ? 0 : 1 }); });
});
scene('train-together', 'Training together', [11, 14], { gap: 1.8, fps: 18 }, (s) => {
  if (walkIn(s, 0.1)) return;
  if (s.u > 0.85) { faceUp(s, 0.5); for (const a of pair(s)) goodEnd(a, span(s.u, 0.85, 1)); return; }
  const set = floor(span(s.u, 0.1, 0.85) * 3), b = s.t * PI / 0.55;
  for (const a of pair(s)) {
    if (set === 0) { const k = (1 - cos(b)) / 2; a.arms([0.56 + k * 0.2, 0.6 + k * 1.4, 0.1], [-0.56 - k * 0.2, 0.6 + k * 1.4, 0.1]); a.legs([0.18 + k * 0.22, 0.1, 0, 0], [-0.18 - k * 0.22, 0.1, 0, 0]); a.move({ y: abs(sin(b)) * 0.25 }); }
    else if (set === 1) { const k = floor(b / PI) % 2; a.arms(k ? [0.25, 1.25, 0.95] : [0.4, 1.1, 0.3], k ? [-0.4, 1.1, 0.3] : [-0.25, 1.25, 0.95]); a.set({ squat: -0.1, mouth: 0.4, brow: 0.3 }); }
    else { const k = (1 - cos(b * 0.7)) / 2; a.set({ squat: -k * 0.22, bend: k * 0.15 }); a.arms([0.35, 1.05, 0.75], [-0.35, 1.05, 0.75]); }
  }
  s.text([s.data.gap, 4.2, 2], `${set + 1} · ${floor(s.t / 1.1) % 10 + 1}`, 0.8, WHITE);
});
scene('prank', 'A nap and a marker pen', [14, 17], { gap: 1.5, fps: 12 }, (s) => {
  const b = s.other, g = s.data.gap;
  s.pose('sit'); s.move({ x: 0 });
  const woke = s.u > 0.72, draw = s.u > 0.3 && s.u < 0.68;
  if (!woke) { s.set({ eyes: 0, happy: -1, nod: 0.25, tilt: 0.25, mouth: 0.15, look: 0 }); zzz(s, -0.6, 3.4); }
  const near = ease(span(s.u, 0.1, 0.3)) - ease(span(s.u, 0.7, 0.82));
  b.move({ ry: -0.8, x: (1 - near) * 1.6 - near * (g * 2 - 1.75) * 0.5 });
  if (draw) { const w = sin(s.t * 8); b.arms(undefined, [-0.75 + w * 0.05, 1.75 + sin(s.t * 5) * 0.12, 0.55]); b.set({ mouth: 0.5, happy: 1, eyes: 0, squat: -0.06 }); b.line('R', ['R', -0.5, 0.1, 0.1], 0.07, DARK); }
  if (s.u > 0.4) { const n = s.u < 0.82 ? 1 : 1 - span(s.u, 0.82, 0.9), y = s.slime ? 1.05 : 2.78; if (n > 0) { s.ring([s.slime ? 0.5 : 0.33, y, 2.6], (s.slime ? 0.4 : 0.3) * n, DARK); if (s.u > 0.55) { for (let i = 0; i < 3; i++) s.line([-0.55, y - 0.5 - i * 0.14, 2.6], [-1.05, y - 0.45 - i * 0.2, 2.6], 0.025, DARK); } } }
  if (woke && s.u < 0.85) { s.pose('startled'); s.text([-0.2, 4.6, 2], '!', 1, RED); b.set({ happy: 1, eyes: 0, mouth: 0.9 }); b.move({ y: abs(sin(s.t * 10)) * 0.2 }); }
  if (s.u >= 0.85) { s.pose('idle'); for (const a of pair(s)) { a.set({ happy: 1, eyes: 0, mouth: 0.8 }); a.move({ y: abs(sin(s.t * 9)) * 0.18 }); } heart(s, g, 3.4, span(s.u, 0.85, 1)); }
});
scene('greet', 'A bow', [4, 5], { gap: 1.7, fps: 16 }, (s) => {
  if (walkIn(s, 0.25)) return;
  faceUp(s, 0.6); for (const a of pair(s)) goodEnd(a, span(s.u, 0.3, 0.9));
});
/** Standing together during a visit, chatting. */
scene('hangout', 'Keeping company', [5, 8], { gap: 1.65, fps: 8, hang: true }, (s) => {
  if (walkIn(s, 0.2)) return;
  faceUp(s, 0.5);
  const turn = floor(s.t / 1.8) % 2;
  pair(s).forEach((a, i) => { if (turn === i) { a.pose('talk'); a.text([a.toward * 0.6, 4.3, 2], ['…', '!', '?', '♪'][floor(s.t / 1.8) % 4], 0.75, WHITE); } else a.set({ nod: abs(sin(s.t * 3)) * 0.12, happy: 1, eyes: 0 }); });
});
