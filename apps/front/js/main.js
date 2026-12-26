// The home page's behaviour. The words are all in the page already; this answers presses, lets headlines rise,
// and, where the film runs (mode.js has decided), turns scrolling into the one number the film is drawn from.
// On a small screen the same scroll moves the pictures' layers instead.
import { isDark } from './palette.js';

const root = document.documentElement;
const $ = (s, at = document) => at.querySelector(s), $$ = (s, at = document) => [...at.querySelectorAll(s)];
const ramp = (t, a, b) => { const q = Math.min(1, Math.max(0, (t - a) / (b - a))); return q * q * (3 - 2 * q); };
const lerp = (a, b, q) => a + (b - a) * q;
const rupees = (n) => `₹${n.toLocaleString('en-IN')}`;
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Filled by the film, when it runs. */
let film = null;

// ---- the answer card: press, and the page answers. Nothing is sent. ----
const card = $('.answer'), said = $('.answer .said');
for (const button of $$('.answer button')) {
  button.setAttribute('aria-pressed', 'false');
  button.addEventListener('click', () => {
    for (const other of $$('.answer button')) other.setAttribute('aria-pressed', String(other === button));
    said.textContent = button.dataset.say;
    const yes = button.textContent === 'Accept';
    film?.decide(yes);
    $('.scene-answer')?.classList.toggle('accepted', yes);
  });
}

// ---- the departments: one at a time, and the list and the houses answer each other ----
const rows = $$('.depts li');
let picked = null;
function pick(house) {
  if (house === picked) return;
  picked = house;
  for (const row of rows) {
    const on = row.dataset.house === house;
    row.classList.toggle('on', on);
    $('button', row).setAttribute('aria-pressed', String(on));
  }
  film?.select(house);
}
for (const row of rows) {
  const button = $('button', row);
  button.addEventListener('focus', () => pick(row.dataset.house));
  button.addEventListener('click', () => pick(row.dataset.house));
  button.addEventListener('pointerenter', (e) => { if (e.pointerType === 'mouse') pick(row.dataset.house); });
}

// ---- headlines rise word by word out of their line's mask, once ----
const headlines = calm ? [] : $$('.ch h1, .ch h2').filter((h) => !h.closest('.glance'));
function split(h) {
  const text = h.dataset.text ??= h.textContent.trim();
  h.textContent = '';
  const words = text.split(' ').map((w) => Object.assign(document.createElement('span'), { textContent: `${w} ` }));
  h.append(...words);
  const lines = [];
  for (const w of words) {
    if (!lines.length || Math.abs(w.offsetTop - lines.at(-1).top) > 4) lines.push({ top: w.offsetTop, text: '' });
    lines.at(-1).text += w.textContent;
  }
  h.textContent = '';
  h.setAttribute('aria-label', text);
  let n = 0;
  h.append(...lines.map((line) => {
    const mask = Object.assign(document.createElement('span'), { className: 'ln' });
    mask.setAttribute('aria-hidden', 'true');
    for (const word of line.text.trim().split(' ')) {
      const i = Object.assign(document.createElement('i'), { textContent: word });
      i.style.setProperty('--w', String(n++));
      mask.append(i, ' ');
    }
    return mask;
  }));
}
const rise = (section) => section.classList.add('rise');
if (headlines.length) {
  document.fonts.ready.then(() => {
    headlines.forEach(split);
    root.classList.add('split');
    requestAnimationFrame(() => rise($('.ch-dawn')));
  });
  let wide = innerWidth, wait = 0;
  addEventListener('resize', () => {
    if (innerWidth === wide) return;
    wide = innerWidth;
    clearTimeout(wait);
    wait = setTimeout(() => headlines.forEach(split), 200);
  });
}

// ---- the still page: each scene comes in as it is reached ----
if (root.classList.contains('stills')) {
  const seen = new IntersectionObserver((list) => {
    for (const e of list) if (e.isIntersecting) { e.target.classList.add('seen'); rise(e.target); seen.unobserve(e.target); }
  }, { rootMargin: '0px 0px -8% 0px' });
  for (const section of $$('.ch')) seen.observe(section);
}

