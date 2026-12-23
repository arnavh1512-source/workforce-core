// Who can be on the screen. Nothing is copied: Mochi, Ryo, Kaito, Noct and Kin are the owner town's own heroes, and the
// four key agents and the boss are the company town's people, built the way that town builds them.
import { createPerson } from '../../town/js/people.js';
import { AGENTS } from '../../town/js/data.js';
import { makeHeroes } from '../../owner-town/js/heroes.js';

const none = () => {}; // the heroes' signature moves need a town around them; here only their looks are used
const heroes = makeHeroes({ fx: null, burst: none, flash: none });
// the flag, the big bulb and the long pointer are left in the town: held up high they do not fit a character this size
const LEFT_BEHIND = ['guideflag', 'bulb', 'pointer'];
const staff = (id) => () => { const d = AGENTS.find((a) => a.id === id); return createPerson({ role: d.role, ...d.look, gear: (d.look.gear || []).filter((g) => !LEFT_BEHIND.includes(g)) }); };

const MAKE = {
  mochi: heroes.companion.create, ryo: heroes.owner.create, kaito: heroes.trainer.create, noct: heroes.feedback.create, kin: heroes.pay.create,
  gigi: staff('gigi'), fern: staff('fern'), ambrose: staff('ambrose'), tam: staff('tam'), bruno: staff('boss'),
};
export const CAST_IDS = Object.keys(MAKE);
export const createCrawlerPerson = (id) => (MAKE[id] || MAKE.mochi)();
