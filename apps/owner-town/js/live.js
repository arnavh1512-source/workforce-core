// The screen of the owner's town in the console (ADR-0084). It only reads: every company, number and name comes from
// the console's feed, and every action is an ordinary link to the page that does it, with that page's own checks and
// "confirm it is you". All words from the feed are written as text, never as HTML.
import { createDock } from './dock.js';
import { createBoards } from './boards.js';
import { PALETTE, PLANS } from './layout.js';
import { cardsOf, diffEvents, memoryOf, signOf } from './feed-events.js';
import { PATHS } from '../../town/js/icons.js';

const EVERY = 17_000, HIDDEN = 60_000, SEEN = 'ownerTown.seen';
/** One reading: `{ feed }`, `{ out: true }` when the owner is signed out, or `{ down: true }`. */
export async function readFeed() {
  try {
    // signed out, the console sends every page to its sign-in: that is not followed, only noticed
    const r = await fetch('/town/feed', { credentials: 'same-origin', cache: 'no-store', redirect: 'manual' });
    if (r.type === 'opaqueredirect' || r.status === 401) return { out: true };
    return r.ok ? { feed: await r.json() } : { down: true };
  } catch { return { down: true }; }
}

const $ = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const k in props) { const v = props[k]; if (v === undefined || v === null || v === false) continue; if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'html') e.innerHTML = v; else if (k in e && k !== 'list' && k !== 'form') e[k] = v; else e.setAttribute(k, v === true ? '' : v); }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
};
/** Our own drawings only: nothing from the feed goes in here. */
const svg = (d, w = 2.4) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const icon = (d, w) => { const s = $('span', { class: 'ic' }); s.innerHTML = svg(d, w); return s; };
const OWN_PATHS = {
  map: '<path d="M4 6l5-2 6 2 5-2v14l-5 2-6-2-5 2zM9 4v14M15 6v14"/>', list: '<path d="M9 6h11M9 12h11M9 18h11M4 6h1M4 12h1M4 18h1"/>', more: '<path d="M5 12h1M11.5 12h1M18 12h1"/>', menu: '<path d="M4 7h16M4 12h16M4 17h16"/>',
  company: '<path d="M4 20V8l8-5 8 5v12zM9 20v-5h6v5M8 11h2M14 11h2"/>', office: '<path d="M4 7h16v11H4zM4 7l8 6 8-6"/>', hall: '<path d="M3 10l9-6 9 6M6 10v9h12v-9M10 19v-5h4v5"/>', coin: '<circle cx="12" cy="12" r="9"/><path d="M8.5 7.5h7M8.5 10.5h7M10 7.5c5 0 5 6 0 6H8.5l5.5 4.5"/>',
  tower: '<path d="M7 21l2-13h6l2 13M8 8l4-6 4 6M12 12v3"/>', desk: '<path d="M4 15v-3a8 8 0 0 1 16 0v3M4 12.5h3v5H4zM17 12.5h3v5h-3z"/>',
};
/** The houses of the owner's own town: what each is for. `who` is the character who keeps it. */
const HOUSES = {
  feedback: { name: 'Feedback', title: 'Feedback house', who: 'feedback', icon: 'office', color: '#5a3aa8' },
  trainer: { name: 'Trainer', title: 'Trainer hall', who: 'trainer', icon: 'hall', color: '#3f5c8c' },
  pay: { name: 'Payments', title: 'Payments', who: 'pay', icon: 'coin', color: '#b88200' },
  owner: { name: 'You', title: 'Your tower', who: 'owner', icon: 'tower', color: '#e0214f' },
  help: { name: 'Help desk', title: 'Help desk', who: null, icon: 'desk', color: '#1f7d5c' },
};
// each department's mark and its colour on the console's pages
const DEPARTMENT = { hr: ['hr', '#ef6f91'], finance: ['finance', '#2f9e78'], sales: ['sales', '#ff7a3d'], customer_support: ['support', '#4f9d2d'], legal: ['legal', '#a23b62'], it: ['it', '#4f5b93'], procurement: ['procurement', '#a8702c'], marketing: ['marketing', '#a65fd4'], invoices: ['invoice', '#3f86e0'], reports: ['reports', '#2aa3b8'], front_desk: ['frontdesk', '#e0a21f'], inventory: ['inventory', '#0f8478'], operations: ['operations', '#4d5b6e'] };
const some = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const day = (d) => (d ? new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(new Date(d)) : 'never');
const stars = (n) => `${'★'.repeat(n)}${'☆'.repeat(5 - n)} ${n} of 5`;
const memory = (value) => { try { if (value === undefined) return JSON.parse(sessionStorage.getItem(SEEN)); if (value === null) sessionStorage.removeItem(SEEN); else sessionStorage.setItem(SEEN, JSON.stringify(value)); } catch { /* no storage: nothing springs up again */ } return null; };

