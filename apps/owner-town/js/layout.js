// Where everything stands. Pure numbers. +z is towards the viewer.
// wide screens: companies in rows of 8 behind the road, the four houses of the owner in one row, the playground in front.
export const PALETTE = ['#ff5f8f', '#2f9bff', '#ff9f1c', '#8a5cff', '#12b886', '#f2555a', '#00b4d8', '#c85be0', '#6fbf2a', '#5b6bff', '#e8871e', '#e0409a'];
export const PITCH_X = 11.5, PITCH_Z = 15;
const WIDE = {
  cols: 8, rowZ: -11,
  civic: { pay: [-29, 11], feed: [-10.5, 11], dojo: [10.5, 11], tower: [29, 11] },
  front: 17.5, play: { slide: [-25, 27], swings: [-14, 29], seesaw: [-17, 22.5], fountain: [0, 25], carousel: [14, 28], trampoline: [8, 32], pitch: [25, 29], sand: [-7, 32], cart: [17, 21.5] },
  trees: [[-42, 6], [-41, 19], [-35, 33], [-19, 35], [-1, 37], [18, 36], [36, 35], [42, 21], [42, 6], [-20, 12], [20, 12]],
  half: 40,
};
const TALL = {
  cols: 3, rowZ: -11,
  civic: { pay: [-8, 10], feed: [8, 10], dojo: [-8, 24], tower: [8, 24] },
  front: 30.5, play: { slide: [-11, 37], swings: [2, 45], seesaw: [-9, 45], fountain: [0, 37], carousel: [10, 37], trampoline: [10, 45], pitch: null, sand: [-2, 51], cart: [-11, 51] },
  trees: [[-17, 5], [17, 5], [-17, 17], [17, 17], [-17, 33], [17, 33], [0, 17], [12, 52]],
  half: 16,
};
export const layoutFor = (aspect) => aspect < 1 ? TALL : WIDE;

/** The n-th company's plot: the first row fills from the middle outwards, later rows go back. */
export function plotOf(L, n, out = {}) {
  const row = Math.floor(n / L.cols), i = n % L.cols, mid = (L.cols - 1) / 2;
  const col = L.cols % 2 ? mid + (i % 2 ? (i + 1) / 2 : -i / 2) : Math.floor(mid) + (i % 2 ? (i + 1) / 2 : -i / 2);
  out.x = (col - mid) * PITCH_X; out.z = L.rowZ - row * PITCH_Z; out.row = row; out.col = col;
  return out;
}
/** While the first row is not full, keep the group centred. */
export function rowShift(L, count) {
  if (count >= L.cols || !count) return 0;
  let lo = 1e9, hi = -1e9; const p = {};
  for (let i = 0; i < count; i++) { plotOf(L, i, p); lo = Math.min(lo, p.x); hi = Math.max(hi, p.x); }
  return -(lo + hi) / 2;
}
