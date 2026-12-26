import { readFileSync } from "node:fs";
import { uploadForm } from "./agent-pages.ts";
import { keepBox } from "./kept.ts";
import { goalForm } from "./goal-pages.ts";
import { passkeyButton, PASSKEY_SCRIPT } from "./passkey-pages.ts";
import { agentBar, askForm } from "./key-agents.ts";
import { ASK } from "./guide-words.ts";
import { TOWN_ORDER } from "./look/art.ts";
import { csrfField, html, postForm, Safe } from "../console/html.ts";
import { avatar, building, face, fileIcon, icon, key, sign, table, tag, when } from "./ui.ts";
import { masked } from "./export/document.ts";
import type { FileInfo } from "./files.ts";
import { kindLabel } from "./kind-pages.ts";
import { bell, securityNotices, type News } from "./news-pages.ts";
import type { Dress } from "./look-routes.ts";
import type { AgentCounts, Change, Department, Device, HelpStatus, Me, Person, State, StopStatus, ResultRow, Suggestion } from "./store.ts";
import { namedOwner, ownerName, ownerWhoRuns } from "../console/owner-name.ts";

/** The workspace site's pages (ADR-0042): the console's escaping, the company site's own look, no scripts. */
export const STYLE = readFileSync(new URL("./look/site.css", import.meta.url), "utf8");

const PRODUCT = "Workforce";
/** What a page's frame shows: what waits where, and which entry is the one being read. */
export type Rail = { path: string; waiting: Record<string, number>; results: number; /** An admin's departments in use; the others are one press away. Absent: all are shown (ADR-0094). */ used?: string[] };

const document = (title: string, body: Safe, refresh?: string, theme?: string): string =>
  html`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">${refresh ? html`<meta http-equiv="refresh" content="60; url=${refresh}">` : ""}<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="noindex"><title>${title} · ${PRODUCT}</title><link rel="stylesheet" href="/static/console.css">${theme ? html`<link rel="stylesheet" href="/static/season-${theme}.css">` : ""}</head>${body}</html>`.value;

/** A page that stands alone, outside the app's frame: the town beside it. The pages at the door are door-page.ts. */
export const signedOut = (title: string, body: Safe) =>
  document(title, html`<body class="welcome"><div class="view"><img src="/static/town.svg" alt="Agent Town: the department buildings, with the Guide, the File Sorter and Dash the carrier"></div><main id="main"><h1>${title}</h1>${body}</main></body>`);

const MARK = new Safe('<svg viewBox="0 0 36 36" aria-hidden="true"><rect width="36" height="36" rx="10" fill="#454259"/><path d="M7 19l11-10 11 10z" fill="#ff7f6b"/><path d="M10 19h16v10H10z" fill="#fff6e6"/><path d="M15 29v-6h6v6z" fill="#2f9e78"/></svg>');
const TOWN = new Safe('<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 20h18M5 20v-8l5-4 5 4v8M15 20v-6h4v6M9 20v-4h2v4"/></svg>');
const count = (n: number, what: string): Safe | "" => (n ? html` <b>${n}<span class="sr"> ${what}</span></b>` : "");
const here = (path: string, href: string) => (href === "/" ? path === "/" : path === href || path.startsWith(`${href}/`));
const current = (path: string, href: string): Safe | "" => (here(path, href) ? html` aria-current="page"` : "");

