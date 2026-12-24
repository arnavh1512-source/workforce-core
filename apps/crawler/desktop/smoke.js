// A self-test of the running app, used on Linux: CRAWLER_SMOKE=<folder> electron . (never part of the Windows folder)
import { readFile, writeFile } from 'node:fs/promises';
import { cpus } from 'node:os';
import { BrowserWindow, screen } from 'electron';

export async function run(t) {
  const dir = process.env.CRAWLER_SMOKE, out = { errors: [] }, wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const listen = (w, who) => w.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') out.errors.push(`${who}: ${e.message}`); });
  const shot = async (w, name) => { try { await writeFile(`${dir}/${name}.png`, (await w.webContents.capturePage()).toPNG()); } catch (e) { out.errors.push(`no picture ${name}: ${e.message}`); } };
  const js = (w, code) => w.webContents.executeJavaScript(code);
  try {
    listen(t.pet, 'pet');
    if (process.env.CRAWLER_SMOKE_ACTS !== undefined) {
      await activities(t, out, { dir, wait, shot });
      console.log(`SMOKE ${JSON.stringify(out, null, 1)}`); t.app.quit(); return;
    }
    await wait(2500); await shot(t.pet, 'pet');
    out.bounds = t.pet.getBounds(); out.box = t.box; out.work = screen.getPrimaryDisplay().workArea; out.visible = t.pet.isVisible(); out.onTop = t.pet.isAlwaysOnTop(); out.focusable = t.pet.isFocusable();
    out.node = await js(t.pet, '[typeof require, typeof process, Object.keys(window.desk).join()]');
    out.outside = await js(t.pet, "fetch('https://example.com').then(() => 'reached', () => 'blocked')");
    t.data.count = 3; await wait(6000); await shot(t.pet, 'pet-sign');
    t.act('pretend', { count: 5, urgent: 2 }); await wait(6000); await shot(t.pet, 'pet-urgent');
    t.act('character', process.env.CRAWLER_WHO || 'bruno'); t.act('size', Number(process.env.CRAWLER_SIZE) || 180); await wait(1500); await shot(t.pet, 'pet-boss'); out.big = t.pet.getBounds();
    // press on the character: the dashboard opens
    const b = [].concat(t.box)[0], at = { x: Math.round(b.x + b.w / 2), y: Math.round(b.y + b.h / 2) };
    t.pet.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...at });
    t.pet.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...at });
    await wait(1000); out.dashboardOpened = !!t.dash;
    if (t.dash) { listen(t.dash, 'dash'); await wait(20000); await shot(t.dash, 'dash'); out.dash = await js(t.dash, "({ url: location.href, town: document.querySelectorAll('#ui button').length > 5 })");
      // clicked again: once while minimised, once after its page crashed, once after it was closed
      const first = t.dash, state = () => ({ same: t.dash === first, visible: !!t.dash && !t.dash.isDestroyed() && t.dash.isVisible(), minimised: !t.dash.isDestroyed() && t.dash.isMinimized() });
      t.dash.minimize(); await wait(800); out.minimised = t.dash.isMinimized(); t.openDashboard(); await wait(800); out.afterMinimise = state();
      t.dash.close(); await wait(500); t.openDashboard(); await wait(6000); out.afterClose = state(); t.dash.close();
    }
    if (process.env.CRAWLER_SMOKE_QUICK) { console.log(`SMOKE ${JSON.stringify(out, null, 1)}`); t.app.quit(); return; }
    for (const kind of ['needs', 'ask', 'settings']) {
      t.openPanel(kind); listen(t.panel, kind); await wait(2500);
      if (kind === 'ask') { await js(t.panel, "const f = document.querySelector('.cr-ask input'); f.value = 'what needs me?'; f.form.requestSubmit()"); await wait(500); }
      await shot(t.panel, `panel-${kind}`);
    }
    t.panel.close();
    t.act('hide'); await wait(1500); out.hidden = !t.pet.isVisible(); t.act('show'); await wait(1500); out.shown = t.pet.isVisible();
    out.windows = BrowserWindow.getAllWindows().length;
    await wait(1000);
    // what it costs: processor time of every process, at normal size, over a minute as it behaves by itself,
    // then half a minute kept still (quiet), then half a minute hidden (the cost of the app just being there)
    t.act('character', 'mochi'); t.act('size', 55);
    const cost = async (seconds) => { await wait(5000); t.app.getAppMetrics(); await wait(seconds * 1000); return t.app.getAppMetrics().map((m) => `${m.type} ${m.cpu.percentCPUUsage.toFixed(2)}%`); };
    t.data.count = t.data.urgent = 0; await wait(8000);
    out.cpuByItself = await cost(60);
    t.act('quiet'); out.cpuQuiet = await cost(30); t.act('quiet');
    t.act('hide'); out.cpuHidden = await cost(30); t.act('show');
    out.memoryMB = Math.round(t.app.getAppMetrics().reduce((a, m) => a + m.memory.workingSetSize, 0) / 1024);
  } catch (e) { out.failed = e.stack; }
  console.log(`SMOKE ${JSON.stringify(out, null, 1)}`);
  t.app.quit();
}

