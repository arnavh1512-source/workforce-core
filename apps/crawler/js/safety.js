// What may come in, what may be shown and where a click may go. Plain functions: no page, no network.

/** The only thing taken from the server is a whole number of things waiting. */
export function countFrom(payload) {
  const n = payload && typeof payload === 'object' ? payload.waiting : null;
  return Number.isInteger(n) && n > 0 ? Math.min(n, 100000) : 0;
}

/** What the sign says. Never anything but a number. */
export function signText(count, signedIn) {
  if (!signedIn || !Number.isInteger(count) || count <= 0) return '';
  return count > 99 ? '99+' : String(count);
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
export const SIZES = { min: 80, max: 180, normal: 110 };
export const DEFAULTS = Object.freeze({ on: true, size: SIZES.normal, character: 'mochi', startWithComputer: false, quietUntil: 0 });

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
  };
}

/** The words of the settings page, in one place so every system says the same. */
export const PROMISES = [
  'It does not read your screen, your keyboard, your files or other apps.',
  'It records nothing.',
  'It only talks to our own address, over a secure connection.',
  'Your sign-in is kept in your computer’s own secure store.',
  'On your screen it shows only a number, never names or contents.',
  'When you are signed out it only waves.',
  'Links open only our own address.',
  'It never approves or does anything for you. Actions are done in the dashboard, by you.',
];
