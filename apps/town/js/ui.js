// Everything on top of the town: header, building buttons, bubbles, the side panel, cards to approve and the chat.
import { DOMAINS, DOMAIN_ORDER, AGENTS, FILES, STARS, IDEAS } from './data.js';
import { answer, askSample, FALLBACK } from './chat.js';
import { Vector3 } from 'three';

const $ = (tag, props = {}, ...kids) => { const e = document.createElement(tag); for (const k in props) { const v = props[k]; if (v === undefined || v === null || v === false) continue; if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'html') e.innerHTML = v; else if (k in e && k !== 'list' && k !== 'form') e[k] = v; else e.setAttribute(k, v === true ? '' : v); } for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c); return e; };
const svg = (d, w = 2.4) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const I = {
  pause: svg('<path d="M8 5v14M16 5v14"/>', 3.4), file: svg('<path d="M6 3h8l4 4v14H6zM14 3v4h4"/>', 2.2), play: svg('<path d="M8 5l11 7-11 7z" fill="currentColor"/>'), close: svg('<path d="M6 6l12 12M18 6L6 18"/>', 2.8), send: svg('<path d="M4 12h15M13 6l6 6-6 6"/>', 2.8), tick: svg('<path d="M5 13l4.5 4.5L19 7"/>', 4), sun: svg('<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3L7 7M17 17l1.7 1.7M5.3 18.7L7 17M17 7l1.7-1.7"/>'),
  sound: svg('<path d="M4 9.500v5h3.500L13 19V5L7.500 9.500z"/><path d="M16.500 9a4 4 0 0 1 0 6M19 6.500a7.500 7.500 0 0 1 0 11"/>', 2.4), mute: svg('<path d="M4 9.500v5h3.500L13 19V5L7.500 9.500z"/><path d="M16.500 9.500l5 5M21.500 9.500l-5 5"/>', 2.4),
  chat: svg('<path d="M4 6.5A2.5 2.5 0 0 1 6.500 4h11A2.500 2.500 0 0 1 20 6.500v7a2.500 2.500 0 0 1-2.500 2.500H11l-5 4v-4A2.500 2.500 0 0 1 4 13.500z"/>'), eye: svg('<circle cx="12" cy="12" r="3"/><path d="M12 3v3M12 18v3M3 12h3M18 12h3"/><circle cx="12" cy="12" r="7"/>'), phone: svg('<path d="M6 3.500h3l1.500 4-2 1.500a12 12 0 0 0 6 6l1.500-2 4 1.500v3a2 2 0 0 1-2 2A15.500 15.500 0 0 1 4 5.500a2 2 0 0 1 2-2z"/>', 2.8),
};
const LOOKS = Object.fromEntries(AGENTS.map((a) => [a.id, a]));
// A small drawn face, from the same colours as the character.
function face(id, small) {
  const a = LOOKS[id], l = a.look, h = l.hairColor, ex = [].concat(l.extra || []), long = /long|bob|wavy|pigtails/.test(l.hair), up = /spiky|quiff|afro|curly/.test(l.hair);
  const s = `<svg viewBox="0 0 48 48" aria-hidden="true"><rect width="48" height="48" fill="${DOMAINS[a.home].color}" opacity=".28"/>${long ? `<rect x="10" y="12" width="28" height="27" rx="11" fill="${h}"/>` : ''}${l.hair === 'bun' ? `<circle cx="24" cy="7.500" r="5" fill="${h}"/>` : ''}<path d="M9 48c0-9 6-12 15-12s15 3 15 12z" fill="${a.role === 'boss' ? '#2c3350' : l.shirt}"/><path d="M22.300 36.500h3.400l1.600 8.500-3.300 3-3.300-3z" fill="${l.tie}"/>${l.hair === 'bald' ? '' : `<ellipse cx="24" cy="${up ? 17 : 19}" rx="${up ? 14.500 : 13.500}" ry="${up ? 13 : 12}" fill="${h}"/>`}<rect x="12" y="13" width="24" height="23" rx="11" fill="${l.skin}"/>${l.hair === 'bald' ? '' : `<path d="M12.500 21c0-7 4-10 11.500-10s11.500 3 11.500 10c-3-4-7-5.500-11.500-5.500S15.500 17 12.500 21z" fill="${h}"/>`}<circle cx="19.500" cy="25" r="1.900" fill="#2c2a3b"/><circle cx="28.500" cy="25" r="1.900" fill="#2c2a3b"/>${ex.includes('glasses') ? '<g fill="none" stroke="#2c2a3b" stroke-width="1.300"><circle cx="19.500" cy="25" r="4"/><circle cx="28.500" cy="25" r="4"/></g>' : ''}${ex.includes('beard') ? `<path d="M13 27c1 7 5 9.500 11 9.500S34 34 35 27c-3 3-6 2.500-11 2.500S16 30 13 27z" fill="${h}"/>` : ''}${ex.includes('moustache') ? `<path d="M18 30.500c2-2 4-2 6-.5 2-1.500 4-1.500 6 .5-3 1.200-9 1.200-12 0z" fill="${h}"/>` : ''}<path d="M21 31.500c2 1.800 4 1.800 6 0" stroke="#a8433a" stroke-width="1.600" fill="none" stroke-linecap="round"/>${(l.gear || []).includes('sortcap') ? '<path d="M12 18C12 6 17 2 24 2s12 4 12 16z" fill="#3552c9"/><path d="M11 15h26v4H11z" fill="#ffcf45"/>' : ''}${(l.gear || []).includes('hardhat') ? `<path d="M11.500 18c0-7 5-11 12.500-11s12.500 4 12.500 11z" fill="${l.hat || '#ffcf2e'}"/><path d="M8 17h32v3H8z" fill="${l.hat || '#ffcf2e'}"/>` : ''}${(l.gear || []).includes('strawhat') ? '<path d="M13 16c0-6 5-9 11-9s11 3 11 9z" fill="#f7dc85"/><path d="M5 15h38v4H5z" fill="#f2cf6a"/><path d="M13 12.500h22V15H13z" fill="#e8454a"/>' : ''}${ex.includes('cap') ? `<path d="M11.500 18c0-7 5-10 12.500-10s12.500 3 12.500 10z" fill="${l.accent || l.tie}"/><path d="M24 16.500h16v3H24z" fill="${l.accent || l.tie}"/>` : ''}</svg>`;
  return $('span', { class: 'face' + (small ? ' s' : ''), html: s });
}
// One small drawing per house, matching what stands on its roof. White on the house colour.
const HOUSES = {
  townhall: '<path d="M4 20h16M6 20v-7h12v7M9 13V8l3-4 3 4v5"/><path d="M11 20v-3h2v3"/><circle cx="12" cy="9.5" r="1"/>',
  finance: '<circle cx="12" cy="12" r="9"/><path d="M8.5 7.5h7M8.5 10.500h7M10 7.500c5 0 5 6 0 6H8.500l5.500 4.500"/>',
  invoice: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 11.500h6M9 15h3"/>',
  hr: '<path d="M12 20s-8-4.600-8-10.500C4 6.500 6 5 8.200 5c1.800 0 3.100 1 3.800 2.400C12.700 6 14 5 15.800 5 18 5 20 6.500 20 9.500 20 15.400 12 20 12 20z"/>',
  frontdesk: '<path d="M4 17c0-5 3.500-9 8-9s8 4 8 9zM3 20h18M12 8V5M10 5h4"/>',
  sales: '<circle cx="12" cy="12" r="8.500"/><circle cx="12" cy="12" r="4.500"/><circle cx="12" cy="12" r="1"/>',
  marketing: '<path d="M4 10v4h4l9 5V5l-9 5zM8 14l1.500 6h2.500M20 9.500c1.300 1.500 1.300 3.500 0 5"/>',
  reports: '<path d="M4 20h16M7 17v-5M12 17V6M17 17V9"/>',
  support: '<path d="M4 15v-3a8 8 0 0 1 16 0v3M20 17c0 2-2 3-6 3"/><path d="M4 12.500h3v5H4zM17 12.500h3v5h-3z"/>',
  legal: '<path d="M12 4v16M7 20h10M4 7h16M4 7l-2.500 6h5zM20 7l-2.500 6h5z"/>',
  it: '<path d="M4 5h16v11H4zM2 19h20M9 9l-2 2 2 2M15 9l2 2-2 2"/>',
  inventory: '<path d="M3 13h8v8H3zM13 13h8v8h-8zM8 3h8v8H8z"/>',
  operations: '<circle cx="12" cy="12" r="3.500"/><path d="M12 2.500v3.500M12 18v3.500M2.500 12H6M18 12h3.500M5.300 5.300L7.800 7.800M16.200 16.200l2.500 2.500M5.300 18.700l2.500-2.500M16.200 7.800l2.500-2.500"/>',
  procurement: '<path d="M4 8l8-4 8 4v9l-8 4-8-4zM4 8l8 4 8-4M12 12v9"/>',
  skyport: '<path d="M12 3c5 0 9 3.500 9 7.500-3-2-6-2-9 0-3-2-6-2-9 0C3 6.500 7 3 12 3zM3 10.500L12 19l9-8.500M12 10.500V19M9 21h6"/>',
};
const house = (id, color, cls) => { const e = $('span', { class: cls, html: svg(HOUSES[id] || HOUSES.townhall, 2.2) }); e.style.background = color; return e; };
const STATUS = { play: 'Playing', call: 'On a call', work: 'Working' };

