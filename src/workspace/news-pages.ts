import { csrfField, html, Safe } from "../console/html.ts";
import { namedOwner, ownerName, ownerWhoRuns } from "../console/owner-name.ts";
import type { Me } from "./store.ts";
import { building, icon, sign, when } from "./ui.ts";

/**
 * What's new (ADR-0075): a person's own notices, on the site and nowhere else. Every link is
 * a path chosen here from the notice's kind and department. Nothing from a notice's words is
 * ever put into one.
 */
export type News = { id: number; at: string; kind: string; security: boolean; text: string; department: string | null; place?: string | null };
export type NewsList = { new: News[]; read: News[] };
export type NewsPrefs = { files: boolean; parcels: boolean; work: boolean };

type Place = { to: (department: string | null) => string; label: string; sign?: string };
const SLUG = /^[a-z][a-z0-9_]{1,30}$/;
const fixed = (path: string, label: string, mark?: string): Place => ({ to: () => path, label, ...(mark ? { sign: mark } : {}) });
const room = (label = "Open the department", under = ""): Place => ({ to: (d) => (d ? `/d/${d}${under}` : "/"), label });

/** Where each kind of notice is dealt with. A new kind needs one line here; without one it has no link. */
const PLACES: ReadonlyArray<readonly [kind: RegExp, place: Place]> = [
  [/^files_new$/, room("See the files")],
  [/^parcel_/, room("Open the Courier", "/courier")],
  [/^work_ready$/, fixed("/outcome", "Open Outcome", "outcome")],
  [/^result_/, { to: (d) => (d ? `/outcome?department=${d}` : "/outcome"), label: "Open Outcome" }],
  [/^goal_task$/, room()],
  [/^report_ended$/, fixed("/reports", "Open Reports")],
  [/^goal_(stuck|done)$/, fixed("/goals", "Open Goals")],
  // With no department asked, it is an admin who can answer.
  [/^file_wanted$/, { to: (d) => (d ? `/d/${d}` : "/wanted"), label: "See the request" }],
  [/^wanted_done$/, room()],
  [/^ai_/, fixed("/ai-money", "Open AI money")],
  [/^worth_ask$/, fixed("/worth", "Tell us")],
  [/^help_news$/, fixed("/help", "Open Get help")],
  [/^feedback_question$/, fixed("/feedback", "Open Give feedback")],
  [/^find_money_case$/, fixed("/find-money", "Open your cases")],
  [/^repeat_/, fixed("/repeats", "Open Repeated work")],
  [/^agent_filed$/, fixed("/", "Open your desk")],
  [/^files_handed$/, fixed("/drop", "Your waiting files")],
  [/^agents_/, fixed("/", "Open your desk")],
  [/^(passkey_|code_used$|codes_made$)/, fixed("/devices", "My devices")],
  [/^left_shown$/, fixed("/drop", "Your waiting files")],
];

export function placeOf(n: Pick<News, "kind" | "place">): { href: string; label: string; sign?: string } | null {
  const found = PLACES.find(([kind]) => kind.test(n.kind))?.[1];
  if (!found) return null;
  const department = n.place && SLUG.test(n.place) ? n.place : null;
  const mark = found.sign ?? department;
  return { href: found.to(department), label: found.label, ...(mark ? { sign: mark } : {}) };
}

const BELL = new Safe('<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l2 2H4zM10 21h4"/></svg>');
/** The bell in the menu and the phone's top bar. */
export const bell = (waiting: number, current: boolean): Safe =>
  html`<a class="bell" href="/news"${current ? html` aria-current="page"` : ""}>${BELL}<span class="label">What's new</span>${waiting ? html` <span class="count">${waiting > 99 ? "99+" : waiting}<span class="sr"> new</span></span>` : ""}</a>`;

const words = (n: News) => namedOwner(n.text, n.kind === "owner_reset" || n.kind === "password_reset" ? `${ownerWhoRuns()},` : ownerName());
const button = (me: Me, n: News, label: string, from: boolean): Safe =>
  html`<form class="inline" method="post" action="/notices/${n.id}/dismiss">${csrfField(me.csrf)}${from ? html`<input type="hidden" name="from" value="news">` : ""}<button class="quiet">${label}</button></form>`;

