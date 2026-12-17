import { resolve } from "node:path";
import { writeSynthesizedFixtures } from "../fakes/fake-sources.ts";
import { seedStore } from "../fakes/seed.ts";

/** Regenerate the committed SYNTHESIZED fixtures (never "recorded"). Usage: node --experimental-strip-types write-fixtures.ts */
const dir = resolve(import.meta.dirname, "../../fixtures/synthesized/demo");
await writeSynthesizedFixtures(seedStore({ clientId: "demo", seed: 7, start: "2026-11-01", days: 14 }), dir);
console.log(`wrote synthesized fixtures to ${dir}`);
