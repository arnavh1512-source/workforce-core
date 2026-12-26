// Where everything stands. Pure numbers, no meshes.
import { Vector3 } from 'three';

export const RING = { x: 32, z0: -26, z1: 46, r: 9, w: 7, pave: 2.5 };
const HX = RING.x - RING.r, VZ = RING.z1 - RING.z0 - RING.r * 2, ARC = Math.PI * RING.r / 2;
const LEN = [HX, ARC, VZ, ARC, HX * 2, ARC, VZ, ARC, HX];
export const LOOP = LEN.reduce((a, b) => a + b, 0);

/** Point on the ring at distance s (clockwise seen from above, 0 = north middle), pushed `side` metres outwards. */
export function ringAt(s, side, out) {
  s = ((s % LOOP) + LOOP) % LOOP;
  const { x: X, z0, z1, r } = RING; let i = 0; while (i < 8 && s > LEN[i]) { s -= LEN[i]; i++; }
  let x, z, dx, dz;
  const arc = (cx, cz, a0) => { const a = a0 + s / r; x = cx + Math.cos(a) * r; z = cz + Math.sin(a) * r; dx = -Math.sin(a); dz = Math.cos(a); };
  switch (i) {
    case 0: x = s; z = z0; dx = 1; dz = 0; break;
    case 1: arc(X - r, z0 + r, -Math.PI / 2); break;
    case 2: x = X; z = z0 + r + s; dx = 0; dz = 1; break;
    case 3: arc(X - r, z1 - r, 0); break;
    case 4: x = X - r - s; z = z1; dx = -1; dz = 0; break;
    case 5: arc(-X + r, z1 - r, Math.PI / 2); break;
    case 6: x = -X; z = z1 - r - s; dx = 0; dz = -1; break;
    case 7: arc(-X + r, z0 + r, Math.PI); break;
    default: x = -X + r + s; z = z0; dx = 1; dz = 0;
  }
  out.x = x + dz * side; out.z = z - dx * side; out.dx = dx; out.dz = dz;
  return out;
}
const tmp = {};
/** lane +1 drives clockwise in the outer lane, -1 the other way in the inner lane (everyone keeps left). */
export function loop(s, lane = 1, out = {}) {
  ringAt(s, lane * 1.75, tmp);
  out.x = tmp.x; out.z = tmp.z; out.ry = Math.atan2(tmp.dx * lane, tmp.dz * lane);
  return out;
}
export function nearestS(x, z) {
  let best = 0, bd = 1e9;
  for (let s = 0; s < LOOP; s += 4) { ringAt(s, 0, tmp); const d = (tmp.x - x) ** 2 + (tmp.z - z) ** 2; if (d < bd) { bd = d; best = s; } }
  for (let st = 2; st > 0.02; st /= 2) for (const s of [best - st, best + st]) { ringAt(s, 0, tmp); const d = (tmp.x - x) ** 2 + (tmp.z - z) ** 2; if (d < bd) { bd = d; best = s; } }
  return ((best % LOOP) + LOOP) % LOOP;
}
export const insideRing = (x, z) => Math.abs(x) < RING.x && z > RING.z0 && z < RING.z1;
export function curbOf(x, z) {
  const s = nearestS(x, z), side = insideRing(x, z) ? -1 : 1;
  ringAt(s, side * 4.75, tmp);
  return { s, x: tmp.x, z: tmp.z, point: new Vector3(tmp.x, 0, tmp.z), side };
}
export function ringPoints(side, step = 1.5) {
  const n = Math.round(LOOP / step), a = []; const o = {};
  for (let i = 0; i < n; i++) { ringAt(i / n * LOOP, side, o); a.push([o.x, o.z]); }
  return a;
}

