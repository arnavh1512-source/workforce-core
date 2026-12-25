/** Work by week as a small drawn chart, with the same numbers in a table for screen readers. No style attributes. */
import { html, Safe, esc } from "../console/html.ts";
import { table } from "./ui.ts";

export type Week = { week: string; asked: number; finished: number; failed: number };

export const weekName = (week: string) => new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", day: "numeric", month: "short" }).format(new Date(`${week}T00:00:00Z`));

const WIDE = 66;
const BASE = 112;
const TALL = 88;

/** `weeks` in any order; drawn oldest first. */
export function weekChart(weeks: readonly Week[]): Safe {
  if (!weeks.some((w) => w.asked || w.finished || w.failed)) return html`<p class="empty">No work was asked in these weeks.</p>`;
  const order = [...weeks].sort((a, b) => a.week.localeCompare(b.week));
  const top = Math.max(1, ...order.flatMap((w) => [w.asked, w.finished, w.failed]));
  const bar = (n: number, x: number, cls: string) => {
    if (!n) return "";
    const h = Math.max(3, Math.round((n / top) * TALL));
    return `<rect class="${cls}" x="${x}" y="${BASE - h}" width="16" height="${h}" rx="3"/><text x="${x + 8}" y="${BASE - h - 4}">${n}</text>`;
  };
  const width = order.length * WIDE + 8;
  const groups = order.map((w, i) => {
    const x = 8 + i * WIDE;
    return `${bar(w.asked, x, "asked")}${bar(w.finished, x + 18, "finished")}${bar(w.failed, x + 36, "failed")}<text class="when" x="${x + 26}" y="${BASE + 16}">${esc(weekName(w.week))}</text>`;
  }).join("");
  const words = order.map((w) => `week of ${weekName(w.week)}: ${w.asked} asked, ${w.finished} finished, ${w.failed} failed`).join("; ");
  return html`<figure class="chart">${new Safe(`<svg viewBox="0 0 ${width} 136" role="img" aria-label="${esc(words)}"><defs><pattern id="hatch" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect class="hatch-back" width="5" height="5"/><rect class="hatch-line" width="2" height="5"/></pattern></defs><line x1="0" x2="${width}" y1="${BASE}" y2="${BASE}"/>${groups}</svg>`)}
    <figcaption><span class="k asked">Asked</span><span class="k finished">Finished</span><span class="k failed">Failed (striped)</span></figcaption></figure>
    <div class="sr">${table(["Week from", "Asked", "Finished", "Failed"], order.map((w) => [w.week, w.asked, w.finished, w.failed]))}</div>`;
}