/** The dark list: Desk, Outcome, only my departments in the town's order, then the rest. */
function directory(me: Me, rail: Rail, help: HelpStatus): Safe {
  const link = (href: string, inner: Safe | string, extra: Safe | "" = "", cls = "") =>
    html`<li${cls ? html` class="${cls}"` : ""}><a href="${href}"${current(rail.path, href)}>${inner}${extra}</a></li>`;
  const item = (href: string, ico: Safe, label: string, extra: Safe | "" = "") => link(href, html`${ico}<span class="label">${label}</span>`, extra);
  const all = inTownOrder(me.departments);
  const front = all.filter((d) => !rail.used || rail.used.includes(d.slug) || rail.waiting[d.slug] || here(rail.path, `/d/${d.slug}`));
  // Two or fewer are not worth hiding.
  const mine = all.length - front.length > 2 ? front : all;
  const others = all.filter((d) => !mine.includes(d));
  const place = (d: Department) => link(`/d/${d.slug}`, html`${key(d.slug)}<span class="label">${d.name}</span>`, count(rail.waiting[d.slug] ?? 0, "parcels waiting"), `d-${d.slug}`);
  const account: Array<[string, string]> = [["/account", "My account"], ...(me.passkeys ? ([["/devices", "My devices"]] as Array<[string, string]>) : []), ["/repeats", "Repeated work"], ["/ai-money", "AI money"], ["/worth", "What it was worth"], ...(me.isAdmin ? ([["/business", "Our kind of business"]] as Array<[string, string]>) : []), ["/feedback", "Give feedback"], ...(me.isAdmin ? ([["/ai-key", "AI key"], ["/your-data", "Your company's data"]] as Array<[string, string]>) : [])];
  const open = account.some(([href]) => here(rail.path, href));
  return html`<ul class="directory">${item("/", icon("home"), "Desk")}${me.town ? item("/town", TOWN, "The town") : ""}${item("/outcome", sign("outcome"), "Outcome", count(rail.results, "new results"))}
    ${mine.map(place)}${others.length ? html`<li><details class="places"><summary>${icon("plus")}<span class="label">${mine.length ? `${others.length} more departments` : "All departments"}</span>${icon("chev", "i chev")}</summary><ul class="directory in">${others.map(place)}</ul></details></li>` : ""}</ul>
    <ul class="directory foot">${item("/help", icon("info"), help.unread ? `Get help (${help.unread} new)` : "Get help")}
    ${me.isAdmin ? html`${item("/find-money", icon("search"), "Find my money")}${item("/goals", icon("check"), "Goals")}${item("/changes", icon("clock"), "Changes")}${item("/people", icon("person"), "People")}${item("/stop", icon("warn"), "Stop agents")}` : ""}
    <li><details class="account"${open ? html` open` : ""}><summary>${avatar(me.name)}<span class="label"><bdi>${me.name}</bdi></span>${icon("chev", "i chev")}</summary><ul class="directory in">${account.map(([href, label]) => link(href, label))}
      <li><form method="post" action="/logout">${csrfField(me.csrf)}<button>Sign out</button></form></li></ul></details></li></ul>`;
}

/** ADR-0051: on every page while agents are stopped. `null`: the switch could not be read, which counts as stopped. */
export function stopBanner(me: Me, s: StopStatus | null): Safe | "" {
  if (s && !s.stopped) return "";
  if (!s) return html`<div class="warn stopped"><p><strong>Whether agents are stopped cannot be checked.</strong> Until it can, they do nothing.</p></div>`;
  return html`<div class="warn stopped"><p><strong>Agents are stopped.</strong> ${s.byOwner ? ownerName() : "A company admin"} stopped them${s.at ? html`, ${when(s.at)}` : ""}. No agent reads, suggests or sends until they are started again. You can still open, add and work on files yourself.
    ${s.reason ? html` Reason: <bdi>${s.reason}</bdi>` : ""}${me.isAdmin ? html` <a href="/stop">Stop or start</a>` : ""}</p></div>`;
}
export function signedIn(me: Me, title: string, body: Safe, list: News[] = [], counts: AgentCounts | null = null, stop: Safe | "" = "", help: HelpStatus & { from?: string } = { unread: 0, outage: null }, rail: Rail = { path: "", waiting: {}, results: 0 }, card: Safe | "" = "", refresh?: string, dress: Dress | null = null): string {
  const brand = html`<a class="brand" href="/">${MARK}<span><bdi>${me.companyName}</bdi></span></a>`;
  const all = directory(me, rail, help);
  const waiting = Object.values(rail.waiting).reduce((a, b) => a + b, rail.results);
  const dock = (href: string, ico: Safe, label: string, n = 0, what = "") => html`<a href="${href}"${current(rail.path, href)}>${ico}<span>${label}</span>${count(n, what)}</a>`;
  const ring = bell(list.length, rail.path === "/news");
  return document(title, html`<body class="app${dress ? ` ${dress.cls}` : ""}"><a class="skip" href="#main">Skip to the page</a>
    <header class="rail">${brand}${ring}<nav aria-label="Main">${all}</nav></header>
    <header class="phone">${brand}${ring}<details class="menu"><summary>Menu${count(waiting, "waiting")}</summary><nav class="sheet-list" aria-label="Menu">${refresh ? "" : askForm}${all}</nav></details></header>
    <div class="floor"><div class="counter">${agentBar(counts, !refresh)}</div>
    <main id="main">${dress?.top ?? ""}${stop}${help.outage ? html`<p class="warn">From ${ownerName()}: ${help.outage}</p>` : ""}${rail.path === "/news" ? "" : securityNotices(me, list)}${card}<h1>${title}</h1>${dress?.before ?? ""}${body}${dress?.after ?? ""}${help.from
      ? html`<p><a href="/help?from=${help.from}">Get help with this page</a></p>`
      : ""}</main></div>
    <nav class="dock" aria-label="Shortcuts">${dock("/", icon("home"), "Desk")}${dock("/outcome", sign("outcome"), "Outcome", rail.results, "new")}${dock("/drop", icon("plus"), "Drop files", counts ? counts.suggestions + counts.questions : 0, "waiting")}${dock("/help", icon("info"), "Help", help.unread, "new")}</nav></body>`, refresh, dress?.theme);
}

