import { FESTIVALS, SEASONS } from "../../../src/workspace/look/seasons.ts";

/** Every id of the year, each festival on a season, for both towns' browser tests. */
export const DAYS = [
  ...SEASONS.map((season) => ({ name: season as string, season: season as string, festival: null as string | null })),
  ...FESTIVALS.map((festival, i) => ({ name: festival as string, season: SEASONS[i % SEASONS.length] as string, festival: festival as string | null })),
];

/**
 * Runs in the page: each day is built, lives a few seconds, has its one thing done and is taken down again.
 * Returns, per day, whether the thing reached its end and what was left behind (all zero when nothing was).
 */
export function cycle(days: typeof DAYS) {
  const t = (window as any).town, w = t.world, info = t.renderer.info;
  let time = 10_000;
  const run = (seconds: number) => { for (let i = 0; i < seconds * 10; i++) w.update(0.1, (time += 0.1), [], { letters: 0, fill: 0 }); };
  const draw = () => { run(0.1); t.renderer.shadowMap.autoUpdate = true; t.renderer.render(w.scene, w.camera);
    // wait for the picture itself: drawn in software, queued frames would otherwise hold up the next test
    const gl = t.renderer.getContext(); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array(4));
    return [info.memory.geometries, info.memory.textures, w.scene.children.length, w.obstacles.length]; };
  const day = ({ season, festival }: (typeof DAYS)[number]) => {
    w.setSeason({ season, festival });
    const thing = w.today();
    for (let i = 0; i < thing.steps; i++) { thing.tap(); run(1); }
    run(2);
    draw();
    const done = thing.done;
    w.setSeason({ season: null, festival: null });
    return done;
  };
  // once through first, so that whatever the town itself draws lazily is already there
  for (const d of days) day(d);
  const measured = (d: (typeof DAYS)[number]) => {
    const before = draw(), done = day(d), after = draw();
    return { name: d.name, done, left: after.map((n, i) => n - before[i]!) };
  };
  // the town may first draw something of its own meanwhile, so a count that is off is taken again: a leak repeats
  return days.map((d) => { const r = measured(d); return r.left.some((n) => n !== 0) ? measured(d) : r; });
}
