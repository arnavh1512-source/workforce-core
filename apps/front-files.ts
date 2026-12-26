import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { SceneFolder } from "../src/console/scene.ts";

/**
 * The files of the public site (ADR-0086), by folder and name: its own scripts, stylesheet, pictures and
 * typefaces, the town's geometry modules (shared with the town, not copied), and three.js and GSAP at their
 * pinned versions. A file that is not named here is not served.
 */
export const FRONT_PICTURES = [
  "hero", "dawn", "ask", "work", "check", "answer", "departments", "ambrose", "night", // the still page
  "p-town", "p-ask", "p-ask-line", "p-work", "p-work-white", "p-work-roof", "p-ring", "p-hall", "p-hall-blue", "p-depts-white", "p-depts", "p-evening", "p-arcs", "p-night", // layers for small screens
  "d-hall", "d-files", "d-line", "d-door", "d-roofs", // details for the other pages
  "h-finance", "h-sales", "h-invoice", "h-reports", "h-support", "h-frontdesk", "h-marketing", "h-hr", "h-legal", "h-it", "h-procurement", "h-inventory", "h-operations", // each department's own house
  "grain", // over the lights, so that they do not band
  "door", "door-lit", // beside the forms before sign-in
] as const;

export function frontFiles(): readonly SceneFolder[] {
  const front = new URL("./front/", import.meta.url);
  const require = createRequire(import.meta.url);
  return [
    { at: "js/", folder: new URL("js/", front), names: ["mode.js", "palette.js", "main.js", "film.js", "model.js", "model-worker.js", "model-build.js"] },
    { at: "", folder: front, names: ["front.css"] },
    { at: "img/", folder: new URL("img/", front), names: FRONT_PICTURES.map((n) => `${n}.webp`) },
    { at: "fonts/", folder: new URL("fonts/", front), names: ["text-400.woff2", "text-600.woff2", "display-500.woff2"] },
    { at: "town/", folder: new URL("./town/js/", import.meta.url), names: ["build.js", "layout.js", "buildings.js", "park.js", "sky.js", "cars.js"] },
    { at: "vendor/", folder: dirname(require.resolve("three")), names: ["three.module.min.js", "three.core.min.js"] },
    { at: "vendor/", folder: dirname(require.resolve("gsap")), names: ["gsap.min.js", "ScrollTrigger.min.js"] },
  ];
}