// ---- small screens: the pictures in layers, moved by the scroll (transform and opacity only) ----
/** For each scene, where each of its layers is when the scroll has taken it `p` of the way (0 to 1). */
const MOVES = {
  dawn: { base: (p) => ({ s: lerp(1.28, 1, p) }) },
  ask: { base: (p) => ({ s: lerp(1.16, 1, p) }), line: (p) => ({ wipe: ramp(p, 0.1, 0.85), s: lerp(1.16, 1, p) }) },
  work: {
    base: () => ({}), white: (p) => ({ o: 1 - ramp(p, 0.16, 0.3) }),
    roof: (p) => ({ o: ramp(p, 0.14, 0.2) * (1 - ramp(p, 0.4, 0.55)), y: -26 * ramp(p, 0.2, 0.55) }),
    'leaf-1': (p) => ({ o: ramp(p, 0.45, 0.55), y: lerp(120, 0, ramp(p, 0.45, 0.66)), s: lerp(0.5, 1, ramp(p, 0.45, 0.66)) }),
    'leaf-2': (p) => ({ o: ramp(p, 0.55, 0.65), y: lerp(120, 0, ramp(p, 0.55, 0.76)), s: lerp(0.5, 1, ramp(p, 0.55, 0.76)) }),
    'leaf-3': (p) => ({ o: ramp(p, 0.65, 0.75), y: lerp(120, 0, ramp(p, 0.65, 0.86)), s: lerp(0.5, 1, ramp(p, 0.65, 0.86)) }),
  },
  check: { base: () => ({}), ring: (p) => ({ o: ramp(p, 0.15, 0.45), s: lerp(1.35, 1, ramp(p, 0.15, 0.7)) }) },
  answer: {
    base: (p) => ({ s: lerp(1.2, 1, p) }), colour: (p) => ({ s: lerp(1.2, 1, p) }),
    'leaf-hall': (p) => { const q = ramp(p, 0.1, 0.75); return { o: ramp(p, 0.1, 0.2), x: lerp(-70, 0, q), y: lerp(-260, 0, q), s: lerp(1.5, 0.82, q), r: lerp(-14, 3, q) }; },
  },
  departments: { base: (p) => ({ s: lerp(1.12, 1, p) }), colour: (p) => ({ o: ramp(p, 0.2, 0.7), s: lerp(1.12, 1, p) }) },
  ambrose: { base: (p) => ({ s: lerp(1.14, 1, p) }), arcs: (p) => ({ o: ramp(p, 0.15, 0.55), s: lerp(0.55, 1, ramp(p, 0.15, 0.7)) }) },
  night: { base: (p) => ({ s: lerp(1.35, 1, p), o: lerp(0.25, 1, ramp(p, 0, 0.55)) }) },
};
if (root.classList.contains('scenes')) {
  const scenes = $$('.scene').map((el) => {
    const id = el.closest('.ch').id;
    return { el, view: $('.view', el), layers: Object.entries(MOVES[id]).map(([name, at]) => ({ name, at, el: $(`.${name.startsWith('leaf') ? name : `l-${name}`}`, el) })) };
  });
  const near = new Set();
  let queued = 0;
  const move = () => {
    queued = 0;
    for (const { el, view, layers } of near) {
      const box = el.getBoundingClientRect(), from = innerHeight * 0.55, to = Math.min(innerHeight * 0.1, innerHeight - view.offsetHeight - 8) - (box.height - view.offsetHeight);
      const p = Math.min(1, Math.max(0, (from - box.top) / Math.max(1, from - to)));
      for (const layer of layers) {
        const { o = 1, x = 0, y = 0, s = 1, r = 0, wipe } = layer.at(p);
        const style = layer.el.style;
        if (layer.name !== 'colour' || el.classList.contains('scene-departments')) style.opacity = o.toFixed(3);
        if (wipe === undefined) style.transform = `translate3d(${x.toFixed(1)}%, ${y.toFixed(1)}%, 0) rotate(${r.toFixed(1)}deg) scale(${s.toFixed(3)})`;
        else { // a wipe made of two opposite moves, so nothing is painted again
          style.transform = `translate3d(${((wipe - 1) * 100).toFixed(2)}%, 0, 0)`;
          layer.el.firstElementChild.style.transform = `translate3d(${((1 - wipe) * 100).toFixed(2)}%, 0, 0) scale(${s.toFixed(3)})`;
        }
      }
    }
  };
  const later = () => { queued ||= requestAnimationFrame(move); };
  const watch = new IntersectionObserver((list) => {
    for (const e of list) { const s = scenes.find((s) => s.el === e.target); e.isIntersecting ? near.add(s) : near.delete(s); }
    later();
  }, { rootMargin: '20% 0px' });
  for (const s of scenes) watch.observe(s.el);
  addEventListener('scroll', later, { passive: true });
  addEventListener('resize', later);
  addEventListener('pagehide', (e) => { if (!e.persisted) { watch.disconnect(); cancelAnimationFrame(queued); } });
}

