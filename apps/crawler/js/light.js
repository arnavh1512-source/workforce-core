// Light that reaches further than the character: a beam along the taskbar, a ball thrown across and caught, a blade's
// wave, a wide soft dome. Drawn flat on its own see-through sheet that lets every click through and exists only while
// it shines. Brightness changes slowly (under three times a second) and only a little: nothing flashes.
const TAU = Math.PI * 2;
const clamp = (v) => Math.min(1, Math.max(0, v));
const ease = (x) => { const t = clamp(x); return t * t * (3 - 2 * t); };
export const PULSE_HZ = 2.5, PULSE = 0.08;

/**
 * spec: { kind: 'beam' | 'orb' | 'crescent' | 'dome' | 'clash', x, y (where it starts, in pixels of the screen area),
 * to (x where it ends), size (the character's height in pixels), color, color2, seconds, still }.
 * The rectangle it needs, inside the screen area.
 */
export function lightBounds(spec, world) {
  const s = spec.size, far = spec.to ?? spec.x;
  const tall = spec.still ? s * 1.6 : { beam: s * 2, orb: s * 3.4, crescent: s * 2.6, dome: s * 4, clash: s * 2.8 }[spec.kind] || s * 2;
  const pad = spec.kind === 'dome' ? s * 3.6 : s * 1.4;
  const x0 = Math.max(0, Math.floor(Math.min(spec.x, far) - pad)), x1 = Math.min(world.w, Math.ceil(Math.max(spec.x, far) + pad));
  const y1 = Math.min(world.h, Math.ceil(spec.y + s * 0.9)), y0 = Math.max(0, Math.floor(y1 - tall - s * 0.9));
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

function blob(g, x, y, r, color, a) {
  if (a <= 0.01 || r <= 0.5) return;
  g.save(); g.globalAlpha = clamp(a); const f = g.createRadialGradient(x, y, 0, x, y, r); f.addColorStop(0, color); f.addColorStop(0.55, `${color}aa`); f.addColorStop(1, `${color}00`);
  g.fillStyle = f; g.beginPath(); g.arc(x, y, r, 0, TAU); g.fill(); g.restore();
}
function shaft(g, x0, x1, y, r, color, a) {
  if (Math.abs(x1 - x0) < 2 || r <= 0.5) return;
  g.save(); g.globalAlpha = clamp(a); g.lineCap = 'round'; g.strokeStyle = color;
  for (const [w, o] of [[2.6, 0.22], [1.8, 0.4], [1.15, 0.85]]) { g.globalAlpha = clamp(a * o); g.lineWidth = r * w; g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); }
  g.globalAlpha = clamp(a); g.strokeStyle = '#ffffff'; g.lineWidth = r * 0.55; g.beginPath(); g.moveTo(x0, y); g.lineTo(x1, y); g.stroke(); g.restore();
}
function puffs(g, x, y, s, t, d, a) {
  for (let i = 0; i < 9; i++) { const q = (t * 1.3 + i * 0.113) % 1; blob(g, x - d * (q * s * 0.9) + Math.sin(i * 5) * s * 0.15, y - q * q * s * 0.35, s * (0.08 + q * 0.14), '#cdbfa8', a * (1 - q) * 0.8); }
}
function ring(g, x, y, r, w, color, a) { if (a <= 0.01 || r <= 1) return; g.save(); g.globalAlpha = clamp(a); g.strokeStyle = color; g.lineWidth = w; g.beginPath(); g.arc(x, y, r, 0, TAU); g.stroke(); g.restore(); }

