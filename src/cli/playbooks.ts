/**
 *   pnpm playbooks
 * Lists every playbook: version, who has looked at it, its review date and
 * whether it is switched off. Ends with code 1 if one is past its date.
 */
import { isPastReview, loadPlaybooks, loadSwitches } from "../agents/playbooks.ts";

export function playbookReport(now = new Date(), dir?: string): { lines: string[]; past: string[] } {
  const all = [...loadPlaybooks(dir).values()];
  const switches = loadSwitches(dir);
  const past = all.filter((p) => isPastReview(p, now)).map((p) => p.id);
  const lines = all.map((p) => {
    const state = !switches.enabled || switches.off.includes(p.id) ? "OFF" : "on";
    const late = past.includes(p.id) ? (p.kind === "general" ? "  PAST ITS REVIEW DATE" : "  PAST ITS REVIEW DATE: left out of prompts") : "";
    return `${state.padEnd(4)}${p.id} v${p.version} (${p.kind}); review by ${p.review_by}; ${p.reviewed_by}${late}`;
  });
  lines.push("", `${all.length} playbooks, ${past.length} past their review date.${switches.enabled ? "" : " All are switched off."}`);
  return { lines, past };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const r = playbookReport();
  console.log(r.lines.join("\n"));
  process.exitCode = r.past.length ? 1 : 0;
}
