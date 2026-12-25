// What may come in, what may be shown and where a click may go. Plain functions: no page, no network.

const whole = (n) => Number.isInteger(n) && n > 0 ? Math.min(n, 100000) : 0;
/** Where the numbers come from: the dashboard's own data (docs/owner-dashboard.md, the `help` block). */
export const FEED_PATH = '/owner/dashboard.json';
/**
 * The only things taken from the server are two whole numbers: how many messages wait, and how many of those are
 * urgent. The rest of the answer (names, messages) is never kept. null when the answer says nothing about them.
 */
export function countsFrom(payload) {
  const c = payload?.help?.counts;
  if (!c || typeof c !== 'object' || !Number.isInteger(c.waiting)) return null;
  const count = whole(c.waiting);
  // results ready in Outcome: only when the server says so; it is never made up here
  const ready = whole(payload.outcome?.counts?.ready);
  return { count, urgent: Math.min(whole(c.urgent), count), ...(ready ? { results: ready } : {}) };
}

/** What the sign says. Never anything but a number. */
export function signText(count, signedIn) {
  if (!signedIn || !Number.isInteger(count) || count <= 0) return '';
  return count > 99 ? '99+' : String(count);
}
/** How many of them to mark urgent on the sign: never more than it shows, and nothing when signed out. */
export function urgentShown(urgent, count, signedIn) {
  if (!signText(count, signedIn) || !Number.isInteger(urgent) || urgent <= 0) return 0;
  return Math.min(urgent, count, 99);
}

/** Our own address as an origin, or '' if it is not a plain https address. */
export function ownOrigin(address) {
  if (typeof address !== 'string') return '';
  let u; try { u = new URL(address.trim()); } catch { return ''; }
  return u.protocol === 'https:' && !u.username && !u.password && u.hostname ? u.origin : '';
}

/** A link on our own address, or null. `path` must start with one slash. */
export function ownUrl(address, path) {
  const origin = ownOrigin(address);
  if (!origin || typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//') || path.includes('\\')) return null;
  const u = new URL(path, origin);
  return u.origin === origin ? u.href : null;
}

/** Where a click goes: the owner's town, or a company user's Home. */
export const dashboardPath = (role) => role === 'company' ? '/home' : '/owner';

export const CHARACTERS = [['mochi', 'Mochi'], ['ryo', 'Ryo'], ['kaito', 'Kaito'], ['noct', 'Noct'], ['kin', 'Kin'], ['gigi', 'Guide'], ['fern', 'File Sorter'], ['ambrose', 'Advisor'], ['tam', 'Trainer'], ['bruno', 'Boss']];
/** The owner's own copy can carry characters of their own (see pack.mjs --own). They come first in the list. */
export function addCharacters(own) {
  const fresh = (Array.isArray(own) ? own : []).filter((c) => Array.isArray(c) && /^own-[a-z]{1,20}$/.test(c[0]) && typeof c[1] === 'string' && c[1].length <= 40 && !CHARACTERS.some(([id]) => id === c[0]));
  CHARACTERS.unshift(...fresh);
  return fresh.length;
}
export const SIZES = { min: 40, max: 180, normal: 55 };
export const MODES = ['lively', 'calm'];
/** A day of the year as MM-DD, or ''. */
export const dayOf = (v) => (typeof v === 'string' && /^(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(v) ? v : '');
export const DEFAULTS = Object.freeze({ on: true, size: SIZES.normal, character: 'mochi', startWithComputer: false, quietUntil: 0, mode: 'lively', specialDay: '', restInCalls: true });

/** Saved settings can be old, broken or edited by hand: keep only what makes sense. */
export function cleanSettings(raw) {
  const o = raw && typeof raw === 'object' ? raw : {};
  const size = Number(o.size);
  return {
    on: o.on !== false,
    size: Number.isFinite(size) ? Math.round(Math.min(SIZES.max, Math.max(SIZES.min, size))) : SIZES.normal,
    character: CHARACTERS.some(([id]) => id === o.character) ? o.character : DEFAULTS.character,
    startWithComputer: o.startWithComputer === true,
    quietUntil: Number.isFinite(o.quietUntil) ? o.quietUntil : 0,
    mode: MODES.includes(o.mode) ? o.mode : DEFAULTS.mode,
    specialDay: dayOf(o.specialDay),
    restInCalls: o.restInCalls !== false,
  };
}

/** The words of the settings page, in one place so every system says the same. */
export const PROMISES = [
  'It does not read your screen, your keyboard, your files or other apps.',
  'It asks your computer only how long the mouse and keyboard have been still, never what was typed.',
  'So that it can rest during calls, it asks Windows only whether the microphone is in use. It hears nothing.',
  'It records nothing.',
  'It only talks to our own address, over a secure connection.',
  'Your sign-in is kept in your computer’s own secure store.',
  'On your screen it shows only a number, never names or contents.',
  'When you are signed out it only waves.',
  'Links open only our own address.',
  'It never approves or does anything for you. Actions are done in the dashboard, by you.',
];