/** The warnings about the account, on top of every page until the person dismisses each. */
export const securityNotices = (me: Me, list: News[]): Safe => {
  const one = (n: News) => html`<div class="warn security"><p>${words(n)}</p>${button(me, n, "Dismiss", false)}</div>`;
  const sorted = list.filter((n) => n.security).sort((a, b) => Number(b.id) - Number(a.id));
  const rest = sorted.slice(3);
  return html`${sorted.slice(0, 3).map(one)}${rest.length ? html`<details class="more"><summary>and ${rest.length} more</summary>${rest.map(one)}</details>` : ""}`;
};

function row(me: Me, n: News, read: boolean): Safe {
  const place = placeOf(n);
  const mark = place?.sign ? html`<span class="key d-${place.sign}">${sign(place.sign)}</span>` : html`<span class="key">${icon(n.security ? "warn" : "info")}</span>`;
  return html`<li class="${read ? "is-read" : ""}">${mark}<div class="grow"><span class="name">${read ? n.text : words(n)}</span><span class="meta">${when(n.at)}</span></div>
    ${read ? "" : html`${place ? html`<a href="${place.href}">${place.label}</a>` : ""}${button(me, n, n.security ? "Dismiss" : "Mark as read", true)}`}</li>`;
}

const INDIA_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" });
export function dayGroup(at: string, now: Date = new Date()): "Today" | "Yesterday" | "Earlier" {
  const day = INDIA_DAY.format(new Date(at));
  return day === INDIA_DAY.format(now) ? "Today" : day === INDIA_DAY.format(new Date(now.getTime() - 86_400_000)) ? "Yesterday" : "Earlier";
}

export function newsPage(me: Me, list: NewsList, now: Date = new Date()): Safe {
  const newest = (a: News, b: News) => new Date(b.at).getTime() - new Date(a.at).getTime() || Number(b.id) - Number(a.id);
  const warnings = list.new.filter((n) => n.security).sort(newest);
  const ordinary = list.new.filter((n) => !n.security).sort(newest);
  const rows = (items: News[], read = false) => html`<ul class="list rows news">${items.map((n) => row(me, n, read))}</ul>`;
  const groups = (["Today", "Yesterday", "Earlier"] as const).map((g) => [g, ordinary.filter((n) => dayGroup(n.at, now) === g)] as const);
  return html`${warnings.length ? html`<section><h2>About your account</h2>${rows(warnings)}</section>` : ""}
    ${ordinary.length
      ? html`<form method="post" action="/news/read-all">${csrfField(me.csrf)}<p class="row"><button>Mark all as read</button></p></form>`
      : ""}
    ${groups.map(([g, items]) => (items.length ? html`<section><h2>${g}</h2>${rows(items)}</section>` : ""))}
    ${!list.new.length ? html`<div class="empty-room">${building("outcome")}<p>Nothing new. You are up to date.</p></div>` : ""}
    ${list.read.length ? html`<section><h2>Read</h2><p class="quiet-line">Kept for 30 days.</p>${rows([...list.read].sort(newest), true)}</section>` : ""}
    <p class="quiet-line">Choose what you hear of on <a href="/account">My account</a>.</p>`;
}

/** On Home: the newest three ordinary ones. Warnings are already on top of the page. */
export function newForYou(list: News[]): Safe {
  const all = list.filter((n) => !n.security);
  if (!all.length) return html``;
  return html`<section class="new-for-you"><h2>New for you</h2><ul class="list rows news">${all.slice(0, 3).map((n) => {
    const place = placeOf(n);
    return html`<li>${place?.sign ? html`<span class="key d-${place.sign}">${sign(place.sign)}</span>` : html`<span class="key">${icon("info")}</span>`}
      <div class="grow"><span class="name">${words(n)}</span><span class="meta">${when(n.at)}</span></div>${place ? html`<a href="${place.href}">${place.label}</a>` : ""}</li>`;
  })}</ul><p><a href="/news">See all that is new${all.length > 3 ? ` (${all.length})` : ""}</a></p></section>`;
}

export function newsChoices(me: Me, p: NewsPrefs): Safe {
  const box = (name: keyof NewsPrefs, label: string) => html`<label><input type="checkbox" name="${name}" value="yes" ${p[name] ? html`checked` : ""}> ${label}</label>`;
  return html`<section id="news-choices"><h2>What I hear of</h2><p>This is for the bell and What's new, here on the site. Nothing is sent anywhere.</p>
    <form method="post" action="/news/choices">${csrfField(me.csrf)}${box("files", "New files")}${box("parcels", "Parcels from other departments")}${box("work", "Finished work")}
    <p class="quiet-line">Warnings about your account, tasks from your admin and requests from other departments are always shown.</p><button>Save</button></form></section>`;
}
