// Which activity comes next, and when. No page and no 3D, so the manners can be tested.
import { ACTIVITIES } from './activities.js';
import './scenes.js';

export const RECENT = 8;                 // never one of the last eight again
export const INPUT_QUIET = 5;            // seconds without mouse or keyboard before anything crosses the screen
/** Seconds of quiet between two activities. With the activity itself something new comes every 20 to 60 seconds. */
export const GAP = { lively: [10, 30], calm: [30, 44], visit: [1.5, 4] };
/** How often the rare ones may come, in seconds: the big one, and everyone at once. */
export const RARE = { big: { lively: [600, 1200], calm: [3600, 4200] }, group: { lively: [6 * 3600, 9 * 3600], calm: [Infinity, Infinity] } };
export const GROUPS_A_DAY = 2;

const matches = (a, who) => a.who === 'any' || (a.who === 'human' ? !who.slime : a.who === 'slime' ? who.slime : [].concat(a.who).includes(who.id));
/** The friends a scene must have, which may depend on who is on the screen. */
export const needsOf = (a, id) => [].concat(typeof a.needs === 'function' ? a.needs(id) : a.needs || []);
export const isNight = (hour) => hour >= 23 || hour < 6;

export function createDirector({ random = Math.random, activities = ACTIVITIES } = {}) {
  const recent = [], due = {}, groups = { day: '', n: 0 };
  const between = ([a, b]) => a + (b - a) * random();

  /** ctx: { id, slime, mode, idle, hour, now (seconds), day, special, friends (ids), visiting, world } */
  function allowed(a, ctx) {
    if (!matches(a, ctx) || a.moment) return false;
    if (a.forms && !a.forms.includes(ctx.form || 'base')) return false;
    if (a.open && !(ctx.idle >= INPUT_QUIET)) return false;
    // calm mode keeps to the gentle ones, and still has the big one, only far more rarely (see RARE)
    if (ctx.mode === 'calm' && !a.gentle && a.rare !== 'big') return false;
    if (a.night && !isNight(ctx.hour)) return false;
    if ((a.two || a.needs) && !ctx.friends?.length) return false;
    if (ctx.visiting && !a.two) return false;
    if (a.needs && !needsOf(a, ctx.id).every((n) => ctx.friends.includes(n))) return false;
    if (a.rare) {
      if (!(ctx.idle >= INPUT_QUIET) || ctx.visiting) return false;
      if (due[a.rare] === undefined) due[a.rare] = ctx.now + between(RARE[a.rare][ctx.mode]) * (0.3 + 0.7 * random());
      if (ctx.now < due[a.rare]) return false;
      if (a.rare === 'group' && (ctx.mode !== 'lively' || (groups.day === ctx.day && groups.n >= GROUPS_A_DAY))) return false;
    }
    return true;
  }

  return {
    recent,
    gap: (ctx) => between(GAP[ctx.visiting ? 'visit' : ctx.mode]),
    /** What was just started, by choice or from the menu: kept out of the next eight, and the rare ones wait again. */
    note(a, ctx) {
      recent.push(a.id); while (recent.length > RECENT) recent.shift();
      if (!a.rare) return;
      due[a.rare] = ctx.now + between(RARE[a.rare][ctx.mode]);
      if (a.rare === 'group') { if (groups.day !== ctx.day) Object.assign(groups, { day: ctx.day, n: 0 }); groups.n++; }
    },
    pick(ctx, only) {
      let pool = activities.filter((a) => allowed(a, ctx) && (!only || only(a)));
      const fresh = pool.filter((a) => !recent.includes(a.id));
      // with few to choose from (a short visit), at least not the same one twice running
      pool = fresh.length ? fresh : pool.filter((a) => a.id !== recent.at(-1));
      if (!pool.length) return null;
      // a rare one whose time has come goes first; friends' games now and then; the character's own tricks often
      const rare = pool.filter((a) => a.rare);
      if (rare.length) return rare[Math.floor(random() * rare.length)];
      if (ctx.special && random() < 0.2) return activities.find((a) => a.id === 'celebrate') || null;
      const weight = (a) => (a.two && !ctx.visiting ? (ctx.mode === 'calm' ? 0.08 : 0.2) : 1) * (a.weight || 1) * (a.night ? 5 : 1);
      let r = random() * pool.reduce((n, a) => n + weight(a), 0);
      return pool.find((a) => (r -= weight(a)) <= 0) || pool.at(-1);
    },
  };
}
