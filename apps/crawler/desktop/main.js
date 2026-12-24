// The desktop app: one small see-through window that is the character, a tray icon, and a few little windows.
// The pages never touch the network or the disk. Only this file talks to our address, and only for a count.
import { app, BrowserWindow, dialog, Menu, Tray, ipcMain, nativeImage, net, powerMonitor, protocol, safeStorage, screen, session, shell } from 'electron';
import { execFile } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { join, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';

// the same folder layout from source and in the Windows folder, so every path below holds in both
const here = dirname(fileURLToPath(import.meta.url)), ROOT = join(here, '../../..');
const { addCharacters, cleanSettings, ownOrigin, ownUrl, dashboardPath } = await import('../js/safety.js');
const { menuItems, cleanExtra } = await import('../js/menu.js');
const { lightBounds } = await import('../js/light.js');
const { appFile, localise, policyFor, catches, boundsFor, bringForward, micInUse, idleStep, MIC_KEY, HOST } = await import('./logic.js');
const { createWindowsProbe } = await import('./win.js');
const { createTokenStore } = await import('./token.js');
const { readCounts } = await import('./feed.js');

const config = JSON.parse(await readFile(join(here, 'config.json'), 'utf8'));
const address = ownOrigin(config.address), own = Array.isArray(config.own) ? config.own : [];
addCharacters(own);
const PAGES = `app://${HOST}/apps/crawler/desktop/pages/`;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);
// every page is sandboxed. The one exception is a test run on Linux as root, where Chromium cannot sandbox at all
if (!(process.platform === 'linux' && process.argv.includes('--no-sandbox'))) app.enableSandbox();
if (process.env.CRAWLER_SMOKE && !app.isPackaged) app.setPath('userData', join(process.env.CRAWLER_SMOKE, 'userData'));
if (!app.requestSingleInstanceLock()) app.exit(0);

const fileFor = (rel) => rel.startsWith('vendor/') ? join(here, 'node_modules/three/build', rel.slice(7)) : join(ROOT, rel);
async function serve(request) {
  const rel = appFile(request.url);
  if (!rel) return new Response('not found', { status: 404 });
  try {
    let body = await readFile(fileFor(rel));
    const headers = { 'content-type': `${TYPES[extname(rel)]}; charset=utf-8`, 'x-content-type-options': 'nosniff' };
    if (rel.endsWith('.html')) { body = localise(body.toString('utf8')); headers['content-security-policy'] = policyFor(body); }
    return new Response(body, { headers });
  } catch { return new Response('not found', { status: 404 }); }
}

let pet, tray, dash, panel, tokens, settingsFile, settings;
let display, held = false, userHidden = false, petBox = null, catching = null, probe, sent = '';
const data = { signedIn: true, count: 0, urgent: 0, results: 0, example: !address };
let system = { fullscreen: false, game: false, presentation: false, batterySaver: false };
let extra = [], lightWin = null, lightStill = false, inCall = false;

