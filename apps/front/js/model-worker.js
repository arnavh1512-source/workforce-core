// Builds the model's shapes beside the page. The town's modules paint their name boards on a canvas, which the
// model never shows; here a canvas without a page stands in.
self.document = { createElement: () => new OffscreenCanvas(1, 1) };

const buffers = (value, out = []) => {
  if (ArrayBuffer.isView(value)) out.push(value.buffer);
  else if (value && typeof value === 'object') for (const v of Object.values(value)) buffers(v, out);
  return out;
};

import('./model-build.js')
  .then(({ buildShapes }) => {
    const shapes = buildShapes();
    self.postMessage({ shapes }, [...new Set(buffers(shapes))]);
  })
  .catch((error) => self.postMessage({ error: String(error?.stack || error) }));