export function createUI({ sim, world, root, over, app, first }) {
  const phone = () => innerWidth <= 720, later = (f) => setTimeout(f, 0);
  let feed = null, stopped = false, seen = memory();
  const company = (id) => feed?.companies.find((c) => c.id === id);
  const nameOf = (id) => company(id)?.name ?? id;
  const houseMark = (k, cls = 'mark') => { const e = $('span', { class: cls }, icon(OWN_PATHS[HOUSES[k]?.icon] || OWN_PATHS.company, 2.2)); e.style.background = HOUSES[k]?.color || '#4a3f7a'; return e; };
  const signPill = (c) => { const s = signOf(c); return $('span', { class: `sign ${s.cls}` }, $('i', { 'aria-hidden': 'true' }, s.mark), s.word); };
  const face = (k) => $('span', { class: 'face s' }, app.face(k));

  // ---- the header: the console's own links (made by the server), and four numbers -------------------------------
  const site = document.querySelector('header.site'), num = {};
  const stat = (k, label, fn) => $('li', {}, $(fn ? 'button' : 'div', { class: 'n', type: fn ? 'button' : undefined, onclick: fn }, (num[k] = $('b', {}, '0')), $('span', {}, label)));
  const counts = $('ul', { class: 'counts', 'aria-label': 'Right now' }, stat('companies', 'companies', () => show('list')), stat('needs', 'need you', () => show('list')), stat('letters', 'new feedback', () => show('place', 'feedback')), stat('waiting', 'for you', () => show('place', 'owner')));
  const head = $('div', { class: 'head card' }, site.querySelector('h1'), counts, site.querySelector('nav'));
  const addLink = head.querySelector('.add-co');
  site.remove();

  // ---- time of day, pause, sound --------------------------------------------------------------------------------
  const pauseBtn = $('button', { class: 'round', type: 'button', onclick: () => app.setPaused(!app.paused) });
  const soundBtn = $('button', { class: 'round', type: 'button', 'aria-label': 'Sound', onclick: () => { app.sound.set(!app.sound.on); drawSound(); if (app.sound.on) app.sound.play('chime'); } });
  function drawSound() { const on = app.sound.on; soundBtn.replaceChildren(icon(on ? PATHS.sound : PATHS.mute)); soundBtn.setAttribute('aria-pressed', String(on)); soundBtn.title = on ? 'Sound is on' : 'Sound is off'; }
  drawSound();
  const slider = $('input', { type: 'range', min: 0, max: 24, step: 0.1, oninput: () => app.setHour(+slider.value % 24) }), clockOut = $('output', {}, '');
  const clock = $('div', { class: 'clock card' }, $('button', { class: 'round timebtn', type: 'button', 'aria-label': 'Time of day', onclick: (e) => { const o = clock.classList.toggle('open'); e.currentTarget.setAttribute('aria-expanded', o); } }, icon(PATHS.sun)), pauseBtn, soundBtn, $('label', {}, $('span', { class: 'sr' }, 'Time of day'), slider, clockOut));
  const starBtns = $('nav', { class: 'stars card', 'aria-label': 'Your characters' }, ['owner', 'trainer', 'feedback', 'companion', 'pay'].map((k) => {
    const b = $('button', { class: 'star', type: 'button', 'data-star': k, onclick: () => (k === 'companion' ? show('agent', k) : show('place', k)) }, face(k), $('span', {}, sim.heroes[k].name)); b.style.setProperty('--c', sim.heroes[k].color); return b;
  }));

  // ---- the bottom row: the houses, then the companies ------------------------------------------------------------
  const state = { kind: null, id: null, sig: '', from: null };
  const items = () => (feed?.companies || []).map((c, order) => ({
    id: c.id, name: c.name, color: PALETTE[order % PALETTE.length], count: c.feedback + c.help, order, sign: signOf(c),
    needs: c.health === 'needs' || c.health === 'noadmin' ? 1 : 0, state: `${signOf(c).word}${c.help ? `, ${some(c.help, 'help message')}` : ''}${c.feedback ? `, ${some(c.feedback, 'new feedback message')}` : ''}`,
  }));
  const toggle = (kind, id) => (state.kind === kind && state.id === id ? close() : show(kind, id, true));
  const dock = createDock({ $, items, icons: { company: svg(OWN_PATHS.company), more: svg(OWN_PATHS.more, 4), menu: svg(OWN_PATHS.menu, 2.8) }, keys: Object.keys(HOUSES), onCompany: (id) => toggle('company', id), onChange: () => measure(),
    fixed: [...Object.entries(HOUSES).map(([k, h]) => ({ key: k, name: h.name, icon: svg(OWN_PATHS[h.icon]), color: h.color, fn: () => toggle('place', k) })),
      { key: 'map', name: 'Whole town', icon: svg(OWN_PATHS.map), color: '#4a3f7a', fn: () => app.whole() }, { key: 'list', name: 'List', icon: svg(OWN_PATHS.list, 2.8), color: '#4a3f7a', fn: () => show('list', undefined, true) }] });
  dock.el.setAttribute('aria-label', 'Buildings');

  // ---- what waits for the owner: links, never buttons that act --------------------------------------------------
  const needs = $('nav', { class: 'needs', 'aria-label': 'Waiting for you' });
  const column = $('div', { class: 'column' }, needs);
  const welcome = $('section', { class: 'welcome card', hidden: true, 'aria-label': 'Your first company' }, $('h2', {}, 'Your town is ready'), $('p', {}, 'No company lives here yet. The first one you add gets the first house.'), $('a', { class: 'btn go', href: '/companies#add' }, 'Add your first company'));
  const banner = $('div', { class: 'banner', role: 'status' });
  const notices = document.getElementById('notices');
  let noticeSig = null;
  function drawNotices() {
    const n = feed.notices, sig = JSON.stringify(n); if (sig === noticeSig) return; noticeSig = sig;
    notices.replaceChildren(...[
      n.stopped && $('p', { class: 'warn' }, 'Agents are stopped. ', $('a', { href: '/stop' }, 'The stop switch')),
      n.backups && $('p', { class: 'warn' }, 'Backups need you. ', $('a', { href: '/backups' }, 'See the Backups page')),
    ].filter(Boolean));
  }

  // ---- the panel: counts and links ------------------------------------------------------------------------------
  const pHead = $('div', { class: 'p-head' }), pBody = $('div', { class: 'p-body' }), panel = $('aside', { class: 'panel card', hidden: true, 'aria-label': 'Details' }, pHead, pBody), side = $('div', { class: 'side' }, panel);
  const link = (href, text, cls = 'btn') => $('a', { class: cls, href }, text);
  const links = (...l) => $('p', { class: 'links' }, l);
  const tiles = (pairs) => $('dl', { class: 'tiles' }, pairs.map(([n, label]) => $('div', { class: n ? 'has' : '' }, $('dt', {}, label), $('dd', {}, String(n)))));
  const list = (title, rows, empty) => $('section', {}, $('h3', {}, title), rows.length ? $('ul', { class: 'rows' }, rows) : $('p', { class: 'soft' }, empty));
  const row = (main, note, tag) => $('li', {}, $('div', {}, main, note && $('small', {}, note)), tag);
  const pill = (text, cls = '') => $('span', { class: `pill ${cls}` }, text);
  const open = (id) => $('button', { class: 'plain', type: 'button', 'data-k': 'open-' + id, onclick: () => show('company', id, true) }, nameOf(id));
  const departments = (c) => $('ul', { class: 'deps' }, c.departments.map((d) => { const [mark, color] = DEPARTMENT[d.slug] || ['townhall', '#596578']; const m = $('span', { class: 'mark' }, icon(PATHS[mark] || PATHS.townhall, 2.2)); m.style.background = color; return $('li', {}, m, $('span', {}, d.name)); }));

  function companyView(id) {
    const c = company(id); if (!c) return null;
    const mark = $('span', { class: 'face house' }, icon(OWN_PATHS.company, 2.2)); mark.style.background = PALETTE[feed.companies.indexOf(c) % PALETTE.length];
    return { title: c.name, sub: c.why, mark, body: [
      $('p', { class: 'state' }, signPill(c), c.test ? pill('Your test company') : null),
      $('section', {}, $('h3', {}, 'Work, last 30 days'), tiles([[c.work.asked, 'asked'], [c.work.finished, 'finished'], [c.work.failed, 'failed'], [c.work.waiting, 'waiting']])),
      links(link(`/companies/${c.id}`, 'Open its page', 'btn go'), link('/owner', c.feedback ? `Its feedback (${c.feedback} new)` : 'Its feedback'), link('/help', c.help ? `Its help messages (${c.help} waiting)` : 'Help messages')),
      $('dl', { class: 'facts' }, $('dt', {}, 'Last used'), $('dd', {}, day(c.lastUsed)), $('dt', {}, 'AI key'), $('dd', {}, c.aiKey), $('dt', {}, 'Help waiting'), $('dd', {}, String(c.help)), $('dt', {}, 'New feedback'), $('dd', {}, String(c.feedback))),
      $('section', {}, $('h3', {}, 'Departments'), departments(c)),
      !sim.byId(c.id) && $('p', { class: 'soft' }, 'The town has no free plot for this company: it is in the list and on the Companies page.'),
    ] };
  }
  const VIEWS = {
    feedback: () => ({ sub: feed.feedback.new ? `${some(feed.feedback.new, 'new message')} to check.` : 'Nothing new to check.', body: [
      tiles([[feed.feedback.new, 'new'], [feed.feedback.checked, 'checked'], [feed.feedback.unclear, 'unclear']]),
      links(link('/owner', 'Open Feedback review', 'btn go')),
      feed.feedback.reviewDue && $('p', { class: 'soft' }, 'A weekly review is due.'),
      list('Not checked yet', feed.letters.slice(0, 12).map((l) => row(open(l.company), `${stars(l.stars)} · ${l.topic} · ${day(l.date)}`)), 'No new feedback.'),
    ] }),
    trainer: () => ({ sub: feed.trainer.queued ? `${some(feed.trainer.queued, 'lesson')} queued.` : 'No lesson is queued.', body: [
      tiles([[feed.trainer.queued, 'approved, queued'], [feed.trainer.cancelled, 'cancelled'], [feed.review.length, 'to decide']]),
      links(link('/owner', 'Open Feedback review', 'btn go'), link('/owner/worth', 'Proof')),
      list('Improvements you approved', feed.trainer.lessons.map((l) => row(link('/owner', l.agent, 'plain'), `Approved ${day(l.date)}`, pill(l.status === 'queued' ? 'Queued' : 'Cancelled', l.status === 'queued' ? 'work' : ''))), 'Nothing approved yet.'),
      $('p', { class: 'soft' }, 'A queued lesson has not been taught: no agent is changed by itself.'),
    ] }),
    pay: () => ({ sub: feed.payments.unmatched ? `${some(feed.payments.unmatched, 'payment')} to match.` : 'Every recorded payment is matched.', body: [
      tiles([[feed.payments.planned, 'with a plan'], [feed.payments.paid.length, 'have paid'], [feed.payments.unmatched, 'unmatched'], [feed.payments.failed, 'failed']]),
      links(link('/owner/payments', 'Open Plans and payments', 'btn go')),
      list('Companies that have paid', feed.payments.paid.map((p) => row(open(p.company), `Last paid ${day(p.date)}`)), 'No payment is recorded.'),
    ] }),
    owner: () => { const cards = cardsOf(feed); return { sub: cards.length ? 'What waits for your decision.' : 'Nothing waits for you.', body: [
      list('Waiting', cards.map((c) => row(link(c.href, c.text, 'plain'), null, c.warning && pill('Look first'))), 'Nothing is waiting.'),
      feed.review.length ? list('Improvements to decide', feed.review.map((m) => row(link('/owner', `${m.topic}: ${m.kind}`, 'plain'), some(m.companies, 'company', 'companies'))), '') : null,
      links(link('/simple', 'Open the simple page', 'btn go'), link('/owner', 'Feedback review'), link('/companies', 'Companies')),
    ] }; },
    help: () => ({ sub: feed.help.urgent ? `${some(feed.help.urgent, 'urgent message')}.` : feed.help.waiting ? `${some(feed.help.waiting, 'conversation')} waiting for you.` : 'Nobody is waiting for an answer.', body: [
      tiles([[feed.help.urgent, 'urgent'], [feed.help.waiting, 'waiting'], [feed.help.alerts, 'system warnings']]),
      links(link('/help', 'Open Help messages', 'btn go')),
      list('Waiting for you, urgent first', feed.help.messages.map((m) => row(link(`/help/t/${m.id}`, nameOf(m.company), 'plain'), 'Open the conversation', m.urgent ? pill('Urgent', 'urgent') : null)), 'No message is waiting.'),
    ] }),
  };
  function placeView(k) {
    const h = HOUSES[k], v = VIEWS[k]?.(); if (!v) return null;
    return { title: h.title, ...v, mark: h.who ? $('span', { class: 'face' }, app.face(h.who)) : houseMark(k, 'face house') };
  }
  function listView() {
    return { title: 'Your companies', sub: `${some(feed.companies.length, 'company', 'companies')}, those that need you first.`, mark: houseMark('list', 'face house'), body: [
      links(link('/companies', 'Open Companies', 'btn go')),
      list('Companies', [...feed.companies].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)).map((c) => row(open(c.id), c.why, signPill(c))), 'No company yet.'),
    ] };
  }
  const rank = (c) => ({ noadmin: 0, needs: 1, quiet: 2, fine: 3, closed: 4 })[c.health];
  /** A character: the house they keep, or the company they carry for. Everyone else simply lives here. */
  function agentView(id) {
    const a = app.actor(id); if (!a) return null;
    if (a.company) return companyView(a.company.id);
    if (a.cast && HOUSES[id]) return placeView(id);
    const mark = $('span', { class: 'face' }, app.face(a.cast ? id : a.id, a.spec));
    if (a.cast) return { title: a.def.name, sub: a.def.title, mark, body: [$('p', { class: 'soft' }, sim.desk.queue.length ? `Keeping ${some(sim.desk.queue.length, 'new feedback message')} safe.` : 'Goes wherever you go.')] };
    return { title: a.def.name, sub: a.def.title, mark, body: [$('p', { class: 'soft' }, 'Lives in the town. Not a company or its staff.')] };
  }

  function renderPanel() {
    if (!state.kind || !feed) return;
    const v = state.kind === 'company' ? companyView(state.id) : state.kind === 'place' ? placeView(state.id) : state.kind === 'agent' ? agentView(state.id) : listView();
    if (!v) return close();
    const body = v.body.filter(Boolean), sig = v.title + v.sub + body.map((e) => e.outerHTML).join(''); if (sig === state.sig) return; state.sig = sig;
    const k = panel.contains(document.activeElement) ? document.activeElement.getAttribute('href') || document.activeElement.dataset.k : null, top = pBody.scrollTop;
    pHead.replaceChildren(v.mark, $('div', {}, $('h2', { tabindex: '-1' }, v.title), $('p', {}, v.sub)), $('button', { class: 'round', type: 'button', 'aria-label': 'Close', 'data-k': 'x', onclick: close }, icon(PATHS.close, 2.8)));
    pBody.replaceChildren(...body); pBody.scrollTop = top;
    if (k) [...panel.querySelectorAll('a, button')].find((e) => (e.getAttribute('href') || e.dataset.k) === k)?.focus({ preventScroll: true });
    panel.setAttribute('aria-label', v.title);
  }
  function show(kind, id, byKey) {
    if (!feed) return;
    if (state.kind === null) state.from = document.activeElement; const fresh = state.kind !== kind || state.id !== id;
    state.kind = kind; state.id = id; state.sig = ''; panel.hidden = false; document.body.classList.add('looking'); document.body.classList.toggle('sheet', phone()); if (fresh) pBody.scrollTop = 0;
    renderPanel(); if (state.kind === null) return; mark(); app.focus(kind, id); measure();
    if (byKey) later(() => pHead.querySelector('h2')?.focus({ preventScroll: true }));
  }
  function close() {
    if (state.kind === null) return; state.kind = state.id = null; panel.hidden = true; document.body.classList.remove('sheet', 'looking'); mark(); app.focus(null); measure();
    const f = state.from; state.from = null; if (f?.isConnected && f !== document.body && f.id !== 'view') f.focus({ preventScroll: true });
  }
  const mark = () => dock.mark((k) => (state.kind === 'place' || state.kind === 'company') && k === state.id);

  // ---- name boards, bubbles --------------------------------------------------------------------------------------
  const boards = createBoards({
    sim, world, over, app, $, phone, quiet: true, chosen: () => (state.kind === 'agent' ? app.actor(state.id) : null),
    signs: () => (stopped || !feed ? [] : Object.entries(HOUSES).map(([k, h]) => ({ key: '@' + k, name: h.name, pos: PLANS[k] ? [PLANS[k][0], 7.5, PLANS[k][1]] : [app.own[k][0], 6.3, app.own[k][1] + 8.6], rank: 0, show: () => show('place', k),
      n: k === 'owner' ? cardsOf(feed).length : k === 'feedback' ? feed.feedback.new : k === 'help' ? feed.help.waiting : 0 }))),
    company: (c) => {
      const real = company(c.id), s = signOf(real || { health: 'fine' });
      return { key: c.name + '|' + s.cls, label: `${c.name}, ${s.word}`, cls: s.cls, show: () => show('company', c.id),
        parts: [$('i', { 'aria-hidden': 'true' }, s.mark), $('span', { class: 'co-name' }, c.name), s.cls !== 'fine' && $('small', {}, s.word)] };
    },
  });

  // ---- what a reading changes ------------------------------------------------------------------------------------
  function apply(next, firstLook) {
    feed = next;
    const at = new Map(next.companies.map((c, i) => [c.id, i]));
    for (const e of diffEvents(seen, next, firstLook)) {
      const c = company(e.id);
      if (e.type === 'companyAdded') {
        const what = { id: c.id, name: c.name, color: PALETTE[at.get(c.id) % PALETTE.length], agents: 1, paid: true };
        if (e.fresh) sim.api.companyAdded(what); else sim.add(what, true);
      } else if (e.type === 'companyGone') sim.api.companyRemoved({ id: e.id });
      else if (e.type === 'letterWaiting') sim.letterOnDesk(e);
      else if (e.type === 'letterArrived') { const here = sim.byId(e.company); if (here && !here.closed) sim.api.feedbackArrived({ id: e.id, company: e.company, text: 'New feedback' }); else sim.letterOnDesk(e); }
      else if (e.type === 'letterSettled') sim.settle(e.id);
      else if (e.type === 'paymentArrived') sim.api.paymentArrived({ company: e.company });
    }
    for (const c of next.companies) {
      const here = sim.byId(c.id); if (!here) continue;
      here.name = c.name; sim.setClosed(c.id, c.health === 'closed'); world.dim(c.id, c.health === 'closed');
    }
    seen = memoryOf(next); memory(seen);
    draw();
  }
  /** Draws what the last reading said. Cheap when nothing changed. */
  function draw() {
    if (!feed || stopped) return;
    const none = !feed.companies.length, cards = cardsOf(feed).filter((c) => c.href !== '/stop' && c.href !== '/backups');
    const set = (k, n) => { if (num[k].textContent !== String(n)) num[k].textContent = n; };
    set('companies', feed.companies.length); set('needs', feed.companies.filter((c) => rank(c) < 2).length); set('letters', feed.feedback.new); set('waiting', cardsOf(feed).length);
    num.needs.parentNode.classList.toggle('hot', feed.companies.some((c) => rank(c) < 2));
    welcome.hidden = !none; addLink.hidden = none;
    const sig = JSON.stringify(cards);
    if (needs.dataset.sig !== sig) {
      needs.dataset.sig = sig;
      const card = (c) => { const k = c.href === '/owner' ? 'feedback' : c.href === '/help' ? 'help' : 'owner'; return $('a', { class: 'need card' + (c.warning ? ' warning' : ''), href: c.href }, houseMark(k), $('span', {}, c.text)); };
      needs.replaceChildren(...(cards.length ? [$('h2', {}, 'Waiting for you'), ...cards.slice(0, 4).map(card), cards.length > 4 && $('a', { class: 'need more card', href: '/simple' }, `and ${cards.length - 4} more on the simple page`)].filter(Boolean) : []));
    }
    drawNotices(); dock.refresh(); mark(); renderPanel(); measure();
  }
  function say(lines, extra) { const sig = lines.join('|') + (extra ? '+' : ''); if (banner.dataset.sig === sig) return; banner.dataset.sig = sig; banner.replaceChildren(...lines.map((l) => $('p', { class: 'card' }, l, extra))); measure(); }
  /** Signed out: the companies leave the screen and the town, and one link remains. */
  function out() {
    stopped = true; close(); memory(null); notices.replaceChildren();
    for (const c of [...sim.companies]) sim.api.companyRemoved({ id: c.id });
    for (const id of [...sim.letters.keys()]) sim.settle(id);
    head.remove(); needs.remove(); welcome.remove(); dock.close(); dock.el.remove(); for (const p of dock.pops) p.remove(); starBtns.remove(); over.replaceChildren(); over.hidden = true; feed = null;
    banner.classList.add('out'); say(['You are signed out.'], $('a', { class: 'btn go', href: '/login' }, 'Sign in again'));
  }

  // ---- reading, gently -------------------------------------------------------------------------------------------
  let timer = 0, failed = 0, reading = false;
  function plan() { clearTimeout(timer); if (!stopped) timer = setTimeout(poll, document.hidden ? HIDDEN : Math.min(EVERY * (1 + failed), HIDDEN)); }
  function take(r) {
    if (r.out) return out();
    if (r.down) { failed++; return say(['The town cannot be read just now. Trying again.']); }
    failed = 0; say([]); apply(r.feed, !feed);
  }
  async function poll() { if (reading || stopped) return; reading = true; try { take(await readFeed()); } finally { reading = false; plan(); } }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); else plan(); });

  // ---- putting it on the screen ----------------------------------------------------------------------------------
  root.append(head, starBtns, clock, column, welcome, banner, dock.el, ...dock.pops, side);
  addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; if (dock.open) return dock.close(); if (clock.classList.contains('open')) clock.classList.remove('open'); else close(); });
  function measure() {
    later(() => {
      if (stopped) return;
      dock.layout(); const r = document.documentElement.style;
      r.setProperty('--dock-h', Math.ceil(innerHeight - dock.el.getBoundingClientRect().top) + 'px'); r.setProperty('--stars-top', head.getBoundingClientRect().bottom + 8 + 'px'); r.setProperty('--stars-bottom', starBtns.getBoundingClientRect().bottom + 'px'); r.setProperty('--clock-bottom', clock.getBoundingClientRect().bottom + 'px');
      boards.block([head, starBtns, clock, panel, welcome, dock.el.firstChild, ...needs.children, ...banner.children, ...notices.children, ...dock.pops]);
    });
  }
  addEventListener('resize', () => { dock.close(); measure(); });
  document.fonts?.ready.then(() => { dock.layout(true); measure(); });
  function setPaused(p) { pauseBtn.replaceChildren(icon(p ? PATHS.play : PATHS.pause, 3)); pauseBtn.setAttribute('aria-label', p ? 'Resume the town' : 'Pause the town'); }
  setPaused(false);
  function setHour(h) { if (!slider.matches(':active')) slider.value = h; const m = Math.floor(h * 6) * 10, t = `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; if (clockOut.textContent !== t) { clockOut.textContent = t; slider.setAttribute('aria-valuetext', t); } }
  // The middle of the free part of the screen, so what is looked at is never under the panel.
  const centre = () => (phone() ? { x: 0, y: document.body.classList.contains('sheet') ? 0.2 : 0 } : { x: panel.hidden ? 0 : -190 / innerWidth, y: 0 });
  let tick = 0;
  take(first); plan();
  return { show, close, measure, setPaused, setHour, centre, state, poll, get feed() { return feed; },
    refresh: () => draw(), update(dt) { tick -= dt; if (tick <= 0) { tick = 0.5; dock.layout(); } boards.frame(); } };
}
