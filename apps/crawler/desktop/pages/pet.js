// The character in its own small see-through window. The window moves; the character stays put inside it.
import { createCrawler } from '../../js/crawler.js';
import { addCharacters } from '../../js/safety.js';
import { loadOwn } from '../../js/cast.js';

const canvas = document.getElementById('c'), hit = document.getElementById('hit');
const calm = matchMedia('(prefers-reduced-motion: reduce)');
const first = await window.desk.start();
if (addCharacters(first.own)) await loadOwn();
let env = first.env, box = { x: 0, y: 0, w: 0, h: 0 };

const host = {
  dpr: () => devicePixelRatio || 1,
  world: () => env.world,
  place(left, top, w, h, b, more = []) {
    box = b; hit.style.transform = `translate(${b.x}px, ${b.y}px)`; hit.style.width = `${b.w}px`; hit.style.height = `${b.h}px`;
    window.desk.send('place', { left, top, w, h, box, more });
  },
  show: (v) => window.desk.send('show', v),
  hit() {}, // the app itself decides when clicks go through: see logic.js
  held: (v) => window.desk.send('held', v),
  env: () => ({ ...env, avoid: [], perches: [], reducedMotion: calm.matches }),
  toWorld: (e) => ({ x: e.screenX - env.origin.x, y: e.screenY - env.origin.y }),
  menu: () => window.desk.send('menu'),
  menuExtra: (items) => window.desk.send('menuExtra', items),
  light: (spec) => window.desk.send('light', spec),
  panel: (kind) => window.desk.send('panel', kind),
  open: () => window.desk.send('open'),
  save: (patch) => window.desk.send('save', patch),
  quit() {},
};

let crawler;
try { crawler = createCrawler({ canvas, hit, host, settings: first.settings }); }
catch (err) { window.desk.send('broken'); throw err; }
window.desk.on('env', (next) => { env = next; });
window.desk.on('settings', (s) => crawler.apply(s));
window.desk.on('act', (a) => (typeof a === 'string' ? crawler.act(a) : crawler.act(a.action, a.arg)));
