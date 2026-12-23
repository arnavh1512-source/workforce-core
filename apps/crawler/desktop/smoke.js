// A self-test of the running app, used on Linux: CRAWLER_SMOKE=<folder> electron . (never part of the Windows folder)
import { writeFile } from 'node:fs/promises';
import { BrowserWindow, screen } from 'electron';

export async function run(t) {
  const dir = process.env.CRAWLER_SMOKE, out = { errors: [] }, wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const listen = (w, who) => w.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') out.errors.push(`${who}: ${e.message}`); });
  const shot = async (w, name) => writeFile(`${dir}/${name}.png`, (await w.webContents.capturePage()).toPNG());
  const js = (w, code) => w.webContents.executeJavaScript(code);
  try {
    listen(t.pet, 'pet');
    await wait(2500); await shot(t.pet, 'pet');
    out.bounds = t.pet.getBounds(); out.box = t.box; out.work = screen.getPrimaryDisplay().workArea; out.visible = t.pet.isVisible(); out.onTop = t.pet.isAlwaysOnTop(); out.focusable = t.pet.isFocusable();
    out.node = await js(t.pet, '[typeof require, typeof process, Object.keys(window.desk).join()]');
    out.outside = await js(t.pet, "fetch('https://example.com').then(() => 'reached', () => 'blocked')");
    t.data.count = 3; await wait(6000); await shot(t.pet, 'pet-sign');
    t.act('pretend', { count: 5, urgent: 2 }); await wait(6000); await shot(t.pet, 'pet-urgent');
    t.act('character', 'bruno'); t.act('size', 180); await wait(1500); await shot(t.pet, 'pet-boss'); out.big = t.pet.getBounds();
    // press on the character: the dashboard opens
    const b = t.box, at = { x: Math.round(b.x + b.w / 2), y: Math.round(b.y + b.h / 2) };
    t.pet.webContents.sendInputEvent({ type: 'mouseDown', button: 'left', clickCount: 1, ...at });
    t.pet.webContents.sendInputEvent({ type: 'mouseUp', button: 'left', clickCount: 1, ...at });
    await wait(1000); out.dashboardOpened = !!t.dash;
    if (t.dash) { listen(t.dash, 'dash'); await wait(20000); await shot(t.dash, 'dash'); out.dash = await js(t.dash, "({ url: location.href, town: !!document.querySelector('#dock button') })"); t.dash.close(); }
    for (const kind of ['needs', 'ask', 'settings']) {
      t.openPanel(kind); listen(t.panel, kind); await wait(2500);
      if (kind === 'ask') { await js(t.panel, "const f = document.querySelector('.cr-ask input'); f.value = 'what needs me?'; f.form.requestSubmit()"); await wait(500); }
      await shot(t.panel, `panel-${kind}`);
    }
    t.panel.close();
    t.act('hide'); await wait(1500); out.hidden = !t.pet.isVisible(); t.act('show'); await wait(1500); out.shown = t.pet.isVisible();
    out.windows = BrowserWindow.getAllWindows().length;
    await wait(1000);
    // what resting costs: processor time of every process over half a minute
    t.data.count = t.data.urgent = 0; await wait(8000); t.app.getAppMetrics(); await wait(30000);
    out.cpuResting = t.app.getAppMetrics().map((m) => `${m.type} ${m.cpu.percentCPUUsage.toFixed(2)}%`);
    out.memoryMB = Math.round(t.app.getAppMetrics().reduce((a, m) => a + m.memory.workingSetSize, 0) / 1024);
  } catch (e) { out.failed = e.stack; }
  console.log(`SMOKE ${JSON.stringify(out, null, 1)}`);
  t.app.quit();
}
