// The "Characters" choice. A skin pack is one optional folder beside this page, with a module that exports
// pack(lib) -> { name, heroes: { owner, trainer, feedback, pay, companion } } (any of the roles).
// Without the folder there is no pack, and the town is exactly as it is.
export const PACK_PATH = '../private-skins/index.js';

export async function loadPack(path = PACK_PATH, load = (p) => import(p)) {
  try { const m = await load(path); return typeof m.pack === 'function' ? m : null; }
  catch { return null; }
}
/** The roles a pack leaves out keep their usual character. */
export function withPack(base, extra) { const out = { ...base }; for (const k in base) if (extra?.[k]) out[k] = { ...base[k], ...extra[k] }; return out; }
