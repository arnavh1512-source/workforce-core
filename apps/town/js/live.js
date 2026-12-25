// The screen of a company's town on its site (ADR-0083). It only reads: every number and name comes from the
// site's feed, every action is an ordinary link to the page that does it with its own checks. All words are
// written as text, never as HTML.
import { DOMAINS, AGENTS, STARS } from './data.js';
import { BUILDING, diffEvents, waitingCards } from './feed-events.js';
import { createBubbles } from './bubbles.js';

const EVERY = 12_000, HIDDEN = 60_000;
/** One reading: `{ feed }`, `{ out: true }` when the person is signed out, or `{ down: true }`. */
export async function readFeed() {
  try {
    const r = await fetch('/town/feed', { credentials: 'same-origin', cache: 'no-store', redirect: 'error' });
    if (r.status === 401) return { out: true };
    return r.ok ? { feed: await r.json() } : { down: true };
  } catch { return { down: true }; }
}

const $ = (tag, props = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const k in props) { const v = props[k]; if (v === undefined || v === null || v === false) continue; if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k in e && k !== 'list' && k !== 'form') e[k] = v; else e.setAttribute(k, v === true ? '' : v); }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) e.append(c);
  return e;
};
/** Our own drawings only: nothing from the feed goes in here. */
const icon = (d, w = 2.4) => { const s = $('span', { class: 'ic' }); s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`; return s; };
const PATHS = {
  pause: '<path d="M8 5v14M16 5v14"/>', play: '<path d="M8 5l11 7-11 7z"/>', close: '<path d="M6 6l12 12M18 6L6 18"/>', sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.5M12 19v2.5M2.5 12H5M19 12h2.5M5.3 5.3L7 7M17 17l1.7 1.7M5.3 18.7L7 17M17 7l1.7-1.7"/>',
  sound: '<path d="M4 9.5v5h3.5L13 19V5L7.5 9.5z"/><path d="M16.5 9a4 4 0 0 1 0 6M19 6.5a7.5 7.5 0 0 1 0 11"/>', mute: '<path d="M4 9.5v5h3.5L13 19V5L7.5 9.5z"/><path d="M16.5 9.5l5 5M21.5 9.5l-5 5"/>',
  townhall: '<path d="M4 20h16M6 20v-7h12v7M9 13V8l3-4 3 4v5"/>', hall: '<path d="M4 9l8-5 8 5M5 9v10M19 9v10M3 20h18M9 19v-6h6v6"/>',
  finance: '<circle cx="12" cy="12" r="9"/><path d="M8.5 7.5h7M8.5 10.5h7M10 7.5c5 0 5 6 0 6H8.5l5.5 4.5"/>', invoice: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 11.5h6"/>',
  hr: '<path d="M12 20s-8-4.6-8-10.5C4 6.5 6 5 8.2 5c1.8 0 3.1 1 3.8 2.4C12.7 6 14 5 15.8 5 18 5 20 6.5 20 9.5 20 15.4 12 20 12 20z"/>', frontdesk: '<path d="M4 17c0-5 3.5-9 8-9s8 4 8 9zM3 20h18M12 8V5M10 5h4"/>',
  sales: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r="1"/>', marketing: '<path d="M4 10v4h4l9 5V5l-9 5zM8 14l1.5 6H12"/>',
  reports: '<path d="M4 20h16M7 17v-5M12 17V6M17 17V9"/>', support: '<path d="M4 15v-3a8 8 0 0 1 16 0v3M4 12.5h3v5H4zM17 12.5h3v5h-3z"/>', legal: '<path d="M12 4v16M7 20h10M4 7h16M4 7l-2.5 6h5zM20 7l-2.5 6h5z"/>',
  it: '<path d="M4 5h16v11H4zM2 19h20M9 9l-2 2 2 2M15 9l2 2-2 2"/>', inventory: '<path d="M3 13h8v8H3zM13 13h8v8h-8zM8 3h8v8H8z"/>', operations: '<circle cx="12" cy="12" r="3.5"/><path d="M12 2.5V6M12 18v3.5M2.5 12H6M18 12h3.5M5.3 5.3l2.5 2.5M16.2 16.2l2.5 2.5M5.3 18.7l2.5-2.5M16.2 7.8l2.5-2.5"/>', procurement: '<path d="M4 8l8-4 8 4v9l-8 4-8-4zM4 8l8 4 8-4M12 12v9"/>',
};
const SLUG = Object.fromEntries(Object.entries(BUILDING).map(([slug, b]) => [b, slug]));
const STATE = { asked: 'Waiting', working: 'Working', being_carried: 'On its way', arrived: 'Arrived', sent_back: 'Sent back', cancelled: 'Cancelled', failed: 'Failed', nothing_new: 'Nothing new to make' };
const DAY = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const when = (at) => DAY.format(new Date(at));
const some = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
const mark = (b, cls = 'mark') => { const e = $('span', { class: cls }, icon(PATHS[b] || PATHS.townhall, 2.2)); e.style.background = DOMAINS[b]?.color || '#b87d00'; return e; };

export function createUI({ sim, world, root, over, app, mobile, first }) {
  const phone = () => innerWidth <= 720, later = (f) => setTimeout(f, 0);
  let feed = null, stopped = false;
  const bubbles = createBubbles({ sim, world, over, app, phone, bars: false, chosen: () => (state.kind === 'agent' ? sim.byId[state.id] : null) });
  const open = () => new Set((feed?.departments || []).map((d) => BUILDING[d.slug]).filter(Boolean));
  const dept = (b) => feed?.departments.find((d) => BUILDING[d.slug] === b);

  // ---- the header: the site's own links (made by the server), and three numbers ----------------------------------
  const site = document.querySelector('header.site'), num = {};
  const stat = (k, label) => $('li', {}, $('div', { class: 'n' }, (num[k] = $('b', {}, '0')), $('span', {}, label)));
  const counts = $('ul', { class: 'counts', 'aria-label': 'Right now' }, stat('working', 'working'), stat('yours', 'for you'), stat('results', 'new results'));
  const head = $('div', { class: 'head card' }, site.querySelector('h1'), counts, site.querySelector('nav'));
  site.remove();

  // ---- time of day, pause, sound ------------------------------------------------------------------------------
  const pauseBtn = $('button', { class: 'round', type: 'button', onclick: () => app.setPaused(!app.paused) });
  const soundBtn = $('button', { class: 'round', type: 'button', 'aria-label': 'Sound', onclick: () => { app.sound.set(!app.sound.on); drawSound(); if (app.sound.on) app.sound.play('chime'); } });
  function drawSound() { const on = app.sound.on; soundBtn.replaceChildren(icon(on ? PATHS.sound : PATHS.mute)); soundBtn.setAttribute('aria-pressed', String(on)); soundBtn.title = on ? 'Sound is on' : 'Sound is off'; }
  drawSound();
  const slider = $('input', { type: 'range', min: 0, max: 24, step: 0.1, oninput: () => { app.ownHour = true; app.setHour(+slider.value % 24); } }), clockOut = $('output', {}, '');
  const clock = $('div', { class: 'clock card' }, $('button', { class: 'round timebtn', type: 'button', 'aria-label': 'Time of day', onclick: (e) => { const o = clock.classList.toggle('open'); e.currentTarget.setAttribute('aria-expanded', o); } }, icon(PATHS.sun)), pauseBtn, soundBtn, $('label', {}, $('span', { class: 'sr' }, 'Time of day'), slider, clockOut));

  // ---- the first things to do, for an admin, while something is missing ------------------------------------------
  const START = [['key', 'Install your AI key', '/ai-key'], ['files', 'Drop in your first files', '/drop'], ['people', 'Give your people their departments', '/people']];
  const start = $('section', { class: 'begin card', hidden: true, 'aria-label': 'Getting started' });
  function drawStart() {
    const done = feed.admin ? feed.setup : null, missing = !!done && START.some(([k]) => !done[k]);
    const rest = noKey() ? (feed.admin ? `Your agents are resting: ${restWords()}.` : feed.aiKey === 'missing' ? 'Your admin has not installed the AI key yet. Your agents are resting until then.' : 'The AI key did not work, so your agents are resting. Your admin can set it again.') : '';
    const sig = JSON.stringify([missing && done, rest]); if (start.dataset.sig === sig) return; start.dataset.sig = sig; start.hidden = !missing && !rest;
    start.replaceChildren(...[
      missing && $('div', { class: 'top' }, $('h2', {}, 'Getting started'), $('button', { class: 'round', type: 'submit', 'aria-label': 'Close this list', form: 'hide-start' }, icon(PATHS.close, 2.8))),
      rest && $('p', {}, rest),
      missing && $('ol', {}, START.map(([k, label, href]) => $('li', { class: done[k] ? 'done' : '' }, $('a', { href }, label), $('span', { class: 'sr' }, done[k] ? ' (done)' : ' (to do)')))),
    ].filter(Boolean));
  }

  // ---- what waits for this person: links, never buttons that act ------------------------------------------------
  const needs = $('nav', { class: 'needs', 'aria-label': 'Waiting for you' });
  const chips = $('ul', { class: 'chips' }), dock = $('nav', { class: 'dock', 'aria-label': 'Your departments' }, chips), chipOf = {};
  const banner = $('div', { class: 'banner', role: 'status' });
  let dockSig = '';
  function drawDock() {
    const here = (feed?.departments || []).filter((d) => BUILDING[d.slug]);
    const list = feed ? [['townhall', 'Town Hall'], ...here.map((d) => [BUILDING[d.slug], d.name]), ['hall', 'Outcome']] : [];
    const sig = JSON.stringify(list); if (sig === dockSig) return; dockSig = sig;
    for (const k in chipOf) delete chipOf[k];
    chips.replaceChildren(...list.map(([id, name]) => {
      const em = $('em', {}), b = $('button', { class: 'chip', type: 'button', 'data-building': id, 'aria-pressed': 'false', onclick: () => (state.id === id ? close() : openPanel(id === 'hall' ? 'hall' : 'building', id, true)) }, mark(id), $('span', {}, name.replaceAll('/', '/\u200b')), em);
      chipOf[id] = { b, em }; return $('li', {}, b);
    }));
  }

  // ---- the panel: counts and links ------------------------------------------------------------------------------
  const state = { kind: null, id: null, sig: '', from: null };
  const pHead = $('div', { class: 'p-head' }), pBody = $('div', { class: 'p-body' }), panel = $('aside', { class: 'panel card', hidden: true, 'aria-label': 'Details' }, pHead, pBody), side = $('div', { class: 'side' }, panel);
  const link = (href, text, cls = 'btn') => $('a', { class: cls, href }, text);
  const tiles = (pairs) => $('dl', { class: 'tiles' }, pairs.map(([n, label]) => $('div', { class: n ? 'has' : '' }, $('dt', {}, label), $('dd', {}, String(n)))));
  const list = (title, rows, empty) => $('section', {}, $('h3', {}, title), rows.length ? $('ul', { class: 'rows' }, rows) : $('p', { class: 'soft' }, empty));
  const row = (main, note, tag) => $('li', {}, $('div', {}, main, note && $('small', {}, note)), tag && $('span', { class: `pill ${tag[1] || ''}` }, tag[0]));
  const resultRow = (r, withDept) => row($('a', { href: `/outcome/results/${r.id}` }, r.title), [withDept && feed.departments.find((d) => d.slug === r.department)?.name, when(r.at), r.standIn && 'test, made without real AI'].filter(Boolean).join(' · '), [r.status === 'new' ? 'New' : r.status === 'accepted' ? 'Accepted' : 'Not right', r.status === 'new' ? 'call' : r.status === 'accepted' ? 'work' : '']);

  const noKey = () => feed.aiKey === 'missing' || feed.aiKey === 'not_working';
  const restWords = () => (feed.aiKey === 'not_working' ? 'the AI key did not work' : 'there is no AI key yet');
  function building(b) {
    const d = dept(b), slug = SLUG[b], lead = sim.byId[DOMAINS[b].lead].def.name, other = (s) => feed.departments.find((x) => x.slug === s)?.name || DOMAINS[BUILDING[s]]?.name || s;
    const requests = feed.requests.filter((r) => r.department === slug && !r.advisor).slice(0, 4), parcels = feed.parcels.filter((p) => p.from === slug || p.to === slug).slice(0, 4), files = feed.files.filter((f) => f.department === slug), results = feed.results.filter((r) => r.department === slug).slice(0, 4);
    return { title: d.name, sub: noKey() ? `${lead} is resting: ${restWords()}.` : d.working ? `${lead} is working on ${some(d.working, 'request')}.` : d.waiting ? `${some(d.waiting, 'request')} waiting.` : 'Quiet just now.', body: [
      tiles([[d.working, 'working'], [d.waiting, 'waiting'], [d.newResults, 'new results'], [d.newParcels, 'new parcels'], [d.files, d.files === 1 ? 'file' : 'files']]),
      $('p', { class: 'links' }, link(`/d/${slug}`, `Open ${d.name}`, 'btn go'), link(`/d/${slug}/ask`, 'Ask for work'), link(`/d/${slug}/courier`, d.wanted ? `Courier (${some(d.wanted, 'file')} asked for)` : 'Courier'), link(`/outcome?department=${slug}`, 'Finished work')),
      list('Requests', requests.map((r) => row($('a', { href: `/d/${slug}/ask` }, `Request of ${when(r.at)}`), r.state === 'asked' && r.whyText, [STATE[r.state] || r.state, r.state === 'working' ? 'work' : ''])), 'Nothing has been asked here.'),
      list('Results', results.map((r) => resultRow(r)), 'Nothing has arrived yet.'),
      list('Parcels', parcels.map((p) => row($('a', { href: `/d/${slug}/courier` }, p.title || 'A parcel'), p.from === slug ? `to ${other(p.to)}` : `from ${other(p.from)}`, [p.status === 'new' ? 'New' : p.status === 'accepted' ? 'Accepted' : 'Returned', p.status === 'new' ? 'call' : p.status === 'accepted' ? 'work' : ''])), 'No parcels on the shelf.'),
      files.length ? list('Newest files', files.map((f) => row($('a', { href: `/files/${f.id}` }, f.name), when(f.at))), '') : null,
    ] };
  }
  function townhall() {
    const ambrose = feed.requests.filter((r) => r.advisor && r.state === 'working').length;
    return { title: 'Town Hall', sub: ambrose ? `Ambrose is working on ${some(ambrose, 'request')}.` : 'What is for the whole company.', body: [
      $('p', { class: 'links' }, link('/', 'Simple page', 'btn go'), link('/outcome', 'Outcome'), link('/news', 'What\'s new'), link('/guide', 'Guide'), feed.admin && link('/#ask-ambrose', 'Ask Ambrose'), feed.admin && link('/goals', 'Goals'), feed.admin && link('/reports', 'Reports'), feed.admin && link('/people', 'People'), feed.admin && link('/stop', 'Stop agents')),
      feed.waiting.suggestions + feed.waiting.questions ? list('File Sorter', [row(link('/suggestions', some(feed.waiting.suggestions, 'suggestion'), 'plain'), 'where files should go'), row(link('/questions', some(feed.waiting.questions, 'question'), 'plain'), 'about files you added')], '') : null,
    ] };
  }
  function hall() {
    return { title: 'Outcome', sub: 'Finished work, newest first.', body: [$('p', { class: 'links' }, link('/outcome', 'Open Outcome', 'btn go')), list('Arrived', feed.results.slice(0, 12).map((r) => resultRow(r, true)), 'Nothing has arrived yet.')] };
  }
  /** A character: the department or page they stand for. Everyone else simply lives here. */
  function person(id) {
    const def = sim.byId[id].def, here = open(), lead = Object.values(BUILDING).find((b) => DOMAINS[b].lead === id);
    if (lead && here.has(lead)) return { ...building(lead), title: def.name, sub: `The ${dept(lead).name} agent. ${building(lead).sub}` };
    if (id === 'dash') return { ...hall(), title: 'Dash', sub: 'Carries finished work to Outcome.' };
    if (id === 'ambrose' && feed.admin) return { ...townhall(), title: 'Ambrose', sub: townhall().sub };
    if (id === 'pip') return { title: def.name, sub: 'Carries parcels between your departments.', body: [list('New parcels', feed.departments.filter((d) => d.newParcels).map((d) => row($('a', { href: `/d/${d.slug}/courier` }, `${some(d.newParcels, 'parcel')} for ${d.name}`))), 'No new parcels.')] };
    if (id === 'fern') return { title: def.name, sub: 'Suggests where a new file belongs.', body: [$('p', { class: 'links' }, link('/suggestions', some(feed.waiting.suggestions, 'suggestion'), 'btn go'), link('/questions', some(feed.waiting.questions, 'question')), link('/drop', 'Drop files'))] };
    if (id === 'gigi') return { title: def.name, sub: 'Shows where things are.', body: [$('p', { class: 'links' }, link('/guide', 'Open the Guide', 'btn go'))] };
    const home = DOMAINS[def.home];
    return { title: def.name, sub: `${def.title}, ${home.name}.`, body: [$('p', { class: 'soft' }, def.planned || home.planned ? 'Planned: not built yet. Nothing of your company is given to them.' : 'Nothing to show for them here. The town\'s life goes on between pieces of work.')] };
  }
  function renderPanel() {
    if (!state.kind || !feed) return;
    if (state.kind === 'building' && state.id !== 'townhall' && state.id !== 'skyport' && !dept(state.id)) return close();
    const v = state.kind === 'agent' ? person(state.id) : state.kind === 'hall' ? hall() : state.id === 'townhall' ? townhall() : state.id === 'skyport' ? { title: 'Skyport', sub: 'Jetpacks, gliders and cars.', body: [] } : building(state.id);
    const body = v.body.filter(Boolean), sig = v.title + v.sub + body.map((e) => e.outerHTML).join(''); if (sig === state.sig) return; state.sig = sig;
    const b = state.kind === 'agent' ? sim.byId[state.id].def.home : state.id;
    pHead.replaceChildren(mark(b, 'face house'), $('div', {}, $('h2', { tabindex: '-1' }, v.title), $('p', {}, v.sub)), $('button', { class: 'round', type: 'button', 'aria-label': 'Close', 'data-k': 'x', onclick: close }, icon(PATHS.close, 2.8)));
    const at = panel.contains(document.activeElement) ? document.activeElement.getAttribute('href') : null;
    pBody.replaceChildren(...body); if (at) pBody.querySelector(`[href="${CSS.escape(at)}"]`)?.focus({ preventScroll: true });
    panel.setAttribute('aria-label', v.title);
  }
  function openPanel(kind, id, byKey) {
    if (!feed) return;
    if (kind === 'building' && !['townhall', 'skyport'].includes(id) && !open().has(id)) return close();
    if (state.kind === null) state.from = document.activeElement;
    state.kind = kind; state.id = id; state.sig = ''; panel.hidden = false; document.body.classList.toggle('sheet', phone()); pBody.scrollTop = 0; renderPanel();
    for (const k in chipOf) chipOf[k].b.setAttribute('aria-pressed', String(k === id));
    if (kind === 'hall') app.focus(null); else app.focus(kind, id);
    measure(); if (byKey) later(() => pHead.querySelector('h2')?.focus({ preventScroll: true }));
  }
  function close() {
    if (state.kind === null) return; state.kind = state.id = null; panel.hidden = true; document.body.classList.remove('sheet'); for (const k in chipOf) chipOf[k].b.setAttribute('aria-pressed', 'false'); app.focus(null); measure();
    const f = state.from; state.from = null; if (f?.isConnected && f !== document.body && f.id !== 'view') f.focus({ preventScroll: true });
  }

  // ---- what a reading changes ----------------------------------------------------------------------------------
  const fetching = new Map(); // new results Dash is on the way with: id -> { e, since }
  function apply(next) {
    const prev = feed; feed = next;
    const here = open(); for (const b of Object.values(BUILDING)) world.buildings[b].setClosed(!here.has(b));
    // Every character of a department that is open to this person is there, and none of another. The helpers at the
    // front, the Courier and the Town Hall belong to the whole company.
    sim.setAway(new Set(AGENTS.filter((a) => a.home !== 'townhall' && a.id !== 'pip' && !STARS.some((s) => s.id === a.id) && !here.has(a.home)).map((a) => a.id)));
    sim.setResting(new Set(next.aiKey === 'missing' || next.aiKey === 'not_working' ? [...here].map((b) => DOMAINS[b].lead) : []));
    for (const e of diffEvents(prev, next)) {
      if (e.type === 'waiting') sim.applyEvent({ type: 'done', agent: e.agent, job: e.job });
      else if (e.type === 'filed' && !prev) continue; // already there: not news
      else if (e.type === 'resultAccepted' && fetching.has(e.id)) continue; // shelved green when Dash arrives
      else { sim.applyEvent(e); if (e.type === 'resultReady') fetching.set(e.id, { e, since: performance.now() }); }
    }
    // A parcel that was waiting when the page opened is already at its receiver: nobody carries it again.
    if (!prev) { for (const p of sim.roles.parcels) if (p.state === 'new') p.where = p.to; sim.roles.shelves(); }
    const advisor = next.requests.filter((r) => r.advisor && r.state === 'working').length;
    sim.applyEvent({ type: 'busy', building: 'townhall', busy: advisor > 0, count: advisor });
    draw();
  }
  function draw() {
    drawDock(); drawStart();
    const cards = waitingCards(feed), mine = feed.departments.filter((d) => BUILDING[d.slug]);
    const set = (k, n) => { if (num[k].textContent !== String(n)) num[k].textContent = n; };
    set('working', mine.reduce((n, d) => n + d.working, 0) + feed.requests.filter((r) => r.advisor && r.state === 'working').length); set('yours', cards.length); set('results', mine.reduce((n, d) => n + d.newResults, 0));
    num.yours.parentNode.classList.toggle('hot', cards.length > 0);
    for (const d of mine) { const c = chipOf[BUILDING[d.slug]]; if (!c) continue; const n = d.working ? String(d.working) : ''; c.em.textContent = n; c.em.title = n ? `${n} working` : ''; c.b.classList.toggle('busy', !!n); }
    const sig = JSON.stringify(cards);
    if (needs.dataset.sig !== sig) {
      needs.dataset.sig = sig;
      const card = (c) => { const b = c.slug ? BUILDING[c.slug] : c.href === '/outcome' ? 'hall' : 'townhall'; return $('a', { class: 'need card' + (c.href === '/' ? ' warning' : ''), href: c.href }, mark(b), $('span', {}, c.text)); };
      const room = phone() ? 2 : 4; // the town stays in sight
      needs.replaceChildren(...(cards.length ? [$('h2', {}, 'Waiting for you'), ...cards.slice(0, room).map(card), cards.length > room && $('a', { class: 'need more card', href: '/' }, `and ${cards.length - room} more on the simple page`)].filter(Boolean) : []));
    }
    const says = [feed.stopped && 'Agents are stopped. Nothing is being worked on until they are started again.', feed.outage && `From the site: ${feed.outage}`].filter(Boolean);
    say(document.querySelector('#notices .stopped, #notices .warn:not(.security)') ? [] : says);
    renderPanel(); measure();
  }
  function say(lines, extra) { const sig = lines.join('|') + (extra ? '+' : ''); if (banner.dataset.sig === sig) return; banner.dataset.sig = sig; banner.replaceChildren(...lines.map((l) => $('p', { class: 'card' }, l, extra))); measure(); }
  /** Signed out: the company's things leave the screen, and one link remains. */
  function out() {
    stopped = true; close(); document.getElementById('notices')?.replaceChildren();
    head.remove(); start.remove(); needs.remove(); dock.remove();
    for (const b of Object.values(BUILDING)) { world.buildings[b].setClosed(true); }
    sim.applyEvent({ type: 'busy', building: 'townhall', busy: false }); feed = null;
    banner.classList.add('out'); say(['You are signed out.'], $('a', { class: 'btn go', href: '/login' }, 'Sign in again'));
  }

  // ---- reading, gently -------------------------------------------------------------------------------------------
  let timer = 0, failed = 0, reading = false;
  function plan() { clearTimeout(timer); if (!stopped) timer = setTimeout(poll, document.hidden ? HIDDEN : Math.min(EVERY * (1 + failed), HIDDEN)); }
  function take(r) {
    if (r.out) return out();
    if (r.down) { failed++; return say(['The town cannot be read just now. Trying again.']); }
    failed = 0; apply(r.feed);
  }
  async function poll() { if (reading || stopped) return; reading = true; try { take(await readFeed()); } finally { reading = false; plan(); } }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); else plan(); });

  // ---- putting it on the screen --------------------------------------------------------------------------------
  for (const b of Object.values(BUILDING)) world.buildings[b].setClosed(true); // nothing is open until the site says so
  const column = $('div', { class: 'column' }, start, needs);
  root.append(head, clock, banner, column, dock, side);
  addEventListener('keydown', (e) => { if (e.key !== 'Escape') return; if (clock.classList.contains('open')) clock.classList.remove('open'); else close(); });
  function measure() {
    later(() => {
      document.documentElement.style.setProperty('--head-h', head.getBoundingClientRect().bottom + 'px'); document.documentElement.style.setProperty('--clock-h', clock.getBoundingClientRect().bottom + 'px');
      bubbles.blocks = [head, clock, panel, chips, start, ...needs.children, ...banner.children, ...document.querySelectorAll('#notices > *')].filter((e) => !e.hidden).map((e) => { const r = e.getBoundingClientRect(); return { x0: r.left - 4, y0: r.top - 4, x1: r.right + 4, y1: r.bottom + 4 }; }).filter((r) => r.x1 - r.x0 > 10);
    });
  }
  addEventListener('resize', measure);
  function setPaused(p) { pauseBtn.replaceChildren(icon(p ? PATHS.play : PATHS.pause, 3)); pauseBtn.setAttribute('aria-label', p ? 'Resume the town' : 'Pause the town'); }
  setPaused(false);
  function setHour(h) { if (!slider.matches(':active')) slider.value = h; const m = Math.floor(h * 6) * 10, t = `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`; if (clockOut.textContent !== t) { clockOut.textContent = t; slider.setAttribute('aria-valuetext', t); } }
  let tick = 0;
  function update(dt) {
    tick -= dt;
    if (tick <= 0) {
      tick = 0.5;
      // The folder goes on its shelf once Dash has carried it there, or after a while if Dash is busy.
      for (const [id, f] of fetching) {
        const it = world.outcome.find(id); if (it && !it.carried && performance.now() - f.since < 45_000) continue;
        sim.applyEvent({ ...f.e, type: 'resultDelivered' }); if (feed?.results.find((r) => r.id === id)?.status === 'accepted') sim.applyEvent({ type: 'resultAccepted', id }); fetching.delete(id);
      }
    }
    bubbles.frame(dt);
  }
  // The middle of the free part of the screen, so the one you follow is never under a card.
  const centre = () => (phone() ? { x: 0, y: document.body.classList.contains('sheet') ? 0.2 : 0 } : { x: panel.hidden ? 0 : -190 / innerWidth, y: 0 });
  take(first); plan();
  return { update, open: (kind, id) => openPanel(kind, id), close, hall: () => openPanel('hall', 'hall'), showOks() {}, setPaused, setHour, measure, centre, state, refresh: poll, get feed() { return feed; } };
}