// ---- the film ----
const script = (src) => new Promise((done, failed) => {
  const el = document.createElement('script');
  el.src = src; el.onload = done; el.onerror = failed;
  document.head.append(el);
});

function fallBack() {
  root.classList.replace('film', 'stills');
  for (const section of $$('.ch')) { section.classList.add('seen'); rise(section); }
  for (const el of $$('.chip')) el.remove();
  for (const el of $$('.words, .words span, .answer, .ledger [data-amount], .ledger [data-total], .verdict')) el.removeAttribute('style');
  film = null;
}

/** The matrix that lays a w by h box, from its own place, onto four points (top left, top right, bottom right, bottom left). */
function onto(w, h, points, origin) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = points.map((p) => [p.x - origin.x, p.y - origin.y]);
  const dx1 = x1 - x2, dx2 = x3 - x2, dy1 = y1 - y2, dy2 = y3 - y2, sx = x0 - x1 + x2 - x3, sy = y0 - y1 + y2 - y3;
  const det = dx1 * dy2 - dx2 * dy1 || 1;
  const g = (sx * dy2 - dx2 * sy) / det, k = (dx1 * sy - sx * dy1) / det;
  const a = (x1 - x0 + g * x1) / w, b = (x3 - x0 + k * x3) / h, d = (y1 - y0 + g * y1) / w, e = (y3 - y0 + k * y3) / h;
  return `matrix3d(${a},${d},0,${g / w},${b},${e},0,${k / h},0,0,1,0,${x0},${y0},0,1)`;
}

/** The card as a picture, word for word where the page has it, for the sheet the film carries. */
function drawCard() {
  const box = card.getBoundingClientRect(), k = 2;
  const c = document.createElement('canvas');
  c.width = Math.round(box.width * k); c.height = Math.round(box.height * k);
  const g = c.getContext('2d');
  g.scale(k, k);
  g.fillStyle = '#fbfaf7';
  g.beginPath(); g.roundRect(0, 0, box.width, box.height, parseFloat(getComputedStyle(card).borderRadius) || 0); g.fill();
  for (const button of $$('button', card)) {
    const r = button.getBoundingClientRect();
    g.strokeStyle = '#161a2b'; g.lineWidth = 1;
    g.beginPath(); g.roundRect(r.x - box.x, r.y - box.y, r.width, r.height, r.height / 2); g.stroke();
  }
  const range = document.createRange(), walk = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
  g.textBaseline = 'middle';
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const style = getComputedStyle(node.parentElement);
    g.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
    g.fillStyle = style.color;
    g.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing;
    for (const word of node.textContent.matchAll(/\S+/g)) {
      range.setStart(node, word.index); range.setEnd(node, word.index + word[0].length);
      const r = range.getBoundingClientRect();
      g.fillText(word[0], r.x - box.x, r.y - box.y + r.height / 2);
    }
  }
  return c;
}

