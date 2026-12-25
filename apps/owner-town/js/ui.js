// Everything on top of the town, in the same places and with the same class names as the company town (town.css),
// with the few additions in owner.css: header with live counts, clock, face buttons, cards that need you, the chat, the
// building buttons, the side panel, name boards and speech bubbles. Outside text is only ever set as text.
import { Vector3 } from 'three';
import { createDock } from './dock.js';
import { PLANS } from './layout.js';

const $ = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const k in props) { const v = props[k]; if (v === undefined || v === null || v === false) continue; if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'html') e.innerHTML = v; else if (k in e && k !== 'list' && k !== 'form') e[k] = v; else e.setAttribute(k, v === true ? '' : v); } for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c); return e; };
const svg = (d, w = 2.4) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  pause: svg('<path d="M8 5v14M16 5v14"/>', 3.4), play: svg('<path d="M8 5l11 7-11 7z" fill="currentColor"/>'), close: svg('<path d="M6 6l12 12M18 6L6 18"/>', 2.8), send: svg('<path d="M4 12h15M13 6l6 6-6 6"/>', 2.8),
  sun: svg('<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3L7 7M17 17l1.7 1.7M5.3 18.7L7 17M17 7l1.7-1.7"/>'),
  sound: svg('<path d="M4 9.500v5h3.500L13 19V5L7.500 9.500z"/><path d="M16.500 9a4 4 0 0 1 0 6M19 6.500a7.500 7.500 0 0 1 0 11"/>'), mute: svg('<path d="M4 9.500v5h3.500L13 19V5L7.500 9.500z"/><path d="M16.500 9.500l5 5M21.500 9.500l-5 5"/>'),
  chat: svg('<path d="M4 6.5A2.5 2.5 0 0 1 6.500 4h11A2.500 2.500 0 0 1 20 6.500v7a2.500 2.500 0 0 1-2.500 2.500H11l-5 4v-4A2.500 2.500 0 0 1 4 13.500z"/>'),
  office: svg('<path d="M4 7h16v11H4zM4 7l8 6 8-6"/>'), hall: svg('<path d="M3 10l9-6 9 6M6 10v9h12v-9M10 19v-5h4v5"/>'), coin: svg('<circle cx="12" cy="12" r="9"/><path d="M8.500 7.500h7M8.500 10.500h7M10 7.500c5 0 5 6 0 6H8.500l5.500 4.500"/>'), tower: svg('<path d="M7 21l2-13h6l2 13M8 8l4-6 4 6M12 12v3"/>'),
  company: svg('<path d="M4 20V8l8-5 8 5v12zM9 20v-5h6v5M8 11h2M14 11h2"/>'), map: svg('<path d="M4 6l5-2 6 2 5-2v14l-5 2-6-2-5 2zM9 4v14M15 6v14"/>'), list: svg('<path d="M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1"/>', 2.8),
  more: svg('<path d="M5 12h1M11.5 12h1M18 12h1"/>', 4), menu: svg('<path d="M4 7h16M4 12h16M4 17h16"/>', 2.8), gear: svg('<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.6"/><circle cx="8" cy="17" r="2.6"/>'),
};
const inr = (n) => '₹' + Number(n).toLocaleString('en-IN');
const STATUS = { arrived: 'Just arrived', carried: 'On its way', queued: 'Waiting to be checked', checked: 'Checked, in the folder', trained: 'Studied', delivered: 'In your final review' };
/** The key characters' buttons, then two places that are not built yet. */
const PLANNED = [{ id: 'help', title: 'Help Agent', color: '#8b86a8', does: 'Companies will message you through it when something goes wrong.' }, { id: 'maker', title: 'Agent Maker', color: '#8b86a8', does: 'It will quote new agents to companies, and build only after payment arrives.' }];
const ORDER = ['owner', 'trainer', 'feedback', 'companion', 'pay'];
const PLACES = { feedback: ['Feedback', 'office'], trainer: ['Trainer', 'hall'], pay: ['Payments', 'pay'], owner: ['You', 'tower'] };

