import { describe, it, expect, test } from 'vitest';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fromNotificationState, fromPowerStatus, catches, boundsFor, appFile, localise, policyFor, PACKED, bringForward } from '../desktop/logic.js';
import { createWindowsProbe } from '../desktop/win.js';
import { createTokenStore } from '../desktop/token.js';
import { readCounts } from '../desktop/feed.js';

test('full screen, games, presentations and a locked screen put it to sleep', () => {
  const asleep = (c) => Object.values(fromNotificationState(c)).some(Boolean);
  for (const c of [1, 2, 3, 4, 7]) assert.ok(asleep(c), `state ${c}`);
  for (const c of [0, 5, 6]) assert.ok(!asleep(c), `state ${c}`);
  assert.equal(fromPowerStatus(1), true); assert.equal(fromPowerStatus(0), false);
});

test('off Windows the probe says no to everything', async () => {
  assert.ok(Object.values((await createWindowsProbe('linux'))()).every((v) => v === false));
});

test('clicks go through except on the character', () => {
  const bounds = { x: 100, y: 500, width: 170, height: 200 }, box = { x: 40, y: 80, w: 90, h: 110 };
  assert.ok(catches({ x: 185, y: 630 }, bounds, box)); assert.ok(!catches({ x: 105, y: 505 }, bounds, box));
  assert.ok(!catches({ x: 185, y: 630 }, bounds, null)); assert.ok(catches({ x: 0, y: 0 }, bounds, box, true));
  assert.deepEqual(boundsFor({ x: -1920, y: 0 }, 10.4, 20.6, 170, 200), { x: -1910, y: 21, width: 170, height: 200 });
});

test('the pages can read only the files they need', () => {
  assert.equal(appFile('app://crawler/apps/crawler/js/rules.js'), 'apps/crawler/js/rules.js');
  assert.equal(appFile('app://crawler/apps/owner-town/index.html?x=1'), 'apps/owner-town/index.html');
  assert.equal(appFile('app://crawler/vendor/three.core.min.js'), 'vendor/three.core.min.js');
  for (const bad of ['app://crawler/apps/crawler/desktop/main.js', 'app://crawler/apps/crawler/desktop/config.json', 'app://crawler/apps/town/js/%2e%2e/%2e%2e/secret.js', 'app://crawler/..%2f..%2fetc/passwd', 'app://other/apps/town/js/data.js', 'file:///etc/passwd', 'https://crawler/apps/town/js/data.js', 'app://crawler/%']) assert.equal(appFile(bad), null, bad);
});

test('the dashboard page is served with nothing from the internet and a matching content rule', async () => {
  const html = localise(await readFile(new URL('../../owner-town/index.html', import.meta.url), 'utf8'));
  assert.doesNotMatch(html, /jsdelivr|googleapis|gstatic/); assert.match(html, /"three":\s*"\/vendor\/three\.module\.min\.js"/);
  const map = /<script type="importmap">([\s\S]*?)<\/script>/.exec(html)[1];
  assert.ok(policyFor(html).includes(`'sha256-${createHash('sha256').update(map).digest('base64')}'`));
  assert.match(policyFor(html), /default-src 'none'/); assert.doesNotMatch(policyFor(html), /unsafe-eval|https:/);
});

