import { csrfField, html, type Safe } from "../console/html.ts";
import { CARD, CHECKLIST, DEPARTMENTS, EVERY_DEPARTMENT, WORDS, type DepartmentTruth } from "./guide-words.ts";
import { isPractice, PRACTICE } from "./practice.ts";
import type { Department, Me, Tour } from "./store.ts";
import { at, stopsFor } from "./tour.ts";
import { building, face, icon, key } from "./ui.ts";
import { TOWN_ORDER } from "./look/art.ts";

/** The tour's card, "Meet your departments" and "Getting started" (ADR-0061). All words are in guide-words.ts. No scripts. */
const post = (me: Me, action: string, label: string, cls = "", extra: Safe | "" = "") =>
  html`<form class="inline" method="post" action="${action}">${csrfField(me.csrf)}${extra}<button${cls ? html` class="${cls}"` : ""}>${label}</button></form>`;

/** The card at the top of the page the tour is at; on Home, a short one when it waits elsewhere. */
export function tourCard(me: Me, tour: Tour, path: string): Safe | "" {
  if (tour.state !== "active") return "";
  const stops = stopsFor(me);
  const i = at(stops, tour.step);
  const s = stops[i]!;
  const here = path === s.href;
  if (!here && path !== "/") return "";
  const from = html`<input type="hidden" name="from" value="${s.id}">`;
  return html`<div class="tour" role="region" aria-label="${CARD.name}">${face("guide", true)}<div class="grow">
    <p class="tour-who">${CARD.name} · ${CARD.stop(i + 1, stops.length)}</p>
    <h2>${s.title}</h2>${here ? html`<p>${s.say[0]} ${s.say[1]}</p>` : html`<p>${CARD.waiting} ${s.title}.</p>`}
    <p class="links">${here ? post(me, "/tour/next", i === stops.length - 1 ? CARD.finish : CARD.next, "go", from) : html`<a class="btn go" href="${s.href}">${CARD.goOn}</a>`}${post(me, "/tour/skip", CARD.skip, "quiet")}</p></div></div>`;
}

export function checklist(me: Me, tour: Tour): Safe | "" {
  const c = tour.checklist;
  if (!me.isAdmin || !c || tour.dismissed) return "";
  const keys = Object.keys(CHECKLIST.items) as Array<keyof typeof CHECKLIST.items>;
  if (keys.every((k) => c[k])) return "";
  return html`<section class="start panel" aria-labelledby="start"><h2 id="start">${CHECKLIST.title}</h2><ul>${keys.map((k) => {
    const [label, href] = CHECKLIST.items[k];
    return html`<li class="${c[k] ? "is-done" : ""}">${icon(c[k] ? "check" : "chev", "i mark")}<a href="${href}">${label}</a><span class="sr"> (${c[k] ? CHECKLIST.done : CHECKLIST.todo})</span></li>`;
  })}</ul>${post(me, "/checklist/hide", CHECKLIST.hide, "quiet")}</section>`;
}

const state = (t: DepartmentTruth) => html`<span class="state ${t.status === "works" ? "ok" : "wait"}">${t.status === "works" ? WORDS.works : WORDS.planned}</span>`;
const list = (items: readonly string[]) => html`<ul>${items.map((x) => html`<li>${x}</li>`)}</ul>`;

export function meetPage(me: Me, notice?: Safe): Safe {
  const card = (d: Department) => {
    const t = DEPARTMENTS[d.slug];
    return html`<li class="meet-card d-${d.slug}"><div class="top">${key(d.slug)}<h2><a href="/meet/${d.slug}">${d.name}</a></h2></div>
      ${t ? html`<p>${t.does}</p><p>${state(t)}</p>` : ""}</li>`;
  };
  // Those whose agent works come first, each group in the town's order.
  const rank = (d: Department) => (DEPARTMENTS[d.slug]?.status === "works" ? 0 : 100) + (TOWN_ORDER.indexOf(d.slug) + 1 || 99);
  const mine = [...me.departments].sort((a, b) => rank(a) - rank(b));
  return html`${notice ?? ""}<p>${WORDS.meetIntro}</p>${mine.length ? html`<ul class="meet">${mine.map(card)}</ul>` : html`<div class="empty-room">${building("outcome")}<p>${WORDS.meetNone}</p></div>`}`;
}

/** One department, for someone who may open it (the route checks that). */
export function departmentPage(me: Me, d: Department, tour: Tour): Safe {
  const t = DEPARTMENTS[d.slug];
  if (!t) return html`<p><a href="/d/${d.slug}">${d.name}</a></p>`;
  const works = t.status === "works";
  const open = tour.practice.find((p) => p.department === d.slug);
  const practice = isPractice(d.slug)
    ? html`<section class="panel practice" id="practice"><h2>${WORDS.practiceHead}</h2><p>${WORDS.practiceWhat}</p>
        <details><summary>${WORDS.practiceFile}</summary><p>${PRACTICE[d.slug].file.name}</p><pre>${PRACTICE[d.slug].file.text}</pre></details>
        ${open
          ? html`<p>${WORDS.practiceOpen}</p><p class="links"><a class="btn go" href="/d/${d.slug}/ask">${WORDS.practiceSee}</a>${open.mine ? post(me, `/practice/${d.slug}/remove`, WORDS.practiceRemove) : ""}</p>`
          : post(me, `/meet/${d.slug}/practice`, WORDS.practiceGo, "go")}</section>`
    : "";
  return html`<div class="roof d-${d.slug}"><div><p>${t.does}</p><p>${state(t)}</p>${works ? html`<p class="quiet-line">${WORDS.notReal}</p>` : ""}<p class="links"><a class="btn" href="/d/${d.slug}">Open ${d.name}</a><a class="btn" href="/meet">${WORDS.meet}</a>${isPractice(d.slug) ? html`<a class="btn only-phone-link" href="#practice">${WORDS.practiceHead}</a>` : ""}</p></div>${building(d.slug)}</div>
    <div class="cols"><div>
    <section><h2>${WORDS.today}</h2>${works ? list(t.today) : html`<p>${WORDS.todayNone}</p>`}<h3>${WORDS.always}</h3>${list(EVERY_DEPARTMENT)}</section>
    <section><h2>${works ? WORDS.examples : WORDS.examplesPlanned}</h2>${works ? html`<p class="quiet-line">${WORDS.tryNote}</p>` : ""}
      <ul class="list rows">${t.examples.map((e, i) => html`<li><span class="grow">${e}</span>${works ? html`<a class="btn" href="/d/${d.slug}/ask?try=${i + 1}">${WORDS.tryThis}</a>` : ""}</li>`)}</ul></section>
    </div><aside>${practice}
    <section><h2>${WORDS.needs}</h2>${list(t.needs)}</section>
    <section><h2>${WORDS.back}</h2><p>${t.back}</p></section>
    <section><h2>${WORDS.never}</h2>${list(t.never)}</section>
    <section class="not-yet"><h2>${WORDS.plannedHead}</h2>${list(t.planned)}</section></aside></div>`;
}
