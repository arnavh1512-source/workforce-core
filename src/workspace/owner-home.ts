/**
 * What the companies pages bring to the owner's home: who needs him, the companies as a short list
 * and the work of the last 30 days. Numbers only, from what the console already reads (ADR-0080).
 */
import { html, Safe } from "../console/html.ts";
import type { HomePart, Need } from "../console/pages.ts";
import { buildingOf, health, lastUsedWords, lamp, type CompanyWork, type Overview } from "./owner-companies.ts";
import { weekChart, type Week } from "./week-chart.ts";

export function companyNeeds(all: readonly Overview[], now = Date.now()): Need[] {
  return all.map((c) => ({ c, h: health(c, now) })).filter((x) => x.h.level === "needs")
    .sort((a, b) => a.h.rank - b.h.rank || a.c.name.localeCompare(b.c.name))
    .map(({ c, h }) => ({ href: `/companies/${c.id}`, text: `${c.name}: ${h.words.replace(/^Needs you: /, "")}.` }));
}

export function companyList(all: readonly Overview[], now = Date.now()): Safe {
  if (!all.length) {
    return html`<section class="street"><h2>Your companies</h2><div class="empty-street">${buildingOf("first")}<p>No company yet.</p><p><a class="btn go" href="/companies#add">Add your first company</a></p></div></section>`;
  }
  const shown = all.map((c) => ({ c, h: health(c, now) })).sort((a, b) => a.h.rank - b.h.rank || a.c.name.localeCompare(b.c.name));
  return html`<section class="street"><div class="head"><h2>Your companies <span class="muted">${all.length}</span></h2>
      ${all.length > 10 ? html`<form method="get" action="/companies" class="search"><label class="sr" for="find">Company name</label><input type="search" id="find" name="q" maxlength="100" placeholder="Company name"><button>Search</button></form>` : ""}</div>
    <ul class="houses">${shown.map(({ c, h }) => html`<li class="h-${h.level}">${buildingOf(c.id)}<div class="who"><a href="/companies/${c.id}">${c.name}</a><span class="when">${lastUsedWords(c.lastUsed, now)}</span></div>${lamp(h.level, h.level === "needs" ? "Needs you" : h.level === "quiet" ? "Quiet" : h.words)}</li>`)}</ul></section>`;
}

/** The weeks of all companies added up, and how much work was accepted. */
export function sumWork(works: readonly CompanyWork[]): { weeks: Week[]; accepted: number } {
  const weeks = new Map<string, Week>();
  let accepted = 0;
  for (const w of works) {
    for (const d of w.departments ?? []) accepted += d.accepted;
    for (const k of w.weeks ?? []) {
      const sum = weeks.get(k.week) ?? { week: k.week, asked: 0, finished: 0, failed: 0 };
      weeks.set(k.week, { week: k.week, asked: sum.asked + k.asked, finished: sum.finished + k.finished, failed: sum.failed + k.failed });
    }
  }
  return { weeks: [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week)), accepted };
}

const times = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function workSummary(all: readonly Overview[], works: readonly CompanyWork[]): Safe {
  if (!all.length) return html``;
  const t = all.reduce((s, c) => ({ asked: s.asked + c.work.asked, finished: s.finished + c.work.finished, failed: s.failed + c.work.failed }), { asked: 0, finished: 0, failed: 0 });
  const { weeks, accepted } = sumWork(works);
  const words = t.asked || accepted
    ? `${times(t.asked, "request", "requests")} asked, ${t.finished} finished, ${t.failed} failed. ${times(accepted, "result", "results")} accepted.`
    : "Nothing was asked in the last 30 days.";
  return html`<section class="work"><h2>Work in the last 30 days</h2><p>${words}</p>
    ${t.asked ? html`${weekChart(weeks)}<p class="muted">All companies, by week. The first week may be only partly inside the 30 days.</p>` : ""}</section>`;
}

export function homePart(all: Overview[], works: CompanyWork[], now = Date.now()): HomePart {
  return { needs: companyNeeds(all, now), companies: companyList(all, now), work: workSummary(all, works) };
}