const lamp = (stopped: boolean) => new Safe(`<svg class="face-lamp" viewBox="0 0 56 56" aria-hidden="true"><circle cx="28" cy="28" r="28" fill="${stopped ? "#a4231b" : "#17663f"}"/>${stopped ? '<rect x="18" y="18" width="20" height="20" rx="4" fill="#fff"/>' : '<path d="M22 17l18 11-18 11z" fill="#fff"/>'}</svg>`);

/** A company admin's switch for their own company. */
export function stopPage(me: Me, s: StopStatus, notice?: Safe): Safe {
  const stopped = s.byCompany || s.byOwner;
  return html`${notice ?? ""}<div class="switch">${lamp(stopped)}<div><h2>${stopped ? "Agents are stopped" : "Agents are working"}</h2></div></div><p>Stopping takes effect at once for your company: no new job is taken, no AI model is called, no tool runs and nothing is sent. What is under way waits where it is. People can still sign in and work by hand. It is written in Changes, and every admin is told.</p>
    ${s.byCompany
      ? html`<h2>Start again</h2>${s.byOwner ? html`<p class="warn">${ownerName()} has also stopped agents. Ending your stop does not start them.</p>` : ""}
        <form method="post" action="/stop/start">${csrfField(me.csrf)}<label>Note <input type="text" name="note" maxlength="500"></label>
        <label><input type="checkbox" name="confirm" value="yes" required> Yes, let the agents carry on</label><button>Start agents again</button></form>`
      : html`${s.byOwner ? html`<p class="warn">${ownerName()} stopped the agents. Only ${ownerName()} can start them again. You can add your own stop, which stays until a company admin ends it.</p>` : ""}
        <h2>Stop our agents</h2><form method="post" action="/stop">${csrfField(me.csrf)}<label>Why <input type="text" name="reason" required maxlength="500"></label><button>Stop agents</button></form>`}`;
}

const formField = (token: string) => html`<input type="hidden" name="form_token" value="${token}">`;

const sharedBox = html`<label><input type="checkbox" name="shared" value="yes"> This is a shared computer</label>`;

/** `passkeys`: they work at this address. `added`: the person has just set a password, so offer a passkey after it. */
export function loginPage(token: string, notice?: Safe, passkeys = false, added = false): Safe {
  const password = html`<form method="post" action="/login">${formField(token)}${added ? html`<input type="hidden" name="new" value="1">` : ""}
    <label>Company id <input type="text" name="company" autocomplete="organization" required maxlength="41"></label>
    <label>Email <input type="text" name="email" autocomplete="username" required maxlength="254"></label>
    <label>Password <input type="password" name="password" autocomplete="current-password" required></label>${sharedBox}${keepBox}<button class="go">Sign in</button></form>
    <p>Forgot your password? Ask your company admin for a reset link.</p>`;
  if (!passkeys) return html`${notice ?? ""}${password}<p><a href="/login/code">Sign in with a backup code</a></p>`;
  return html`${notice ?? ""}<form method="post" action="/login/passkey">
    ${passkeyButton("get", "/login/passkey/options", "Use your fingerprint, face or PIN")}${sharedBox}${keepBox}</form>
    <p>No sensor on this computer? Press the button and choose your phone: your browser shows a code to scan with a phone that is near.
    Your fingerprint or face never leaves your device, and we never receive it.</p>
    <details${added ? html` open` : ""}><summary>Use a password instead</summary>${password}</details>
    <p><a href="/login/code">Sign in with a backup code</a></p>${PASSKEY_SCRIPT}`;
}

