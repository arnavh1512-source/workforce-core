// Who can be on the screen. Nothing is copied: Mochi, Ryo, Kaito, Noct and Kin are the owner town's own heroes, and the
// four key agents and the boss are the company town's people, built the way that town builds them.
import * as THREE from 'three';
import { createPerson } from '../../town/js/people.js';
import { AGENTS } from '../../town/js/data.js';
import { makeHeroes } from '../../owner-town/js/heroes.js';
import { loadPack, loadScreen } from '../../owner-town/js/skins.js';
import * as acts from './activities.js';
import * as scenes from './scenes.js';
import * as build from '../../town/js/build.js';
import { createChar } from '../../owner-town/js/chars.js';
import { createSlime } from '../../owner-town/js/slime.js';
import { toy } from '../../town/js/build.js';

const none = () => {}; // the heroes' signature moves need a town around them; here only their looks are used
const heroes = makeHeroes({ fx: null, burst: none, flash: none });
// the flag, the big bulb and the long pointer are left in the town: held up high they do not fit a character this size
const LEFT_BEHIND = ['guideflag', 'bulb', 'pointer'];
const staff = (id) => () => { const d = AGENTS.find((a) => a.id === id); return createPerson({ role: d.role, ...d.look, gear: (d.look.gear || []).filter((g) => !LEFT_BEHIND.includes(g)) }); };

const MAKE = {
  mochi: heroes.companion.create, ryo: heroes.owner.create, kaito: heroes.trainer.create, noct: heroes.feedback.create, kin: heroes.pay.create,
  gigi: staff('gigi'), fern: staff('fern'), ambrose: staff('ambrose'), tam: staff('tam'), bruno: staff('boss'),
};
/** Characters of the owner's own copy: the owner town's optional pack, by role. Without it nothing changes. */
export async function loadOwn() {
  const pack = await loadPack(); if (!pack) return 0;
  const own = pack.pack({ THREE, createChar, createSlime, toy, fx: null, burst: none, flash: none }).heroes;
  for (const role in own) MAKE[`own-${role}`] = own[role].create;
  // the pack may give the screen helper more: other forms, moves of its own, scenes with each other
  const more = await loadScreen();
  if (more) { const got = more.screen({ THREE, createChar, createSlime, toy, build, acts, scenes }); Object.assign(MAKE, got.cast); Object.assign(OWN, got.roles); }
  return Object.keys(own).length;
}
/** By character id: what the pack adds for it (see the helper's forms and menu). */
export const OWN = {};
export const CAST_IDS = Object.keys(MAKE);
export const createCrawlerPerson = (id) => (MAKE[id] || MAKE.mochi)();
