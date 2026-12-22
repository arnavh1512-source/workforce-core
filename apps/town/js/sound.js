// A few soft sounds, made on the spot with WebAudio. Off until the person turns it on, and nothing
// is created before a click or key press (browsers require that anyway).
const KEY = 'agentTown.sound', MAX = 3, GAP = { ring: 1.4, pop: 0.35, chime: 0.8 };

export function createSound() {
  let on = false, ctx = null, out = null, live = 0;
  const last = {}, played = { ring: 0, pop: 0, chime: 0 };
  try { on = localStorage.getItem(KEY) === '1'; } catch { /* storage is off */ }
  function start() {
    if (ctx || !on) return;
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
    try { ctx = new AC(); out = ctx.createGain(); out.gain.value = 0.5; out.connect(ctx.destination); } catch { ctx = null; }
  }
  const wake = () => { if (!on) return; start(); if (ctx?.state === 'suspended') ctx.resume().catch(() => {}); };
  addEventListener('pointerdown', wake, true); addEventListener('keydown', wake, true);
  function tone(f0, f1, at, dur, vol, type = 'sine') {
    const o = ctx.createOscillator(), g = ctx.createGain(), t = ctx.currentTime + at;
    o.type = type; o.frequency.setValueAtTime(f0, t); if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + dur);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.012); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(out); o.start(t); o.stop(t + dur + 0.03); return o;
  }
  const VOICES = {
    ring: () => { let o; for (let i = 0; i < 2; i++) { tone(880, 880, i * 0.22, 0.16, 0.08); o = tone(1108, 1108, i * 0.22, 0.16, 0.06); } return o; },
    pop: () => tone(320, 720, 0, 0.11, 0.14, 'triangle'),
    chime: () => { tone(784, 784, 0, 0.5, 0.09); tone(988, 988, 0.1, 0.5, 0.08); return tone(1319, 1319, 0.2, 0.7, 0.07); },
  };
  function play(name) {
    if (!on || !ctx || ctx.state !== 'running' || document.hidden || live >= MAX) return false;
    const now = ctx.currentTime; if (now - (last[name] ?? -99) < GAP[name]) return false; last[name] = now;
    live++; played[name]++; VOICES[name]().onended = () => { live--; }; return true;
  }
  function set(v) {
    on = !!v; try { localStorage.setItem(KEY, on ? '1' : '0'); } catch { /* storage is off */ }
    if (on) { wake(); } else if (ctx?.state === 'running') ctx.suspend().catch(() => {});
  }
  const EVENTS = { call: 'ring', start: 'pop', finished: 'chime' };
  return { set, play, event: (e) => { const n = EVENTS[e.type]; if (n) play(n); }, played, get on() { return on; }, get live() { return live; }, get ctx() { return ctx; } };
}
