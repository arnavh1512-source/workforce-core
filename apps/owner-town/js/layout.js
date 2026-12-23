// Where everything stands. Pure numbers. +z is towards the viewer.
// wide screens: companies in rows of 8 behind the road, the four houses of the owner in one row, the playground in front.
export const PALETTE = ['#ff5f8f', '#2f9bff', '#ff9f1c', '#8a5cff', '#12b886', '#f2555a', '#00b4d8', '#c85be0', '#6fbf2a', '#5b6bff', '#e8871e', '#e0409a'];
export const PITCH_Z = 16, HOUSE = 1.22;
// wide: company houses across the back; the owner's four houses flank the playground, which fills the front.
const WIDE = {
  pitch: 13, cols: 8, colsFor: (n) => (n <= 24 ? 8 : n <= 36 ? 12 : 15), /* more columns, so never more than four rows */ rowZ: -14, civic: { pay: [-31, 32], feed: [-24, 15], dojo: [24, 15], tower: [31, 32] },
  front: 11, roam: 13, half: 34, points: [[-19, 0, 42], [19, 0, 42]],
  play: { slide: [-12.5, 30], swings: [-10, 12], seesaw: [-16, 20], fountain: [0, 22], carousel: [11, 13], trampoline: [15.5, 25], pitch: [8, 37], sand: [-5, 38], cart: [-19, 39] },
  trees: [[-37, 9], [-36, 45], [-23, 43], [23, 43], [36, 45], [37, 9], [-14, 3], [13.5, 2], [0, 7]],
};
// tall (phones): three houses a row, the owner's four in two pairs, the playground below them.
const TALL = {
  narrow: true, pitch: 15, cols: 3, colsFor: (n) => (n <= 12 ? 3 : 4), rowZ: -13, civic: { pay: [-9, 7], feed: [9, 7], dojo: [-9, 29], tower: [9, 29] },
  front: 38, roam: 11, half: 16, points: [[-15, 0, 62], [15, 0, 62]],
  play: { slide: [-10, 44], swings: [6, 43], seesaw: [-10, 52], fountain: [0, 49], carousel: [11, 50], trampoline: [9, 58], pitch: null, sand: [-1, 59], cart: [-11, 59] },
  trees: [[-19, 3], [19, 3], [-19, 22], [19, 22], [-18, 40], [18, 40], [0, 20]],
};
// upright tablets and half-width windows: the phone's plan with more houses to a row
const MID = { ...TALL, cols: 5, colsFor: (n) => (n <= 20 ? 5 : 6) };
export const layoutFor = (aspect, width) => aspect >= 1 ? WIDE : width < 600 ? TALL : MID;

/** The n-th company's plot: the first row fills from the middle outwards, later rows go back. */
export function plotOf(L, n, out = {}) {
  const row = Math.floor(n / L.cols), i = n % L.cols, mid = (L.cols - 1) / 2;
  const col = L.cols % 2 ? mid + (i % 2 ? (i + 1) / 2 : -i / 2) : Math.floor(mid) + (i % 2 ? (i + 1) / 2 : -i / 2);
  out.x = (col - mid) * L.pitch; out.z = L.rowZ - row * PITCH_Z; out.row = row; out.col = col;
  return out;
}
/** While the first row is not full, keep the group centred. */
export function rowShift(L, count) {
  if (count >= L.cols || !count) return 0;
  let lo = 1e9, hi = -1e9; const p = {};
  for (let i = 0; i < count; i++) { plotOf(L, i, p); lo = Math.min(lo, p.x); hi = Math.max(hi, p.x); }
  return -(lo + hi) / 2;
}
