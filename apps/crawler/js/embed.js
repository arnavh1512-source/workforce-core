// The character inside our own web pages. Add to a page that already maps "three":
//   <script type="module" src="../crawler/js/embed.js"></script>
// It is on by default, one click turns it off, and that is remembered in this browser.
import { createCrawler } from './crawler.js';
import { drawLight, lightBounds } from './light.js';
import { buildPanel } from './panel.js';
import { menuItems } from './menu.js';
import { cleanSettings, countsFrom, FEED_PATH } from './safety.js';

const KEY = 'crawler-settings';
const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); Object.assign(n, props); n.append(...kids); return n; };
const load = () => { try { return cleanSettings(JSON.parse(localStorage.getItem(KEY))); } catch { return cleanSettings(null); } };
const keep = (s) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private browsing */ } };

/**
 * opts: { dashboard: a path on this same site, example: false once the page feeds real numbers with setCounts,
 *         feed: true on a page served by the console itself, to read the numbers from its dashboard data each minute }.
 * Returns { setCounts, setSignedIn, turnOn, turnOff, crawler }.
 */
export function mountCrawler(opts = {}) {
  if (!document.querySelector('link[data-crawler]')) { const l = el('link', { rel: 'stylesheet', href: new URL('../crawler.css', import.meta.url).href }); l.dataset.crawler = ''; document.head.append(l); }
  const dashboard = new URL(opts.dashboard || new URL('../../owner-town/index.html', import.meta.url), location.href);
  const data = { signedIn: true, count: 0, urgent: 0, example: !opts.feed && opts.example !== false };
  let settings = load(), crawler = null, layer = null, back = null, pop = null, pointer = null, lowBattery = false;
  const calm = matchMedia('(prefers-reduced-motion: reduce)');
  navigator.getBattery?.().then((b) => { const see = () => { lowBattery = !b.charging && b.level <= 0.2; }; b.addEventListener('levelchange', see); b.addEventListener('chargingchange', see); see(); });
  const closePop = () => { pop?.remove(); pop = null; };
  let lastInput = performance.now();
  const touched = () => { lastInput = performance.now(); };
  const onMove = (e) => { pointer = { x: e.clientX, y: e.clientY }; touched(); };
  for (const ev of ['keydown', 'pointerdown', 'wheel', 'scroll']) addEventListener(ev, touched, { passive: true, capture: true });
  // a beam or a dome reaches past the character: its own sheet over the page, which lets every click through
  let sheet = null;
  function light(spec) {
    sheet?.remove(); sheet = null;
    if (!spec || !layer) return;
    const b = lightBounds(spec, { w: innerWidth, h: innerHeight }), c = el('canvas', { ariaHidden: 'true', width: b.w, height: b.h }), g = c.getContext('2d'), start = performance.now();
    c.style.cssText = `position:absolute;pointer-events:none;left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px`; sheet = c; layer.prepend(c);
    const frame = () => { const t = (performance.now() - start) / 1000; if (sheet !== c) return; if (t >= spec.seconds) { light(null); return; } g.clearRect(0, 0, b.w, b.h); drawLight(g, spec, t, b.x, b.y); requestAnimationFrame(frame); };
    frame();
  }
  const onOut = (e) => { if (!e.relatedTarget) pointer = null; };
  const onDown = (e) => { if (pop && !pop.contains(e.target)) closePop(); };
  addEventListener('pointermove', onMove, { passive: true }); addEventListener('pointerdown', onDown, true); document.addEventListener('pointerout', onOut);
  addEventListener('keydown', (e) => { if (e.key === 'Escape') closePop(); });
  const open = () => { if (dashboard.origin !== location.origin) return; if (dashboard.pathname === location.pathname) showPop(buildPanel('needs', ctx), { x: innerWidth / 2, y: innerHeight / 2 }); else location.assign(dashboard.href); };

  function save(patch) { settings = cleanSettings({ ...settings, ...patch }); keep(settings); crawler?.apply(settings); if (!settings.on) off(); }
  const ctx = { state: () => data, settings: () => settings, save, open, close: closePop, desktop: false };

  function showPop(node, at) {
    closePop(); pop = node; node.classList.add('cr-pop'); document.body.append(node);
    const r = node.getBoundingClientRect();
    node.style.left = `${Math.max(12, Math.min(at.x - r.width / 2, innerWidth - r.width - 12))}px`;
    node.style.top = `${Math.max(12, Math.min(at.y - r.height - 12, innerHeight - r.height - 12))}px`;
  }
  function menuNode(items, at) {
    const node = el('div', { className: 'cr-menu', role: 'menu' });
    for (const it of items) node.append(el('button', { type: 'button', role: 'menuitem', textContent: `${it.checked ? '✓ ' : ''}${it.label}${it.items ? ' ›' : ''}`, onclick: () => { if (it.items) showPop(menuNode(it.items, at), at); else { closePop(); crawler.act(it.action, it.arg); } } }));
    queueMicrotask(() => node.querySelector('button')?.focus({ preventScroll: true }));
    return node;
  }

  function on() {
    if (crawler) return;
    back?.remove(); back = null;
    const canvas = el('canvas', { ariaHidden: 'true' }), hit = el('button', { className: 'cr-hit', type: 'button', ariaLabel: 'Helper. Press to open the dashboard; Shift F10 for more.' });
    const x = el('button', { className: 'cr-off', type: 'button', textContent: '×', title: 'Turn the helper off', ariaLabel: 'Turn the helper off', onclick: () => save({ on: false }) });
    const wrap = el('div', { className: 'cr-hit-wrap' }, hit, x);
    layer = el('div', { className: 'cr-layer' }, canvas, wrap); document.body.append(layer);
    const host = {
      dpr: () => devicePixelRatio || 1,
      world: () => ({ w: document.documentElement.clientWidth || innerWidth, h: floorY() }),
      light,
      place(left, top, w, h, b) { canvas.style.transform = `translate(${left}px, ${top}px)`; wrap.style.transform = `translate(${left + b.x}px, ${top + b.y}px)`; hit.style.width = wrap.style.width = `${b.w}px`; hit.style.height = wrap.style.height = `${b.h}px`; },
      show(v) { layer.style.display = v ? '' : 'none'; },
      hit() {},
      env() {
        const f = document.activeElement, typing = f && f !== document.body && f.matches?.('input, textarea, select, [contenteditable]');
        const perches = [...document.querySelectorAll('[data-crawler-perch]')].map((n) => n.getBoundingClientRect()).filter((r) => r.width > 80 && r.top > settings.size && r.top < innerHeight - 40).map((r) => ({ x: r.right - settings.size * 0.6, y: r.top }));
        return { pointer, idle: (performance.now() - lastInput) / 1000, avoid: typing ? [rectOf(f)] : [], perches, signedIn: data.signedIn, count: data.count, urgent: data.urgent, fullscreen: !!document.fullscreenElement, hiddenPage: document.hidden, reducedMotion: calm.matches, batterySaver: lowBattery };
      },
      toWorld: (e) => ({ x: e.clientX, y: e.clientY }),
      menu: (at) => showPop(menuNode(menuItems(settings, { web: true, extra: crawler.menuExtra() }), at), at),
      panel: (kind) => showPop(buildPanel(kind, ctx), { x: crawler.state.x, y: crawler.state.y - settings.size }),
      open, save, quit: () => save({ on: false }),
      hidden: () => offerBack(),
    };
    crawler = createCrawler({ canvas, hit, host, settings });
  }
  // a row of buttons along the bottom of the page is the taskbar here: it stands on top of it, never over it
  function floorY() {
    let h = innerHeight;
    for (const n of document.querySelectorAll('[data-crawler-floor], nav, footer')) { const r = n.getBoundingClientRect(); if (r.height && r.height < 160 && r.top > innerHeight * 0.6 && r.bottom > innerHeight - 40) h = Math.min(h, r.top); }
    return Math.round(h);
  }
  const rectOf = (n) => { const r = n.getBoundingClientRect(); return { x0: r.left, x1: r.right, y0: r.top, y1: r.bottom }; };
  function offerBack() { back?.remove(); back = el('button', { className: 'cr-b cr-back', type: 'button', textContent: 'Show helper', onclick: () => { back.remove(); back = null; if (crawler) crawler.act('show'); else save({ on: true }); on(); } }); document.body.append(back); }
  function off() { closePop(); crawler?.destroy(); crawler = null; layer?.remove(); layer = null; offerBack(); }

  const take = (waiting, urgent) => { const c = countsFrom({ help: { counts: { waiting, urgent } } }); if (c) Object.assign(data, c); crawler?.wake(); };
  const signedIn = (v) => { data.signedIn = !!v; if (!data.signedIn) data.count = data.urgent = 0; crawler?.wake(); };
  async function read() {
    try {
      // only ever this same site, with the sign-in the browser already holds; a redirect means signed out
      const res = await fetch(FEED_PATH, { credentials: 'same-origin', redirect: 'manual', cache: 'no-store' });
      if (res.type === 'opaqueredirect' || res.status === 401 || res.status === 403) signedIn(false);
      else if (res.ok) { const c = countsFrom(await res.json()); signedIn(true); if (c) take(c.count, c.urgent); }
    } catch { /* offline: keep what we knew */ }
    setTimeout(read, 60000);
  }

  if (settings.on) on(); else offerBack();
  if (opts.feed) read();
  return {
    get crawler() { return crawler; },
    setCounts(waiting, urgent = 0) { data.example = false; take(waiting, urgent); },
    setExampleCounts: take,
    setSignedIn: signedIn,
    turnOn() { save({ on: true }); on(); },
    turnOff() { save({ on: false }); },
  };
}

// a page that only includes the script gets the character; a page that wants to steer it sets this to 'manual'
if (document.documentElement.dataset.crawler !== 'manual') {
  window.crawler = mountCrawler(window.crawlerConfig || {});
  const c = window.crawlerConfig || {};
  if (c.example !== false && !c.feed) setTimeout(() => window.crawler.setExampleCounts(3, 0), 25000);
}
