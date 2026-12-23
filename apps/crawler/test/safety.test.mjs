import { test } from 'vitest';
import assert from 'node:assert/strict';
import { countsFrom, urgentShown, signText, ownOrigin, ownUrl, cleanSettings, dashboardPath } from '../js/safety.js';
import { reply, needsMe, OPEN } from '../js/ask.js';
import { menuItems } from '../js/menu.js';

test('only the two numbers come in, from the help block of the dashboard data', () => {
  const feed = { version: 1, csrf: 'x', companies: [{ name: 'Acme' }], help: { counts: { urgent: 1, waiting: 4, conversations: 3, alerts: 1 }, conversations: [{ summary: 'secret' }] } };
  assert.deepEqual(countsFrom(feed), { count: 4, urgent: 1 });
  for (const none of [null, 5, 'x', {}, { waiting: 4 }, { help: null }, { help: { counts: {} } }, { help: { counts: { waiting: '4' } } }]) assert.equal(countsFrom(none), null);
  for (const [waiting, urgent, want] of [[-1, 1, [0, 0]], [1.5, 0, null], [2, 9, [2, 2]], [2, -1, [2, 0]], [2, 'all', [2, 0]]]) {
    const got = countsFrom({ help: { counts: { waiting, urgent } } });
    assert.deepEqual(got && [got.count, got.urgent], want);
  }
});

test('urgent is marked only on a sign that shows, and never more than it counts', () => {
  assert.equal(urgentShown(2, 5, true), 2); assert.equal(urgentShown(7, 5, true), 5); assert.equal(urgentShown(200, 300, true), 99);
  for (const [u, c, s] of [[2, 0, true], [2, 5, false], [0, 5, true], ['2', 5, true]]) assert.equal(urgentShown(u, c, s), 0);
  assert.match(needsMe({ signedIn: true, count: 3, urgent: 1 }), /1 of them is urgent/);
  assert.doesNotMatch(needsMe({ signedIn: true, count: 3, urgent: 0 }), /urgent/);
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
