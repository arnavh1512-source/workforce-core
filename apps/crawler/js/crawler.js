// Joins the rules, the drawing and whatever it lives in (a web page or a desktop window): the loop, click, drag, right
// click and long press, and what it does by itself: activities, forms, visits of friends. The "host" says where it is
// and does the outside things.
import { createState, step, resize, pickUp, drag, drop, wave, box, covers, overlaps, frameRate, startAct, seen } from './rules.js';
import { lightBounds } from './light.js';
import { createCharacter, frameOf } from './character.js';
import { signText, urgentShown, cleanSettings, CHARACTERS } from './safety.js';
import { createDirector, needsOf, INPUT_QUIET, isNight } from './director.js';
import { ACTIVITIES, pointAtSign } from './activities.js';
import { OWN, CAST_IDS } from './cast.js';

/** Seconds between changes of form, and how long a friend drops in for. */
export const FORM_EVERY = { lively: [240, 540], calm: [700, 1300] };
export const VISIT = [60, 95];
const find = (id) => ACTIVITIES.find((a) => a.id === id);

export function createCrawler({ canvas, hit, host, settings: first, random = Math.random }) {
  let settings = cleanSettings(first);
  const character = createCharacter(canvas);
  character.setCharacter(settings.character);
  let frame = character.resize(settings.size, host.dpr());
  const state = createState({ world: host.world(), size: settings.size, random });
  const director = createDirector({ random });
  const between = ([a, b]) => a + (b - a) * random();
  let timer = 0, last = performance.now(), drew = 0, key = '', lookKey = '', hidden = false, gone = false, press = null, over = false, shown = null, drawn = 0, raised = false;
  let now = 0, doing = null, pending = null, next = 8 + random() * 15, form = null, nextForm = between(FORM_EVERY[settings.mode]), visit = null, lastIdle = 0, results = 0, menuSent = '';

  const roleOf = () => OWN[settings.character] || null;
  const friendsNow = () => {
    const own = settings.character.startsWith('own-');
    return CAST_IDS.filter((id) => id !== settings.character && !id.includes('~') && (own ? id.startsWith('own-') : !id.startsWith('own-') && CHARACTERS.some(([c]) => c === id)));
  };
  const nameOf = (id) => CHARACTERS.find(([c]) => c === id)?.[1] || id;

  function place() {
    const b = box(state), left = Math.round(state.x - frame.footX), top = Math.round(state.y - frame.footY);
    // everyone on the stage can be clicked, nothing else
    const xs = doing ? (doing.def.places || [0]) : [0];
    const boxes = xs.map((u) => ({ x: Math.round(b.x0 - left + u * frame.k), y: Math.round(b.y0 - top), w: Math.round(b.x1 - b.x0), h: Math.round(b.y1 - b.y0) }));
    host.place(left, top, frame.w, frame.h, boxes[0], boxes.slice(1));
  }

  // ---- activities ------------------------------------------------------------------------------------------------------
  const context = (env) => {
    const d = new Date();
    return { id: settings.character, slime: character.slime, form: form?.entry.id, mode: settings.mode, idle: env.idle ?? 999, hour: d.getHours(), now, day: d.toDateString(), special: settings.specialDay === `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, friends: visit ? [visit.id] : friendsNow(), visiting: !!visit, world: state.world };
  };
  const roomFor = (def) => {
    const f = frameOf(settings.size, def.room);
    return { side: f.w / 2, up: f.footY };
  };
  /** Starts an activity now, or walks a little away from the screen's side first so that nothing is cut off. */
  function begin(def, env, data = {}) {
    if (!def) return false;
    const reach = roomFor(def), world = state.world;
    if (reach.side * 2 > world.w || reach.up > world.h) return false;
    if (!def.path && (state.x < reach.side - 1 || state.x > world.w - reach.side + 1)) {
      const x = Math.min(Math.max(state.x, reach.side), world.w - reach.side);
      if (covers(box(state, x, state.y), env.pointer, 20)) return false;
      state.mode = 'walk'; state.t = 0; state.until = Infinity; state.target = { x, y: state.world.h }; pending = { def, data, until: now + 20 };
      return true;
    }
    // nor where what goes with it would lie over the pointer or over a box being typed in
    const around = { x0: state.x - reach.side, x1: state.x + reach.side, y0: state.y - reach.up, y1: state.y };
    if (covers(around, env.pointer) && !covers(box(state), env.pointer)) return false;
    if ((env.avoid || []).some((r) => overlaps(around, r))) return false;
    const c = context(env), len = between(def.len), hours = new Date().getHours() + new Date().getMinutes() / 60;
    let guests = def.two || def.needs ? [].concat(def.needs ? needsOf(def, settings.character) : data.with || visit?.id || []) : [];
    if (def.two && !guests.length) { const all = c.friends; guests = all.length ? [all[Math.floor(random() * all.length)]] : []; if (!guests.length) return false; }
    const places = def.places || [0];
    frame = character.resize(settings.size, host.dpr(), def.room);
    character.cast(guests.map((id, i) => ({ id, x: places[i + 1] })));
    director.note(def, c);
    doing = { def, data: { dir: state.x > world.w / 2 ? -1 : 1, side: state.x > world.w / 2 ? 1 : -1, win: random() < 0.5 ? 1 : 0, gap: def.gap || 0, grown: Math.min(1, Math.max(0.05, (hours - 7) / 12)), color: form?.entry.beam || roleOf()?.color, ...data }, seed: random() * 1000, lit: 0 };
    if (def.anyWay) doing.data.dir = random() < 0.5 ? -1 : 1;
    startAct(state, { def, len, from: { x: state.x, y: state.y }, reach, data: doing.data });
    pending = null; key = '';
    return true;
  }
  function finish() {
    const after = doing.def.then && state.t >= state.act?.len - 0.05 ? find(doing.def.then) : null;
    host.light?.(null); character.tidy(); doing = null; key = '';
    if (after && random() < 0.5) pending = { def: after, data: {}, until: now + 30 };
    frame = character.resize(settings.size, host.dpr());
    next = now + director.gap({ mode: settings.mode, visiting: !!visit });
  }
  /** The light an activity throws beyond the character (see light.js). */
  function lights(env) {
    const list = doing.def.light;
    if (!list) return;
    const u = state.t / state.act.len, k = frame.k, d = doing.data.dir;
    if ((env.idle ?? 999) < INPUT_QUIET) { if (doing.lit) host.light?.(null); doing.lit = list.length; return; }
    while (doing.lit < list.length && u >= list[doing.lit].at) {
      // x and to are measured towards the way the character faces, or plainly to the right in a scene (mirror: false)
      const l = list[doing.lit++], m = l.mirror === false ? 1 : d, x = state.x + ((doing.def.places?.[0] || 0) + (l.x || 0) * m) * k;
      const to = l.to === 'far' ? (d > 0 ? state.world.w - settings.size * 0.3 : settings.size * 0.3) : x + (l.to || 0) * m * k;
      const spec = { kind: l.kind, x, y: state.y - (l.y ?? 1.5) * k, to, size: settings.size, color: l.color || doing.data.color, color2: l.color2, blade: !!l.blade, seconds: l.secs, win: doing.data.win };
      const b = lightBounds(spec, state.world), area = { x0: b.x, x1: b.x + b.w, y0: b.y, y1: b.y + b.h };
      if (!(env.avoid || []).some((r) => overlaps(area, r))) host.light?.(spec);
    }
  }

  // ---- forms -----------------------------------------------------------------------------------------------------------
  const drawnId = () => form?.entry.cast || settings.character;
  function changeForm(entry, env) {
    const role = roleOf();
    if (!role) return;
    if (!entry || !entry.cast) { if (form) begin(find('calm-down'), env, { color: form.entry.color, to: null }); return; }
    if (form?.entry.id === entry.id) { form.until = now + between(entry.lasts); return; }
    begin(find('transform'), env, { color: entry.color, to: entry });
  }
  function swap(to) {
    form = to ? { entry: to, until: now + between(to.lasts || [120, 600]) } : null;
    character.setCharacter(drawnId());
    nextForm = now + between(FORM_EVERY[settings.mode]);
    sendMenu();
  }
  function formDue(env) {
    const role = roleOf();
    if (!role?.forms) return false;
    if (form && now >= form.until) { changeForm(null, env); return true; }
    if (!form && now >= nextForm) {
      const list = role.forms.filter((f) => f.cast), total = list.reduce((n, f) => n + (f.weight || 1), 0);
      let r = random() * total;
      changeForm(list.find((f) => (r -= f.weight || 1) <= 0) || list[0], env);
      nextForm = now + between(FORM_EVERY[settings.mode]);
      return true;
    }
    return false;
  }

  // ---- what to do next -------------------------------------------------------------------------------------------------
  function direct(env) {
    const resting = state.mode === 'idle' && state.edge === 'bottom' && !env.quiet && !env.batterySaver && !env.reducedMotion;
    if (visit && now >= visit.until && !doing) { visit = null; sendMenu(); pending = null; }
    if (pending && now > pending.until) pending = null;
    if (!resting) return;
    const quiet = (env.idle ?? 999) >= INPUT_QUIET;
    if (pending) { if (!pending.def.wait || quiet) begin(pending.def, env, pending.data); return; }
    if (now < next || state.count > 0 && !state.acked) return;
    if (formDue(env)) return;
    const c = context(env);
    // during a visit: something together, with a little talk in between
    const def = director.pick(c, visit && random() < 0.25 ? (a) => a.hang : (a) => !a.hang);
    if (!begin(def, env)) next = now + 5;
  }
  const ask = (def, data) => { pending = def ? { def, data, until: now + 40 } : null; if (def) { next = 0; if (state.mode !== 'idle' && state.edge === 'bottom' && state.mode !== 'held') { state.mode = 'idle'; state.t = 0; state.until = 30; } } };
  const pickFrom = (list) => list[Math.floor(random() * list.length)];

  /** Menu entries for whoever is on the screen: its forms and its big move, and friends to ask over. */
  function menuExtra() {
    const role = roleOf(), friends = friendsNow(), items = [];
    if (role?.forms) items.push({ label: 'Form', items: [{ label: 'Surprise me', action: 'form', arg: 'any' }, ...role.forms.map((f) => ({ label: f.name, action: 'form', arg: f.id, checked: (form?.entry.id || role.forms[0].id) === f.id }))] });
    if (role?.beam) items.push({ label: 'Show me your beam', action: 'beam' });
    if (friends.length) {
      items.push({ label: 'Invite', items: friends.map((id) => ({ label: nameOf(id), action: 'invite', arg: id, checked: visit?.id === id })) });
      items.push({ label: 'Play', action: 'play' }, { label: 'Fight (friendly)', action: 'fight' });
      if (visit) items.push({ label: 'Send friends home', action: 'home' });
    }
    return items;
  }
  function sendMenu() { const items = menuExtra(), k = JSON.stringify(items); if (k !== menuSent) { menuSent = k; host.menuExtra?.(items); } }

  function tick() {
    if (gone) return;
    const at = performance.now(), dt = (at - last) / 1000; last = at; now += Math.min(dt, 5);
    const world = host.world();
    if (world.w !== state.world.w || world.h !== state.world.h) resize(state, world);
    const env = host.env();
    env.quiet = settings.quietUntil > Date.now();
    env.nimble = !!form?.entry.nimble;
    const idle = env.idle ?? 999;
    if (lastIdle >= 300 && idle < INPUT_QUIET && !doing) ask(find('welcome'));
    lastIdle = idle;
    if (env.signedIn && (env.results || 0) > results) ask(find('golden-folder'));
    results = env.signedIn ? env.results || 0 : 0;
    step(state, env, dt);
    if (doing && (state.mode !== 'act' || state.act?.def !== doing.def)) finish();
    const off = !settings.on || hidden || state.hidden;
    if (off !== shown) { shown = off; host.show(!off); key = ''; }
    if (off) { if (doing) finish(); setOver(false); timer = setTimeout(tick, state.hidden ? 500 : 1000); return; }
    direct(env);
    const sign = env.quiet || doing ? '' : signText(env.count, env.signedIn), urgent = sign ? urgentShown(env.urgent, env.count, env.signedIn) : 0;
    const head = { x: state.x, y: state.y - state.size * 0.75 };
    const pointer = env.pointer ? { x: env.pointer.x - head.x, y: env.pointer.y - head.y } : null;
    const still = !!(env.reducedMotion || env.batterySaver);
    const near = pointer && Math.hypot(pointer.x, pointer.y) < 420;
    const look = near && !still && !doing && state.mode !== 'nap' ? `${Math.round(pointer.x / 60)},${Math.round(pointer.y / 60)}` : '';
    let view = { pointer, sign, urgent, still };
    let fps = frameRate(state);
    if (doing) {
      const def = doing.def, u = state.t / state.act.len;
      if ((def.id === 'transform' || def.id === 'calm-down') && !doing.swapped && u >= 0.55) { doing.swapped = true; swap(doing.data.to); }
      lights(env);
      view = { ...view, act: { frame: def.frame, t: state.t, len: state.act.len, seed: doing.seed, data: doing.data, x: def.places?.[0] || 0 } };
    }
    // a form's glow breathes for a moment now and then, and is otherwise a still picture
    const entry = form?.entry;
    if (entry?.worn && (state.edge === 'bottom' || state.edge === 'perch') && !still) {
      const lively = now % 7 < (settings.mode === 'calm' ? 1 : 2.2);
      view.worn = (s) => { s.calm = settings.mode === 'calm'; s.resting = !doing && state.mode === 'idle'; entry.worn(s); };
      if (!doing && lively) fps = Math.max(fps, 10);
    }
    if (state.mode === 'sign' && sign && state.t % 8 < 1.6) view.point = pointAtSign;
    if (state.dodged) { view.dodged = state.dodged; state.dodged.t += dt; fps = 30; if (state.dodged.t > 0.45) state.dodged = null; }
    const k = [state.mode, state.edge, Math.round(state.x), Math.round(state.y), sign, urgent, drawnId(), settings.size].join();
    const since = at - drew;
    // draw when something moves, changed, or the eyes should follow; otherwise keep the last picture
    if (k !== key || (fps && since >= 1000 / fps - 4) || (look !== lookKey && since >= 160)) {
      if (k !== key) place();
      character.draw(state, view, Math.min(since / 1000, 0.1));
      drew = at; key = k; lookKey = look; drawn++;
    }
    setOver(covers(box(state), env.pointer) || !!press);
    timer = setTimeout(tick, state.mode === 'held' || fps >= 30 ? 33 : fps ? 1000 / fps : 200);
  }
  function setOver(v) { if (v !== over) { over = v; host.hit(v); } }
  function wake() { clearTimeout(timer); key = ''; tick(); }

  const api = {
    state, character,
    get settings() { return settings; },
    get pictures() { return drawn; },
    get doing() { return doing?.def.id || null; },
    get form() { return form?.entry.id || null; },
    get visit() { return visit?.id || null; },
    menuExtra,
    apply(patch) {
      const was = settings; settings = cleanSettings({ ...settings, ...patch });
      if (settings.character !== was.character) { if (doing) finish(); form = null; visit = null; pending = null; character.setCharacter(settings.character); state.mode = 'idle'; state.t = 0; state.until = 20; }
      if (settings.size !== was.size) { if (doing) { state.mode = 'idle'; finish(); } frame = character.resize(settings.size, host.dpr()); resize(state, host.world(), settings.size); }
      if (settings.mode !== was.mode) { nextForm = now + between(FORM_EVERY[settings.mode]); next = Math.min(next, now + 30); }
      if (settings.on && !was.on) hidden = false;
      sendMenu(); wake();
      return settings;
    },
    /** Everything the menu can do. None of it acts for the person. */
    act(action, arg) {
      if (action === 'ask' || action === 'needs' || action === 'settings') host.panel(action);
      else if (action === 'quiet') host.save({ quietUntil: settings.quietUntil > Date.now() ? 0 : Date.now() + 3600000 });
      else if (action === 'size') host.save({ size: arg });
      else if (action === 'character') host.save({ character: arg });
      else if (action === 'mode') host.save({ mode: arg });
      else if (action === 'hide') { hidden = true; host.hidden?.(); wake(); }
      else if (action === 'show') { hidden = false; wake(); }
      else if (action === 'quit') host.quit();
      else if (action === 'do') ask(arg ? find(arg) : director.pick({ ...context(host.env()), idle: 999 }, (a) => !a.two && !a.rare));
      else if (action === 'beam') {
        const role = roleOf(), env = host.env(), color = form?.entry.beam || role?.color;
        // told to keep still (reduced motion, battery saver): a small still glow in the hands, and nothing moves
        if (role?.beam && (env.reducedMotion || env.batterySaver)) { const y = state.y - frame.k * 1.4; host.light?.({ kind: 'beam', still: true, x: state.x, y, to: state.x, size: settings.size, color, seconds: 2 }); }
        else if (role?.beam) ask({ ...find(role.beam), wait: true }, { color });
      }
      else if (action === 'form') {
        const role = roleOf(), list = role?.forms || [];
        const entry = arg === 'any' ? pickFrom(list.filter((f) => f.id !== (form?.entry.id || list[0]?.id))) : list.find((f) => f.id === arg);
        if (entry) { if (!entry.cast && !form) return; ask(find(entry.cast ? 'transform' : 'calm-down'), { color: entry.cast ? entry.color : form.entry.color, to: entry.cast ? entry : null }); }
      } else if (action === 'invite' || action === 'play' || action === 'fight') {
        const friends = friendsNow(), id = action === 'invite' ? friends.find((f) => f === arg) : visit?.id || pickFrom(friends);
        if (!id) return;
        visit = { id, until: now + between(VISIT) };
        const def = action === 'invite' ? find('greet') : director.pick({ ...context(host.env()), idle: 999 }, (a) => a.two && !a.hang && !a.rare && !!a.fight === (action === 'fight'));
        ask(def, { with: def?.needs ? undefined : id }); sendMenu();
      } else if (action === 'home') { visit = null; pending = null; if (doing?.def.two) { state.mode = 'idle'; state.t = 0; state.until = 20; finish(); } sendMenu(); }
      wake();
    },
    wave() { wave(state); wake(); },
    wake,
    destroy() { gone = true; clearTimeout(timer); host.light?.(null); character.dispose(); },
  };

  // click opens the dashboard; drag picks it up; right click or a long press gives the menu
  const clicked = () => { seen(state); wave(state); wake(); host.open(); };
  hit.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const at = host.toWorld(e);
    press = { id: e.pointerId, from: at, dx: state.x - at.x, dy: state.y - at.y, moved: false, long: setTimeout(() => { if (press && !press.moved) { press = null; host.held?.(false); host.menu(at, api); } }, 550) };
    try { hit.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    host.held?.(true); e.preventDefault();
  });
  hit.addEventListener('pointermove', (e) => {
    if (!press || e.pointerId !== press.id) return;
    const at = host.toWorld(e);
    if (!press.moved && Math.hypot(at.x - press.from.x, at.y - press.from.y) < 6) return;
    if (!press.moved) { press.moved = true; clearTimeout(press.long); pickUp(state); wake(); }
    drag(state, at.x + press.dx, at.y + press.dy); place();
  });
  const release = (e, cancelled) => {
    if (!press || e.pointerId !== press.id) return;
    clearTimeout(press.long); const p = press; press = null; host.held?.(false);
    if (p.moved) { host.dropped?.(state); drop(state); wake(); }
    else if (!cancelled) clicked();
  };
  hit.addEventListener('pointerup', (e) => release(e, false));
  hit.addEventListener('pointercancel', (e) => release(e, true));
  hit.addEventListener('contextmenu', (e) => { e.preventDefault(); clearTimeout(press?.long); press = null; host.held?.(false); host.menu(host.toWorld(e), api); });
  // a screen reader "presses" a button with a click that has no pointer behind it
  hit.addEventListener('click', (e) => { if (e.detail === 0) clicked(); });
  hit.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); clicked(); }
    else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); host.menu({ x: state.x, y: state.y - state.size }, api); }
  });

  sendMenu();
  tick();
  return api;
}

export { frameOf, isNight };