export function setPasswordPage(action: string, token: string, who: { companyName: string; company: string; email: string; purpose: string }, problem?: string, lost?: { required: boolean; devices: Device[] }): Safe {
  return html`${problem ? html`<p class="warn">${problem}</p>` : ""}
    <p>${who.purpose === "reset" ? "Choose a new password" : "Welcome. Choose your password"} for <strong>${who.email}</strong> at <strong>${who.companyName}</strong>.</p>
    <p>You sign in with the company id <code>${who.company}</code>, your email and this password.</p>
    <form method="post" action="${action}">${formField(token)}
      <label>New password (12 characters or more) <input type="password" name="password" autocomplete="new-password" required minlength="12"></label>
      <label>The same again <input type="password" name="again" autocomplete="new-password" required minlength="12"></label>${lost?.devices.length ? lostDevices(lost) : ""}<button>Save password</button></form>`;
}

const lostDevices = (lost: { required: boolean; devices: Device[] }): Safe =>
  html`<fieldset><legend>Devices that can sign in as you</legend><p>Tick every device you no longer have. It is removed when you save.
    ${lost.required ? html`Your company signs you in with a passkey, so all are ticked: untick only a device you still have.` : ""}</p>
    ${lost.devices.map((d) => html`<label><input type="checkbox" name="remove" value="${d.id}" ${lost.required ? html`checked` : ""}> <bdi>${d.name}</bdi> (added ${d.added}${d.lastUsed ? `, last used ${d.lastUsed}` : ""})</label>`)}</fieldset>`;

/** What waits for this person, and, with few departments, what is in each. All of it asked as them. */
export type Desk = { suggestions: Suggestion[]; results: ResultRow[]; rooms: Array<{ slug: string; name: string; files: FileInfo[] }> };
const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
/** The town's order; a department the town does not know goes last. */
const inTownOrder = (list: Department[]) => {
  const at = (slug: string) => TOWN_ORDER.indexOf(slug) + 1 || TOWN_ORDER.length + 1;
  return [...list].sort((a, b) => at(a.slug) - at(b.slug));
};

/** For a person whose only departments are switched off. */
function switchedOffWords(me: Me): string | null {
  const names = (me.offDepartments ?? []).filter((d) => d.mine).map((d) => d.name);
  return names.length ? `${names.join(" and ")} ${names.length === 1 ? "is" : "are"} switched off for now. Nothing was deleted. Ask a company admin if you need it.` : null;
}

