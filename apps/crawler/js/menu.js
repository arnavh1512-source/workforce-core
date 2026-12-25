// The right-click menu as plain data, so the web page and the desktop app show the same one.
import { CHARACTERS } from './safety.js';

export const SIZE_CHOICES = [[42, 'Smallest'], [55, 'Normal'], [80, 'Bigger'], [110, 'Big'], [160, 'Biggest']];

/** extra: entries for the character on screen (its forms, friends to invite), made by the helper itself. */
export function menuItems(settings, { web = false, now = Date.now(), extra = [] } = {}) {
  const quiet = settings.quietUntil > now;
  return [
    { label: 'Ask something', action: 'ask' },
    { label: 'What needs me?', action: 'needs' },
    { label: quiet ? 'End quiet time' : 'Quiet for an hour', action: 'quiet' },
    { label: 'Smaller or bigger', items: SIZE_CHOICES.map(([v, label]) => ({ label, action: 'size', arg: v, checked: settings.size === v })) },
    { label: 'Change character', items: CHARACTERS.map(([id, label]) => ({ label, action: 'character', arg: id, checked: settings.character === id })) },
    { label: 'Do something', action: 'do' },
    ...extra,
    { label: 'Calm or lively', items: [['calm', 'Calm'], ['lively', 'Lively']].map(([v, label]) => ({ label, action: 'mode', arg: v, checked: settings.mode === v })) },
    { label: 'Settings', action: 'settings' },
    { label: 'Hide', action: 'hide' },
    { label: web ? 'Turn off' : 'Quit', action: 'quit' },
  ];
}

const EXTRA_ACTIONS = ['form', 'beam', 'invite', 'play', 'fight', 'home'];
/** Entries that came from the page: plain words and a few known actions only. */
export function cleanExtra(items, depth = 0) {
  if (!Array.isArray(items)) return [];
  return items.slice(0, 20).flatMap((i) => {
    if (!i || typeof i.label !== 'string') return [];
    const label = i.label.slice(0, 40);
    if (Array.isArray(i.items)) return depth ? [] : [{ label, items: cleanExtra(i.items, 1) }];
    if (!EXTRA_ACTIONS.includes(i.action)) return [];
    return [{ label, action: i.action, ...(typeof i.arg === 'string' ? { arg: i.arg.slice(0, 40) } : {}), ...(typeof i.checked === 'boolean' ? { checked: i.checked } : {}) }];
  });
}
