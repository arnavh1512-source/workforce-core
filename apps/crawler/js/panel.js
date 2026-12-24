// The small panels: Ask something, What needs me?, and Settings. Used as a popover in our web pages and as a
// little window in the desktop app. All text is put in as plain text.
import { reply, needsMe } from './ask.js';
import { CHARACTERS, SIZES, PROMISES } from './safety.js';

const el = (tag, props = {}, ...kids) => { const n = document.createElement(tag); Object.assign(n, props); n.append(...kids); return n; };

/** ctx: { state(): {signedIn, count, example}, settings(), save(patch), open(), close(), desktop } */
export function buildPanel(kind, ctx) {
  const title = { ask: 'Ask something', needs: 'What needs me?', settings: 'Settings' }[kind] || 'Ask something';
  const close = el('button', { className: 'cr-x', type: 'button', textContent: '×', ariaLabel: 'Close', onclick: () => ctx.close() });
  const root = el('section', { className: `cr-panel cr-${kind}` }, el('header', {}, el('h2', { textContent: title }), close));
  root.addEventListener('keydown', (e) => { if (e.key === 'Escape') ctx.close(); });
  const dash = el('button', { className: 'cr-b cr-go', type: 'button', textContent: 'Open the dashboard', onclick: () => ctx.open() });

  if (kind === 'needs') root.append(el('p', { textContent: needsMe(ctx.state()) }), dash);
  else if (kind === 'ask') {
    const log = el('div', { className: 'cr-log', role: 'log' }), say = (who, text) => { log.append(el('p', { className: `cr-${who}`, textContent: text })); log.scrollTop = log.scrollHeight; };
    const field = el('input', { type: 'text', maxLength: 300, placeholder: 'Type here', ariaLabel: 'Your question', autocomplete: 'off' });
    const form = el('form', {}, field, el('button', { className: 'cr-b', textContent: 'Ask' }));
    form.onsubmit = (e) => { e.preventDefault(); const q = field.value.trim(); if (!q) return; field.value = ''; say('me', q); say('them', reply(q, ctx.state())); };
    say('them', 'Hello! This is an example town until it is connected. I can answer, but approving is done by you in the dashboard.');
    root.append(log, form, dash);
    queueMicrotask(() => field.focus());
  } else {
    const s = ctx.settings();
    const size = el('input', { type: 'range', min: SIZES.min, max: SIZES.max, step: 5, value: s.size, oninput: () => ctx.save({ size: Number(size.value) }) });
    const who = el('select', { onchange: () => ctx.save({ character: who.value }) }, ...CHARACTERS.map(([id, name]) => el('option', { value: id, textContent: name, selected: id === s.character })));
    const mode = el('select', { onchange: () => ctx.save({ mode: mode.value }) }, ...[['lively', 'Lively'], ['calm', 'Calm']].map(([v, t]) => el('option', { value: v, textContent: t, selected: v === s.mode })));
    const day = el('input', { type: 'text', maxLength: 5, size: 6, placeholder: 'MM-DD', value: s.specialDay, ariaLabel: 'A special day, month then day', onchange: () => ctx.save({ specialDay: day.value.trim() }) });
    const check = (key, label) => { const b = el('input', { type: 'checkbox', checked: !!s[key], onchange: () => ctx.save({ [key]: b.checked }) }); return el('label', { className: 'cr-check' }, b, label); };
    root.append(el('label', {}, 'Size', size), el('label', {}, 'Character', who),
      el('label', {}, 'How busy', mode), el('label', {}, 'A special day (month-day)', day),
      ctx.desktop ? check('startWithComputer', 'Start when my computer starts') : check('on', 'Show the character on our pages'),
      ...(ctx.desktop ? [check('restInCalls', 'Rest during calls')] : []),
      el('h3', { textContent: 'What it does and does not do' }), el('ul', {}, ...PROMISES.map((t) => el('li', { textContent: t }))),
      el('p', { className: 'cr-small', textContent: 'Phones: Android can show it over other apps only if you allow that. iPhone does not let any app draw over other apps, so there it can only be a home-screen widget and a character inside our site.' }));
  }
  return root;
}