/** In the owner's order: drop files, my departments, then what waits for me. `drop`: whether files can be added here. */
export function homePage(me: Me, waiting: Record<string, number> = {}, counts: AgentCounts | null = null, drop = false, desk: Desk = { suggestions: [], results: [], rooms: [] }, start: Safe | "" = "", news: Safe | "" = "", report: Safe | "" = "", /** the first day (ADR-0094): then the rest of the desk is folded away */ first: { card: Safe; tour: Safe | "" } | null = null, /** Find my money (ADR-0095) */ find: Safe | "" = "", /** the box, questions and answers of everybody (ADR-0094) */ ask: Safe | "" = "", tour: Safe | "" = ""): Safe {
  const row = (who: Safe, title: Safe | string, meta: Safe | string, href: string, button: string, dept?: Safe) =>
    html`<li>${who}<div class="grow"><span class="name">${title}</span><span class="meta">${meta}</span></div>${dept ?? ""}<a class="btn" href="${href}">${button}</a></li>`;
  const slugOf = (name: string) => me.departments.find((d) => d.name === name)?.slug;
  const rows = [
    ...desk.suggestions.slice(0, 5).map((s) => row(face("sorter"), html`${s.kind === "file_place" ? "File" : "Send"} <bdi>${s.name}</bdi> ${s.kind === "file_place" ? "into" : "to"} ${s.to}?`,
      html`<span>File Sorter is ${s.sureness}</span>${when(s.createdAt)}`, "/suggestions", "Look", slugOf(s.to) ? tag(slugOf(s.to)!, s.to) : undefined)),
    ...(counts?.questions ? [row(face("sorter"), `The File Sorter has ${plural(counts.questions, "question")}`, "About files you added", "/questions", "Answer")] : []),
    ...me.departments.filter((d) => waiting[d.slug]).map((d) => row(key(d.slug), `${waiting[d.slug]} new in the Courier`, `For ${d.name}`, `/d/${d.slug}/courier`, "Open")),
    ...desk.results.map((r) => row(face("dash"), html`<bdi>${masked(r.title)}</bdi>`, html`<span>A result arrived</span>${when(r.arrivedAt)}`, `/outcome/results/${r.id}`, "Read", tag(r.department, r.departmentName))),
  ];
  const room = (r: Desk["rooms"][number]) => html`<section class="room d-${r.slug}"><div class="top"><div><h3>${r.name}</h3><a class="btn" href="/d/${r.slug}">Open ${r.name}</a></div>${building(r.slug)}</div>
    ${r.files.length
      ? html`<ul class="list rows">${r.files.map((f) => html`<li>${fileIcon(f.kind)}<div class="grow"><a class="name" href="/files/${f.id}"><bdi>${f.name}</bdi></a><span class="meta"><span><bdi>${f.addedBy}</bdi></span>${when(f.addedAt)}</span></div></li>`)}</ul>`
      : html`<p>No files here yet. Drop the first one above, or open ${r.name} to add it.</p>`}</section>`;
  // With a "Getting started" list, a wide screen shows it beside the desk (ADR-0061).
  // A company admin may read every file, so Ambrose answers from all of them (ADR-0068).
  // Ambrose keeps his answers with Reports: while that is switched off, so is he (ADR-0080).
  const ambrose = me.isAdmin && me.departments.some((d) => d.slug === "reports") ? html`<section class="ambrose">${face("ambrose", true)}<div class="say"><form method="post" action="/ask">${csrfField(me.csrf)}
      <label for="ask-ambrose">${ASK.title}</label><textarea id="ask-ambrose" name="question" rows="2" required maxlength="2000" placeholder="${ASK.examples[0]}"></textarea>
      <div class="row"><button class="go">${ASK.button}</button><span class="quiet-line">${ASK.what}</span></div></form>${report}</div></section>` : "";
  const goals = me.isAdmin && me.departments.length ? html`<details class="more goalbox"><summary>Give out work to several departments</summary>${goalForm(me)}<p><a href="/goals">All goals</a></p></details>` : "";
  const hello = html`<p class="quiet-line">Hello ${me.name}. You are signed in at ${me.companyName}.</p>`;
  const waitingRows = rows.length ? html`<ul class="list rows">${rows}</ul>` : "";
  if (first) return html`<div class="desk">${first.card}
    ${rows.length ? html`<section><h2>Waiting for you</h2>${waitingRows}</section>` : ""}
    <details class="more"><summary>Everything else on your desk</summary>${first.tour}${ambrose}${find}${goals}${report}${news}${drop ? uploadForm(me, "/drop") : ""}${start}</details>
    <form class="inline" method="post" action="/checklist/hide">${csrfField(me.csrf)}<button class="quiet">Skip this and show me everything</button></form>${hello}</div>`;
  return html`<div class="desk${start ? " with-side" : ""}">${ambrose}${ask}
    ${rows.length ? html`<section><h2>Waiting for you</h2>${waitingRows}</section>` : ""}
    ${find}${drop && me.departments.length ? html`<h2>Add a file</h2>${uploadForm(me, "/drop", "Add it")}` : ""}${tour}${start}
    ${!me.departments.length ? html`<div class="empty-room">${building("outcome")}<p>${switchedOffWords(me) ?? "You are not in a department yet. Ask a company admin to add you."}</p></div>`
      : desk.rooms.length ? html`<h2 class="sr">Your departments</h2><div class="floorplan">${desk.rooms.map(room)}</div>`
      : html`<h2 class="only-phone">Your departments</h2>
        <ul class="chips only-phone">${inTownOrder(me.departments).map((d) => html`<li class="d-${d.slug}"><a href="/d/${d.slug}">${key(d.slug)}<span>${d.name}${waiting[d.slug] ? html`<small>${waiting[d.slug]} new in the Courier</small>` : ""}</span></a></li>`)}</ul>`}
    <section>${rows.length ? "" : html`<h2>Waiting for you</h2>`}
    ${counts && counts.suggestions + counts.questions ? html`<p><a href="/suggestions">${plural(counts.suggestions, "suggestion")} waiting</a> · <a href="/questions">${plural(counts.questions, "question")} waiting</a></p>` : ""}
    ${rows.length ? "" : (me.departments.length ? html`<div class="empty-room">${building("outcome")}<p>Nothing waits for you.</p><p>Drop a file or ask a department for work whenever you like.</p></div>` : html`<p class="empty">Nothing waits for you.</p>`)}
    ${drop && me.departments.length ? html`<p><a href="/drop">Your files that are not filed yet</a></p>` : ""}</section>
    ${goals || news ? html`<details class="more"><summary>More on your desk</summary>${goals}${news}</details>` : ""}${hello}</div>`;
}

