import { readFileSync } from "node:fs";
import { TOWN_ORDER } from "./art.ts";
import { FESTIVALS, type Theme } from "./seasons.ts";

/** One stylesheet for each theme: what is common, and what only that theme needs. Sent only for the season. */
const COMMON = readFileSync(new URL("./season.css", import.meta.url), "utf8");
/** A department whose agent is working has its lamp on: the building's windows and sign are lit. */
const LAMPS = [...TOWN_ORDER, "outcome"].map((s) => `.lamp-${s} :is(.roof.d-${s}, .room.d-${s} .top) > svg :is(rect[fill="#bfe0f2"], circle[r="13"]) { fill: #ffd66b; }`).join("\n");

export function seasonCss(theme: Theme): string {
  const festive = (FESTIVALS as readonly string[]).includes(theme);
  return `${COMMON}
${LAMPS}
/* an empty place shows this season's little scene */
.app .empty-room > svg { display: none; }
.app .empty-room::before { content: ""; display: block; height: 7rem; margin-bottom: .5rem; background: url(/static/scene-${theme}.svg) center / contain no-repeat; }
.app p.empty::before { content: ""; display: inline-block; width: 1.5rem; height: 1.5rem; margin-right: .5rem; vertical-align: -.4rem; background: url(/static/mark-${theme}.svg) center / contain no-repeat; }
${festive ? `.app .bell { position: relative; }
.app .bell::after { content: ""; width: 1.25rem; height: 1.25rem; flex: none; pointer-events: none; background: url(/static/mark-${theme}.svg) center / contain no-repeat; }
` : ""}`;
}