/** Processor time of every process of the app, from Linux itself: percent of ONE core. */
async function ticks(app) {
  const all = await Promise.all(app.getAppMetrics().map((m) => readFile(`/proc/${m.pid}/stat`, 'utf8').then((s) => { const f = s.slice(s.lastIndexOf(')') + 2).split(' '); return { type: m.type, t: (Number(f[11]) + Number(f[12])) / 100 }; }, () => ({ type: m.type, t: 0 }))));
  return all;
}
/**
 * CRAWLER_SMOKE_ACTS="kite:8,beam:10,all-four:60": each is started from the menu, watched for that many seconds, with a
 * picture half way, how many windows there are (a light has its own) and what it costs. "rest" is leaving it to
 * itself, "calm" is the same in calm mode.
 */
async function activities(t, out, { dir, wait, shot }) {
  if (process.env.CRAWLER_WHO) t.act('character', process.env.CRAWLER_WHO);
  t.act('size', Number(process.env.CRAWLER_SIZE) || 55);
  await wait(4000);
  out.cores = cpus().length; out.acts = [];
  for (const item of process.env.CRAWLER_SMOKE_ACTS.split(',')) {
    const [name, secs = '10'] = item.split(':'), seconds = Number(secs);
    if (name === 'beam') t.act('beam'); else if (name === 'calm') t.act('mode', 'calm'); else if (name !== 'rest') t.act('do', name);
    const before = await ticks(t.app), from = Date.now(); let windows = 1, peak = 0, size = [0, 0];
    for (let i = 0; i < seconds * 2; i++) {
      await wait(500); windows = Math.max(windows, BrowserWindow.getAllWindows().length);
      const b = t.pet.getBounds(); size = [Math.max(size[0], b.width), Math.max(size[1], b.height)];
      peak = Math.max(peak, t.app.getAppMetrics().reduce((a, m) => a + m.memory.workingSetSize, 0));
      if (i === seconds) await shot(t.pet, `act-${name}`);
      const light = BrowserWindow.getAllWindows().find((w) => w !== t.pet);
      if (light && i % 4 === 0) await shot(light, `light-${name}`);
    }
    const after = await ticks(t.app), took = (Date.now() - from) / 1000;
    const cpu = after.map((a, i) => [a.type, Math.max(0, (a.t - (before[i]?.t ?? a.t)) / took * 100)]);
    out.acts.push({ name, seconds, windows, window: size, cpuPercentOfOneCore: Math.round(cpu.reduce((a, c) => a + c[1], 0) * 10) / 10, by: cpu.map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', '), memoryMB: Math.round(peak / 1024) });
  }
  out.windowsAtEnd = BrowserWindow.getAllWindows().length;
}