export function accountPage(me: Me, notice?: Safe, news: Safe | "" = ""): Safe {
  return html`${notice ?? ""}<p>${me.name}, ${me.email}, at ${me.companyName}${me.isAdmin ? " (company admin)" : ""}.</p>
    <h2>Change password</h2><form method="post" action="/account/password">${csrfField(me.csrf)}
      <label>Current password <input type="password" name="current" autocomplete="current-password" required></label>
      <label>New password (12 characters or more) <input type="password" name="password" autocomplete="new-password" required minlength="12"></label>
      <label>The same again <input type="password" name="again" autocomplete="new-password" required minlength="12"></label><button>Change password</button></form>
    <h2>Sign out everywhere</h2><form method="post" action="/account/sign-out-everywhere">${csrfField(me.csrf)}<p>Ends every session of yours, this one too.</p><button>Sign out everywhere</button></form>${news}`;
}

const boxes = (all: Department[], chosen: readonly string[]): Safe =>
  html`<fieldset><legend>Departments</legend>${all.map((d) => html`<label><input type="checkbox" name="department" value="${d.slug}" ${chosen.includes(d.slug) ? html`checked` : ""}> ${d.name}</label>`)}</fieldset>`;

/** An admin's departments are all of the company's, so `me.departments` is the full list here. */
export function peoplePage(me: Me, people: Person[], notice?: Safe, devices?: Record<string, number>): Safe {
  const post = (p: Person, what: string, inner: Safe) => postForm(me.csrf, `/people/${p.id}/${what}`, inner, "inline");
  const called = new Map(me.departments.map((d) => [d.slug, d.name]));
  const state = (p: Person) => html`<span class="state ${p.status === "invited" ? "wait" : p.status === "disabled" ? "bad" : ""}">${p.status}${p.isAdmin ? ", admin" : ""}</span>`;
  const row = (p: Person) => html`<li><details class="person"><summary>${avatar(p.name)}<span class="grow"><span class="name"><bdi>${p.name}</bdi></span><span class="meta">${p.email}</span></span>
    <span class="tags">${p.isAdmin ? html`<span class="quiet-line">All departments</span>` : p.departments.length ? p.departments.map((d) => tag(d, called.get(d) ?? d)) : html`<span class="quiet-line">no department</span>`}</span>
    <span class="stat">${state(p)}</span><span class="edit">Edit<span class="sr"> ${p.name}</span></span></summary><div class="in">
      ${post(p, "departments", html`${boxes(me.departments, p.departments)}<button>Save departments</button>`)}
      ${post(p, "rename", html`<p><input type="text" name="name" value="${p.name}" maxlength="100" required><button>Rename</button></p>`)}
      ${post(p, "admin", html`<input type="hidden" name="admin" value="${p.isAdmin ? "no" : "yes"}"><button>${p.isAdmin ? "Remove admin" : "Make admin"}</button>`)}
      ${p.status === "disabled" ? post(p, "enable", html`<button>Enable</button>`) : html`${post(p, "disable", html`<button>Disable</button>`)} ${post(p, "link", html`<button>${p.status === "invited" ? "New invite link" : "Password reset link"}</button>`)}`}
      ${devices ? html`<p><small>Devices: ${devices[p.id] ?? 0}</small></p>` : ""}</div></details></li>`;
  return html`${notice ?? ""}<p>There is no email sending: a link is shown to you once, and you pass it to the person yourself.</p>
    <p><a href="/left">Files left behind in Inboxes</a>${html` · <a href="/sign-in-rules">Sign-in rules</a>`}</p>
    <ul class="list people">${people.map(row)}</ul>
    <h2>Invite someone</h2><form method="post" action="/people/invite">${csrfField(me.csrf)}
      <label>Email <input type="text" name="email" required maxlength="254"></label>
      <label>Name <input type="text" name="name" required maxlength="100"></label>
      ${boxes(me.departments, [])}
      <label><input type="checkbox" name="admin" value="yes"> Company admin (sees every department and manages people)</label>
      <button>Invite</button></form>`;
}

