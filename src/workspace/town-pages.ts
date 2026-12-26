import { csrfField, html, type Safe } from "../console/html.ts";
import { ownerName } from "../console/owner-name.ts";
import type { Me } from "./store.ts";
import type { TownFeed } from "./town-feed.ts";
import { icon } from "./ui.ts";

/**
 * The town's page on the company site (ADR-0083). It is the one page that runs scripts, all of them this
 * site's own files. Names are escaped here; what the town adds later it writes as text.
 */
export type StartAt = "town" | "desk";

/** `notices`: the warnings about the account and the stop banner, as every page shows them. */
/** `look`: the day's season and festival (ADR-0082), or null for whoever wants it quiet. */
export function townPage(me: Me, notices: Safe, outage: string | null, look: { season: string; festival: string | null } | null = null): string {
  return html`<!DOCTYPE html><html lang="en" data-town="company"${look ? html` data-season="${look.season}"${look.festival ? html` data-festival="${look.festival}"` : ""}` : ""}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="noindex"><title>The town · ${me.companyName}</title><noscript><meta http-equiv="refresh" content="0; url=/?why=noscript"></noscript><link rel="stylesheet" href="/town/town.css"><link rel="stylesheet" href="/town/live.css"></head>
<body><main id="stage" aria-label="The town"><canvas id="view" tabindex="0" aria-label="Map of the town. Arrow keys move, plus and minus zoom, Q and E turn. The buttons below open your departments; the simple page has the same links."></canvas><div id="over" aria-hidden="true"></div></main>
<header class="site card"><h1><bdi>${me.companyName}</bdi></h1><nav aria-label="Site"><a class="btn go" href="/">Simple page</a><a class="btn" href="/news">What's new</a><a class="btn" href="/help">Get help</a><form method="post" action="/logout">${csrfField(me.csrf)}<button class="btn">Sign out</button></form></nav></header>
<div id="notices">${notices}${outage ? html`<p class="warn">From ${ownerName()}: ${outage}</p>` : ""}</div>
<div id="ui"></div>${me.isAdmin ? html`<form id="hide-start" method="post" action="/checklist/hide">${csrfField(me.csrf)}<input type="hidden" name="from" value="town"></form>` : ""}
<div id="hello"><div class="hello-card"><p class="hello-title">Your town</p><p id="hello-text">Everyone is waking up. The boss is still choosing a tie.</p><div class="hello-bar" id="hello-bar"><i></i></div></div></div>
<noscript><p class="nojs">The town needs scripts. <a href="/?why=noscript">Open the simple page</a>.</p></noscript>
<script type="module" src="/town/js/boot.js"></script></body></html>`.value;
}

export const START_STEPS = [["key", "Install your AI key", "/ai-key"], ["files", "Drop in your first files", "/drop"], ["people", "Give your people their departments", "/people"]] as const;

/** The first three things, on the simple page: the same list the town shows, from the same reading. */
export function startPanel(me: Me, feed: Pick<TownFeed, "aiKey" | "setup">): Safe | "" {
  if (!me.isAdmin) return feed.aiKey === "missing" ? html`<p class="note">Your admin has not installed the AI key yet. Your agents are resting until then.</p>` : "";
  const done = feed.setup;
  if (!done || START_STEPS.every(([k]) => done[k])) return "";
  return html`<section class="start panel" aria-labelledby="town-start"><h2 id="town-start">Getting started</h2>${feed.aiKey === "missing" ? html`<p>Your agents are resting: there is no AI key yet.</p>` : feed.aiKey === "not_working" ? html`<p>Your agents are resting: the AI key did not work.</p>` : ""}
    <ul>${START_STEPS.map(([k, label, href]) => html`<li class="${done[k] ? "is-done" : ""}">${icon(done[k] ? "check" : "chev", "i mark")}<a href="${href}">${label}</a><span class="sr"> (${done[k] ? "done" : "to do"})</span></li>`)}</ul>
    <form class="inline" method="post" action="/checklist/hide">${csrfField(me.csrf)}<button class="quiet">Close this list</button></form></section>`;
}

/** Why the simple page opened in place of the town. Anything else in the address says nothing. */
const WHY: Record<string, string> = {
  phone: "This is the simple page, which suits a small screen.",
  motion: "This is the simple page, because your device asks for less movement.",
  webgl: "This is the simple page: this browser cannot draw the town's 3D pictures.",
  noscript: "This is the simple page: the town needs scripts, and they are off.",
  notice: "Read this first. The town opens once you have dismissed it.",
};
export function townNote(reason: string | null): Safe | "" {
  if (!reason || !Object.hasOwn(WHY, reason)) return "";
  return html`<p class="note">${WHY[reason]} ${reason === "noscript" || reason === "webgl" || reason === "notice" ? "" : html`<a href="/town">Open the town anyway</a>`}</p>`;
}

export function startChoice(me: Me, current: StartAt): Safe {
  const choice = (value: StartAt, label: string) => html`<label><input type="radio" name="start" value="${value}" ${current === value ? html`checked` : ""}> ${label}</label>`;
  return html`<section id="start-choice"><h2>Where I start</h2><form method="post" action="/town/start">${csrfField(me.csrf)}${choice("desk", "My desk, the simple page")}${choice("town", "The town, in 3D")}
    <p class="quiet-line">Kept in this browser. Phones, and devices that ask for less movement, start on the simple page.</p><button>Save</button></form></section>`;
}