async function run() {
  await script('/front/vendor/gsap.min.js');
  await script('/front/vendor/ScrollTrigger.min.js');
  const { gsap, ScrollTrigger } = window;
  gsap.registerPlugin(ScrollTrigger);

  const sections = $$('.ch'), words = sections.map((s) => $('.words', s)), links = $$('.reel a'), reel = $('.reel');
  const stage = $('.stage'), canvas = $('#town'), slot = $('.slot');

  // the question, letter by letter; read out whole
  const question = $('.question');
  const letters = [...question.dataset.question].map((c) => Object.assign(document.createElement('span'), { textContent: c }));
  question.textContent = '';
  question.setAttribute('aria-label', question.dataset.question);
  for (const l of letters) l.setAttribute('aria-hidden', 'true');
  question.append(...letters);

  const workSums = $$('[data-ledger="work"] [data-amount]'), workTotal = $('[data-ledger="work"] [data-total]');
  const checkRows = $$('[data-ledger="check"] tbody th'), checkTotal = $('[data-ledger="check"] [data-total]'), verdict = $('.verdict');
  const chips = workSums.map((el) => {
    const chip = Object.assign(document.createElement('p'), { className: 'chip', textContent: el.textContent, hidden: true });
    chip.setAttribute('aria-hidden', 'true');
    document.body.append(chip);
    return chip;
  });

  let ticks = null, typed = -1, chapter = -1, tone = '', atDepartments = false, laid = 0;

  /** The finished work: a sheet in the scene until it has risen, then the card itself, laid on the same four points. */
  function takeOver(t) {
    const q = ramp(t, 4.3, 4.47), here = !film || t >= 4.295;
    card.classList.toggle('here', here);
    if (!film || !here || q >= 1) { if (laid) { card.style.transform = ''; laid = 0; } return; }
    const to = slot.getBoundingClientRect(), w = card.offsetWidth, h = card.offsetHeight;
    const ends = [{ x: to.x, y: to.y }, { x: to.x + w, y: to.y }, { x: to.x + w, y: to.y + h }, { x: to.x, y: to.y + h }];
    card.style.transform = onto(w, h, film.sheetQuad().map((p, i) => ({ x: lerp(p.x, ends[i].x, q), y: lerp(p.y, ends[i].y, q) })), to);
    laid = 1;
  }

  /** Everything in the page that goes with the film's time. */
  function stagecraft(t) {
    const now = Math.min(7, Math.max(0, Math.round(t - 0.15)));
    if (now !== chapter) {
      chapter = now;
      root.dataset.ch = String(now);
      links.forEach((a, i) => (i === now ? a.setAttribute('aria-current', 'step') : a.removeAttribute('aria-current')));
    }
    reel.style.setProperty('--done', (t / 7).toFixed(4));
    words.forEach((el, i) => {
      // one chapter's words are gone before the next one's come: out by i + 0.76, in from i + 0.78
      const v = (i === 0 ? 1 : ramp(t, i - 0.22, i - 0.02)) * (i === 7 ? 1 : 1 - ramp(t, i + 0.6, i + 0.76));
      el.style.opacity = v.toFixed(3);
      el.style.transform = v >= 1 ? '' : `translate3d(0, ${((1 - v) * (t > i ? -26 : 26)).toFixed(1)}px, 0)`;
      if (v > 0.15) rise(sections[i]);
    });
    const count = Math.round(ramp(t, 1.0, 1.26) * letters.length);
    if (count !== typed) {
      typed = count;
      letters.forEach((l, i) => { l.className = (i < count ? 'on' : '') + (i === Math.max(0, count - 1) && count < letters.length ? ' caret' : ''); });
    }
    // the figures leave their sheets and land in the ledger; the total is the sum of what has landed
    let landed = 0;
    workSums.forEach((el, i) => {
      const q = ramp(t, 2.22 + i * 0.07, 2.38 + i * 0.07), flying = !!film && q > 0 && q < 1;
      el.style.opacity = q >= 1 || !film ? '1' : '0';
      if (q >= 1) landed += Number(el.dataset.amount);
      chips[i].hidden = !flying;
      if (flying) {
        const from = film.sheetPoint(i), to = el.getBoundingClientRect(), box = chips[i];
        const x = from.x + (to.right - box.offsetWidth + 10 - from.x) * q, y = from.y + (to.top - 2 - from.y) * q - Math.sin(q * Math.PI) * 60;
        box.style.transform = `translate3d(${x.toFixed(1)}px, ${y.toFixed(1)}px, 0)`;
      }
    });
    workTotal.textContent = rupees(landed);
    checkRows.forEach((el, i) => el.parentElement.classList.toggle('checked', t > 3.1 + i * 0.1));
    checkTotal.style.opacity = t > 3.38 ? '1' : '0.25';
    verdict.style.opacity = t > 3.42 ? '1' : '0';
    takeOver(t);
    // let go of a department on leaving its chapter; one picked by keyboard on the way there is kept
    const here = t >= 4.7 && t <= 5.9;
    if (picked && atDepartments && !here) pick(null);
    atDepartments = here;
  }

  let ground = '';
  function lit({ t, bg, glow, far, low }) {
    // ink or light words, by how dark the ground behind them is now
    const now = `${bg}${glow}${far}${low.toFixed(3)}`;
    if (ground !== now) {
      ground = now;
      const next = isDark(bg) ? 'dark' : '';
      if (next !== tone) { tone = next; root.dataset.tone = next; }
      root.style.setProperty('--sky', bg);
      for (const [name, value] of [['--glow', glow], ['--far', far], ['--gx', `${lerp(74, 50, low).toFixed(1)}%`], ['--gy', `${lerp(58, 96, low).toFixed(1)}%`]]) stage.style.setProperty(name, value);
    }
    if (t > 4.29 && t < 4.48) takeOver(t); // the frame has just moved the sheet
  }

  // Where each chapter starts, and where its own action has played: the film's time against the scroll.
  const marks = () => sections.flatMap((s, i) => {
    const top = s.offsetTop, hold = Math.max(0, s.offsetHeight - innerHeight);
    return i === sections.length - 1 ? [[top, i]] : [[top, i], [top + hold, i + 0.6]];
  });
  const clock = { t: 0 };
  function time() {
    ticks?.scrollTrigger.kill(); ticks?.kill();
    ticks = gsap.timeline({ defaults: { ease: 'none' }, scrollTrigger: { start: 0, end: 'max', scrub: 0.6 }, onUpdate: () => { film?.set(clock.t); stagecraft(clock.t); } });
    const list = marks(), end = document.documentElement.scrollHeight - innerHeight;
    for (let i = 1; i < list.length; i++) ticks.fromTo(clock, { t: list[i - 1][1] }, { t: list[i][1], duration: Math.max(1, list[i][0] - list[i - 1][0]), immediateRender: false }, list[i - 1][0]);
    ticks.to({}, { duration: Math.max(1, end - list[list.length - 1][0]) }, list[list.length - 1][0]);
  }
  time();
  stagecraft(0);

  /** A chapter's name in the progress line goes to where that chapter has played. */
  const goTo = (id, behavior) => {
    const s = document.getElementById(id);
    if (!s) return false;
    window.scrollTo({ top: s.offsetTop + Math.max(0, s.offsetHeight - innerHeight) * 0.9, behavior });
    return true;
  };
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[href^="#"]');
    if (!a || a.classList.contains('skip') || e.metaKey || e.ctrlKey) return;
    const id = a.getAttribute('href').slice(1);
    if (!sections.some((s) => s.id === id)) return;
    e.preventDefault();
    history.replaceState(null, '', `#${id}`);
    goTo(id, 'smooth');
  });
  if (location.hash) goTo(location.hash.slice(1), 'instant');
  // reached by keyboard: a chapter that is not on the stage comes to it
  document.addEventListener('focusin', (e) => {
    const s = e.target.closest?.('.ch');
    if (!s || !e.target.matches(':focus-visible')) return;
    requestAnimationFrame(() => {
      const from = s.offsetTop, hold = Math.max(0, s.offsetHeight - innerHeight);
      if (s.id === 'answer' ? clock.t < 4.47 || clock.t > 4.62 : scrollY < from - innerHeight * 0.05 || scrollY > from + hold) goTo(s.id, 'instant');
    });
  });

  // leaving for good: nothing of the film is left behind (a page kept for "back" stays as it was)
  let gone = false;
  addEventListener('pagehide', (e) => {
    if (e.persisted) return;
    gone = true;
    ScrollTrigger.getAll().forEach((s) => s.kill());
    gsap.globalTimeline.clear();
    film?.dispose();
    film = null;
    window.__front = { disposed: true };
  });
  // the model itself, once the words are on the screen
  await new Promise((done) => requestAnimationFrame(() => setTimeout(done, 0)));
  const { createFilm } = await import('./film.js');
  const made = await createFilm(canvas, {
    gsap,
    onFrame: (frame) => { lit(frame); if (!stage.classList.contains('ready')) stage.classList.add('ready'); },
  });
  if (gone) return made.dispose();
  film = made;

  /** Where the words are, so that the model is composed beside them (below them, on the first screen). */
  function compose() {
    const side = words[2].offsetParent ? words[2] : words[1];
    const dawn = $('.ch-dawn .words');
    film.layout({ textRight: Math.round(side.offsetLeft + side.offsetWidth), heroBottom: Math.round(dawn.offsetTop + dawn.offsetHeight), top: 72, bottom: 62 });
  }
  const size = () => { film.resize(stage.clientWidth, stage.clientHeight); compose(); };
  size();
  await document.fonts.ready;
  compose();
  if (card.offsetWidth) film.setCard(drawCard());
  film.set(clock.t || 0.0005);
  stagecraft(clock.t);
  // the picture stands in only where the town is long in coming; where it has not been seen, the town is drawn on
  const poster = $('.poster', stage), unseen = scrollY < innerHeight * 0.3 && Number(getComputedStyle(poster).opacity) < 0.05;
  if (unseen) poster.style.display = 'none';
  await film.start(unseen);
  if (gone) return;

  let wait = 0;
  addEventListener('resize', () => { clearTimeout(wait); wait = setTimeout(() => { if (!film) return; size(); film.setCard(drawCard()); time(); ScrollTrigger.refresh(); }, 180); });
  // the town leans a little towards the pointer
  addEventListener('pointermove', (e) => { if (e.pointerType === 'mouse') film?.lean(e.clientX / innerWidth * 2 - 1, e.clientY / innerHeight * 2 - 1); }, { passive: true });
  document.documentElement.addEventListener('pointerleave', () => film?.lean(0, 0));
  // point at a department's tile on the first screen, and its house in the town answers
  for (const tile of $$('.glance [data-house]')) {
    const answer = () => { if (clock.t < 0.6) film?.wave(tile.dataset.house); };
    tile.addEventListener('pointerenter', answer); tile.addEventListener('focusin', answer);
  }
  // point at a house
  let at = null;
  const under = (e) => (film && clock.t > 4.8 && clock.t < 5.8 && !e.target.closest?.('.words, a, button') ? film.pick(e.clientX, e.clientY) : null);
  addEventListener('pointermove', (e) => {
    if (at || e.pointerType !== 'mouse') return;
    at = requestAnimationFrame(() => { at = null; const house = under(e); canvas.classList.toggle('over', !!house); if (house) pick(house); });
  }, { passive: true });
  addEventListener('click', (e) => { const house = under(e); if (house) pick(house); });

  canvas.addEventListener('film-lost', () => { ticks?.scrollTrigger.kill(); ticks?.kill(); fallBack(); });
  window.__front = { stats: () => film.stats(), time: () => clock.t, film: () => film };
}

if (root.classList.contains('film')) run().catch((error) => { console.warn('The film could not run; the still page is shown.', error); fallBack(); });