export function linkNotice(link: string, purpose: "invite" | "reset", email: string): Safe {
  return html`<div class="ok"><p>${purpose === "invite" ? "Invite link" : "Password reset link"} for ${email}. It is shown only this once: copy it now and send it to them yourself. No email is sent. It works one time and expires in ${purpose === "invite" ? "7 days" : "1 day"}.</p><pre>${link}</pre></div>`;
}

/** Read when a page is made, so it carries the owner's name as set. */
const what = (): Record<string, string> => ({
  invited: "Invited", departments: "Changed departments", admin: "Changed admin rights", renamed: "Renamed", disabled: "Disabled", enabled: "Enabled", undo: "Undid a change",
  signed_in: "Signed in", signed_out: "Signed out", signed_out_everywhere: "Signed out everywhere", password_changed: "Changed their password", password_reset: "Reset their password",
  invite_accepted: "Accepted the invite", invite_link_made: "Made a new invite link", reset_link_made: "Made a password reset link", company_created: "Created the company",
  viewed_department: "Opened a department they are not in",
  viewed_file: "Opened a file in a department they are not in",
  viewed_parcel: "Opened a Courier parcel of a department they are not in",
  owner_reset_link_made: `${ownerWhoRuns()}, made a password reset link`, notice_dismissed: "Dismissed a password reset notice",
  agent_permission_on: "Allowed filing without asking", agent_permission_off: "Withdrew filing without asking", question_limit: "Changed the daily limit of questions",
  agent_requested: "Asked for a new agent", agent_request_cancelled: "Dropped an agent request", agent_quote_accepted: "Accepted an agent quote", agent_quote_declined: "Declined an agent quote",
  ai_key_added: "Added the AI key", ai_key_replaced: "Replaced the AI key", ai_key_removed: "Removed the AI key", agent_setup: "Changed what an agent works from", agent_setup_undone: "Undid a change to what an agent works from",
  ai_money_credit: "Entered the AI credit", ai_money_rate: "Entered the rupee rate", ai_money_limit: "Set the monthly AI limit", ai_money_undone: "Undid an AI money entry",
  tool_connected: "Connected a tool", tool_replaced: "Replaced a tool's key", tool_disconnected: "Disconnected a tool",
  tool_changes_allowed: "Allowed changes in a tool", tool_changes_forbidden: "Set a tool back to only reading", tool_change_approved: "Said yes to a change in a tool", tool_change_declined: "Said no to a change in a tool", tool_change_undone: "Asked to undo a change in a tool",
  worth_shared: "Changed what is shared about the worth",
  business_kind: "Chose the kind of business",
  find_money_made: "Opened every list to work out Find my money",
  data_taken: "Downloaded a copy of all the company's data", erase_asked: "Asked for everything of the company to be erased", erase_taken_back: "Took back the request to erase everything",
  goal_made: "Wrote a goal", goal_given: "Gave out a task of a goal", goal_part_added: "Added a task to a goal", goal_taken_back: "Took a task back", goal_sent_again: "Sent a task again",
  goal_closed: "Closed a goal", goal_reopened: "Reopened a goal", goal_done: "Marked a task done", goal_stuck: "Said a task is stuck", goal_undone: "Undid done or stuck on a task",
  howto_used: "Approved a department's way of working", howto_stopped: "Stopped using a department's way of working", howto_back: "Went back on a department's way of working",
  answer_changed: "Changed an answer the agents were told", answer_deleted: "Deleted an answer the agents were told",
  wanted_open: "Let other departments have a file without asking", wanted_closed: "Stopped a file going without asking",
  lead_do_not_contact: "Put a Sales lead on the do-not-contact list", lead_removed: "Removed a Sales lead",
  agent_switched_on: "Switched an agent on", agent_paused: "Paused an agent", agent_resumed: "Let an agent carry on", agent_version_undone: "Went back to an agent's earlier version", agent_removed: "Removed an agent",
  repeat_taken: "Let an agent take a regular job over", repeat_stopped: "Stopped a job an agent had taken over",
  repeats_off: "Switched suggestions about repeated work off", repeats_on: "Switched suggestions about repeated work on",
  agents_stopped: "Stopped the agents", agents_started: "Started the agents again",
  left_shown: "Opened the list of files waiting in an Inbox", left_handover: "Handed over waiting files", left_handover_undone: "Took back handed-over files",
  help_file_sent: `Sent a file with a help message to ${ownerName()}`, help_file_opened: `${ownerName()} opened a file sent with a help message`, help_file_deleted: "A file sent with a help message was deleted",
  signed_in_passkey: "Signed in with a passkey", signed_in_code: "Signed in with a backup code", passkey_added: "Added a passkey device", passkey_removed: "Removed a passkey device",
  backup_codes_made: "Made new backup codes", passkey_clone_warning: "A copied passkey was suspected and refused", signin_rules: "Changed how people sign in", kept_signed_in: "Stayed signed in on a device", kept_ended: "Ended a device that stayed signed in",
  department_off: "Switched a department off", department_on: "Switched a department on", departments_chosen: "Chose the departments",
  company_disabled: "Disabled the company", company_enabled: "Enabled the company", first_admin_invited: "Invited the first admin", invite_cancelled: "Cancelled an invite",
});

