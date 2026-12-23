// Where everything stands. Pure numbers. +z is towards the viewer.
// wide screens: companies in rows of 8 behind the road, the four houses of the owner in one row, the playground in front.
export const PALETTE = ['#ff5f8f', '#2f9bff', '#ff9f1c', '#8a5cff', '#12b886', '#f2555a', '#00b4d8', '#c85be0', '#6fbf2a', '#5b6bff', '#e8871e', '#e0409a'];
export const PITCH_X = 13, PITCH_Z = 16, HOUSE = 1.22;
// wide: company houses across the back; the owner's four houses flank the playground, which fills the front.
const WIDE = {
  cols: 8, rowZ: -14, civic: { pay: [-30, 23], feed: [-22, 5], dojo: [22, 5], tower: [30, 23] },
  front: 11, roam: 13, half: 34, points: [[-19, 0, 42], [19, 0, 42]],
  play: { slide: [-12.5, 30], swings: [-10, 12], seesaw: [-16, 20], fountain: [0, 22], carousel: [11, 13], trampoline: [15.5, 25], pitch: [8, 37], sand: [-5, 38], cart: [-19, 39] },
  trees: [[-39, 7], [-37, 39], [-28, 42], [28, 42], [37, 39], [39, 7], [-14, 3], [13.5, 2], [0, 7]],
};
// tall (phones): three houses a row, the owner's four in two pairs, the playground below them.
const TALL = {
  cols: 3, rowZ: -13, civic: { pay: [-9, 7], feed: [9, 7], dojo: [-9, 21], tower: [9, 21] },
  front: 29, roam: 12, half: 16, points: [[-15, 0, 53], [15, 0, 53]],
  play: { slide: [-10, 35], swings: [6, 34], seesaw: [-10, 43], fountain: [0, 40], carousel: [11, 41], trampoline: [9, 49], pitch: null, sand: [-1, 50], cart: [-11, 50] },
  trees: [[-19, 3], [19, 3], [-19, 17], [19, 17], [-18, 31], [18, 31], [0, 14]],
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
