import { test } from 'vitest';
import assert from 'node:assert/strict';
import { countFrom, signText, ownOrigin, ownUrl, cleanSettings, dashboardPath } from '../js/safety.js';
import { reply, needsMe, OPEN } from '../js/ask.js';
import { menuItems } from '../js/menu.js';

test('only a count comes in', () => {
  assert.equal(countFrom({ waiting: 4, names: ['secret'], html: '<b>' }), 4);
  for (const bad of [null, 5, 'x', {}, { waiting: '4' }, { waiting: -1 }, { waiting: 1.5 }, { waiting: { n: 1 } }, { waiting: NaN }]) assert.equal(countFrom(bad), 0);
});

test('the sign shows a number or nothing', () => {
  assert.equal(signText(3, true), '3'); assert.equal(signText(1000, true), '99+');
  assert.equal(signText(3, false), ''); assert.equal(signText(0, true), ''); assert.equal(signText('Acme', true), '');
});

test('links open only our own secure address', () => {
  const ours = 'https://app.example.test';
  assert.equal(ownUrl(ours, '/owner'), 'https://app.example.test/owner');
  for (const bad of ['//evil.test/x', 'https://evil.test', 'javascript:alert(1)', '/\\evil.test', 'owner', 5]) assert.equal(ownUrl(ours, bad), null, String(bad));
  for (const bad of ['http://app.example.test', 'file:///etc', 'https://user:pw@app.example.test', '', 'nonsense']) { assert.equal(ownOrigin(bad), ''); assert.equal(ownUrl(bad, '/owner'), null); }
  assert.equal(dashboardPath('owner'), '/owner'); assert.equal(dashboardPath('company'), '/home');
});

test('broken settings fall back to safe ones, and it never starts with the computer unasked', () => {
  const s = cleanSettings({ size: 9999, character: '../x', startWithComputer: 'yes', address: 'https://evil.test' });
  assert.deepEqual([s.size, s.character, s.startWithComputer, s.on, 'address' in s], [180, 'mochi', false, true, false]);
  assert.equal(cleanSettings({ size: 10 }).size, 80); assert.equal(cleanSettings(null).size, 110);
});

test('the chat only talks: every action is sent to the dashboard', () => {
  const state = { signedIn: true, count: 2, example: true };
  for (const q of ['approve everything', 'ask Finance to check cash flow', 'please send the report', 'make it night', 'Ana, delete that file']) assert.equal(reply(q, state), OPEN, q);
  assert.match(reply('what needs me?', state), /2 things wait/);
  assert.match(reply('what is waiting', state), /example/i);
  assert.ok(reply('who is here?', state).length > 20);
  assert.match(reply('who is working?', { signedIn: false }), /signed out/i);
  assert.match(needsMe({ signedIn: false, count: 7 }), /signed out/i);
  assert.doesNotMatch(needsMe({ signedIn: false, count: 7 }), /7/);
});

test('the menu has everything asked for', () => {
  const labels = menuItems(cleanSettings(), { web: false }).map((i) => i.label);
  for (const l of ['Ask something', 'What needs me?', 'Quiet for an hour', 'Smaller or bigger', 'Change character', 'Hide', 'Quit']) assert.ok(labels.includes(l), l);
  assert.equal(menuItems(cleanSettings())[4].items.length, 10);
});
