// What is drawn over the town itself: who is saying what, the stars' names and the work bars. Used by the demo
// town's screen (ui.js) and the company site's (live.js). `api.blocks` are the parts of the screen already taken.
import { DOMAINS, STARS } from './data.js';
import { Vector3 } from 'three';

export const PHONE_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3.500h3l1.500 4-2 1.500a12 12 0 0 0 6 6l1.500-2 4 1.500v3a2 2 0 0 1-2 2A15.500 15.500 0 0 1 4 5.500a2 2 0 0 1 2-2z"/></svg>';
const $ = (tag, props = {}, ...kids) => { const e = document.createElement(tag); if (props.class) e.className = props.class; for (const c of kids) e.append(c); return e; };

export function createBubbles(opts) {
  const { sim, world, over, app, phone } = opts, api = { blocks: [], frame };
  let W = innerWidth, H = innerHeight;
  const MAXB = () => (phone() ? 4 : 7), pool = [], bars = [], v = new Vector3();
  const starTags = STARS.map((s) => { const e = $('div', { class: 'startag' }, s.title); e.style.setProperty('--c', s.color); over.append(e); return { s, e, w: 0, on: false }; });
  for (let i = 0; i < 9; i++) { const f = $('i'), el = $('div', { class: 'bar' }, f); over.append(el); bars.push({ el, f, on: false }); }
  for (let i = 0; i < 7; i++) { const name = $('b'), text = $('span'), tail = $('i'), line = $('u'), el = $('div', { class: 'bub' }, name, text, line, tail); over.append(el); pool.push({ el, name, text, tail, line, a: null, say: null, w: 0, h: 0, x: 0, y: 0, ox: 0, oy: 0, k: 0, fresh: true, show: false }); }
  const tag = $('div', { class: 'tag' }); over.append(tag); let tagFor = null;
  const KIND = { you: 60, 'you-reply': 50, phone: 30, talk: 14, thought: 9, soft: 5 };
  const screen = (a) => { a.person.headWorld(v); v.y += 0.35; v.project(world.camera); a.sx = (v.x + 1) / 2 * W; a.sy = (1 - v.y) / 2 * H; a.on = a.person.root.visible && v.z < 1 && a.sx > 6 && a.sx < W - 6 && a.sy > 20 && a.sy < H - 10; if (a.on) for (const r of api.blocks) if (a.sx > r.x0 && a.sx < r.x1 && a.sy > r.y0 && a.sy < r.y1) { a.on = false; break; } };
  const boxes = []; const hits = (x0, y0, x1, y1, n, from = 0) => { for (let i = from; i < n; i++) { const r = boxes[i]; if (x0 < r[2] && x1 > r[0] && y0 < r[3] && y1 > r[1]) return true; } for (const r of api.blocks) if (x0 < r.x1 && x1 > r.x0 && y0 < r.y1 && y1 > r.y0) return true; return false; };
  // Short stems only: to one side or the other first, a little higher only if both are taken.
  const TRY = [[0, 0], [-0.34, 0], [0.34, 0], [-0.44, 0.55], [0.44, 0.55], [0, 0.8], [-0.44, 1.1], [0.44, 1.1]];
  const head_ = (a) => a.def.role === 'boss' && a.say.kind === 'phone';
  function frame(dt) {
    W = innerWidth; H = innerHeight;
    const chosen = opts.chosen(); for (const a of sim.agents) if (a.say || a === chosen || a === app.hover || a.step || a.def.star) screen(a);
    for (const p of pool) if (p.a && (p.a.say !== p.say || !p.a.on)) { p.a = null; p.say = null; p.el.classList.remove('on'); p.idle = 0.18; } else if (!p.a) p.idle -= dt;
    let used = 0; for (const p of pool) if (p.a) used++;
    if (used < MAXB()) {
      let best = null, bs = -1; for (const a of sim.agents) { if (!a.say || !a.on || pool.some((p) => p.a === a)) continue; const cx = a.sx / W - 0.5, cy = a.sy / H - 0.5; const s = KIND[a.say.kind] + (a === chosen ? 100 : 0) + (a.call?.job ? 12 : 0) + (a.call && a.call.from?.def.role === 'boss' ? 18 : 0) + (pool.some((p) => p.a && p.a.call && p.a.call === a.call) ? 6 : 0) - Math.hypot(cx, cy) * 14 - used * (a.say.kind === 'soft' || a.say.kind === 'talk' ? 2.5 : 0); if (a.say.until - sim.time > 0.5 && s > bs && s > 0) { bs = s; best = a; } }
      const p = best && pool.find((q) => !q.a && !(q.idle > 0)); if (p) { p.a = best; p.say = best.say; const k = best.say.kind; p.el.className = `bub ${k}`; p.name.style.color = shade(DOMAINS[best.def.home].color); p.name.innerHTML = k === 'phone' || k === 'you' ? PHONE_ICON : ''; p.name.append(k === 'you' ? 'You' : best.def.role === 'boss' ? `${best.def.name}, the boss` : best.def.name); p.name.style.display = k === 'soft' || k === 'thought' ? 'none' : ''; p.text.textContent = best.say.text; p.w = p.el.offsetWidth; p.h = p.el.offsetHeight; p.fresh = true; p.k = 0; }
    }
    let n = 0; const placed = [];
    for (const t of starTags) { // their names take their room before the bubbles do
      const a = sim.byId[t.s.id]; if (a.on !== t.on) { t.on = a.on; t.e.classList.toggle('on', a.on); } if (!a.on) continue; if (!t.w) t.w = t.e.offsetWidth;
      v.copy(a.pos); v.y += 2.75 * a.person.scale + (t.s.id === 'gigi' || t.s.id === 'ambrose' ? 2.6 : 0.9); v.project(world.camera);
      let x = (v.x + 1) / 2 * W - t.w / 2, y = (1 - v.y) / 2 * H - 24; x = Math.max(4, Math.min(W - t.w - 4, x));
      for (const q of placed) if (x < q[2] && x + t.w > q[0] && y < q[3] && y + 26 > q[1]) y = q[1] - 28;
      placed.push([x, y, x + t.w, y + 26]); boxes[n++] = placed[placed.length - 1]; a.sy = Math.min(a.sy, y + 6); t.e.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`;
    }
    const tagged = app.hover && !app.hover.def.star ? app.hover : chosen && !chosen.def.star ? chosen : null; if (tagged?.on && tag._w) boxes[n++] = [tagged.sx - tag._w / 2 - 2, tagged.sy - 28, tagged.sx + tag._w / 2 + 2, tagged.sy - 2]; const order = pool.filter((p) => p.a).sort((a, b) => (b.a === chosen) - (a.a === chosen) || head_(b.a) - head_(a.a) || KIND[b.say.kind] - KIND[a.say.kind] || a.say.at - b.say.at);
    for (const p of order) {
      const a = p.a; let ok = false; const own = a === tagged, mine = placed.length; const spot = (k) => { const [dx, up] = TRY[k]; let x = a.sx - p.w / 2 + dx * p.w, y = a.sy - 9 - p.h - up * 30; x = Math.max(6, Math.min(W - p.w - 6, x)); p.tx = x; p.ty = y; p.up = up * 30; return a.sx > x + 10 && a.sx < x + p.w - 10 && y > 4 && !hits(x - 3, y - 3, x + p.w + 3, y + p.h + 5, n, own ? mine + 1 : 0) && !(p.up && hits(a.sx - 2, y + p.h + 8, a.sx + 2, a.sy - 8, n, own ? mine + 1 : 0)); };
      ok = spot(p.k); for (let k = 0; !ok && k < TRY.length; k++) if (spot(k)) { ok = true; p.k = k; }
      if (p.show !== ok || p.fresh) { p.show = ok; p.el.classList.toggle('on', ok); } if (!ok) continue; boxes[n++] = [p.tx, p.ty, p.tx + p.w, p.ty + p.h + 6]; if (p.up) boxes[n++] = [a.sx - 2, p.ty + p.h, a.sx + 2, a.sy - 4];
      const ox = p.tx - a.sx, oy = p.ty - a.sy; if (p.fresh) { p.ox = ox; p.oy = oy; p.fresh = false; } else { const f = Math.min(1, dt * 10); p.ox += (ox - p.ox) * f; p.oy += (oy - p.oy) * f; }
      p.ox = Math.max(6 - a.sx, Math.min(W - 6 - p.w - a.sx, p.ox)); const x = a.sx + p.ox, y = a.sy + p.oy, tx = Math.max(12, Math.min(p.w - 12, -p.ox)), gap = Math.max(0, -p.oy - p.h - 10); p.el.style.transform = `translate3d(${x.toFixed(1)}px,${y.toFixed(1)}px,0)`; p.tail.style.transform = `translateX(${tx.toFixed(1)}px)`; p.line.style.transform = `translateX(${tx.toFixed(1)}px)`; p.line.style.height = gap > 6 ? `${gap.toFixed(0)}px` : '0';
    }
    let b = 0; for (const a of sim.agents) if (opts.bars !== false && a.step && a.desk && a.on && b < bars.length && !order.some((p) => p.a === a && p.show)) { const q = bars[b++]; if (!q.on) { q.on = true; q.el.classList.add('on'); } q.el.style.transform = `translate3d(${(a.sx - 23).toFixed(1)}px,${(a.sy - 14).toFixed(1)}px,0)`; q.f.style.transform = `scaleX(${a.step.progress.toFixed(3)})`; }
    for (; b < bars.length; b++) if (bars[b].on) { bars[b].on = false; bars[b].el.classList.remove('on'); }
    const t = app.hover && !app.hover.def.star ? app.hover : chosen && !chosen.def.star ? chosen : null, show = t && t.on && !order.some((p) => p.a === t && p.show); if (t && tagFor !== t) { tagFor = t; tag.textContent = t.def.name; tag._w = tag.offsetWidth; } tag.classList.toggle('on', !!show); if (show) tag.style.transform = `translate3d(${(t.sx - tag._w / 2).toFixed(1)}px,${(t.sy - (t.step && t.desk ? 42 : 28)).toFixed(1)}px,0)`;
  }
  function shade(hex) { const c = parseInt(hex.slice(1), 16); return `rgb(${[16, 8, 0].map((s) => Math.round(((c >> s) & 255) * 0.62)).join()})`; }
  return api;
}
