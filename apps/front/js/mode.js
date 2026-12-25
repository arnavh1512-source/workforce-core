// Decided before the first paint, so nothing jumps: the film, or the same story as a still page.
// The film needs scripts, WebGL, a screen of some size and a visitor who has not asked for less movement.
(() => {
  const root = document.documentElement;
  root.classList.add('js');
  const wide = matchMedia('(min-width: 760px) and (min-height: 520px)').matches;
  const calm = matchMedia('(prefers-reduced-motion: reduce)').matches || navigator.connection?.saveData;
  let gl = false;
  if (wide && !calm) {
    try {
      const context = document.createElement('canvas').getContext('webgl2', { failIfMajorPerformanceCaveat: false });
      gl = !!context;
      context?.getExtension('WEBGL_lose_context')?.loseContext();
    } catch { gl = false; }
  }
  const home = document.currentScript?.dataset.page === 'home';
  root.classList.add(gl && home ? 'film' : 'stills');
  // a small screen with movement wanted gets the pictures in moving layers
  if (home && !calm && !matchMedia('(min-width: 760px)').matches) root.classList.add('scenes');
})();
