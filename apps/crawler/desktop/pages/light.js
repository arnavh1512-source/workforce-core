// One short piece of light on its own see-through sheet (see ../../js/light.js). The app closes the sheet afterwards.
import { drawLight } from '../../js/light.js';

const spec = JSON.parse(new URLSearchParams(location.search).get('spec'));
const canvas = document.getElementById('c'), g = canvas.getContext('2d'), dpr = devicePixelRatio || 1;
canvas.width = innerWidth * dpr; canvas.height = innerHeight * dpr; canvas.style.width = `${innerWidth}px`; canvas.style.height = `${innerHeight}px`;
g.scale(dpr, dpr);
const start = performance.now();
let last = 0;
function frame(now) {
  const t = (now - start) / 1000;
  if (t > spec.seconds) { g.clearRect(0, 0, innerWidth, innerHeight); return; }
  if (now - last >= 32) { last = now; g.clearRect(0, 0, innerWidth, innerHeight); drawLight(g, spec, t, spec.ox, spec.oy); }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