/** An action of any history in words, for lists that leave the site. */
export const inWords = (action: string): string => what()[action] ?? `${action[0]?.toUpperCase() ?? ""}${action.slice(1).replaceAll("_", " ")}`;

export const RULES: Record<string, string> = { either: "Passkey or password", admin_passkey: "Passkey only for admins", passkey_only: "Passkey only for everyone" };

function words(s: State | null, names: Map<string, string>): string {
  if (!s) return "-";
  const out: string[] = [];
  if (s.status !== undefined) out.push(s.status);
  if (s.rule !== undefined) out.push(RULES[s.rule] ?? s.rule);
  if (s.isAdmin !== undefined) out.push(s.isAdmin ? "admin" : "not admin");
  if (s.name !== undefined) out.push(`named ${s.name}`);
  if (s.departments !== undefined) out.push(`departments: ${s.departments.map((d) => names.get(d) ?? d).join(", ") || "none"}`);
  if (s.department !== undefined) out.push(`department: ${names.get(s.department) ?? s.department}`);
  if (s.file !== undefined) out.push(`file ${s.file}`);
  if (s.parcel !== undefined) out.push(`parcel ${s.parcel}`);
  if (s.agent !== undefined) out.push(`agent: ${s.agent}`);
  if (s.help !== undefined) out.push(`help conversation ${s.help}`);
  if (s.limit !== undefined) out.push(`${s.limit} questions a day`);
  if (s.reason) out.push(`reason: ${s.reason}`);
  if (s.files !== undefined) out.push(`${s.files} file(s)`);
  if (s.to) out.push(`to ${s.to}`);
  return out.join("; ") || "-";
}

/** For "worth_shared" the record holds only yes or no for each thing. */
function sharedWords(s: unknown): string {
  const v = s as { totals?: boolean; name?: boolean; quote?: boolean } | null;
  if (!v) return "-";
  return v.totals ? ["totals shared", v.name ? "may name the company" : "", v.quote ? "with a sentence" : ""].filter(Boolean).join("; ") : "nothing shared";
}

export function changesPage(me: Me, changes: Change[], notice?: Safe): Safe {
  const names = new Map([...me.departments, ...(me.offDepartments ?? [])].map((d) => [d.slug, d.name]));
  const rows = changes.map((c) => [
    c.id,
    when(c.at),
    c.by ?? ownerName(),
    c.action === "owner_reset_link_made"
      ? `${what()[c.action]} for ${c.target}. Reason: ${c.after?.reason}`
      : `${what()[c.action] ?? c.action}${c.undoes ? ` (change ${c.undoes})` : ""}`,
    c.target ?? me.companyName,
    c.action === "business_kind" ? kindLabel(c.before?.kind) : c.action === "invited" ? "-" : words(c.before, names), // before an invite there was no person
    c.action === "business_kind" ? kindLabel(c.after?.kind) : c.action === "worth_shared" ? sharedWords(c.after) : words(c.after, names),
    c.undoable
      ? html`<form class="inline" method="post" action="/changes/${c.id}/undo">${csrfField(me.csrf)}<button>Undo</button></form>`
      : c.undoneBy ? `Undone by change ${c.undoneBy}` : "No undo",
  ]);
  const last = changes.at(-1);
  return html`${notice ?? ""}<p>Sign-ins, passwords, links, dismissed notices and an admin opening a department or a file there when they are not in it are records of what happened: they have no undo.</p>
    ${table(["No.", "When", "Who", "What", "To whom", "Before", "After", "Undo"], rows)}
    ${changes.length === 100 && last ? html`<p><a href="/changes?before=${last.id}">Older changes</a></p>` : ""}`;
}