export function createUI({ sim, world, root, over, app, mobile }) {
  const phone = () => innerWidth <= 720; const later = (f) => setTimeout(f, 0);
  // ---- header --------------------------------------------------------------------------------------------
  const num = {}; const stat = (k, label, btn) => $('li', {}, $(btn ? 'button' : 'div', { class: 'n', type: btn ? 'button' : undefined, onclick: btn || undefined }, (num[k] = $('b', {}, '0')), (num[k + 'L'] = $('span', {}, label))));
  const head = $('header', { class: 'head card' }, $('h1', {}, 'Agent Town'), num.demo = $('p', { class: 'demo' }, 'Demo town: activity is made up until it is connected to your workforce'),
    $('ul', { class: 'counts', 'aria-label': 'Right now' }, stat('playing', 'playing'), stat('calls', 'on calls'), stat('working', 'working'), stat('waiting', 'need you', () => showOks(true))));
  const pauseBtn = $('button', { class: 'round', type: 'button', onclick: () => app.setPaused(!app.paused) });
  const soundBtn = $('button', { class: 'round', type: 'button', onclick: () => { app.sound.set(!app.sound.on); drawSound(); if (app.sound.on) app.sound.play('chime'); } });
  function drawSound() { const on = app.sound.on; soundBtn.innerHTML = on ? I.sound : I.mute; soundBtn.setAttribute('aria-pressed', String(on)); soundBtn.setAttribute('aria-label', 'Sound'); soundBtn.title = on ? 'Sound is on' : 'Sound is off'; }
  drawSound();
  const slider = $('input', { type: 'range', min: 0, max: 24, step: 0.1, oninput: () => app.setHour(+slider.value % 24) }), clockOut = $('output', {}, '');
  const clock = $('div', { class: 'clock card' }, $('button', { class: 'round timebtn', type: 'button', html: I.sun, 'aria-label': 'Time of day', onclick: (e) => { const o = clock.classList.toggle('open'); e.currentTarget.setAttribute('aria-expanded', o); } }), pauseBtn, soundBtn, $('label', {}, $('span', { class: 'sr' }, 'Time of day'), slider, clockOut));
  const oks = $('section', { class: 'oks', 'aria-label': 'Waiting for your OK', hidden: true });
  const chips = $('ul', { class: 'chips' }), chipOf = {};
  for (const id of [...DOMAIN_ORDER, 'skyport']) { const d = DOMAINS[id] || { name: 'Skyport', color: '#4a7fd6' }, em = $('em', {}); const b = $('button', { class: 'chip', type: 'button', 'aria-pressed': 'false', onclick: () => (state.kind === 'building' && state.id === id ? close() : open('building', id)) }, house(id, d.color, 'mark'), $('span', {}, d.name), em); chipOf[id] = { b, em }; chips.append($('li', {}, b)); }
  const dock = $('nav', { class: 'dock', 'aria-label': 'Buildings' }, chips);

  // ---- the four stars: a button each, apart from the building buttons --------------------------------------
  const starBtns = $('nav', { class: 'stars card', 'aria-label': 'Your helpers' }, STARS.map((s) => { const b = $('button', { class: 'star', type: 'button', 'data-star': s.id, onclick: () => app.show('star', s.id) }, face(s.id, true), $('span', {}, s.title)); b.style.setProperty('--c', s.color); return b; }));
  const starTags = STARS.map((s) => { const e = $('div', { class: 'startag' }, s.title); e.style.setProperty('--c', s.color); over.append(e); return { s, e, w: 0, on: false }; });
  let ideasShown = false;
  function mainAction(id) {
    if (id === 'gigi') { openChat(); add('Where would you like to go? Type it, or pick one. Gigi walks there with a dotted trail.'); suggest(['Where is Finance?', 'Where is the coffee corner?', 'How do I give work?'].map((say) => ({ say }))); return; }
    if (id === 'dash') { showHall(); return; }
    if (id === 'ambrose') ideasShown = true;
    pNote.textContent = sim.starNow(id); pNote.className = 'note tell'; renderPanel();
  }

  // ---- the Outcome hall ------------------------------------------------------------------------------------
  // What has arrived, by department. The real thing opens on the company site, which checks who may see it.
  const siteLink = document.getElementById('get-help'), SITE = siteLink ? new URL(siteLink.href).origin : null;
  const hallBody = $('div', { class: 'p-body' });
  const hallCard = $('aside', { class: 'panel card hall', hidden: true, 'aria-label': 'Outcome hall' }, $('div', { class: 'p-head' }, $('h2', {}, 'Outcome'), $('button', { class: 'btn icon', type: 'button', 'aria-label': 'Close', onclick: () => { hallCard.hidden = true; }, html: I.close })), hallBody);
  function showHall() {
    close(); const items = world.outcome.items.filter((it) => it.state !== 'ready').slice(-12).reverse(), site = (path, text) => (SITE ? $('a', { class: 'btn go wide', href: SITE + path, target: '_blank', rel: 'noopener' }, text) : null);
    hallBody.replaceChildren(...[$('p', { class: 'soft' }, sim.live ? 'Finished work that has arrived.' : 'Examples for now: nothing real is connected yet.'),
      items.length ? $('ul', {}, items.map((it) => $('li', {}, $('b', {}, DOMAINS[it.from].name), ': ', it.live && /^[0-9a-f-]{36}$/.test(it.id) && SITE ? $('a', { href: `${SITE}/outcome/results/${it.id}`, target: '_blank', rel: 'noopener' }, it.title) : it.title, it.state === 'accepted' ? ' (accepted)' : ''))) : $('p', {}, 'Nothing has arrived yet.'),
      site('/outcome', 'Open Outcome on the company site')].filter(Boolean));
    hallCard.hidden = false;
  }

  // ---- side panel ------------------------------------------------------------------------------------------
  const state = { kind: null, id: null, sig: '', from: null };
  const pHead = $('div', { class: 'p-head' }), pBody = $('div', { class: 'p-body' }), pInput = $('input', { class: 'field', maxLength: 160, autocomplete: 'off', enterKeyHint: 'send' }), pNote = $('p', { class: 'note', role: 'status' });
  const pForm = $('form', { class: 'p-foot', onsubmit: (e) => { e.preventDefault(); if (state.id === 'gigi' && /^\s*(where|how)\b/i.test(pInput.value)) { const q = pInput.value; pInput.value = ''; openChat(); send(q); return; } const r = sim.assign(state.id, pInput.value); if (r.ok) pInput.value = ''; pNote.textContent = r.message; pNote.className = 'note tell'; if (r.ok && state.kind === 'building') open('agent', r.agent, r.message); } }, pInput, $('button', { class: 'btn go icon', type: 'submit', 'aria-label': 'Give this work', html: I.send }));
  const panel = $('aside', { class: 'panel card', hidden: true, 'aria-label': 'Details' }, pHead, pBody, pForm, pNote), side = $('div', { class: 'side' }, panel);
  function open(kind, id, note) {
    hallCard.hidden = true;
    if (state.kind === null) state.from = document.activeElement; const fresh = state.kind !== kind || state.id !== id; state.kind = kind; state.id = id; state.sig = ''; panel.hidden = false; if (phone()) closeChat(true); document.body.classList.toggle('sheet', phone());
    if (fresh) { pInput.value = ''; pBody.scrollTop = 0; } const name = kind === 'agent' ? sim.byId[id].def.name : DOMAINS[id]?.name || world.buildings[id]?.name || 'Skyport'; pForm.hidden = !(kind === 'agent' || DOMAINS[id]); pForm.style.display = pForm.hidden ? 'none' : '';
    pInput.placeholder = `Give ${name} something to do`; pInput.setAttribute('aria-label', pInput.placeholder); pNote.textContent = note || (pForm.hidden ? '' : 'Demo: they act it out, no real work is done.'); pNote.className = note ? 'note tell' : 'note'; panel.setAttribute('aria-label', name);
    renderPanel(); for (const k in chipOf) chipOf[k].b.setAttribute('aria-pressed', String(kind === 'building' && k === id)); app.focus(kind, id); measure();
  }
  function close() { hallCard.hidden = true; if (state.kind === null) return; state.kind = state.id = null; panel.hidden = true; document.body.classList.toggle('sheet', phone() && !chat.hidden); for (const k in chipOf) chipOf[k].b.setAttribute('aria-pressed', 'false'); app.focus(null); measure(); const f = state.from; state.from = null; if (f && f.isConnected && f !== document.body && f.id !== 'view') f.focus({ preventScroll: true }); }
  const part = (el, sig, make) => { if (el._sig === sig) return; el._sig = sig; const id = el.contains(document.activeElement) ? document.activeElement.dataset.k : null; el.replaceChildren(...make().filter(Boolean)); if (id) el.querySelector(`[data-k="${id}"]`)?.focus({ preventScroll: true }); };
  const secs = { now: $('section', { class: 'now' }), why: $('section'), next: $('section'), steps: $('section'), rel: $('section'), log: $('section'), team: $('section'), act: $('section', { class: 'act' }), extra: $('section'), files: $('section'), post: $('section') };
  const placeName = (id) => DOMAINS[id]?.name || id;
  const STATE = { off: 'not started', now: 'now', done: 'done' };
  /** What only some people have in their panel. */
  function extras(id) {
    if (id === 'boss') { const b = sim.dayBrief(); return [{ h: b.evening ? 'End-of-day brief' : 'Brief so far today' }, { p: `Done today: ${b.count}${b.count ? '' : ' so far'}.` }, b.done.length && { list: b.done }, { p: 'Planned next:' }, { list: b.next.length ? b.next : ['Nothing booked yet.'] }, !sim.live && { p: 'Made-up demo jobs.', soft: true }].filter(Boolean); }
    if (id === 'milo') return [{ h: 'Ideas board' }, { table: [['Idea', 'Owner', 'Status', 'Result'], ['Quiet Tuesday offer', 'Cleo', 'Waiting for OK', 'None yet'], ['Window poster', 'Milo', 'Drafted', 'None yet'], ['Photo of the week', 'Cleo', 'Tried', '12 more visits'], ['Door-to-door flyers', 'Milo', 'Dropped', 'Too costly']] }, { p: 'Example ideas and figures, made up for the demo.', soft: true }];
    if (id === 'ada') { const m = sim.machineStages(); return [{ h: 'Every machine has four stages' }, { table: [['Stage', 'State'], ...sim.roles.stages.map((s, i) => [`${i + 1}. ${s}`, i === 2 && m.states[i] === 'now' ? 'waiting for you' : i === 3 && m.states[i] === 'done' ? 'ready' : STATE[m.states[i]]])] }, { p: m.job ? m.job.title : 'No machine is being built right now.', soft: true }]; }
    if (id === 'bea') return [{ h: 'Where feedback goes' }, { p: 'Feedback is shared with AK, who runs this app.' }, { p: 'In this demo nothing is collected or sent.', soft: true }];
    if (id === 'gigi') return [{ h: 'Ask me' }, { p: 'Type “where is Finance?” or “how do I give work?” in the chat or below.' }];
    if (id === 'ambrose') return [ideasShown && { h: 'Example ideas' }, ideasShown && { list: IDEAS.map((i) => i[0]) }, { h: 'One idea at a time' }, { p: 'Never more than one idea waits. Dismiss it any time; no work is held up.' }].filter(Boolean);
    if (id === 'fern') return [{ h: 'How filing works' }, { p: 'Looks inside, then takes the file to the right building. Asks you when unsure. Nothing moves to another department until you accept.' }];
    if (id === 'pip') { const open = sim.roles.parcels.slice(-5).reverse(); return [{ h: 'Parcels' }, open.length ? { table: [['From', 'To', 'State'], ...open.map((p) => [placeName(p.from), placeName(p.to), p.state])] } : { p: 'No parcels right now.' }]; }
    return null;
  }
  function renderPanel() {
    if (!state.kind) return; const closeBtn = () => $('button', { class: 'round', type: 'button', 'aria-label': 'Close', html: I.close, onclick: close, 'data-k': 'x' });
    if (state.kind === 'agent') {
      const b = sim.brief(state.id), pill = $('span', { class: `pill ${b.status}` }, STATUS[b.status]);
      part(pHead, b.id + b.status, () => [face(b.id), $('div', {}, $('h2', {}, b.name), $('p', {}, `${b.title}, ${DOMAINS[b.home].name} `), $('p', {}, pill, ' ', b.planned && $('span', { class: 'pill plan' }, 'Planned'), b.written && $('span', { class: 'pill plan' }, b.onSite ? 'Connected, not tried with a real model' : 'Written, not connected yet'))), closeBtn()]);
      if (state.sig !== 'agent') { state.sig = 'agent'; pBody.replaceChildren(secs.act, secs.now, secs.why, secs.next, secs.extra, secs.steps, secs.rel, secs.log); }
      const star = STARS.find((s) => s.id === b.id); secs.act.hidden = !star; part(secs.act, b.id, () => (star ? [$('button', { class: 'btn go wide', type: 'button', 'data-k': 'act', onclick: () => mainAction(star.id) }, star.action), $('p', { class: 'soft' }, 'Examples for now: nothing real is connected yet.')] : []));
      const x = extras(b.id); secs.extra.hidden = !x; part(secs.extra, b.id + JSON.stringify(x), () => (x ? x.map((e) => (e.h ? $('h3', {}, e.h) : e.list ? $('ul', { class: 'log' }, e.list.map((l) => $('li', {}, l))) : e.table ? $('table', { class: 'mini-table' }, $('thead', {}, $('tr', {}, e.table[0].map((c) => $('th', { scope: 'col' }, c)))), $('tbody', {}, e.table.slice(1).map((r) => $('tr', {}, r.map((c) => $('td', {}, c)))))) : $('p', { class: e.soft ? 'soft' : '' }, e.p))) : []));
      part(secs.now, b.now + (b.progress !== null), () => [$('h3', {}, 'Right now'), $('p', {}, b.now), b.progress !== null && $('div', { class: 'meter' }, $('i'))]); const m = secs.now.querySelector('.meter i'); if (m && b.progress !== null) m.style.width = `${Math.round(b.progress * 100)}%`;
      part(secs.why, b.why, () => [$('h3', {}, 'Why'), $('p', {}, b.why)]); part(secs.next, b.next + b.inbox.join(), () => [$('h3', {}, 'What is next'), $('p', {}, b.next)]);
      secs.steps.hidden = !b.job; part(secs.steps, JSON.stringify(b.job), () => (b.job ? [$('h3', {}, b.job.title), $('ol', { class: 'steps' }, b.job.steps.map((s) => $('li', { class: s.state }, $('span', { class: 'dot', html: s.state === 'done' ? I.tick : s.state === 'declined' ? I.close : '' }), $('div', {}, $('b', {}, s.label), $('small', {}, `${s.name}, ${s.state === 'done' ? 'done' : s.state === 'now' ? (s.agent ? 'now' : 'waiting for you') : s.state === 'declined' ? 'stopped' : 'next'}`)))))] : []));
      secs.rel.hidden = !b.connected.length; part(secs.rel, JSON.stringify(b.connected), () => [$('h3', {}, 'Connected to'), $('div', { class: 'links' }, b.connected.map((c) => $('button', { class: 'link', type: 'button', 'data-k': c.id, onclick: () => open('agent', c.id) }, face(c.id, true), $('span', {}, $('b', {}, c.name), $('small', {}, c.how)))))]);
      const openLog = secs.log.querySelector('details')?.open ?? true; part(secs.log, b.id + JSON.stringify(b.log.map((l) => l.text)), () => [$('details', { open: openLog }, $('summary', { 'data-k': 'log' }, `What ${b.name} did`), b.log.length ? $('ul', { class: 'log' }, b.log.map((l) => $('li', {}, l.text))) : $('p', { class: 'log' }, `${b.does} Nothing done yet today, only games.`))]);
    } else {
      const d = DOMAINS[state.id], team = d ? sim.agents.filter((a) => a.def.home === d.id) : [];
      part(pHead, 'b' + state.id, () => [house(state.id, d?.color || '#4a7fd6', 'face house'), $('div', {}, $('h2', {}, d?.name || 'Skyport'), $('p', {}, d ? `${team.length} ${team.length === 1 ? 'agent' : 'agents'}` : 'Jetpacks, gliders and cars'), d?.planned && $('p', {}, $('span', { class: 'pill plan' }, 'Planned'))), closeBtn()]);
      if (state.sig !== 'b' + state.id) { state.sig = 'b' + state.id; pBody.replaceChildren(secs.why, secs.files, secs.post, secs.team); }
      const files = [...(sim.roles.filed[state.id] || []).map((n) => [n, 'filed just now']), ...(FILES[state.id] || []).map((n) => [n, ''])].slice(0, 5);
      part(secs.files, state.id + JSON.stringify(files), () => [$('h3', {}, 'Files ', $('span', { class: 'pill plan' }, sim.live ? 'names only' : 'example files')), $('ul', { class: 'files' }, files.map(([n, when]) => $('li', {}, $('span', { html: I.file }), $('span', {}, n), when && $('small', {}, when)))), $('p', { class: 'soft' }, 'Real files come with the login step.')]);
      const post = world.buildings[state.id]?.post, here = post ? sim.roles.parcels.filter((p) => p.where === state.id) : []; secs.post.hidden = !post;
      part(secs.post, state.id + here.map((p) => p.id + p.state).join(), () => (post ? [$('h3', {}, 'Courier post'), here.length ? $('ul', { class: 'files' }, here.slice(0, 6).map((p) => $('li', {}, $('span', { class: `dot-p ${p.state}` }), $('span', {}, `${p.title}, ${p.state === 'returned' ? `returned by ${placeName(p.to)}` : p.where === p.from ? `for ${placeName(p.to)}` : `from ${placeName(p.from)}`}`), $('small', {}, p.state)))) : $('p', { class: 'soft' }, 'No parcels on the shelf.')] : []));
      part(secs.why, 'b' + state.id, () => [$('p', {}, d ? d.blurb + (d.planned ? ' No real agent works here yet.' : '') : 'Anyone can borrow a jetpack or a glider here. Please bring it back.')]);
      part(secs.team, state.id + team.map((a) => a.label + sim.status(a) + (a.job?.id || '')).join(), () => team.map((a) => $('button', { class: 'row', type: 'button', 'data-k': a.id, onclick: () => open('agent', a.id) }, face(a.id, true), $('div', {}, $('b', {}, a.def.name), $('small', {}, a.job ? `${a.label[0].toUpperCase()}${a.label.slice(1)}` : a.def.title)), $('span', { class: `pill ${sim.status(a)}` }, STATUS[sim.status(a)]))));
    }
  }

  // ---- waiting for your OK ------------------------------------------------------------------------------------
  let okSig = null, okOpen = null;
  function showOks(on) { const w = sim.waiting(); if (!w.length) return; if (phone()) { close(); closeChat(true); } else close(); oks.classList.toggle('open', on); measure(); later(focusOk); }
  // the first button that can actually be seen: "OK, go ahead" when the card is open, "Look" when it is folded
  const focusOk = () => [...oks.querySelectorAll('.go, button')].find((b) => b.offsetParent)?.focus({ preventScroll: true });
  function renderOks() {
    const w = sim.waiting(); if (okOpen && !w.some((j) => j.id === okOpen)) okOpen = null; if (!okOpen && w.length) okOpen = w[0].id; const sig = w.map((j) => j.id).join() + okOpen; if (sig === okSig) return; okSig = sig; oks.hidden = !w.length; if (!w.length) oks.classList.remove('open');
    const had = oks.contains(document.activeElement);
    oks.replaceChildren(...[...w].sort((a, b) => (b.id === okOpen) - (a.id === okOpen)).map((j) => { const by = j.heldBy && sim.byId[j.heldBy], label = j.needsOk || j.title; const more = () => { if (!phone()) close(); okOpen = j.id; oks.classList.add('open'); okSig = null; renderOks(); oks.querySelector('.ok .go')?.focus({ preventScroll: true }); measure(); };
      return $('article', { class: 'ok card' + (j.id === okOpen ? '' : ' min') }, $('div', { class: 'mini' }, $('span', {}, j.tip ? `Idea: ${label}` : label), $('button', { class: 'btn', type: 'button', onclick: more, 'aria-label': `Look at: ${label}` }, 'Look')),
        j.question ? $('div', { class: 'big' }, $('h2', {}, j.title), $('p', { class: 'by' }, `A question${by ? ` from ${by.def.name}` : ''}.${j.demo ? ' Demo: the file is made up.' : ''}`), j.question.text && $('blockquote', {}, j.question.text),
          $('div', { class: 'acts wrap' }, j.question.choices.map((c, i) => $('button', { class: 'btn' + (i ? '' : ' go'), type: 'button', onclick: () => { sim.answerQuestion(j.id, c.id); renderOks(); } }, c.name)), $('button', { class: 'btn', type: 'button', onclick: () => { sim.decline(j.id); renderOks(); } }, 'Not now')))
        : j.tip ? $('div', { class: 'big' }, $('h2', {}, j.title), $('p', { class: 'by' }, `One idea from ${by ? by.def.name : 'the Advisor'}. Nothing happens unless you want it.`), $('blockquote', {}, j.tip),
          $('div', { class: 'acts' }, $('button', { class: 'btn go', type: 'button', onclick: () => { sim.decline(j.id); renderOks(); } }, 'Dismiss'), by && $('button', { class: 'btn', type: 'button', onclick: () => open('agent', by.id) }, `Show ${by.def.name}`)))
        : $('div', { class: 'big' }, $('h2', {}, `${j.needsOk}?`), $('p', { class: 'by' }, `Waiting for your OK${by ? `. Prepared by ${by.def.name}` : ''}.${j.demo ? ' Demo: nothing is really sent.' : ''}`), j.preview && $('blockquote', {}, j.preview),
          $('div', { class: 'acts' }, $('button', { class: 'btn go', type: 'button', onclick: () => { sim.approve(j.id); renderOks(); const id = j.steps[j.steps.length - 1].agent; if (id && !phone()) open('agent', id); } }, 'OK, go ahead'), $('button', { class: 'btn', type: 'button', onclick: () => { sim.decline(j.id); renderOks(); } }, 'Not now'), by && $('button', { class: 'btn icon', type: 'button', 'aria-label': `Show ${by.def.name}`, html: I.eye, onclick: () => open('agent', by.id) })))); }));
    if (had) focusOk(); measure();
  }

  // ---- chat -------------------------------------------------------------------------------------------------------
  const msgs = $('div', { class: 'msgs', role: 'log', 'aria-label': 'Conversation' }), cInput = $('input', { class: 'field', maxLength: 300, autocomplete: 'off', placeholder: 'Ask or give someone work', 'aria-label': 'Message to the town', enterKeyHint: 'send' });
  const chat = $('section', { class: 'chat card', hidden: true, 'aria-label': 'Talk to the town' }, $('div', { class: 'p-head' }, $('div', {}, $('h2', {}, 'Ask the town'), $('p', {}, 'Everyone listens in')), $('button', { class: 'round', type: 'button', 'aria-label': 'Close chat', html: I.close, onclick: () => closeChat() })), msgs, $('form', { onsubmit: (e) => { e.preventDefault(); const v = cInput.value; cInput.value = ''; send(v); } }, cInput, $('button', { class: 'btn go icon', type: 'submit', 'aria-label': 'Send', html: I.send })));
  const ask = $('button', { class: 'btn ask', type: 'button', html: I.chat, onclick: () => openChat() }); ask.append('Ask the town');
  const add = (text, me) => { const e = $('div', { class: 'msg' + (me ? ' me' : '') }, text); msgs.append(e); while (msgs.children.length > 60) msgs.firstChild.remove(); msgs.scrollTop = 1e6; return e; };
  const suggest = (l) => { if (!l?.length) return; msgs.append($('div', { class: 'sug' }, l.map((c) => $('button', { class: 'btn', type: 'button', onclick: () => { if (c.say) send(c.say); else if (c.show) app.show(...c.show); else if (c.assign) { const r = sim.assign(...c.assign); add(r.message); } } }, c.label || c.say)))); msgs.scrollTop = 1e6; };
  function openChat() { if (phone()) close(); chat.hidden = false; ask.style.display = 'none'; document.body.classList.toggle('sheet', phone()); if (!msgs.children.length) { add('Hello! Ask me who is doing what, or give someone work.'); suggest(['Who is working?', 'What is Sales doing?', 'Ask Finance to check cash flow', 'Call everyone to the stage', 'Make it night'].map((say) => ({ say }))); } cInput.focus({ preventScroll: true }); measure(); }
  function closeChat(quiet) { if (chat.hidden) return; chat.hidden = true; ask.style.display = ''; document.body.classList.toggle('sheet', phone() && !!state.kind); if (!quiet) ask.focus({ preventScroll: true }); measure(); }
  let asking = false;
  async function send(text) {
    text = text.trim(); if (!text) return; add(text, true); const r = answer(text, app); if (r) { add(r.text); suggest(r.chips); return; }
    if (!app.sample || asking) { add(FALLBACK); return; }
    asking = true; const wait = add('Let me think…'); try { const s = await askSample(app.sample, text, sim); wait.textContent = s ? s.text : FALLBACK; if (s) suggest(s.chips); } catch (e) { wait.textContent = e?.code === 'rate_limited' || /limit/i.test(e?.message || '') ? 'Too many questions at once for me. Try again in a little while, or ask who is working.' : FALLBACK; } asking = false; msgs.scrollTop = 1e6;
  }

  side.append(hallCard); root.append(head, starBtns, clock, oks, ask, dock, side, chat);
  addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; if (clock.classList.contains('open')) clock.classList.remove('open'); else if (!chat.hidden && (chat.contains(document.activeElement) || !state.kind)) closeChat(); else if (state.kind) close(); else if (oks.classList.contains('open')) { oks.classList.remove('open'); oks.querySelector('.mini button')?.focus(); measure(); } });

  // ---- bubbles --------------------------------------------------------------------------------------------------------
  const MAXB = () => (phone() ? 4 : 7), pool = [], bars = [], v = new Vector3();
  for (let i = 0; i < 9; i++) { const f = $('i'), el = $('div', { class: 'bar' }, f); over.append(el); bars.push({ el, f, on: false }); }
  for (let i = 0; i < 7; i++) { const name = $('b'), text = $('span'), tail = $('i'), line = $('u'), el = $('div', { class: 'bub' }, name, text, line, tail); over.append(el); pool.push({ el, name, text, tail, line, a: null, say: null, w: 0, h: 0, x: 0, y: 0, ox: 0, oy: 0, k: 0, fresh: true, show: false }); }
  const tag = $('div', { class: 'tag' }); over.append(tag); let tagFor = null;
  let W = innerWidth, H = innerHeight, blocks = [];
  function measure() { later(() => { W = innerWidth; H = innerHeight; document.documentElement.style.setProperty('--stars-top', head.getBoundingClientRect().bottom + 8 + 'px'); document.documentElement.style.setProperty('--head-h', starBtns.getBoundingClientRect().bottom - 8 + 'px'); document.documentElement.style.setProperty('--oks-top', clock.getBoundingClientRect().bottom + 8 + 'px'); document.documentElement.style.setProperty('--chat-top', starBtns.getBoundingClientRect().bottom + 10 + 'px'); document.body.classList.toggle('chatting', !chat.hidden); blocks = [head, starBtns, clock, panel, chat, oks, ask, chips].filter((e) => e.offsetParent !== null || getComputedStyle(e).position === 'fixed').filter((e) => !e.hidden && !(e === chips && document.body.classList.contains('sheet'))).map((e) => { const r = e.getBoundingClientRect(); return { x0: r.left - 4, y0: r.top - 4, x1: r.right + 4, y1: r.bottom + 4 }; }).filter((r) => r.x1 - r.x0 > 10); }); }
  addEventListener('resize', measure); measure();
  const KIND = { you: 60, 'you-reply': 50, phone: 30, talk: 14, thought: 9, soft: 5 };
  const screen = (a) => { a.person.headWorld(v); v.y += 0.35; v.project(world.camera); a.sx = (v.x + 1) / 2 * W; a.sy = (1 - v.y) / 2 * H; a.on = v.z < 1 && a.sx > 6 && a.sx < W - 6 && a.sy > 20 && a.sy < H - 10; if (a.on) for (const r of blocks) if (a.sx > r.x0 && a.sx < r.x1 && a.sy > r.y0 && a.sy < r.y1) { a.on = false; break; } };
  const boxes = []; const hits = (x0, y0, x1, y1, n, from = 0) => { for (let i = from; i < n; i++) { const r = boxes[i]; if (x0 < r[2] && x1 > r[0] && y0 < r[3] && y1 > r[1]) return true; } for (const r of blocks) if (x0 < r.x1 && x1 > r.x0 && y0 < r.y1 && y1 > r.y0) return true; return false; };
  // Short stems only: to one side or the other first, a little higher only if both are taken.
  const TRY = [[0, 0], [-0.34, 0], [0.34, 0], [-0.44, 0.55], [0.44, 0.55], [0, 0.8], [-0.44, 1.1], [0.44, 1.1]];
  const head_ = (a) => a.def.role === 'boss' && a.say.kind === 'phone';
  function frame(dt) {
    const chosen = state.kind === 'agent' ? sim.byId[state.id] : null; for (const a of sim.agents) if (a.say || a === chosen || a === app.hover || a.step || a.def.star) screen(a);
    for (const p of pool) if (p.a && (p.a.say !== p.say || !p.a.on)) { p.a = null; p.say = null; p.el.classList.remove('on'); p.idle = 0.18; } else if (!p.a) p.idle -= dt;
    let used = 0; for (const p of pool) if (p.a) used++;
    if (used < MAXB()) {
      let best = null, bs = -1; for (const a of sim.agents) { if (!a.say || !a.on || pool.some((p) => p.a === a)) continue; const cx = a.sx / W - 0.5, cy = a.sy / H - 0.5; const s = KIND[a.say.kind] + (a === chosen ? 100 : 0) + (a.call?.job ? 12 : 0) + (a.call && a.call.from?.def.role === 'boss' ? 18 : 0) + (pool.some((p) => p.a && p.a.call && p.a.call === a.call) ? 6 : 0) - Math.hypot(cx, cy) * 14 - used * (a.say.kind === 'soft' || a.say.kind === 'talk' ? 2.5 : 0); if (a.say.until - sim.time > 0.5 && s > bs && s > 0) { bs = s; best = a; } }
      const p = best && pool.find((q) => !q.a && !(q.idle > 0)); if (p) { p.a = best; p.say = best.say; const k = best.say.kind; p.el.className = `bub ${k}`; p.name.style.color = shade(DOMAINS[best.def.home].color); p.name.innerHTML = k === 'phone' || k === 'you' ? I.phone : ''; p.name.append(k === 'you' ? 'You' : best.def.role === 'boss' ? `${best.def.name}, the boss` : best.def.name); p.name.style.display = k === 'soft' || k === 'thought' ? 'none' : ''; p.text.textContent = best.say.text; p.w = p.el.offsetWidth; p.h = p.el.offsetHeight; p.fresh = true; p.k = 0; }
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
    let b = 0; for (const a of sim.agents) if (a.step && a.desk && a.on && b < bars.length && !order.some((p) => p.a === a && p.show)) { const q = bars[b++]; if (!q.on) { q.on = true; q.el.classList.add('on'); } q.el.style.transform = `translate3d(${(a.sx - 23).toFixed(1)}px,${(a.sy - 14).toFixed(1)}px,0)`; q.f.style.transform = `scaleX(${a.step.progress.toFixed(3)})`; }
    for (; b < bars.length; b++) if (bars[b].on) { bars[b].on = false; bars[b].el.classList.remove('on'); }
    const t = app.hover && !app.hover.def.star ? app.hover : chosen && !chosen.def.star ? chosen : null, show = t && t.on && !order.some((p) => p.a === t && p.show); if (t && tagFor !== t) { tagFor = t; tag.textContent = t.def.name; tag._w = tag.offsetWidth; } tag.classList.toggle('on', !!show); if (show) tag.style.transform = `translate3d(${(t.sx - tag._w / 2).toFixed(1)}px,${(t.sy - (t.step && t.desk ? 42 : 28)).toFixed(1)}px,0)`;
  }
  function shade(hex) { const c = parseInt(hex.slice(1), 16); return `rgb(${[16, 8, 0].map((s) => Math.round(((c >> s) & 255) * 0.62)).join()})`; }

  // ---- twice a second is plenty for the words ----------------------------------------------------------------------------
  let tick = 0;
  function slow(force) {
    const s = sim.stats(); for (const k of ['playing', 'calls', 'working', 'waiting']) if (num[k].textContent !== String(s[k])) num[k].textContent = s[k];
    const l = phone() ? 'for you' : 'need you'; if (num.waitingL.textContent !== l) num.waitingL.textContent = l; num.waiting.parentNode.classList.toggle('hot', s.waiting > 0);
    if (s.live && num.demo.dataset.live !== '1') { num.demo.dataset.live = '1'; num.demo.textContent = 'Connected: this is your workforce, live'; }
    const c = {}; for (const a of sim.agents) if (a.job) c[a.def.home] = (c[a.def.home] || 0) + 1; for (const id in chipOf) { const x = c[id] ? String(c[id]) : ''; if (chipOf[id].em.textContent !== x) { chipOf[id].em.textContent = x; chipOf[id].em.title = x ? `${x} working` : ''; } }
    renderOks(); renderPanel();
  }
  function setPaused(p) { pauseBtn.innerHTML = p ? I.play : I.pause; pauseBtn.setAttribute('aria-label', p ? 'Resume the town' : 'Pause the town'); } setPaused(false);
  function setHour(h) { if (document.activeElement !== slider || !slider.matches(':active')) slider.value = h; const m = Math.floor(h * 60 / 10) * 10, t = `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; if (clockOut.textContent !== t) { clockOut.textContent = t; slider.setAttribute('aria-valuetext', t); } }
  function update(dt) { tick -= dt; if (tick <= 0) { tick = 0.4; slow(); } frame(dt); }
  // Where the middle of the free part of the screen is, so the one you follow is never under a card.
  function centre() { if (phone()) return { x: 0, y: document.body.classList.contains('sheet') ? 0.2 : 0 }; const r = !panel.hidden ? 190 : 0, l = !chat.hidden ? 190 : 0; return { x: (l - r) / W, y: 0 }; }
  return { update, slow, open, close, hall: showHall, openChat, closeChat, send, showOks, setPaused, setHour, measure, centre, state, get chatOpen() { return !chat.hidden; } };
}
