// Where everything stands. The park, ring road and coordinates are the company town's own (../../town/js/layout.js);
// this file only says which plots the companies and the owner's four houses take. +z is towards the viewer.
export const PALETTE = ['#ff5f8f', '#2f9bff', '#ff9f1c', '#8a5cff', '#12b886', '#f2555a', '#00b4d8', '#c85be0', '#6fbf2a', '#5b6bff', '#e8871e', '#e0409a'];
/** How much larger than drawn a company's house stands, by street. */
export const SCALE = [0, 1.55, 1.3, 1.3];
/** Side houses are turned towards the viewer, so their fronts show. */
const TURN = 0.95;
const row = (z, xs, tier) => xs.map((x) => ({ x, z, ry: 0, tier }));
// west and east plots taken in turn
const sides = (x, zs, tier) => zs.flatMap((z) => [{ x: -x, z, ry: TURN, tier }, { x, z, ry: -TURN, tier }]);
const centreOut = (n, step) => Array.from({ length: n }, (_, i) => (i % 2 ? (i + 1) / 2 : -i / 2) * step);

/** Company plots in the order they fill: along the ring road first, then a second street, then a third. */
export const PLOTS = [
  // the first companies stand at the sides, nearest the viewer, where they are large
  ...sides(47, [23, 2, 44, -19], 1), ...row(-43, centreOut(5, 19), 1),
  ...row(-66, centreOut(9, 16), 2), ...sides(68, [16, -2, 34, -20, 52, -38], 2),
  ...row(-86, centreOut(11, 16), 3), ...sides(87, [16, -2, 34, -20, 52, -38, 70, -56], 3),
];
/** Where the streets end at the back, for the outermost one in use. */
export const BACK = [-52, -52, -75, -96];
/** A point in a plot's own space (front +z), in the town. */
export function onPlot(p, x, z) { const c = Math.cos(p.ry), s = Math.sin(p.ry), k = SCALE[p.tier]; return { x: p.x + (x * c + z * s) * k, z: p.z + (-x * s + z * c) * k }; }

/** The owner's four houses, in front of the ring across the river, facing the viewer. */
export const OWN = { pay: [-31.5, 63.5], feedback: [-10.5, 63.5], trainer: [10.5, 63.5], owner: [31.5, 63.5] };
export const OWN_SCALE = 1.6;
/** Places kept for what is planned and not built yet. */
export const PLANS = { help: [-49, 67], garden: [49, 67] };
/** The river runs between the ring road and the owner's houses, crossed by bridges. */
export const RIVER = { z: 54.6, w: 3.6, bridges: [-36, -21, 0, 21, 36] };
