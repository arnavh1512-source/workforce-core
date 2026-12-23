// Everything over the town: name boards, speech bubbles, story-game talking panels and the text list.
// All text from outside is written with textContent, never as markup.
import { CAST } from './chars.js';

const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const inr = (n) => '₹' + Number(n).toLocaleString('en-IN');

export function createUI({ sim, app }) {
  const over = document.getElementById('over'), dlg = document.getElementById('dlg'), dock = document.getElementById('dock'), toastBox = document.getElementById('toast'), liveBox = document.getElementById('live');
  const tags = new Map(), bubbles = [];
  let open = null, undo = null, toastT = 0;

  // ---- name boards -----------------------------------------------------------------------------------------------------
  function tag(key, make) { let t = tags.get(key); if (!t) { const b = el('button', 'tag'); b.type = 'button'; over.append(b); t = { el: b, x: -1e4, y: -1e4, text: null }; make(b, t); tags.set(key, t); } return t; }
  const civic = [['pay', 'Payments'], ['feed', 'Feedback Agent'], ['dojo', 'Trainer'], ['tower', 'You']];
  for (const [k, name] of civic) tag('@' + k, (b, t) => { b.classList.add('own'); t.name = name; b.onclick = () => show(k === 'tower' ? 'review' : k); });
  const waiting = () => [...sim.improvements.values()].filter((i) => i.ready && i.state === 'wait').length;
  function refreshTags() {
    const keep = new Set(civic.map((c) => '@' + c[0]));
    for (const c of sim.companies) {
      keep.add(c.id); const t = tag(c.id, (b) => { b.onclick = () => show('company', c.id); });
      const n = [...sim.letters.values()].filter((l) => l.company === c.id && l.status === 'arrived').length, sig = c.name + c.paid + n + sim.companies.length;
      if (t.text !== sig) {
        t.text = sig; t.el.textContent = ''; t.el.style.setProperty('--c', c.color); t.el.classList.toggle('small', sim.companies.length > 12);
        if (!c.paid) t.el.append(el('span', 'due')); t.el.append(document.createTextNode(c.name));
        t.el.setAttribute('aria-label', c.name + (c.paid ? '' : ', payment waiting') + '. Open its feedback.'); t.el.title = c.name;
      }
    }
    for (const [k, name] of civic) { const t = tags.get('@' + k), n = k === 'tower' ? waiting() : 0, sig = name + n; if (t.text !== sig) { t.text = sig; t.el.textContent = name; if (n) t.el.append(el('i', '', String(n))); t.el.setAttribute('aria-label', name + (n ? ', ' + n + ' improvements wait' : '')); } }
    for (const [k, t] of tags) if (!keep.has(k)) { t.el.remove(); tags.delete(k); }
    const n = waiting();
    for (const b of dock.children) { const s = b.querySelector('.badge'); if (s) { s.textContent = n; s.hidden = !n; } }
  }
  function place(node, st, x, y) { x = Math.round(x); y = Math.round(y); if (x !== st.x || y !== st.y) { st.x = x; st.y = y; node.style.transform = `translate(${x}px,${y}px) translate(-50%,-100%)`; } }

  // ---- speech bubbles ----------------------------------------------------------------------------------------------------
  function say(who, text, delay = 0) {
    who.saying = 1.6;
    let b = bubbles.find((q) => q.who === who);
    if (!b) { if (bubbles.length >= (innerWidth < 600 ? 2 : 4)) drop(0); b = { who, el: el('div', 'say'), x: -1e4, y: -1e4 }; b.el.append(el('span')); over.append(b.el); bubbles.push(b); }
    b.el.firstChild.textContent = text; b.life = 2.8 + delay; b.delay = delay; b.el.hidden = delay > 0;
  }
  const drop = (i) => { bubbles[i].el.remove(); bubbles.splice(i, 1); };

  dock.textContent = '';
  for (const [k, name] of [['review', 'Final review'], ['feed', 'Feedback'], ['dojo', 'Training'], ['pay', 'Payments']]) {
    const b = el('button', 'b', name); b.type = 'button'; if (k === 'review') b.append(el('span', 'badge')); b.onclick = () => show(k); dock.append(b);
  }

  // ---- toast ---------------------------------------------------------------------------------------------------------------
  function toast(text, fn) { toastBox.querySelector('span').textContent = text; liveBox.textContent = text; undo = fn; toastBox.querySelector('button').hidden = !fn; toastBox.hidden = false; toastT = 9; }
  toastBox.querySelector('button').onclick = () => { toastBox.hidden = true; const f = undo; undo = null; f && f(); };

  // ---- panels --------------------------------------------------------------------------------------------------------------
  const btn = (label, fn, go) => { const b = el('button', 'b' + (go ? ' go' : ''), label); b.type = 'button'; b.dataset.k = label; b.onclick = fn; return b; };
  const items = (list) => { const u = el('ul'); for (const [a, b] of list) { const li = el('li', '', a); if (b) li.append(el('small', '', b)); u.append(li); } return u; };
  const chips = (ids) => { const d = el('div'); for (const id of ids) { const c = sim.byId(id); if (!c) continue; const s = el('span', 'chip', c.name); s.style.background = c.color + '44'; d.append(s); } if (!d.childNodes.length) d.append(el('span', 'chip', 'No company asks for this now')); return d; };
  const letterList = () => [...sim.letters.values()].filter((l) => sim.byId(l.company));
  const askers = (id) => [...new Set(letterList().filter((l) => l.theme === id && l.verdict !== 'unclear').map((l) => l.company))];
  const STATUS = { arrived: 'Just arrived', carried: 'On its way to Fumi', queued: 'Waiting for Fumi to check it', checked: 'Checked, in the folder', trained: 'Studied with Tam', delivered: 'In your final review' };
  const letterLine = (l, name) => ['“' + l.text + '”' + (name ? ' ' + l.companyName : ''), (l.verdict ? 'Fumi: ' + sim.VERDICTS[l.verdict] + (l.note ? '. ' + l.note : '') + '. ' : '') + STATUS[l.status]];

  function reviewCards(box) {
    const list = [...sim.improvements.values()].filter((i) => i.ready).sort((a, b) => askers(b.id).length - askers(a.id).length);
    if (!list.length) box.append(el('p', 'line', 'Nothing to decide yet. Fumi is still checking the letters.'));
    for (const i of list) {
      const who = askers(i.id), n = letterList().filter((l) => l.theme === i.id && l.status === 'delivered').length, card = el('article', 'card' + (i.state === 'approved' ? ' done' : ''));
      card.append(el('h3', '', i.title));
      const dl = el('dl');
      const row = (t, d) => { dl.append(el('dt', '', t)); const dd = el('dd'); d instanceof Node ? dd.append(d) : (dd.textContent = d); dl.append(dd); };
      row('What', i.what); row('Why', i.why); row('Asked by', chips(who));
      row('Fumi checked', `${n} ${n === 1 ? 'message' : 'messages'}; asked for by ${who.length} of ${sim.companies.length} companies.`);
      row('Tam will teach', i.who + '. ' + i.teach);
      card.append(dl);
      const ch = el('div', 'ch');
      if (i.state === 'wait') ch.append(btn('Approve', () => decide(i, 'approve'), true), btn('Not now', () => decide(i, 'later')), btn('Ask', () => decide(i, 'ask')));
      else ch.append(el('b', '', { approved: 'Approved. Tam will teach the ' + i.who + '.', later: 'Kept for later.', asked: 'Fumi: ' + i.ask }[i.state]), btn('Undo', () => decide(i, 'undo')));
      ch.querySelectorAll('button').forEach((b) => { b.dataset.k = i.id + b.textContent; }); card.append(ch); box.append(card);
    }
    const aside = letterList().filter((l) => l.status === 'delivered' && l.verdict && l.verdict !== 'clear');
    if (aside.length) { box.append(el('h3', '', 'Set aside by Fumi'), items(aside.map((l) => letterLine(l, true)))); }
  }
  function decide(i, d) { sim.ui.decide({ id: i.id, decision: d }); if (d === 'approve') toast('Approved: ' + i.title, () => sim.ui.decide({ id: i.id, decision: 'undo' })); else if (d === 'later') toast('Kept for later', () => sim.ui.decide({ id: i.id, decision: 'undo' })); }
  function payRows(box) {
    const paid = sim.payments.reduce((s, p) => s + p.amount, 0) + (sim.live ? 0 : sim.companies.filter((c) => c.paid && !sim.payments.some((p) => p.company === c.id)).reduce((s, c) => s + c.fee, 0));
    box.append(el('p', 'big', inr(paid)), el('p', '', 'came in this month. Razorpay is not linked yet' + (sim.live ? '.' : ', so these are examples.')));
    for (const c of [...sim.companies].sort((a, b) => a.paid - b.paid)) { const r = el('div', 'row'); r.append(el('b', '', c.name), el('span', '', inr(c.fee)), el('span', 'st' + (c.paid ? '' : ' due'), c.paid ? 'Paid' : 'To pay')); box.append(r); }
  }
  function training(box) {
    const approved = [...sim.improvements.values()].filter((i) => i.state === 'approved');
    if (approved.length) box.append(el('h3', '', 'Approved, waiting to be measured'), items(approved.map((i) => [i.who + ': ' + i.title, i.teach])));
    if (sim.trained.length) box.append(el('h3', '', 'What was taught, before and after (examples)')); else if (!approved.length) box.append(el('p', '', 'No training has been measured yet.'));
    for (const t of sim.trained) { const r = el('div', 'row'); r.style.gridTemplateColumns = '1fr auto'; const bar = el('div', 'bar'), fill = el('i'); fill.style.width = t.after + '%'; fill.style.background = `linear-gradient(90deg,#1b1533 ${t.before / t.after * 100}%,#ff3f80 0)`; bar.append(fill); r.append(el('b', '', t.who), el('span', '', `${t.before}% to ${t.after}%`), el('span', '', t.what), bar); box.append(r); }
  }

  // who is talking, what they say, then the matter
  function content(kind, id) {
    const box = document.createDocumentFragment(), ch = el('div', 'ch');
    let who = 'bruno', spec, name, line;
    if (kind === 'review') { const n = waiting(); line = n ? `Boss, ${n} ${n > 1 ? 'improvements wait' : 'improvement waits'} for your answer. Nothing changes until you give it.` : 'Nothing waits for you right now, boss.'; reviewCards(box); }
    else if (kind === 'feed') { who = 'fumi'; const all = letterList(), done = all.filter((l) => l.verdict), aside = done.filter((l) => l.verdict !== 'clear'); line = `${all.length} ${all.length === 1 ? 'message' : 'messages'} so far. I checked ${done.length}: ${done.length - aside.length} clear, ${aside.length} set aside.`; box.append(items(all.slice(-12).reverse().map((l) => letterLine(l, true)))); ch.append(btn('See the final review', () => show('review'), true)); }
    else if (kind === 'dojo') { who = 'tam'; line = 'I go through the checked feedback with Fumi, then say what I can teach and to whom.'; training(box); ch.append(btn('See the final review', () => show('review'), true)); }
    else if (kind === 'pay') { who = 'kin'; const due = sim.companies.filter((c) => !c.paid).length; line = due ? `${due} still to pay. A quiet lamp marks them in town.` : 'Everyone has paid!'; payRows(box); ch.append(btn('How will Razorpay link?', () => show('razorpay'), true)); }
    else if (kind === 'razorpay') { who = 'kin'; line = 'Razorpay is not linked yet. On the real site you link it once, on a secure page.'; box.append(items([['I only read which payments arrived. I can never send, refund or move money.'], ['Your key is never typed in chat or shown on this page.'], ['Each payment is matched to its company building.']])); ch.append(btn('Back to payments', () => show('pay'), true)); }
    else if (kind === 'company') {
      const c = sim.byId(id); if (!c) return null; const a = c.agents[0]; who = a.id; spec = a.spec; name = c.name; const mine = letterList().filter((l) => l.company === id);
      line = mine.length ? `We carry feedback from ${c.name}. Only feedback: we never see or bring their files.` : `${c.name} has sent no feedback yet. We will run over as soon as someone writes some.`;
      box.append(el('p', '', `Plan: ${c.plan} feedback ${c.plan > 1 ? 'agents' : 'agent'}, ${inr(c.fee)} a month, ${c.paid ? 'paid' : 'not paid yet'}.`), items(mine.slice().reverse().map((l) => letterLine(l))));
      ch.append(btn('Remove this building', () => show('remove', id)));
    } else if (kind === 'remove') {
      const c = sim.byId(id); if (!c) return null; who = c.agents[0].id; spec = c.agents[0].spec; name = c.name; line = `Remove ${c.name} from your town? You can undo it right after.`;
      ch.append(btn('Yes, remove it', () => { const back = sim.ui.remove(id); close(); toast(c.name + ' was removed', back); }, true), btn('Keep it', () => show('company', id)));
    } else if (kind === 'agent') {
      const a = app.actor(id); if (!a) return null; const d = sim.about(a); who = a.id; spec = a.spec; name = a.company ? a.spec.name + ', ' + a.company.name : null; line = d.now;
      const card = el('article', 'card'), dl = el('dl'); for (const [t, v] of [['Now', d.now], ['Why', d.why], ['Next', d.next], ['Connected', d.link]]) dl.append(el('dt', '', t), el('dd', '', v)); card.append(dl); box.append(card);
      const go = { bruno: ['review', 'Open the final review'], fumi: ['feed', 'See the letters'], tam: ['dojo', 'See the training'], kin: ['pay', 'See payments'] }[a.id]; if (go) ch.append(btn(go[1], () => show(go[0]), true)); else ch.append(btn(a.company.name, () => show('company', a.company.id), true));
    } else if (kind === 'list') {
      line = 'Here is the whole town as text.';
      box.append(el('h3', '', 'Companies'), items(sim.companies.map((c) => [c.name, `${c.plan} agents, ${inr(c.fee)} a month, ${c.paid ? 'paid' : 'payment waiting'}`])));
      for (const c of sim.companies) { const b = btn('Open ' + c.name, () => show('company', c.id)); box.append(b, document.createTextNode(' ')); }
      box.append(el('h3', '', 'Who is doing what'), items(app.actors().map((a) => [a.spec.name + (a.company ? ' of ' + a.company.name : ', ' + a.spec.title), sim.about(a).now])));
      box.append(el('h3', '', 'All feedback'), items(letterList().map((l) => letterLine(l, true))));
      box.append(el('h3', '', 'Final review')); reviewCards(box); box.append(el('h3', '', 'Payments')); payRows(box); box.append(el('h3', '', 'Training')); training(box);
    }
    if (!spec) { spec = CAST[who]; who = who; }
    return { box, ch, spec, who, name: name || spec.name + ', ' + spec.title, line };
  }
  function show(kind, id, again) {
    const c = content(kind, id); if (!c) return close();
    const old = dlg.querySelector('.in'), scroll = again && old ? old.scrollTop : 0, focus = again && dlg.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    open = { kind, id };
    const wrap = el('div', 'vnwrap'), pic = el('img', 'pic'), nm = el('h2', 'nm', c.name), vn = el('div', 'vn');
    pic.src = app.portrait(c.who, c.spec); pic.alt = ''; if (again) pic.style.animation = 'none'; nm.id = 'nm';
    const body = el('div', 'in'); body.append(el('p', 'line', c.line), c.box, c.ch); vn.append(body); c.ch.append(btn('Back to town', close));
    wrap.append(pic, nm, vn); dlg.textContent = ''; dlg.append(wrap);
    if (!dlg.open) dlg.showModal(); body.scrollTop = scroll;
    if (focus) [...dlg.querySelectorAll('button')].find((b) => b.dataset.k === focus)?.focus(); else if (!again) { dlg.querySelector('.ch:last-child button')?.focus({ preventScroll: true }); body.scrollTop = 0; }
  }
  function close() { open = null; if (dlg.open) dlg.close(); }
  dlg.addEventListener('close', () => { open = null; });
  dlg.addEventListener('click', (e) => { if (e.target === dlg) close(); });

  let dirty = true, sizedFor = 0, width = 0;
  return {
    resized(w) { width = w; },
    say, toast, show, close, tags,
    changed() { dirty = true; },
    get open() { return open; },
    /** project(x,y,z) gives screen pixels, or null when behind the camera. */
    update(dt, project, anchors) {
      over.classList.toggle('talking', dlg.open);
      if (dirty) { dirty = false; refreshTags(); if (open && open.kind !== 'agent') show(open.kind, open.id, true); }
      const crowd = [];
      for (const [k, t] of tags) { const a = anchors(k); const p = a && project(a.x, a.y, a.z); t.el.hidden = !p; if (!p) continue; if (k[0] !== '@' && sim.companies.length > 8) crowd.push({ t, x: p[0], y: p[1] + 13 }); else place(t.el, t, p[0], p[1] + 13); }
      // many name boards: the front ones stay, those that would cover them move up
      crowd.sort((a, b) => b.y - a.y);
      for (let i = 0; i < crowd.length; i++) {
        const c = crowd[i]; if (c.t.text !== c.t.sized || width !== sizedFor) { c.t.w = c.t.el.offsetWidth; c.t.h = c.t.el.offsetHeight; c.t.sized = c.t.text; }
        for (let pass = 0; pass < 8; pass++) { const hit = crowd.slice(0, i).find((o) => Math.abs(o.x - c.x) < (o.t.w + c.t.w) / 2 + 1 && c.y > o.y - o.t.h - 1 && c.y - c.t.h < o.y + 1); if (!hit) break; c.y = hit.y - hit.t.h - 2; }
        const half = c.t.w / 2 + 3; place(c.t.el, c.t, c.x > -20 && c.x < innerWidth + 20 ? Math.max(half, Math.min(innerWidth - half, c.x)) : c.x, c.y); c.t.el.style.visibility = c.y - c.t.h < app.headBottom() - 6 ? 'hidden' : '';
      }
      sizedFor = width;
      for (let i = bubbles.length - 1; i >= 0; i--) {
        const b = bubbles[i]; b.life -= dt; if (b.delay > 0) { b.delay -= dt; if (b.delay <= 0) b.el.hidden = false; }
        if (b.life <= 0 || (b.who.company && !b.who.person)) { drop(i); continue; }
        const a = b.who, p = project(a.x, a.y + 4.5 * (a.spec.scale || 1), a.z); if (!p) continue;
        const x = Math.max(108, Math.min(innerWidth - 108, p[0])); let y = Math.max(90, p[1] - 8);
        for (let j = bubbles.length - 1; j > i; j--) { const o = bubbles[j]; if (o.delay <= 0 && Math.abs(o.x - x) < 180 && Math.abs(o.y - y) < 42) y = o.y - 44; } // never on top of each other
        place(b.el, b, x, y);
      }
      if (toastT > 0) { toastT -= dt; if (toastT <= 0) toastBox.hidden = true; }
    },
  };
}
