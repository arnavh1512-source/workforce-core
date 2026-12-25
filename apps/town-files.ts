import { createRequire } from "node:module";
import { dirname } from "node:path";
import type { TownFiles } from "../src/workspace/town-routes.ts";

/**
 * The files the company site serves for its town (ADR-0083), by folder and name: the standalone town's own,
 * shared and not copied, three.js at the exact version the town uses, and the site's two typefaces. A module
 * that is not named here is not served.
 */
const MODULES = ["boot", "main", "live", "icons", "feed-events", "bubbles", "season", "world", "build", "layout", "sky", "effects", "cars", "buildings", "park", "people", "outcome", "sim", "data", "nav", "traffic", "play", "roles", "move", "sound"];

export function townFiles(): TownFiles {
  const town = new URL("./town/", import.meta.url);
  return [
    { at: "js/", folder: new URL("js/", town), names: MODULES.map((m) => `${m}.js`) },
    { at: "", folder: town, names: ["town.css", "live.css"] },
    { at: "vendor/", folder: dirname(createRequire(import.meta.url).resolve("three")), names: ["three.module.min.js", "three.core.min.js"] },
    { at: "fonts/", folder: new URL("../src/workspace/look/fonts/", import.meta.url) },
  ];
}
