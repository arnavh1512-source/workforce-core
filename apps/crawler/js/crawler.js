// Joins the rules, the drawing and whatever it lives in (a web page or a desktop window): the loop,
// click, drag, right click and long press. The "host" says where it is and does the outside things.
import { createState, step, resize, pickUp, drag, drop, wave, box, covers, frameRate } from './rules.js';
import { createCharacter, frameOf } from './character.js';
import { signText, urgentShown, cleanSettings } from './safety.js';

export function createCrawler({ canvas, hit, host, settings: first }) {
  let settings = cleanSettings(first);
  const character = createCharacter(canvas);
  character.setCharacter(settings.character);
  let frame = character.resize(settings.size, host.dpr());
  const state = createState({ world: host.world(), size: settings.size });
  let timer = 0, last = performance.now(), drew = 0, key = '', lookKey = '', hidden = false, gone = false, press = null, over = false, shown = null, drawn = 0;

  function place() {
    const b = box(state), left = Math.round(state.x - frame.footX), top = Math.round(state.y - frame.footY);
    host.place(left, top, frame.w, frame.h, { x: b.x0 - left, y: b.y0 - top, w: b.x1 - b.x0, h: b.y1 - b.y0 });
  }

  function tick() {
    if (gone) return;
    const now = performance.now(), dt = (now - last) / 1000; last = now;
    const world = host.world();
    if (world.w !== state.world.w || world.h !== state.world.h) resize(state, world);
    const env = host.env();
    env.quiet = settings.quietUntil > Date.now();
    step(state, env, dt);
    const off = !settings.on || hidden || state.hidden;
    if (off !== shown) { shown = off; host.show(!off); key = ''; }
    if (off) { setOver(false); timer = setTimeout(tick, state.hidden ? 500 : 1000); return; }
    const sign = env.quiet ? '' : signText(env.count, env.signedIn), urgent = sign ? urgentShown(env.urgent, env.count, env.signedIn) : 0;
    const head = { x: state.x, y: state.y - state.size * 0.75 };
    const pointer = env.pointer ? { x: env.pointer.x - head.x, y: env.pointer.y - head.y } : null;
    const still = !!(env.reducedMotion || env.batterySaver);
    const near = pointer && Math.hypot(pointer.x, pointer.y) < 420;
    const look = near && !still && state.mode !== 'nap' ? `${Math.round(pointer.x / 60)},${Math.round(pointer.y / 60)}` : '';
    const k = [state.mode, state.edge, Math.round(state.x), Math.round(state.y), sign, urgent, settings.character, settings.size].join();
    const fps = frameRate(state), since = now - drew;
    // draw when something moves, changed, or the eyes should follow; otherwise keep the last picture
    if (k !== key || (fps && since >= 1000 / fps - 4) || (look !== lookKey && since >= 160)) {
      if (k !== key) place();
      character.draw(state, { pointer, sign, urgent, still }, Math.min(since / 1000, 0.1));
      drew = now; key = k; lookKey = look; drawn++;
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
    apply(next) {
      const was = settings; settings = cleanSettings({ ...settings, ...next });
      if (settings.character !== was.character) character.setCharacter(settings.character);
      if (settings.size !== was.size) { frame = character.resize(settings.size, host.dpr()); resize(state, host.world(), settings.size); }
      if (settings.on && !was.on) hidden = false;
      wake();
      return settings;
    },
    /** Everything the menu can do. None of it acts for the person. */
    act(action, arg) {
      if (action === 'ask' || action === 'needs' || action === 'settings') host.panel(action);
      else if (action === 'quiet') host.save({ quietUntil: settings.quietUntil > Date.now() ? 0 : Date.now() + 3600000 });
      else if (action === 'size') host.save({ size: arg });
      else if (action === 'character') host.save({ character: arg });
      else if (action === 'hide') { hidden = true; host.hidden?.(); wake(); }
      else if (action === 'show') { hidden = false; wake(); }
      else if (action === 'quit') host.quit();
    },
    wave() { wave(state); wake(); },
    wake,
    destroy() { gone = true; clearTimeout(timer); character.dispose(); },
  };

  // click opens the dashboard; drag picks it up; right click or a long press gives the menu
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
    else if (!cancelled) { wave(state); wake(); host.open(); }
  };
  hit.addEventListener('pointerup', (e) => release(e, false));
  hit.addEventListener('pointercancel', (e) => release(e, true));
  hit.addEventListener('contextmenu', (e) => { e.preventDefault(); clearTimeout(press?.long); press = null; host.held?.(false); host.menu(host.toWorld(e), api); });
  // a screen reader "presses" a button with a click that has no pointer behind it
  hit.addEventListener('click', (e) => { if (e.detail === 0) { wave(state); wake(); host.open(); } });
  hit.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); wave(state); wake(); host.open(); }
    else if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) { e.preventDefault(); host.menu({ x: state.x, y: state.y - state.size }, api); }
  });

  tick();
  return api;
}

export { frameOf };
