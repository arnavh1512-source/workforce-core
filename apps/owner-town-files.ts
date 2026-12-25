import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { SceneFolder } from "../src/console/scene.ts";

/**
 * The files the console serves for the owner's town (ADR-0084), by folder and name: the standalone town's own,
 * shared and not copied, what it shares with the company town, three.js at the exact version used, and the
 * site's two typefaces. A module that is not named here is not served; the made-up data is not named.
 */
const OWNER = ["boot", "main", "live", "feed-events", "boards", "world", "houses", "layout", "sim", "move", "folk", "chars", "heroes", "herofx", "slime", "dock", "land", "places"];
const SHARED = ["sound", "people", "build", "layout", "park", "cars", "effects", "sky", "buildings", "move", "season", "icons", "nav", "traffic", "play", "data"];

export function ownerTownFiles(): SceneFolder[] {
  const owner = new URL("./owner-town/", import.meta.url), town = new URL("./town/", import.meta.url);
  return [
    { at: "owner-town/js/", folder: new URL("js/", owner), names: OWNER.map((m) => `${m}.js`) },
    { at: "owner-town/", folder: owner, names: ["owner.css", "live.css"] },
    { at: "town/js/", folder: new URL("js/", town), names: SHARED.map((m) => `${m}.js`) },
    { at: "town/", folder: town, names: ["town.css", "live.css"] },
    { at: "vendor/", folder: dirname(createRequire(import.meta.url).resolve("three")), names: ["three.module.min.js", "three.core.min.js"] },
    // one for the console's own styles, one beside the company town's live.css, which names them from there
    { at: "fonts/", folder: new URL("../src/workspace/look/fonts/", import.meta.url) },
    { at: "town/fonts/", folder: new URL("../src/workspace/look/fonts/", import.meta.url) },
  ];
}