export function createUI({ sim, world, root, over, app }) {
  const phone = () => innerWidth <= 720, short = () => !phone() && innerHeight <= 640, later = (f) => setTimeout(f, 0), H = sim.heroes, N = (k) => H[k].name;
  // ---- header ------------------------------------------------------------------------------------------------------------
  const num = {}; const stat = (k, label, btn) => $('li', {}, $(btn ? 'button' : 'div', { class: 'n', type: btn ? 'button' : undefined, onclick: btn }, (num[k] = $('b', {}, '0')), (num[k + 'L'] = $('span', {}, label))));
  const cname = $('input', { id: 'cname', class: 'field', maxLength: 28, placeholder: 'New company name', 'aria-label': 'New company name', autocomplete: 'off' });
  const form = $('form', { class: 'add', onsubmit: (e) => { e.preventDefault(); const v = cname.value.trim(); if (!v) return; const id = sim.ui.add(v); cname.value = ''; cname.blur(); if (id) toast(sim.byId(id).name + ' moved into town', () => sim.ui.remove(id)); else toast('The town is full.'); } }, cname, $('button', { class: 'btn go', type: 'submit' }, 'Add company'));
  const demoLine = $('p', { class: 'demo' }, 'Only you see this. Example data until it is connected.');
  const head = $('header', { class: 'head card' }, $('h1', {}, 'Owner Town'), demoLine,
    $('ul', { class: 'counts', 'aria-label': 'Right now' }, stat('companies', 'companies'), stat('playing', 'playing'), stat('bringing', 'bringing'), stat('waiting', 'need you', () => show('review'))), form);
  const pauseBtn = $('button', { class: 'round', type: 'button', onclick: () => app.setPaused(!app.paused) });
  const soundBtn = $('button', { class: 'round', type: 'button', onclick: () => { app.sound.set(!app.sound.on); drawSound(); if (app.sound.on) app.sound.play('chime'); } });
  function drawSound() { const on = app.sound.on; soundBtn.innerHTML = on ? I.sound : I.mute; soundBtn.setAttribute('aria-pressed', String(on)); soundBtn.setAttribute('aria-label', 'Sound'); soundBtn.title = on ? 'Sound is on' : 'Sound is off'; }
  drawSound();
  const slider = $('input', { type: 'range', min: 0, max: 24, step: 0.1, oninput: () => app.setHour(+slider.value % 24) }), clockOut = $('output', {}, '');
  const clock = $('div', { class: 'clock card' }, $('button', { class: 'round timebtn', type: 'button', html: I.sun, 'aria-label': 'Time of day', onclick: (e) => { const o = clock.classList.toggle('open'); e.currentTarget.setAttribute('aria-expanded', o); } }), pauseBtn, soundBtn, $('label', {}, $('span', { class: 'sr' }, 'Time of day'), slider, clockOut),
    app.packs && $('button', { class: 'round setbtn', type: 'button', html: I.gear, 'aria-label': 'Settings', title: 'Settings', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => settings() }));
  const setBox = app.packs && $('div', { class: 'pop settings card', role: 'dialog', 'aria-label': 'Settings', hidden: true }, $('label', {}, 'Characters',
    $('select', { class: 'field cast', onchange: (e) => app.choose(e.target.value) }, app.packs.map(([v, t]) => $('option', { value: v, selected: v === app.pack }, t)))));
  function settings(shut) { if (!setBox) return; setBox.hidden = shut ? true : !setBox.hidden; const b = clock.querySelector('.setbtn'); b.setAttribute('aria-expanded', String(!setBox.hidden)); document.body.classList.toggle('popping', !setBox.hidden); if (!setBox.hidden) setBox.querySelector('select').focus(); else if (shut === 'back') b.focus(); measure(); }
  setBox?.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.stopPropagation(); settings('back'); } });
  const face = (k, cls = 'face s') => $('span', { class: cls }, $('img', { src: app.portrait(k), alt: '' }));
  const starBtns = $('nav', { class: 'stars card', 'aria-label': 'Your characters' },
    ORDER.map((k) => { const b = $('button', { class: 'star', type: 'button', 'data-star': k, onclick: () => app.show('agent', k) }, face(k), $('span', {}, N(k))); b.style.setProperty('--c', H[k].color); return b; }),
    PLANNED.map((p) => { const b = $('button', { class: 'star planned', type: 'button', 'aria-label': `${p.title}, planned`, onclick: () => show('planned', p.id) }, $('span', { class: 'face s' }, '?'), $('span', {}, p.id === 'help' ? 'Help' : 'Maker')); b.style.setProperty('--c', p.color); return b; }));

  // ---- cards that need you -----------------------------------------------------------------------------------------------------
  const oks = $('section', { class: 'oks', 'aria-label': 'Waiting for your OK', hidden: true }); let okSig = null, okOpen = null;
  const decide = (i, d) => { sim.ui.decide({ id: i.id, decision: d }); if (d === 'approve') toast('Approved: ' + i.title, () => sim.ui.decide({ id: i.id, decision: 'undo' })); else if (d === 'later') toast('Kept for later', () => sim.ui.decide({ id: i.id, decision: 'undo' })); };
  function renderOks() {
    const w = sim.waiting().slice(0, 3); if (okOpen && !w.some((j) => j.id === okOpen)) okOpen = null; const sig = w.map((j) => j.id).join() + okOpen + oks.classList.contains('open'); if (sig === okSig) return; okSig = sig; oks.hidden = !w.length; if (!w.length) oks.classList.remove('open');
    const had = oks.contains(document.activeElement);
    oks.replaceChildren(...w.map((j) => $('article', { class: 'ok card' }, $('div', { class: 'mini' }, $('span', {}, j.title), $('button', { class: 'btn', type: 'button', 'aria-label': `Look at: ${j.title}`, onclick: () => { okOpen = j.id; oks.classList.add('open'); renderOks(); measure(); } }, 'Look')),
      $('div', { class: 'big' }, $('h2', {}, j.title), $('p', { class: 'by' }, `From ${N('feedback')} and ${N('trainer')}. Nothing changes until you say.`), $('blockquote', {}, j.what), $('div', { class: 'acts' }, $('button', { class: 'btn go', type: 'button', onclick: () => { decide(j, 'approve'); renderOks(); } }, 'Approve'), $('button', { class: 'btn', type: 'button', onclick: () => { decide(j, 'later'); renderOks(); } }, 'Not now'), $('button', { class: 'btn', type: 'button', onclick: () => show('review') }, 'Why'))))));
    if (had) oks.querySelector('button')?.focus(); measure();
  }

  // ---- the bottom row (dock.js) -------------------------------------------------------------------------------------------
  const toggleShow = (kind, id) => (state.kind === kind && state.id === id ? close() : show(kind, id));
  const items = () => sim.companies.map((c, order) => {
    const count = all().filter((l) => l.company === c.id && l.status !== 'delivered').length;
    const needs = (c.paid ? 0 : 1) + (sim.waiting().some((i) => askers(i.id).includes(c.id)) ? 2 : 0);
    return { id: c.id, name: c.name, color: c.color, count, order, needs: needs ? 1 : 0, state: (c.paid ? 'paid' : 'not paid yet') + (count ? `, ${count} open ${count > 1 ? 'letters' : 'letter'}` : '') };
  });
  const dock = createDock({ $, items, icons: { company: I.company, more: I.more, menu: I.menu }, onCompany: (id) => toggleShow('company', id), onChange: () => measure(),
    fixed: [{ key: 'talk', name: 'Ask the town', icon: I.chat, color: 'var(--coral)', fn: () => (chat.hidden ? openChat() : closeChat()) },
      ...Object.entries(PLACES).map(([k, [name, icon]]) => ({ key: k, name, icon: I[icon === 'pay' ? 'coin' : k === 'owner' ? 'tower' : k === 'trainer' ? 'hall' : 'office'], color: H[k].color, fn: () => toggleShow('place', k) })),
      { key: 'map', name: 'Whole town', icon: I.map, color: '#4a3f7a', fn: () => app.whole() }, { key: 'list', name: 'List', icon: I.list, color: '#4a3f7a', fn: () => show('list') }] });
  function renderDock() {
    dock.refresh();
    dock.count('owner', sim.waiting().length); dock.count('pay', sim.companies.filter((c) => !c.paid).length); dock.count('feedback', sim.desk.queue.length);
    dock.mark((k) => k === state.id);
  }

  // ---- the side panel ---------------------------------------------------------------------------------------------------------------
  const state = { kind: null, id: null, from: null };
  const pHead = $('div', { class: 'p-head' }), pBody = $('div', { class: 'p-body' }), panel = $('aside', { class: 'panel card', hidden: true, 'aria-label': 'Details' }, pHead, pBody), side = $('div', { class: 'side' }, panel);
  const all = () => [...sim.letters.values()].filter((l) => sim.byId(l.company));
  const letterRow = (l, name) => $('li', {}, '“' + l.text + '”' + (name ? ' ' + l.companyName : ''), $('small', {}, (l.verdict ? sim.VERDICTS[l.verdict] + (l.note ? '. ' + l.note : '') + '. ' : '') + STATUS[l.status]));
  const list = (items) => $('ul', { class: 'rows' }, items);
  const sec = (h, ...kids) => $('section', {}, h && $('h3', {}, h), ...kids);
  const btn = (label, fn, go) => $('button', { class: 'btn' + (go ? ' go' : ''), type: 'button', 'data-k': label, onclick: fn }, label);
  const askers = (id) => [...new Set(all().filter((l) => l.theme === id && l.verdict !== 'unclear').map((l) => l.company))];
  function reviewCards() {
    const l = [...sim.improvements.values()].filter((i) => i.ready).sort((a, b) => askers(b.id).length - askers(a.id).length);
    const cards = l.map((i) => { const who = askers(i.id), n = all().filter((x) => x.theme === i.id && x.status === 'delivered').length;
      return $('article', { class: 'imp' + (i.state === 'approved' ? ' done' : '') }, $('h3', {}, i.title), $('dl', {}, $('dt', {}, 'What'), $('dd', {}, i.what), $('dt', {}, 'Why'), $('dd', {}, i.why), $('dt', {}, 'Asked by'), $('dd', {}, who.map((id) => sim.byId(id)?.name).join(', ') || 'No company now'), $('dt', {}, 'Checked'), $('dd', {}, `${n} ${n === 1 ? 'message' : 'messages'}`), $('dt', {}, 'Lesson'), $('dd', {}, `${i.who}. ${i.teach}`)),
        $('div', { class: 'acts' }, i.state === 'wait' ? [btn('Approve', () => decide(i, 'approve'), true), btn('Not now', () => decide(i, 'later')), btn('Ask', () => decide(i, 'ask'))] : [$('b', {}, { approved: 'Approved. It will be taught.', later: 'Kept for later.', asked: i.ask }[i.state]), btn('Undo', () => decide(i, 'undo'))])); });
    const aside = all().filter((x) => x.status === 'delivered' && x.verdict && x.verdict !== 'clear');
    return [sec(null, cards.length ? cards : $('p', {}, 'Nothing to decide yet. The letters are still being checked.')), aside.length && sec('Set aside', list(aside.map((x) => letterRow(x, true))))];
  }
  function payRows() {
    const total = sim.payments.reduce((s, p) => s + p.amount, 0) + (sim.live ? 0 : sim.companies.filter((c) => c.paid && !sim.payments.some((p) => p.company === c.id)).reduce((s, c) => s + c.fee, 0));
    return [sec('This month', $('p', { class: 'big-n' }, inr(total)), $('p', {}, 'Razorpay is not linked yet' + (sim.live ? '.' : ', so these are examples.')), $('p', { class: 'soft' }, 'Once linked it only reads which payments arrived. It can never send, refund or move money.')),
      sec('Companies', list([...sim.companies].sort((a, b) => a.paid - b.paid).map((c) => $('li', {}, c.name, $('small', {}, `${inr(c.fee)}, ${c.paid ? 'paid' : 'not paid yet'}`)))))];
  }
  function training() {
    const ok = [...sim.improvements.values()].filter((i) => i.state === 'approved');
    return [ok.length && sec('Approved, waiting to be measured', list(ok.map((i) => $('li', {}, i.title, $('small', {}, i.teach))))), sim.trained.length ? sec('Taught, before and after (examples)', list(sim.trained.map((t) => $('li', {}, `${t.who}: ${t.before}% to ${t.after}%`, $('small', {}, t.what))))) : !ok.length && sec(null, $('p', {}, 'No training has been measured yet.'))];
  }
  const aboutBlock = (a) => { const d = sim.about(a); return [sec('Now', $('p', { class: 'strong' }, d.now)), sec('Why', $('p', {}, d.why)), sec('Next', $('p', {}, d.next)), sec('Connected to', $('p', {}, d.link))]; };
  function view(kind, id) {
    const x = (title, sub, pic, body) => ({ title, sub, pic, body });
    if (kind === 'agent') { const a = app.actor(id); if (!a) return null; const star = a.cast; return x(a.def.name, star || a.folk ? a.def.title : `Feedback carrier, ${a.company.name}`, app.portrait(star ? a.id : a.id, a.spec), [...aboutBlock(a), sec(null, $('div', { class: 'acts' }, star && a.id === 'owner' && btn('Open the final review', () => show('review'), true), star && a.id === 'feedback' && btn('See the letters', () => show('place', 'feedback'), true), star && a.id === 'trainer' && btn('See the training', () => show('place', 'trainer'), true), star && a.id === 'pay' && btn('See payments', () => show('place', 'pay'), true), !star && !a.folk && btn(a.company.name, () => show('company', a.company.id), true)))]); }
    if (kind === 'planned') { const p = PLANNED.find((q) => q.id === id); return x(p.title, 'Planned, not built yet', null, [sec('What it will do', $('p', {}, p.does))]); }
    if (kind === 'place') {
      const a = sim.cast[id];
      if (id === 'owner') return x('Your tower', `${a.def.name}`, app.portrait(id), [...reviewCards(), ...aboutBlock(a)]);
      if (id === 'feedback') { const l = all(); return x('Feedback office', a.def.name, app.portrait(id), [...aboutBlock(a), sec(`Letters (${l.length})`, l.length ? list(l.slice(-12).reverse().map((q) => letterRow(q, true))) : $('p', {}, 'No letters yet.'))]); }
      if (id === 'trainer') return x('Trainer hall', a.def.name, app.portrait(id), [...training(), ...aboutBlock(a)]);
      return x('Payments', a.def.name, app.portrait(id), [...payRows(), ...aboutBlock(a)]);
    }
    if (kind === 'review') return x('Your final review', `${sim.waiting().length} waiting for you`, app.portrait('owner'), reviewCards());
    if (kind === 'company') {
      const c = sim.byId(id); if (!c) return null; const mine = all().filter((l) => l.company === id);
      return x(c.name, `${c.plan} feedback ${c.plan > 1 ? 'agents' : 'agent'}, ${inr(c.fee)} a month, ${c.paid ? 'paid' : 'not paid yet'}`, app.portrait(c.members[0].id, c.members[0].spec), [sec('Now', $('p', { class: 'strong' }, mine.some((l) => l.status !== 'delivered') ? 'Feedback is on its way through the town.' : 'No feedback waiting.')), sec('Why', $('p', {}, 'This building holds only what the company said. Never its files.')), sec('Next', $('p', {}, `A carrier takes each new message to ${N('feedback')}.`)), sec('Connected to', $('p', {}, `${N('feedback')}, ${N('trainer')} and you.`)), sec('Their feedback', mine.length ? list(mine.slice().reverse().map((l) => letterRow(l))) : $('p', {}, 'Nothing yet.')),
        sec(null, state.confirm === id ? $('div', { class: 'acts' }, $('b', {}, 'Remove it? You can undo.'), btn('Yes, remove it', () => { const back = sim.ui.remove(id); state.confirm = null; close(); toast(c.name + ' was removed', back); }, true), btn('Keep it', () => { state.confirm = null; render(); })) : $('div', { class: 'acts' }, btn('Remove this building', () => { state.confirm = id; render(); })))]);
    }
    return x('The town as text', 'Everything in one list', null, [
      sec('Companies', list(sim.companies.map((c) => $('li', {}, $('button', { class: 'btn', type: 'button', 'data-k': c.id, onclick: () => show('company', c.id) }, c.name), $('small', {}, `${c.plan} agents, ${inr(c.fee)} a month, ${c.paid ? 'paid' : 'payment waiting'}`))))),
      sec('Who is doing what', list(app.actors().filter((a) => !a.folk).map((a) => $('li', {}, a.cast ? `${a.def.name}, ${a.def.title}` : `${a.def.name} of ${a.company.name}`, $('small', {}, sim.about(a).now))))),
      $('p', { class: 'soft' }, `And ${sim.folk.list.length} townspeople going about their day. They are not anyone's staff.`), sec('All feedback', list(all().map((l) => letterRow(l, true)))), $('h3', {}, 'Final review'), ...reviewCards(), ...payRows(), ...training()]);
  }
  let shown = '';
  function render() {
    if (!state.kind) return; const v = view(state.kind, state.id); if (!v) return close();
    const sig = v.title + v.sub + v.body.map((e) => (e ? e.textContent : '')).join('|'); if (sig === shown) return; shown = sig;
    const top = pBody.scrollTop, k = panel.contains(document.activeElement) ? document.activeElement.dataset.k : null;
    pHead.replaceChildren(...[v.pic && $('span', { class: 'face' }, $('img', { src: v.pic, alt: '' })), $('div', {}, $('h2', {}, v.title), $('p', {}, v.sub)), $('button', { class: 'round', type: 'button', 'aria-label': 'Close', html: I.close, 'data-k': 'x', onclick: close })].filter(Boolean));
    pBody.replaceChildren(...v.body.flat().filter(Boolean)); pBody.scrollTop = top; if (k) [...panel.querySelectorAll('[data-k]')].find((e) => e.dataset.k === k)?.focus({ preventScroll: true });
  }
  function show(kind, id) {
    if (state.kind === null) state.from = document.activeElement; const fresh = state.kind !== kind || state.id !== id; state.kind = kind; state.id = id; state.confirm = null; shown = ''; panel.hidden = false; if (phone() || short()) closeChat(true); document.body.classList.toggle('sheet', phone()); if (fresh) pBody.scrollTop = 0;
    render(); panel.setAttribute('aria-label', pHead.querySelector('h2')?.textContent || 'Details'); panel.querySelector('[data-k=x]')?.focus({ preventScroll: true }); renderDock(); app.focus(kind, id); measure();
  }
  function close() { if (state.kind === null) return; state.kind = state.id = null; panel.hidden = true; document.body.classList.toggle('sheet', phone() && !chat.hidden); app.focus(null); renderDock(); measure(); const f = state.from; state.from = null; if (f && f.isConnected && f !== document.body) f.focus({ preventScroll: true }); }

  // ---- ask the town ------------------------------------------------------------------------------------------------------------------
  const msgs = $('div', { class: 'msgs', role: 'log', 'aria-label': 'Conversation' }), cInput = $('input', { class: 'field', maxLength: 200, autocomplete: 'off', placeholder: 'Ask about your town', 'aria-label': 'Message to the town', enterKeyHint: 'send' });
  const chat = $('section', { class: 'chat card', hidden: true, 'aria-label': 'Talk to the town' }, $('div', { class: 'p-head' }, $('div', {}, $('h2', {}, 'Ask the town'), $('p', {}, 'Answers come from what is on this page')), $('button', { class: 'round', type: 'button', 'aria-label': 'Close chat', html: I.close, onclick: () => closeChat() })), msgs, $('form', { onsubmit: (e) => { e.preventDefault(); const v = cInput.value; cInput.value = ''; send(v); } }, cInput, $('button', { class: 'btn go icon', type: 'submit', 'aria-label': 'Send', html: I.send })));
  const add = (text, me) => { msgs.append($('div', { class: 'msg' + (me ? ' me' : '') }, text)); while (msgs.children.length > 60) msgs.firstChild.remove(); msgs.scrollTop = 1e6; };
  function openChat() { if (phone() || short()) close(); chat.hidden = false; dock.close(); document.body.classList.toggle('sheet', phone()); if (!msgs.children.length) { add('Hello! Ask what needs you, who has not paid, or what a company said.'); msgs.append($('div', { class: 'sug' }, ['What needs me?', 'Who has not paid?', 'What is everyone doing?', 'Make it night'].map((s) => $('button', { class: 'btn', type: 'button', onclick: () => send(s) }, s)))); } cInput.focus({ preventScroll: true }); measure(); }
  function closeChat(quiet) { if (chat.hidden) return; chat.hidden = true; document.body.classList.toggle('sheet', phone() && !!state.kind); if (!quiet) dock.el.querySelector('[data-chip=talk], [data-chip=menu]')?.focus({ preventScroll: true }); measure(); }
  function answer(text) {
    const q = text.toLowerCase(), c = sim.companies.find((x) => q.includes(x.name.toLowerCase()) || q.includes(x.name.toLowerCase().split(' ')[0]));
    if (/night|sunset|morning|day\b/.test(q)) { const h = /night/.test(q) ? 22 : /sunset/.test(q) ? 18.1 : 10; app.setHour(h); return h === 22 ? 'Night it is. Look up for fireworks.' : 'Done.'; }
    if (/pause|stop/.test(q)) { app.setPaused(true); return 'The town is paused.'; } if (/resume|play again|go on/.test(q)) { app.setPaused(false); return 'Moving again.'; }
    if (c) { const m = all().filter((l) => l.company === c.id); return `${c.name}: ${c.paid ? 'paid' : 'not paid yet'}, ${inr(c.fee)} a month.\n${m.length ? m.slice(-3).map((l) => '“' + l.text + '” (' + STATUS[l.status].toLowerCase() + ')').join('\n') : 'No feedback yet.'}`; }
    if (/paid|pay|money|owe/.test(q)) { const due = sim.companies.filter((x) => !x.paid); return due.length ? 'Still to pay: ' + due.map((x) => `${x.name} (${inr(x.fee)})`).join(', ') + '.' : 'Everyone has paid.'; }
    if (/need|wait|review|approve|improve/.test(q)) { const w = sim.waiting(); return w.length ? `${w.length} waiting for you:\n` + w.map((i) => i.title).join('\n') + '\nApprove them with the buttons; I never do it for you.' : 'Nothing needs you right now.'; }
    if (/doing|who|busy|work/.test(q)) return ORDER.map((k) => `${N(k)}: ${sim.about(sim.cast[k]).now}`).join('\n');
    if (/how many|companies/.test(q)) return `${sim.companies.length} companies live here.`;
    return 'I can tell you what needs you, who has not paid, what a company said, or what everyone is doing.';
  }
  function send(text) { text = text.trim(); if (!text) return; add(text, true); add(answer(text)); }

  // ---- toast -----------------------------------------------------------------------------------------------------------------------------
  const toastText = $('span'), live = $('p', { class: 'sr', 'aria-live': 'polite' }); let undo = null, toastT = 0;
  const toastBox = $('div', { id: 'toast', role: 'status', hidden: true }, toastText, $('button', { class: 'btn', type: 'button', onclick: () => { toastBox.hidden = true; const f = undo; undo = null; f?.(); } }, 'Undo'));
  function toast(text, fn) { toastText.textContent = text; live.textContent = text; undo = fn; toastBox.lastChild.hidden = !fn; toastBox.hidden = false; toastT = 9; measure(); }

  root.append(head, starBtns, clock, oks, dock.el, ...dock.pops, side, chat, toastBox, live); if (setBox) root.append(setBox);
  document.fonts?.ready.then(() => { dock.layout(true); measure(); });
  addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; if (dock.open) return dock.close(); if (setBox && !setBox.hidden) return settings('back'); if (clock.classList.contains('open')) clock.classList.remove('open'); else if (!chat.hidden && (chat.contains(document.activeElement) || !state.kind)) closeChat(); else if (state.kind) close(); else if (oks.classList.contains('open')) { oks.classList.remove('open'); measure(); } });

  // ---- what floats over the town: name boards, star tags, bubbles. Names are placed first; a bubble never covers one. ---------------------
  const NUDGE = [[0, 0], [-0.12, 0], [0.12, 0], [-0.25, 0], [0.25, 0]]; for (let i = 1; i < 15; i++) NUDGE.push([0, -i], [0, i * 0.7], [-0.55, 1 - i], [0.55, 1 - i], [-1.05, 1 - i], [1.05, 1 - i]);
  const boards = new Map(), planned = [], v = new Vector3(); let W = innerWidth, Hh = innerHeight, blocks = [];
  function measure() { later(() => { W = innerWidth; Hh = innerHeight; const r = document.documentElement.style; dock.layout(); r.setProperty('--dock-h', Math.ceil(Hh - dock.el.getBoundingClientRect().top) + 'px'); r.setProperty('--stars-top', head.getBoundingClientRect().bottom + 8 + 'px'); r.setProperty('--head-h', starBtns.getBoundingClientRect().bottom - 8 + 'px'); r.setProperty('--oks-top', clock.getBoundingClientRect().bottom + 8 + 'px'); r.setProperty('--chat-top', starBtns.getBoundingClientRect().bottom + 10 + 'px'); r.setProperty('--stars-bottom', starBtns.getBoundingClientRect().bottom + 'px'); r.setProperty('--clock-bottom', clock.getBoundingClientRect().bottom + 'px'); document.body.classList.toggle('chatting', !chat.hidden); blocks = [head, starBtns, clock, panel, chat, toastBox, dock.el.firstChild, ...oks.children, ...dock.pops, ...(setBox ? [setBox] : [])].filter((e) => !e.hidden && e.offsetParent !== undefined && getComputedStyle(e).visibility !== 'hidden' && getComputedStyle(e).display !== 'none').map((e) => { const q = e.getBoundingClientRect(); return [q.left - 4, q.top - 4, q.right + 4, q.bottom + 4]; }).filter((q) => q[2] - q[0] > 10); }); }
  addEventListener('resize', () => { dock.close(); measure(); }); measure();
  const screen = (x, y, z) => { v.set(x, y, z).project(world.camera); return v.z < 1 && v.z > -1 ? [(v.x + 1) / 2 * W, (1 - v.y) / 2 * Hh] : null; };
  const overlaps = (b, r) => r[0] < b[2] && r[2] > b[0] && r[1] < b[3] && r[3] > b[1];
  function board(key, make) { let b = boards.get(key); if (!b) { const el = $('button', { class: 'name', type: 'button' }); over.append(el); b = { el, x: -1e4, y: -1e4, text: null, w: 0, h: 0 }; make(el); boards.set(key, b); } return b; }
  function put(b, x, y) { x = Math.round(x); y = Math.round(y); if (x !== b.x || y !== b.y) { b.x = x; b.y = y; b.el.style.transform = `translate(${x}px,${y}px)`; } }
  const size = (b, text) => { if (b.text !== text) { b.text = text; b.w = 0; } };
  const tags = ORDER.map((k) => { const el = $('div', { class: 'startag' }, N(k)); el.style.setProperty('--c', H[k].color); over.append(el); return { k, el, w: 0 }; });
  const bubbles = Array.from({ length: 8 }, () => { const name = $('b'), text = $('span'), tail = $('i'), el = $('div', { class: 'bub' }, name, text, tail); over.append(el); return { el, name, text, tail, a: null, say: null, w: 0, h: 0 }; });
  const KIND = { phone: 30, talk: 14, soft: 5, thought: 9 };
  /** Where each company's board hangs: over its front wall. */
  const anchor = (c) => { const h = world.houses.get(c.id); if (!h || h.pop < 0.8) return null; const p = h.p; const out = (h.front + 0.6) * h.k; return screen(p.x + Math.sin(p.ry) * out, h.sign.y * h.k + 0.9, p.z + Math.cos(p.ry) * out); };
  function frame() {
    const placed = []; // [x0,y0,x1,y1] of everything with a name on it
    const want = new Set();
    for (const [kind, label] of [['help', 'Help Agent, planned'], ['maker', 'Agent Maker, planned']]) { const [x, z] = PLANS[kind], p = screen(x, 7.5, z); if (p) planned.push({ key: '@' + kind, name: label, p, rank: 0.5, fn: () => show('planned', kind) }); }
    for (const t of tags) {
      const a = sim.cast[t.k], p = screen(a.pos.x, a.pos.y + 3.6 * (a.person.scale || 1.3) + 0.5, a.pos.z); if (!t.w) t.w = t.el.offsetWidth;
      let on = !!p && p[0] > 0 && p[0] < W && p[1] > 20 && p[1] < Hh; t.el.classList.toggle('on', on); if (!on) continue;
      let x = Math.max(4, Math.min(W - t.w - 4, p[0] - t.w / 2)), y = p[1] - 24; const taken = () => placed.find((q) => overlaps(q, [x, y, x + t.w, y + 26])) || blocks.find((q) => overlaps(q, [x, y, x + t.w, y + 26]));
      for (let i = 0; i < 5; i++) { const hit = taken(); if (!hit) break; y = hit[1] - 28; }
      if (taken() || y < 2) { t.el.classList.remove('on'); continue; }
      placed.push([x - 2, y - 2, x + t.w + 2, y + 28]); t.el.style.transform = `translate3d(${x | 0}px,${y | 0}px,0)`;
    }
    const boardsList = planned.splice(0);
    for (const [k, [name]] of Object.entries(PLACES)) { const [x, z] = OWNPOS[k], p = screen(x, 6.3, z + 8.6); if (p) boardsList.push({ key: '@' + k, name: k === 'owner' ? 'You' : name, p, rank: 0, fn: () => show('place', k), n: k === 'owner' ? sim.waiting().length : 0 }); }
    for (const c of sim.companies) { const p = anchor(c); if (p) boardsList.push({ key: c.id, name: c.name, p, rank: world.houses.get(c.id).p.tier, fn: () => show('company', c.id), due: !c.paid, color: c.color }); }
    boardsList.sort((a, b) => a.rank - b.rank || b.p[1] - a.p[1]);
    for (const q of boardsList) {
      const b = board(q.key, (el) => { el.onclick = q.fn; if (q.key[0] === '@') el.classList.add('own'); else el.style.setProperty('--c', q.color); });
      want.add(q.key); const text = q.name + (q.n || '') + (q.due ? '*' : ''); if (b.text !== text) { size(b, text); b.el.replaceChildren(...[q.due && $('span', { class: 'due' }), document.createTextNode(q.name), q.n && $('i', {}, String(q.n))].filter(Boolean)); b.el.setAttribute('aria-label', q.name + (q.due ? ', payment waiting' : '')); }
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
    const live = new Set(), chosen = state.kind === 'agent' ? app.actor(state.id) : null;
    for (const p of bubbles) if (p.a && (p.a.say !== p.say || p.a.gone)) { p.a = null; p.el.classList.remove('on'); }
    for (const p of bubbles) if (p.a) live.add(p.a);
    const max = phone() ? 3 : 6;
    for (const a of sim.agents) { if (live.size >= max) break; if (!a.say || live.has(a) || a.say.until - sim.life.time < 0.5) continue; const p = bubbles.find((q) => !q.a); if (!p) break; p.a = a; p.say = a.say; live.add(a); p.el.className = 'bub ' + a.say.kind; p.name.textContent = a.say.kind === 'soft' ? '' : a.def.name; p.name.style.display = a.say.kind === 'soft' ? 'none' : ''; p.text.textContent = a.say.text; p.w = p.el.offsetWidth; p.h = p.el.offsetHeight; }
    const used = [];
    for (const p of bubbles.filter((q) => q.a).sort((x, y) => (y.a === chosen) - (x.a === chosen) || KIND[y.say.kind] - KIND[x.say.kind])) {
      const a = p.a, at = screen(a.pos.x, a.pos.y + 3.2 * (a.person.scale || 1.2), a.pos.z); let spot = null;
      if (at && at[0] > 0 && at[0] < W && at[1] > 0 && at[1] < Hh) for (const [dx, up] of [[0, 0], [-0.4, 0], [0.4, 0], [-0.45, 0.8], [0.45, 0.8], [0, 1.1], [-0.9, 0.3], [0.9, 0.3]]) {
        const x = Math.max(6, Math.min(W - p.w - 6, at[0] - p.w / 2 + dx * p.w)), y = at[1] - 10 - p.h - up * p.h, r = [x - 3, y - 3, x + p.w + 3, y + p.h + 9];
        if (y > 4 && y + p.h < Hh - 2 && !placed.some((q) => overlaps(q, r)) && !used.some((q) => overlaps(q, r)) && !blocks.some((q) => overlaps(q, r))) { spot = [x, y, r]; break; }
      }
      p.el.classList.toggle('on', !!spot); if (!spot) continue; used.push(spot[2]); p.el.style.transform = `translate3d(${spot[0] | 0}px,${spot[1] | 0}px,0)`; p.tail.style.transform = `translateX(${Math.max(12, Math.min(p.w - 12, at[0] - spot[0])) | 0}px)`;
    }
  }
  const OWNPOS = app.own;
  let tick = 0;
  function slow() {
    const s = sim.stats(); for (const k of ['companies', 'playing', 'bringing']) if (num[k].textContent !== String(s[k])) num[k].textContent = s[k];
    num.waiting.textContent = String(s.all); num.waiting.parentNode.classList.toggle('hot', s.all > 0);
    if (sim.live) demoLine.textContent = 'Only you see this. Showing what has been sent to this page.';
    renderOks(); renderDock(); render(); measure();
  }
  function setPaused(p) { pauseBtn.innerHTML = p ? I.play : I.pause; pauseBtn.setAttribute('aria-label', p ? 'Resume the town' : 'Pause the town'); } setPaused(false);
  function setHour(h) { if (!slider.matches(':active')) slider.value = h; const m = Math.floor(h * 60 / 10) * 10, t = `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; if (clockOut.textContent !== t) { clockOut.textContent = t; slider.setAttribute('aria-valuetext', t); } }
  return { show, close, toast, measure, setPaused, setHour, openChat, send, state, refresh: slow,
    update(dt) { tick -= dt; if (tick <= 0) { tick = 0.4; slow(); } if (toastT > 0) { toastT -= dt; if (toastT <= 0) toastBox.hidden = true; } frame(); },
    centre() { if (phone()) return { x: 0, y: document.body.classList.contains('sheet') ? 0.2 : 0 }; return { x: ((!chat.hidden ? (short() ? -190 : 190) : 0) - (!panel.hidden ? 190 : 0)) / W, y: 0 }; } };
}
