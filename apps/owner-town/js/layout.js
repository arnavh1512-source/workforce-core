// Where everything stands. The park, ring road and coordinates are the company town's own (../../town/js/layout.js);
// this file only says which plots the companies and the owner's four houses take. +z is towards the viewer.
export const PALETTE = ['#ff5f8f', '#2f9bff', '#ff9f1c', '#8a5cff', '#12b886', '#f2555a', '#00b4d8', '#c85be0', '#6fbf2a', '#5b6bff', '#e8871e', '#e0409a'];
export const HOUSE = 1.18;
const E = -Math.PI / 2, W = Math.PI / 2;
const row = (z, xs, tier) => xs.map((x) => ({ x, z, ry: 0, tier }));
// west and east plots taken in turn, from the back towards the front
const sides = (x, zs, tier) => zs.flatMap((z) => [{ x: -x, z, ry: W, tier }, { x, z, ry: E, tier }]);
const centreOut = (n, step) => Array.from({ length: n }, (_, i) => (i % 2 ? (i + 1) / 2 : -i / 2) * step);

/** Company plots in the order they fill: along the ring road first, then a second street, then a third. */
export const PLOTS = [
  // the first companies stand at the sides, nearest the viewer, where they are large
  ...sides(46, [8, -6], 1), ...row(-41.5, centreOut(7, 12.5), 1), ...sides(46, [22, -20, 36], 1),
  ...row(-55, centreOut(9, 12.5), 2), ...sides(60, [-20, -6, 8, 22, 36, 50], 2),
  ...row(-70, centreOut(11, 12.5), 3), ...sides(74, [-34, -20, -6, 8, 22, 36, 50], 3),
];
/** Where the ground ends at the back, for the outermost street in use. */
export const BACK = [-50, -50, -64, -79];

/** The owner's four houses, in front of the ring across the river, facing the viewer. */
export const OWN = { pay: [-30, 64], feedback: [-10, 64], trainer: [10, 64], owner: [30, 64] };
export const OWN_SCALE = 1.3;
/** The river runs between the ring road and the owner's houses, crossed by bridges. */
export const RIVER = { z: 54.6, w: 3.6, bridges: [-36, -20, 0, 20, 36] };