const prefs = () => ({ preload: join(here, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true, spellcheck: false, devTools: !app.isPackaged });
function envNow() {
  const a = display.workArea, c = screen.getCursorScreenPoint();
  return { world: { w: a.width, h: a.height }, origin: { x: a.x, y: a.y }, pointer: { x: c.x - a.x, y: c.y - a.y }, idle: idleStep(powerMonitor.getSystemIdleTime()), call: inCall && settings.restInCalls, ...data, ...system };
}
const tell = (name, value) => { for (const w of [pet, panel]) if (w && !w.isDestroyed()) w.webContents.send(name, value); };

/** Follow the pointer: click-through off only on the character, and news for the page when anything changed. */
function poll() {
  if (pet.isDestroyed()) return;
  const cursor = screen.getCursorScreenPoint();
  if (held) display = screen.getDisplayNearestPoint(cursor); // carried to another screen
  const want = pet.isVisible() && catches(cursor, pet.getBounds(), petBox, held);
  if (want !== catching) { catching = want; pet.setIgnoreMouseEvents(!want, { forward: true }); }
  const env = envNow(), key = JSON.stringify(env);
  if (lightWin && ((env.idle === 0 && !lightStill) || env.fullscreen || env.game || env.presentation || env.call || !pet.isVisible())) closeLight();
  if (key !== sent) { sent = key; tell('env', env); }
  setTimeout(poll, held ? 16 : pet.isVisible() ? 60 : 500);
}

/** Windows' own list of programs that start with the computer (Task Manager, Startup apps): for this person only. */
function startWithComputer(changed = false) {
  if (!app.isPackaged || (!changed && !settings.startWithComputer)) return;
  app.setLoginItemSettings({ openAtLogin: settings.startWithComputer, path: process.execPath });
}

async function save(patch) {
  const before = settings;
  settings = cleanSettings({ ...settings, ...patch });
  if (settings.startWithComputer !== before.startWithComputer) startWithComputer(true);
  tell('settings', settings);
  await writeFile(settingsFile, JSON.stringify(settings)).catch((e) => console.error(`settings not saved: ${e.message}`));
}

function openDashboard() {
  if (address) { const url = ownUrl(address, dashboardPath(config.role)); if (url) shell.openExternal(url); return; }
  // nothing connected yet: the owner town with its made-up data, from inside the app
  if (bringForward(dash)) return;
  dash = new BrowserWindow({ width: 1280, height: 800, title: 'Dashboard (example data)', autoHideMenuBar: true, backgroundColor: '#bfe8ff', webPreferences: { ...prefs(), preload: undefined } });
  const mine = dash, failed = (why) => { if (mine.isDestroyed()) return; mine.destroy(); dialog.showErrorBox('Dashboard', `The dashboard could not be opened (${why}). Click the helper to try again.`); };
  mine.webContents.on('render-process-gone', (_e, d) => failed(d.reason));
  mine.loadURL(`app://${HOST}/apps/owner-town/index.html`).then(() => bringForward(mine), (err) => failed(err.code || 'load'));
}
function openPanel(kind) {
  if (!['ask', 'needs', 'settings'].includes(kind)) return;
  panel?.destroy();
  const a = display.workArea, h = kind === 'needs' ? 230 : Math.min(600, a.height - 40);
  panel = new BrowserWindow({ width: 360, height: h, x: a.x + a.width - 380, y: a.y + a.height - h - 20, title: 'Helper', resizable: false, minimizable: false, maximizable: false, alwaysOnTop: true, autoHideMenuBar: true, webPreferences: prefs() });
  panel.loadURL(`${PAGES}panel.html?kind=${kind}`);
}

function closeLight() { if (lightWin && !lightWin.isDestroyed()) lightWin.destroy(); lightWin = null; }
/** A beam or a dome reaches further than the character: its own see-through sheet, which lets every click through and goes when it is done. */
function light(spec) {
  closeLight();
  if (!spec || !['beam', 'orb', 'crescent', 'dome', 'clash'].includes(spec.kind) || ![spec.x, spec.y, spec.to, spec.size, spec.seconds].every(Number.isFinite)) return;
  if (!spec.still && idleStep(powerMonitor.getSystemIdleTime()) === 0) return;
  const a = display.workArea, b = lightBounds(spec, { w: a.width, h: a.height }), seconds = Math.min(8, Math.max(0.3, spec.seconds));
  lightStill = !!spec.still;
  const win = (lightWin = new BrowserWindow({ x: a.x + b.x, y: a.y + b.y, width: b.w, height: b.h, show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false, minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, focusable: false, webPreferences: { ...prefs(), preload: undefined, backgroundThrottling: false } }));
  win.setIgnoreMouseEvents(true); win.setAlwaysOnTop(true, 'screen-saver');
  win.loadURL(`${PAGES}light.html?spec=${encodeURIComponent(JSON.stringify({ ...spec, seconds, ox: b.x, oy: b.y }))}`).then(() => { if (!win.isDestroyed()) { win.showInactive(); pet.moveTop(); } }, () => {});
  setTimeout(() => { if (lightWin === win) closeLight(); }, seconds * 1000 + 600);
}

function act(action, arg) {
  if (action === 'ask' || action === 'needs' || action === 'settings') openPanel(action);
  else if (action === 'quiet') save({ quietUntil: settings.quietUntil > Date.now() ? 0 : Date.now() + 3600000 });
  else if (action === 'size') save({ size: arg });
  else if (action === 'character') save({ character: arg });
  else if (action === 'hide' || action === 'show') { userHidden = action === 'hide'; tell('act', action); }
  else if (action === 'open') openDashboard();
  else if (['do', 'mode', 'form', 'beam', 'invite', 'play', 'fight', 'home'].includes(action)) { if (action === 'mode') save({ mode: arg }); else tell('act', { action, arg }); }
  else if (action === 'quit') app.quit();
  else if (action === 'pretend') Object.assign(data, arg); // made-up numbers, only while nothing is connected
}
const template = (items) => items.map((i) => i.items ? { label: i.label, submenu: template(i.items) } : { label: i.label, type: i.checked === undefined ? 'normal' : 'radio', checked: !!i.checked, click: () => act(i.action, i.arg) });
function popMenu() {
  // the person asked for the menu, so for that moment the window may take focus: then it closes properly
  pet.setFocusable(true); pet.focus();
  Menu.buildFromTemplate(template(menuItems(settings, { extra }))).popup({ window: pet, callback: () => { if (!pet.isDestroyed()) pet.setFocusable(false); } });
}
function trayMenu() {
  return Menu.buildFromTemplate([
    { label: 'Open the dashboard', click: () => act('open') },
    ...template(menuItems(settings, { extra }).filter((i) => i.action !== 'hide')),
    { type: 'separator' },
    { label: userHidden ? 'Show the helper' : 'Hide the helper', click: () => act(userHidden ? 'show' : 'hide') },
    ...(address ? [] : [{ label: 'Try with made-up numbers', submenu: [['3 waiting', 3, 0], ['5 waiting, 2 urgent', 5, 2], ['Nothing waiting', 0, 0]].map(([label, count, urgent]) => ({ label, click: () => act('pretend', { count, urgent }) })) }]),
  ]);
}
/** A small pink face, drawn here so the app carries no picture files. */
function icon() {
  const n = 32, px = Buffer.alloc(n * n * 4);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const d = Math.hypot(x - 15.5, y - 15.5), eye = Math.hypot(Math.abs(x - 15.5) - 5.5, y - 17) < 3;
    const c = d > 15.5 ? null : d > 13.5 || eye ? [51, 16, 27] : y < 11 ? [154, 63, 255] : [189, 211, 255]; // blue, green, red
    if (c) px.set([...c, 255], (y * n + x) * 4);
  }
  return nativeImage.createFromBitmap(px, { width: n, height: n });
}

