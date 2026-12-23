// The desktop shell's decisions, kept apart from Electron and Windows so they can be tested anywhere.
import { createHash } from 'node:crypto';

/** Windows' own answer to "is now a good time to show things?" (SHQueryUserNotificationState). */
export function fromNotificationState(code) {
  return {
    fullscreen: code === 2 || code === 7 || code === 1, // a full-screen program or app; or locked / screen saver
    game: code === 3,          // full-screen 3D
    presentation: code === 4,  // presentation mode
  };
}
/** SYSTEM_POWER_STATUS.SystemStatusFlag is 1 while battery saver is on. */
export const fromPowerStatus = (flag) => flag === 1;

/** The window lets clicks through except on the character itself (or while it is being held). */
export function catches(cursor, bounds, box, held = false) {
  if (held) return true;
  if (!cursor || !bounds || !box) return false;
  const x = cursor.x - bounds.x, y = cursor.y - bounds.y;
  return x >= box.x && x <= box.x + box.w && y >= box.y && y <= box.y + box.h;
}

export const boundsFor = (origin, left, top, w, h) => ({ x: Math.round(origin.x + left), y: Math.round(origin.y + top), width: Math.round(w), height: Math.round(h) });

/** Put a window in front of the person, whatever state it is in. False: it is gone or broken, so a new one is needed. */
export function bringForward(win) {
  if (!win || win.isDestroyed()) return false;
  if (win.webContents.isCrashed()) { win.destroy(); return false; }
  if (win.isMinimized()) win.restore(); // on Windows, show() leaves a minimised window where it is
  win.show();
  // Windows may refuse the front to a program whose clicked window takes no focus: on top for a moment, then normal
  win.setAlwaysOnTop(true); win.setAlwaysOnTop(false);
  win.focus();
  return true;
}

export const HOST = 'crawler';
const ALLOWED = [/^vendor\/three\.(module|core)\.min\.js$/, /^apps\/crawler\/(js\/[\w-]+\.js|crawler\.css|desktop\/pages\/[\w-]+\.(html|js|css))$/, /^apps\/town\/(town\.css|js\/[\w-]+\.js)$/, /^apps\/owner-town\/(index\.html|owner\.css|js\/[\w-]+\.js|private-skins\/index\.js)$/];
/** What is copied out of apps/ into the Windows folder: named one by one, so nothing else in those folders comes along. */
export const PACKED = ['crawler/js', 'crawler/crawler.css', 'town/js', 'town/town.css', 'owner-town/index.html', 'owner-town/owner.css', 'owner-town/js'];
/** The file an app:// address may read, or null. Only the files the pages need. */
export function appFile(url) {
  let u; try { u = new URL(url); } catch { return null; }
  if (u.protocol !== 'app:' || u.host !== HOST) return null;
  let p; try { p = decodeURIComponent(u.pathname).slice(1); } catch { return null; }
  return !p.includes('..') && ALLOWED.some((re) => re.test(p)) ? p : null;
}

/** Our pages never load anything from the internet: the town's 3D library comes from inside the app. */
export const localise = (html) => html.replaceAll(/https:\/\/cdn\.jsdelivr\.net\/npm\/three@[\d.]+\/build\//g, '/vendor/').replaceAll(/<link[^>]+fonts\.(googleapis|gstatic)\.com[^>]*>\s*/g, '');

/** A content rule that allows only the app's own files, plus the page's own import map by its fingerprint. */
export function policyFor(html) {
  const hashes = [...html.matchAll(/<script type="importmap">([\s\S]*?)<\/script>/g)].map((m) => `'sha256-${createHash('sha256').update(m[1]).digest('base64')}'`);
  return `default-src 'none'; script-src 'self' ${hashes.join(' ')}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
}