/** One picture at time t (seconds). Coordinates are moved by (-ox, -oy), the sheet's own corner. */
export function drawLight(g, spec, t, ox = 0, oy = 0) {
  const s = spec.size, dur = spec.seconds, u = clamp(t / dur), x = spec.x - ox, y = spec.y - oy, to = (spec.to ?? spec.x) - ox, d = Math.sign(to - x) || 1;
  const c = spec.color || '#6fd0ff', c2 = spec.color2 || '#b46bff';
  const breath = 1 + Math.sin(t * TAU * PULSE_HZ) * PULSE, fade = ease(Math.min(t / 0.25, (dur - t) / 0.35));
  if (spec.still) { blob(g, x, y, s * 0.45, c, 0.6); blob(g, x, y, s * 0.18, '#ffffff', 0.8); return; }
  if (spec.kind === 'beam') {
    const head = x + (to - x) * ease(u / 0.35), r = s * 0.17 * fade * breath;
    shaft(g, x, head, y, r, c, fade); blob(g, x, y, s * 0.42 * fade * breath, c, fade); blob(g, head, y, s * 0.36 * fade * breath, c, fade);
    for (let i = 0; i < 7; i++) { const q = (t * 2.2 + i * 0.143) % 1, px = x + (head - x) * q; g.save(); g.globalAlpha = 0.55 * fade * Math.sin(q * Math.PI); g.strokeStyle = '#ffffff'; g.lineWidth = Math.max(1, s * 0.02); const off = (i % 2 ? 1 : -1) * s * (0.2 + (i % 3) * 0.07); g.beginPath(); g.moveTo(px, y + off); g.lineTo(px - d * s * 0.35, y + off); g.stroke(); g.restore(); }
    puffs(g, x, spec.y - oy + s * 0.55, s, t, d, fade);
  } else if (spec.kind === 'orb') { // out to the far side, a turn, and back into the hands
    const out = u < 0.5 ? ease(u / 0.5) : 1 - ease((u - 0.5) / 0.5), px = x + (to - x) * out, py = y - Math.sin(out * Math.PI) * s * (u < 0.5 ? 1.5 : 0.5);
    for (let i = 4; i >= 1; i--) { const ub = clamp(u - i * 0.025), o = ub < 0.5 ? ease(ub / 0.5) : 1 - ease((ub - 0.5) / 0.5); blob(g, x + (to - x) * o, y - Math.sin(o * Math.PI) * s * (ub < 0.5 ? 1.5 : 0.5), s * 0.2 * (1 - i * 0.15), c, 0.35 * fade); }
    blob(g, px, py, s * 0.36 * breath * fade, c, fade); blob(g, px, py, s * 0.15, '#ffffff', fade);
  } else if (spec.kind === 'crescent') { // a curved blade of light sliding along the floor
    const px = x + (to - x) * ease(u), r = s * (0.45 + u * 0.35);
    g.save(); g.lineCap = 'round';
    for (const [w, col, a] of [[0.34, c, 0.35], [0.2, c, 0.8], [0.07, '#ffffff', 0.95]]) { g.globalAlpha = a * fade; g.strokeStyle = col; g.lineWidth = s * w; g.beginPath(); g.arc(px - d * r * 0.7, y, r, d > 0 ? -1.15 : Math.PI - 1.15, d > 0 ? 1.15 : Math.PI + 1.15); g.stroke(); }
    g.restore(); puffs(g, px, y + s * 0.55, s, t, d, fade);
  } else if (spec.kind === 'dome') { // grows slowly, stays wide and soft, then thins away
    const r = s * 3.3 * ease(u / 0.7), a = ease(Math.min(u / 0.15, (1 - u) / 0.3));
    g.save(); g.globalAlpha = 0.28 * a; const f = g.createRadialGradient(x, y + s * 0.5, r * 0.2, x, y + s * 0.5, Math.max(1, r)); f.addColorStop(0, `${c}00`); f.addColorStop(0.75, c); f.addColorStop(1, `${c}00`); g.fillStyle = f; g.beginPath(); g.arc(x, y + s * 0.5, Math.max(1, r), Math.PI, TAU); g.fill(); g.restore();
    ring(g, x, y + s * 0.5, r * 0.9, Math.max(1.5, s * 0.04), c, 0.5 * a); ring(g, x, y + s * 0.5, r * 0.6, Math.max(1, s * 0.02), '#ffffff', 0.25 * a);
  } else if (spec.kind === 'clash') { // two from both ends meet; the place they meet wanders and then goes one way
    const grow = ease(u / 0.25), end = ease((u - 0.72) / 0.28), mid = (x + to) / 2 + Math.sin(t * 3.1) * s * 0.35 * (1 - end) + (spec.win ? -1 : 1) * d * Math.abs(to - x) * 0.34 * end, r = s * 0.15 * fade * breath;
    shaft(g, x, x + (mid - x) * grow, y, r, c, fade * (spec.win ? 1 - end * 0.6 : 1)); const a2 = fade * (spec.win ? 1 : 1 - end * 0.6), head = to + (mid - to) * grow;
    if (!spec.blade) shaft(g, to, head, y, r, c2, a2);
    else { // one side answers with a blade's curved waves, one after another
      g.save(); g.lineCap = 'round';
      for (let i = 0; i < 4; i++) { const q = (t * 1.3 + i / 4) % 1, px = to + (head - to) * q, rr = s * (0.3 + q * 0.3); for (const [w, col, al] of [[0.2, c2, 0.75], [0.05, '#ffffff', 0.9]]) { g.globalAlpha = al * a2 * Math.min(1, q * 4); g.strokeStyle = col; g.lineWidth = s * w; g.beginPath(); g.arc(px + d * rr * 0.7, y, rr, d > 0 ? Math.PI - 1.15 : -1.15, d > 0 ? Math.PI + 1.15 : 1.15); g.stroke(); } }
      g.restore();
    }
    if (grow > 0.9) { blob(g, mid, y, s * 0.55 * breath * fade, '#fff3c4', 0.9 * fade); ring(g, mid, y, s * (0.3 + ((t * 1.5) % 1) * 0.7), Math.max(1, s * 0.035), '#ffffff', fade * (1 - ((t * 1.5) % 1)) * 0.7); }
    puffs(g, x, y + s * 0.55, s, t, d, fade); puffs(g, to, y + s * 0.55, s, t, -d, fade);
  }
}