const N = 0, W = Math.PI / 2, E = -Math.PI / 2;
export const PLACES = [
  // north row, front +z; the two corners are Support and Legal
  { id: 'finance', name: 'Finance', x: -22, z: -41, ry: N, w: 18, h: 7.6, color: '#2f9e78' },
  { id: 'townhall', name: 'Town Hall', x: 0, z: -41, ry: N, w: 22, h: 8.2, color: '#d9553f' },
  { id: 'sales', name: 'Sales', x: 22, z: -41, ry: N, w: 18, h: 6.6, color: '#ff7a3d' },
  // west column, front +x, top to bottom: Invoices, HR, Procurement, Front Desk
  { id: 'invoice', name: 'Invoices', x: -47, z: -19, ry: W, w: 18, h: 6.6, color: '#3f86e0' },
  { id: 'hr', name: 'HR', x: -47, z: 2, ry: W, w: 18, h: 6, color: '#ef6f91' },
  { id: 'frontdesk', name: 'Front Desk', x: -47, z: 44, ry: W, w: 18, h: 6, color: '#e0a21f' },
  // east column, front -x: Marketing, Reports, IT, Skyport
  { id: 'marketing', name: 'Marketing', x: 47, z: -19, ry: E, w: 18, h: 6.4, color: '#a65fd4' },
  { id: 'reports', name: 'Reports', x: 47, z: 2, ry: E, w: 18, h: 6.4, color: '#2aa3b8' },
  { id: 'skyport', name: 'Skyport', x: 47, z: 44, ry: E, w: 18, h: 6, color: '#4a7fd6' },
  // added later, kept at the end so the older houses look exactly as before
  { id: 'support', name: 'Support', x: -43, z: -41, ry: N, w: 17, h: 7, color: '#4f9d2d' },
  { id: 'legal', name: 'Legal', x: 43, z: -41, ry: N, w: 17, h: 7.4, color: '#a23b62' },
  { id: 'it', name: 'IT', x: 47, z: 23, ry: E, w: 18, h: 7.2, color: '#4f5b93' },
  { id: 'procurement', name: 'Procurement', x: -47, z: 23, ry: W, w: 18, h: 6.4, color: '#a8702c' },
  // south of the ring road, facing you; reached on foot round their ends
  { id: 'inventory', name: 'Inventory', x: -20, z: 61, ry: N, w: 18, h: 5.6, color: '#0f8478', south: true },
  { id: 'operations', name: 'Operations', x: 20, z: 61, ry: N, w: 18, h: 5.2, color: '#4d5b6e', south: true },
];
/** Departments have a Courier post beside them. side: which end (local x) the parcel hut stands at. */
export const POSTS = { inventory: -1, operations: 1, support: -1, finance: -1, sales: 1, legal: 1, invoice: -1, hr: -1, procurement: -1, frontdesk: -1, marketing: 1, reports: 1, it: 1 };
export function postAt(p) { const x = POSTS[p.id] * (p.w / 2 + 1.05); return { x, z: 6.6 }; }
/** Corners of the park made for one thing each. */
export const COFFEE = { x: 11.5, z: -15.5, cart: { x: 16.2, z: -16.6 }, tables: [{ x: 7.6, z: -15.4 }, { x: 11.8, z: -13.8 }, { x: 8.9, z: -11.2 }] };
export const MACHINE = { x: -16.5, z: -16.8 };
/* The four stars stand on the open lawn at the very front, where nothing can come between them and you. */
export const SORTING = { x: -36, z: 58 };   // the File Sorter's table (she stands in front of it)
export const ENTRANCE = { x: -5.5, z: 59 }; // where the Guide waits
export const FRONT = { x: -8.6, z: 51.6 }; // where an agent stands with a plan (ADR-0087)
export const STALL = { x: 5.5, z: 55.6 };   // the Advisor's stall
export const LESSON = { x: 36, z: 57.4 };   // the Trainer's open-air classroom
/** The Outcome hall (ADR-0055), on the lawn at the front, and where Dash waits beside it. */
export const OUTCOME = { x: 0, z: 67 };
export const HOMES = { gigi: ENTRANCE, fern: { x: SORTING.x, z: SORTING.z + 2.9 }, ambrose: { x: STALL.x, z: STALL.z + 3 }, tam: { x: LESSON.x, z: LESSON.z + 2.4 }, dash: { x: OUTCOME.x + 9.9, z: OUTCOME.z + 4.5 } };
/** Local building space: front faces +z, body z -4.5..4.5, terrace z 4.5..9. */
export const SEAT_Z = 5.95, DESK_Z = 7.05;
export const deskXs = (id) => id === 'townhall' ? [-9.4, -6.9, 6.9, 9.4] : [-7.3, -4.6, 4.6, 7.3];
export function toWorld(p, x, y, z, out = new Vector3()) {
  const c = Math.cos(p.ry), s = Math.sin(p.ry);
  return out.set(p.x + x * c + z * s, y, p.z - x * s + z * c);
}

export const PLAY = {
  slide: { x: -16, z: 10 }, seesaw: { x: -8, z: 18 }, swings: { x: -18, z: 24 }, carousel: { x: -6, z: 8, r: 2.6 },
  trampoline: { x: -14, z: 33, r: 2.1, y: 0.85 }, pond: { x: 16, z: 12, r: 6 }, pitch: { x: 13, z: 29, w: 18, d: 11 },
  stage: { x: 0, z: 34, r: 3.1, y: 0.35 }, cart: { x: 11, z: -9 },
};
const rad = (d) => d * Math.PI / 180;
export const BENCHES = [
  ...[38, 62, 158, 205, 238, 302].map((d) => ({ x: Math.cos(rad(d)) * 8.6, z: Math.sin(rad(d)) * 8.6, ry: Math.atan2(-Math.cos(rad(d)), -Math.sin(rad(d))) })),
  { x: 7.2, z: 14.4, ry: rad(110) }, { x: -20.5, z: 17, ry: rad(140) },
];
export const PICNICS = [{ x: -13, z: -6 }, { x: 19.5, z: -2 }, { x: 5.4, z: 20.6 }];
/** Footpaths inside the park as centre lines with a width. */
export const PATHS = [
  { w: 3, p: [[0, -21.2], [0, -7]] }, { w: 3, p: [[7, 0], [14, 1.6], [20, 1], [27.3, 0]] }, { w: 3, p: [[-7, 0], [-14, -1.4], [-20, 0], [-27.3, 0]] },
  { w: 3, p: [[0, 7], [0.6, 14], [-0.8, 22], [0, 30]] }, { w: 2.2, p: [[0, 37], [0, 41.3]] },
  { w: 2.2, p: [[-0.6, 23], [-6, 24.4], [-12, 26.6], [-14, 30]] }, { w: 2, p: [[-12, 26.6], [-14.5, 24.6]] },
  { w: 2, p: [[0.2, 13], [-3, 14.2], [-7, 14.4], [-12, 14.4], [-19.8, 13.4], [-20.4, 10.8]] },
  { w: 2, p: [[5.2, -5.2], [9, -7.2], [12.5, -6.6], [18, -10], [22.4, -16]] }, { w: 2, p: [[-5.2, -5.2], [-12, -11], [-18, -13], [-23, -16.6]] },
];
