// The bottom row. It never scrolls and never runs off the screen: the fixed buttons are always whole, as many company
// buttons as really fit (measured) stand between them, and the rest sit behind "More (n)", which opens upwards with a
// search box. On a narrow screen: the four houses, "Companies (n)" and a menu.
export const NARROW = 760;
export const capCount = (n) => (n > 99 ? '99+' : n ? String(n) : '');

/** $: the element maker; items(): companies as {id, name, color, count, needs, state, order}. */
export function createDock({ $, fixed, items, icons, onCompany, onChange, keys: homes = ['feedback', 'trainer', 'pay', 'owner'] }) {
  const phone = () => innerWidth < NARROW;
  const chips = $('ul', { class: 'chips' }), dock = $('nav', { class: 'dock', 'aria-label': 'Buildings' }, chips);
  const make = (key, name, icon, color, fn, extra = {}) => {
    const em = $('em', {}), mark = $('span', { class: 'mark', html: icon }); mark.style.background = color;
    const label = $('span', { class: 'nm' }, name), b = $('button', { class: 'chip', type: 'button', 'data-chip': key, onclick: fn, ...extra }, mark, label, em);
    return { key, b, em, label, li: $('li', {}, b) };
  };
  const set = (el, t) => { if (el.textContent !== t) el.textContent = t; };
  const fx = new Map(fixed.map((f) => [f.key, make(f.key, f.name, f.icon, f.color, f.fn)]));
  const more = make('more', 'More', icons.more, '#4a3f7a', () => toggle('more'), { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' });
  const menu = make('menu', 'Menu', icons.menu, '#4a3f7a', () => toggle('menu'), { 'aria-haspopup': 'dialog', 'aria-expanded': 'false' });
  const companies = new Map();

  // ---- the two panels that open upwards -----------------------------------------------------------------------------
  const search = $('input', { class: 'field', type: 'search', placeholder: 'Find a company', 'aria-label': 'Find a company', autocomplete: 'off', oninput: () => fill() });
  const rows = $('ul', { class: 'poprows' }), empty = $('p', { class: 'soft' });
  const moreBox = $('div', { class: 'pop card', role: 'dialog', 'aria-label': 'All companies', hidden: true }, $('h2', {}, 'All companies'), search, empty, rows);
  const menuBox = $('div', { class: 'pop menu card', role: 'dialog', 'aria-label': 'Menu', hidden: true },
    ['talk', 'map', 'list'].flatMap((k) => fixed.filter((x) => x.key === k)).map((f) => { return $('button', { class: 'btn', type: 'button', onclick: () => { toggle(null); f.fn(); } }, f.name); }));
  let open = null, sig = '';
  const opener = () => (open === 'more' ? more.b : menu.b);
  function toggle(which, quiet) {
    const next = which === open ? null : which, was = open && opener(); open = next;
    moreBox.hidden = open !== 'more'; menuBox.hidden = open !== 'menu'; more.b.setAttribute('aria-expanded', String(open === 'more')); menu.b.setAttribute('aria-expanded', String(open === 'menu'));
    document.body.classList.toggle('popping', !!open);
    if (open === 'more') { search.value = ''; fill(); search.focus({ preventScroll: true }); } else if (open === 'menu') menuBox.querySelector('button').focus({ preventScroll: true }); else if (!quiet && was) was.focus({ preventScroll: true });
    onChange();
  }
  function fill() {
    const q = search.value.trim().toLowerCase(), list = items().slice().sort((a, b) => b.needs - a.needs || b.order - a.order).filter((c) => c.name.toLowerCase().includes(q));
    const s = q + '|' + list.map((c) => c.id + c.count + c.state).join(); if (s === sig && rows.childElementCount === list.length) return; sig = s;
    const had = rows.contains(document.activeElement) ? document.activeElement.dataset.id : null;
    rows.replaceChildren(...list.map((c) => { const dot = $('i', {}); dot.style.background = c.color;
      return $('li', {}, $('button', { type: 'button', 'data-id': c.id, onclick: () => { toggle(null, true); onCompany(c.id); } }, dot, $('span', { class: 'who' }, $('b', {}, c.name), $('small', {}, c.state)), $('em', {}, capCount(c.count)))); }));
    set(empty, list.length ? '' : items().length ? 'No company by that name.' : 'No companies yet.'); empty.hidden = !!list.length;
    if (had) [...rows.querySelectorAll('button')].find((b) => b.dataset.id === had)?.focus({ preventScroll: true });
  }
  function keys(e) {
    if (e.key === 'Escape') { e.stopPropagation(); e.preventDefault(); toggle(null); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return; e.preventDefault();
    const l = [...(open === 'more' ? [search, ...rows.querySelectorAll('button')] : menuBox.querySelectorAll('button'))];
    l[(l.indexOf(document.activeElement) + (e.key === 'ArrowDown' ? 1 : -1) + l.length) % l.length]?.focus();
  }
  moreBox.addEventListener('keydown', keys); menuBox.addEventListener('keydown', keys);
  addEventListener('pointerdown', (e) => { if (open && !moreBox.contains(e.target) && !menuBox.contains(e.target) && !dock.contains(e.target)) toggle(null, true); }, true);

  // ---- which companies fit -------------------------------------------------------------------------------------------
  /** The full name in two lines; only when that cannot be, shortened in the middle so that no two buttons read alike. */
  const seen = new Map(), fitted = new Map(); // name -> what fits on its button: measuring costs too much to do on every letter
  document.fonts?.ready.then(() => { fitted.clear(); layout(true); });
  function labels(list) {
    seen.clear(); const fits = (el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1;
    for (const c of list) {
      const el = companies.get(c.id).label; let text = fitted.get(c.name);
      if (text && !seen.has(text)) { set(el, text); seen.set(text, c.id); continue; }
      text = c.name; el.textContent = text;
      if (!fits(el) || seen.has(text)) {
        text = null;
        for (let keep = c.name.length - 1; keep > 3 && !text; keep--) for (const part of [0.55, 0.3, 0.75, 0.15, 0.9]) {
          const head = Math.max(1, Math.round(keep * part)), t = c.name.slice(0, head).trimEnd() + '…' + c.name.slice(c.name.length - (keep - head)).trimStart();
          if (seen.has(t)) continue; el.textContent = t; if (fits(el)) { text = t; break; }
        }
        for (let n = 2; !text; n++) { const t = c.name.slice(0, 5) + '… ' + n; if (!seen.has(t)) text = t; }
        el.textContent = text;
      }
      seen.set(text, c.id); fitted.set(c.name, text);
    }
  }
  let last = '';
  /** Measures and settles the row. Cheap enough to call often; it changes the page only when the answer changes. */
  function layout(force) {
    const list = items(), narrow = phone(), key = [innerWidth, innerHeight, narrow, list.map((c) => c.id + ':' + c.name + ':' + capCount(c.count) + ':' + c.needs).join()].join('|');
    if (!force && key === last) return; last = key;
    for (const id of companies.keys()) if (!list.some((c) => c.id === id)) companies.delete(id);
    for (const c of list) {
      let k = companies.get(c.id); if (!k) { k = make(c.id, c.name, icons.company, c.color, () => onCompany(c.id)); k.b.classList.add('co'); companies.set(c.id, k); }
      set(k.em, capCount(c.count)); k.b.title = c.name; k.b.setAttribute('aria-label', `${c.name}, ${c.state}`);
      // the console's town shows a company's state on its button as well, by a shape on its colour
      if (c.sign && k.sign !== c.sign.cls) { k.sign = c.sign.cls; k.dot ||= k.b.appendChild($('i', { class: 'sign-dot', 'aria-hidden': 'true' })); k.dot.className = 'sign-dot ' + c.sign.cls; k.dot.textContent = c.sign.mark; }
    }
    const order = list.slice().sort((a, b) => b.needs - a.needs || b.order - a.order), F = (k) => fx.get(k).li, focus = chips.contains(document.activeElement) ? document.activeElement : null;
    dock.classList.toggle('narrow', narrow);
    const place = (nodes) => { if (nodes.length !== chips.children.length || nodes.some((n, i) => chips.children[i] !== n)) chips.replaceChildren(...nodes); if (focus && focus.isConnected && document.activeElement !== focus) focus.focus({ preventScroll: true }); };
    const houses = homes.map(F), talk = fx.has('talk') ? [F('talk')] : [];
    if (narrow) {
      set(more.label, `Companies (${list.length})`); set(more.em, capCount(list.reduce((s, c) => s + c.count, 0))); place([...houses, more.li, menu.li]);
      more.b.setAttribute('aria-label', `Companies, ${list.length}`);
    } else {
      set(more.label, `More (${list.length})`); set(more.em, '99+');
      // all of them first, to measure; the changes are made before the next picture is drawn
      place([...talk, ...houses, ...order.map((c) => companies.get(c.id).li), more.li, F('map'), F('list')]);
      labels(order);
      const css = getComputedStyle(chips), gap = parseFloat(css.columnGap) || 0, wide = (li) => li.getBoundingClientRect().width + gap;
      let room = dock.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight) + gap - [...talk, ...houses, F('map'), F('list')].reduce((s, li) => s + wide(li), 0);
      const widths = order.map((c) => wide(companies.get(c.id).li)); let n = order.length;
      if (widths.reduce((s, w) => s + w, 0) > room) { room -= wide(more.li); for (n = 0; n < order.length && room >= widths[n]; n++) room -= widths[n]; }
      const rest = order.slice(n);
      set(more.label, `More (${rest.length})`); set(more.em, capCount(rest.reduce((s, c) => s + c.count, 0))); more.b.setAttribute('aria-label', `More companies, ${rest.length} not shown`);
      place([...talk, ...houses, ...order.slice(0, n).map((c) => companies.get(c.id).li), ...(rest.length ? [more.li] : []), F('map'), F('list')]);
    }
    if (open === 'menu' && !narrow) toggle(null, true); if (open === 'more' && !narrow && !more.li.isConnected) toggle(null, true);
  }
  function refresh() { layout(); if (open === 'more') fill(); }
  function mark(pressed) { for (const [k, v] of [...fx, ...companies]) v.b.setAttribute('aria-pressed', String(pressed(k))); }
  function count(key, n) { const k = fx.get(key); set(k.em, capCount(n)); }
  return { el: dock, pops: [moreBox, menuBox], refresh, layout, mark, count, close: () => open && toggle(null), get open() { return open; } };
}