test('everything the app’s pages load is allowed and is put in the Windows folder', async () => {
  const apps = new URL('../../', import.meta.url), seen = new Set(), todo = ['crawler/desktop/pages/pet.js', 'crawler/desktop/pages/panel.js', 'owner-town/js/main.js'];
  for (const page of ['crawler/desktop/pages/pet.html', 'crawler/desktop/pages/panel.html', 'owner-town/index.html']) {
    for (const [, href] of localise(await readFile(new URL(page, apps), 'utf8')).matchAll(/<link rel="stylesheet" href="([^"]+)"/g)) todo.push(new URL(href, new URL(page, apps)).href.slice(apps.href.length));
  }
  while (todo.length) {
    const file = todo.pop(); if (seen.has(file)) continue; seen.add(file);
    assert.equal(appFile(`app://crawler/apps/${file}`), `apps/${file}`, `not allowed: ${file}`);
    assert.ok(file.startsWith('crawler/desktop/') || PACKED.some((p) => file === p || file.startsWith(`${p}/`)), `not packed: ${file}`);
    if (!file.endsWith('.js')) continue;
    const code = await readFile(new URL(file, apps), 'utf8');
    // the lines that import: the town's optional character packs are loaded another way, and are never ours to carry
    for (const [, from] of code.matchAll(/^(?:import|export)\s[^'\n]*?from\s+'(\.[^']+)'/gm)) todo.push(new URL(from, new URL(file, apps)).href.slice(apps.href.length));
  }
  assert.ok(seen.size > 20, `${seen.size} files`);
  assert.ok(!PACKED.includes('owner-town'), 'never the whole folder');
});

test('the token is only ever stored encrypted', async () => {
  const file = `${process.env.TMPDIR || '/tmp'}/crawler-token-${process.pid}`;
  const no = createTokenStore({ isEncryptionAvailable: () => false }, file);
  await assert.rejects(no.save('abc')); assert.equal(await no.load(), '');
  const yes = createTokenStore({ isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from([...s].reverse().join('')), decryptString: (b) => [...b.toString()].reverse().join('') }, file);
  await yes.save('secret'); assert.doesNotMatch(await readFile(file, 'utf8'), /secret/); assert.equal(await yes.load(), 'secret'); await yes.clear(); assert.equal(await yes.load(), '');
});

test('only our address is asked, and only the two numbers are kept', async () => {
  const asked = [], ours = 'https://app.example.test', body = { csrf: 'x', companies: [{ name: 'Acme' }], help: { counts: { waiting: 2, urgent: 1 } } };
  const server = (status, data) => async (url, opts) => { asked.push([url, opts]); return { status, ok: status === 200, json: async () => data }; };
  assert.deepEqual(await readCounts(server(200, body), ours, 't'), { signedIn: true, count: 2, urgent: 1 });
  assert.equal(asked[0][0], 'https://app.example.test/owner/dashboard.json'); assert.equal(asked[0][1].redirect, 'error');
  assert.deepEqual(await readCounts(server(401, {}), ours, 't'), { signedIn: false, count: 0, urgent: 0 });
  assert.equal(await readCounts(server(200, { help: null }), ours, 't'), null);
  assert.equal(await readCounts(async () => { throw new Error('offline'); }, ours, 't'), null);
  asked.length = 0;
  for (const [a, t] of [['http://app.example.test', 't'], ['', 't'], [ours, '']]) assert.deepEqual(await readCounts(server(200, body), a, t), { signedIn: false, count: 0, urgent: 0 });
  assert.equal(asked.length, 0);
});

describe('opening the dashboard again', () => {
  const fake = (o = {}) => {
    const w = { did: [], isDestroyed: () => !!o.destroyed, isMinimized: () => !!o.minimised, webContents: { isCrashed: () => !!o.crashed } };
    for (const n of ['restore', 'show', 'setAlwaysOnTop', 'focus', 'destroy']) w[n] = (v) => w.did.push(v === undefined ? n : `${n} ${v}`);
    return w;
  };
  it('brings back a minimised window and puts it in front, without leaving it on top', () => {
    const w = fake({ minimised: true });
    expect(bringForward(w)).toBe(true);
    expect(w.did).toEqual(['restore', 'show', 'setAlwaysOnTop true', 'setAlwaysOnTop false', 'focus']);
    expect(fake().did).toEqual([]);
  });
  it('asks for a new window when there is none, it was closed, or its page crashed', () => {
    expect(bringForward(undefined)).toBe(false);
    expect(bringForward(fake({ destroyed: true }))).toBe(false);
    const w = fake({ crashed: true });
    expect(bringForward(w)).toBe(false);
    expect(w.did).toEqual(['destroy']);
  });
});