app.on('web-contents-created', (_e, contents) => {
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  contents.on('will-navigate', (e) => e.preventDefault());
  contents.on('will-attach-webview', (e) => e.preventDefault());
});
app.on('window-all-closed', () => { /* stays in the tray until Quit */ });
app.on('second-instance', () => act('show'));

// (not awaited at the top level: Electron holds "ready" back until this file has finished loading)
app.whenReady().then(start).catch((err) => { console.error(err); app.exit(1); });

async function start() {
  protocol.handle('app', serve);
  session.defaultSession.setPermissionRequestHandler((_c, _p, done) => done(false));
  session.defaultSession.setPermissionCheckHandler(() => false);
  // no page may reach the internet, whatever it asks for
  session.defaultSession.webRequest.onBeforeRequest((d, done) => done({ cancel: d.webContents !== undefined && !/^(app|data|blob|devtools):/.test(d.url) }));

  settingsFile = join(app.getPath('userData'), 'settings.json');
  settings = cleanSettings(await readFile(settingsFile, 'utf8').then(JSON.parse).catch(() => ({ character: own[0]?.[0], startWithComputer: config.startWithComputer === true })));
  startWithComputer(); // said again at every start, so it still works after the folder was moved
  tokens = createTokenStore(safeStorage, join(app.getPath('userData'), 'sign-in.bin'));
  probe = await createWindowsProbe();
  display = screen.getPrimaryDisplay();
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, () => { display = screen.getAllDisplays().find((d) => d.id === display.id) || screen.getPrimaryDisplay(); });

  // messages are only taken from our own pages
  const ours = (e) => e.senderFrame?.url.startsWith(PAGES);
  const on = (name, fn) => ipcMain.on(name, (e, value) => { if (ours(e)) fn(value, e); });
  ipcMain.handle('start', (e) => (ours(e) ? { env: envNow(), settings, own } : null));
  on('place', (p) => {
    if (!p || ![p.left, p.top, p.w, p.h].every(Number.isFinite) || p.w > 2400 || p.h > 1600) return;
    petBox = [p.box].concat(Array.isArray(p.more) ? p.more.slice(0, 3) : []); pet.setBounds(boundsFor(display.workArea, p.left, p.top, p.w, p.h));
  });
  on('show', (v) => { if (v) { pet.showInactive(); pet.setAlwaysOnTop(true, 'screen-saver'); } else pet.hide(); });
  on('held', (v) => { held = !!v; });
  on('menu', popMenu);
  on('light', light);
  on('menuExtra', (items) => { extra = cleanExtra(items); if (process.platform === 'linux') tray?.setContextMenu(trayMenu()); });
  on('panel', openPanel);
  on('open', openDashboard);
  on('broken', () => { dialog.showErrorBox('Helper', 'This computer could not draw the 3D character (WebGL is off). Updating the graphics driver usually fixes it.'); app.quit(); });
  on('save', (patch) => { if (patch && typeof patch === 'object') save(patch); });

  pet = new BrowserWindow({
    width: 200, height: 220, show: false, frame: false, transparent: true, hasShadow: false, resizable: false, movable: false,
    minimizable: false, maximizable: false, fullscreenable: false, skipTaskbar: true, focusable: false, acceptFirstMouse: true,
    webPreferences: { ...prefs(), backgroundThrottling: false },
  });
  pet.setAlwaysOnTop(true, 'screen-saver');
  pet.setIgnoreMouseEvents(true, { forward: true });
  await pet.loadURL(`${PAGES}pet.html`);

  tray = new Tray(icon());
  tray.setToolTip('Helper');
  tray.on('click', () => openDashboard());
  tray.on('right-click', () => tray.popUpContextMenu(trayMenu()));
  if (process.platform === 'linux') tray.setContextMenu(trayMenu());
  poll();

  const look = () => { system = probe(); setTimeout(look, 2000); };
  look();
  // during a call it rests: Windows says whether the microphone is in use
  const listen = () => {
    if (process.platform !== 'win32' || !settings.restInCalls) { inCall = false; setTimeout(listen, 15000); return; }
    execFile('reg', ['query', MIC_KEY, '/s', '/v', 'LastUsedTimeStop'], { windowsHide: true, timeout: 5000 }, (err, out) => { inCall = !err && micInUse(out); setTimeout(listen, 10000); });
  };
  listen();
  if (address) {
    const refresh = async () => { const got = await readCounts(net.fetch, address, await tokens.load()); if (got) Object.assign(data, { results: 0 }, got); setTimeout(refresh, 60000); };
    refresh();
  } // not connected: no number at all. An example is shown only when asked for in the clock menu

  if (process.env.CRAWLER_SMOKE && !app.isPackaged) (await import('./smoke.js')).run({ app, pet, act, openDashboard, openPanel, data, get dash() { return dash; }, get panel() { return panel; }, get box() { return petBox; } });
}
