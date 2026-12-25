// What floats over the town: name boards, the stars' tags and speech bubbles, for both screens of the owner's town
// (ui.js, the standalone page, and live.js, the console's). Names are placed first and never cover one another or a
// card; a bubble never covers a name. All words are set as text.
import { Vector3 } from 'three';

/**
 * signs(): the boards of places, as {key, name, pos: [x, y, z], rank, n, show()}. company(c): what a company's board
 * holds, as {key (changes when it must be redrawn), label, parts: [nodes or text], cls, show()}.
 * chosen(): the character the panel is about. `quiet`: the boards are not reached by keyboard (the bottom row is).
 */
export function createBoards({ sim, world, over, app, $, phone, signs, company, chosen, quiet = false }) {
  const H = sim.heroes, N = (k) => H[k].name, ORDER = ['owner', 'trainer', 'feedback', 'companion', 'pay'];
  const NUDGE = [[0, 0], [-0.12, 0], [0.12, 0], [-0.25, 0], [0.25, 0]]; for (let i = 1; i < 15; i++) NUDGE.push([0, -i], [0, i * 0.7], [-0.55, 1 - i], [0.55, 1 - i], [-1.05, 1 - i], [1.05, 1 - i]);
  const boards = new Map(), v = new Vector3(); let W = innerWidth, Hh = innerHeight, blocks = [];
  /** The cards on the screen that nothing may float over. */
  function block(els) { W = innerWidth; Hh = innerHeight; blocks = els.filter((e) => e && !e.hidden && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none').map((e) => { const q = e.getBoundingClientRect(); return [q.left - 4, q.top - 4, q.right + 4, q.bottom + 4]; }).filter((q) => q[2] - q[0] > 10); }
  const screen = (x, y, z) => { v.set(x, y, z).project(world.camera); return v.z < 1 && v.z > -1 ? [(v.x + 1) / 2 * W, (1 - v.y) / 2 * Hh] : null; };
  const overlaps = (b, r) => r[0] < b[2] && r[2] > b[0] && r[1] < b[3] && r[3] > b[1];
  function board(key, make) { let b = boards.get(key); if (!b) { const el = $('button', { class: 'name', type: 'button' }); if (quiet) el.tabIndex = -1; over.append(el); b = { el, x: -1e4, y: -1e4, text: null, w: 0, h: 0 }; make(el); boards.set(key, b); } return b; }
  function put(b, x, y) { x = Math.round(x); y = Math.round(y); if (x !== b.x || y !== b.y) { b.x = x; b.y = y; b.el.style.transform = `translate(${x}px,${y}px)`; } }
  const size = (b, text) => { if (b.text !== text) { b.text = text; b.w = 0; } };
  const tags = ORDER.map((k) => { const el = $('div', { class: 'startag' }, N(k)); el.style.setProperty('--c', H[k].color); over.append(el); return { k, el, w: 0 }; });
  const bubbles = Array.from({ length: 8 }, () => { const name = $('b'), text = $('span'), tail = $('i'), el = $('div', { class: 'bub' }, name, text, tail); over.append(el); return { el, name, text, tail, a: null, say: null, w: 0, h: 0 }; });
  const KIND = { phone: 30, talk: 14, soft: 5, thought: 9 };
  /** Where each company's board hangs: over its front wall. */
  const anchor = (c) => { const h = world.houses.get(c.id); if (!h || h.pop < 0.8) return null; const p = h.p; const out = (h.front + 0.6) * h.k; return screen(p.x + Math.sin(p.ry) * out, h.sign.y * h.k + 0.9, p.z + Math.cos(p.ry) * out); };
  function frame() {
    W = innerWidth; Hh = innerHeight;
    const placed = []; // [x0,y0,x1,y1] of everything with a name on it
    const want = new Set();
    for (const t of tags) {
      const a = sim.cast[t.k], p = screen(a.pos.x, a.pos.y + 3.6 * (a.person.scale || 1.3) + 0.5, a.pos.z); if (!t.w) t.w = t.el.offsetWidth;
      let on = !!p && p[0] > 0 && p[0] < W && p[1] > 20 && p[1] < Hh; t.el.classList.toggle('on', on); if (!on) continue;
      let x = Math.max(4, Math.min(W - t.w - 4, p[0] - t.w / 2)), y = p[1] - 24; const taken = () => placed.find((q) => overlaps(q, [x, y, x + t.w, y + 26])) || blocks.find((q) => overlaps(q, [x, y, x + t.w, y + 26]));
      for (let i = 0; i < 5; i++) { const hit = taken(); if (!hit) break; y = hit[1] - 28; }
      if (taken() || y < 2) { t.el.classList.remove('on'); continue; }
      placed.push([x - 2, y - 2, x + t.w + 2, y + 28]); t.el.style.transform = `translate3d(${x | 0}px,${y | 0}px,0)`;
    }
    const boardsList = [];
    for (const s of signs()) { const p = screen(...s.pos); if (p) boardsList.push({ key: s.key, name: s.name, p, rank: s.rank, fn: s.show, n: s.n }); }
    for (const c of sim.companies) { const p = anchor(c); if (p) boardsList.push({ key: c.id, name: c.name, p, rank: world.houses.get(c.id).p.tier, c }); }
    boardsList.sort((a, b) => a.rank - b.rank || b.p[1] - a.p[1]);
    for (const q of boardsList) {
      const more = q.c ? company(q.c) : null;
      const b = board(q.key, (el) => { el.onclick = more ? more.show : q.fn; if (!more) el.classList.add('own'); else el.style.setProperty('--c', q.c.color); });
      want.add(q.key); const text = more ? more.key : q.name + (q.n || ''); if (b.text !== text) { size(b, text); b.el.replaceChildren(...(more ? more.parts : [q.name, q.n ? $('i', {}, String(q.n)) : null]).filter(Boolean)); b.el.setAttribute('aria-label', more ? more.label : q.name); if (more?.cls) { b.el.dataset.state = more.cls; } }
      { const far = q.rank > 1 || sim.companies.length > 19 && app.isWhole(); if (b.el.classList.contains('far') !== far) { b.el.classList.toggle('far', far); b.w = 0; } }
      const inView = q.p[0] > -10 && q.p[0] < W + 10 && q.p[1] > 0 && q.p[1] < Hh;
      b.el.style.visibility = inView ? '' : 'hidden'; if (!inView) continue; if (!b.w) { b.w = b.el.offsetWidth; b.h = b.el.offsetHeight; }
      let x = Math.max(b.w / 2 + 3, Math.min(W - b.w / 2 - 3, q.p[0])) - b.w / 2, y = q.p[1] - b.h;
      // the nearest free place: where it belongs, then a little up, down or aside; never on a card or another name
      let spot = null; const free = (X, Y) => Y > 2 && Y + b.h < Hh - 2 && !placed.some((r) => overlaps(r, [X, Y, X + b.w, Y + b.h])) && !blocks.some((r) => overlaps(r, [X, Y, X + b.w, Y + b.h]));
      for (const [dx, dy] of NUDGE) { const X = Math.max(3, Math.min(W - b.w - 3, x + dx * b.w)), Y = y + dy * (b.h + 2); if (free(X, Y)) { spot = [X, Y]; break; } }
      // with no free place near by it is left out: the company is still in the bottom row and the list
      if (spot && q.rank > 1 && !app.isWhole() && Math.abs(spot[1] - y) > b.h * 1.5) spot = null;
      b.el.style.visibility = spot ? '' : 'hidden'; if (!spot) continue; [x, y] = spot;
      placed.push([x, y, x + b.w, y + b.h]); put(b, x, y);
    }
    for (const [k, b] of boards) if (!want.has(k)) { b.el.remove(); boards.delete(k); }
    // bubbles
    const live = new Set(), one = chosen();
    for (const p of bubbles) if (p.a && (p.a.say !== p.say || p.a.gone)) { p.a = null; p.el.classList.remove('on'); }
    for (const p of bubbles) if (p.a) live.add(p.a);
    const max = phone() ? 3 : 6;
    for (const a of sim.agents) { if (live.size >= max) break; if (!a.say || live.has(a) || a.say.until - sim.life.time < 0.5) continue; const p = bubbles.find((q) => !q.a); if (!p) break; p.a = a; p.say = a.say; live.add(a); p.el.className = 'bub ' + a.say.kind; p.name.textContent = a.say.kind === 'soft' ? '' : a.def.name; p.name.style.display = a.say.kind === 'soft' ? 'none' : ''; p.text.textContent = a.say.text; p.w = p.el.offsetWidth; p.h = p.el.offsetHeight; }
    const used = [];
    for (const p of bubbles.filter((q) => q.a).sort((x, y) => (y.a === one) - (x.a === one) || KIND[y.say.kind] - KIND[x.say.kind])) {
      const a = p.a, at = screen(a.pos.x, a.pos.y + 3.2 * (a.person.scale || 1.2), a.pos.z); let spot = null;
      if (at && at[0] > 0 && at[0] < W && at[1] > 0 && at[1] < Hh) for (const [dx, up] of [[0, 0], [-0.4, 0], [0.4, 0], [-0.45, 0.8], [0.45, 0.8], [0, 1.1], [-0.9, 0.3], [0.9, 0.3]]) {
        const x = Math.max(6, Math.min(W - p.w - 6, at[0] - p.w / 2 + dx * p.w)), y = at[1] - 10 - p.h - up * p.h, r = [x - 3, y - 3, x + p.w + 3, y + p.h + 9];
        if (y > 4 && y + p.h < Hh - 2 && !placed.some((q) => overlaps(q, r)) && !used.some((q) => overlaps(q, r)) && !blocks.some((q) => overlaps(q, r))) { spot = [x, y, r]; break; }
      }
      p.el.classList.toggle('on', !!spot); if (!spot) continue; used.push(spot[2]); p.el.style.transform = `translate3d(${spot[0] | 0}px,${spot[1] | 0}px,0)`; p.tail.style.transform = `translateX(${Math.max(12, Math.min(p.w - 12, at[0] - spot[0])) | 0}px)`;
    }
  }
  return { block, frame };
}
