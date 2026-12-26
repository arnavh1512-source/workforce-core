import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { FESTIVALS, SEASONS } from "../../src/workspace/look/seasons.ts";

/** The town's drawings of the year (ADR-0083). A new season or festival id without one is noticed here. */
const town = resolve(import.meta.dirname, "../../apps/town/js");
const { SEASON_IDS, FESTIVAL_IDS, createSeason } = (await import(resolve(town, "season.js"))) as {
  SEASON_IDS: string[];
  FESTIVAL_IDS: string[];
  createSeason: (scene: { add(o: unknown): void }, ctx: object) => { set(ids?: object): void; update(t: number): void; party(): unknown; activity(): unknown; night: boolean };
};

describe("seasons and festivals in the town", () => {
  it("draws every season and every festival, and nothing that has no date", () => {
    expect([...SEASON_IDS].sort()).toEqual([...SEASONS].sort());
    expect([...FESTIVAL_IDS].sort()).toEqual([...FESTIVALS].sort());
  });

  it("builds nothing until it is called with an id it knows", () => {
    const added: unknown[] = [];
    const s = createSeason({ add: (o) => added.push(o) }, {});
    s.set();
    s.set({ season: "no-such-season", festival: "no-such-festival" });
    s.set({ season: "toString", festival: "constructor" });
    s.set({ season: null, festival: null, night: true });
    s.update(1);
    expect([added, s.party(), s.activity(), s.night]).toEqual([[], null, null, true]);
  });
});
