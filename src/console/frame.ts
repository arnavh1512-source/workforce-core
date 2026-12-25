/**
 * The frame of every page of the owner's console (docs/design-console.md): the directory on the left,
 * the way back, the title and its one main action; on a phone a menu sheet and a bar at the foot.
 * No scripts and no style attributes. Pages that nobody is signed in to get a plain card.
 */
import { csrfField, html, Safe, type NavItem } from "./html.ts";
import { BUILDINGS, ICONS } from "../workspace/look/art.ts";

export type Action = { href: string; label: string };
export type LayoutOptions = {
  csrf?: string; user?: string; refreshSeconds?: number; nav?: readonly NavItem[]; more?: readonly NavItem[]; product?: string; signOut?: string;
  /** The address being shown: it marks the current page and draws the way back. */
  path?: string;
  /** What waits, by the address of its page. Numbers only. */
  badges?: Readonly<Record<string, number>>;
  /** The visible title, where it differs from the tab's. */
  heading?: string;
  action?: Action;
  /** Reserved for the "The town / Simple page" switch: it sits at the top of the page, right of the way back. */
  viewSwitch?: Safe;
  /** The sign-in page: three of the town's buildings above the form. Never on errors or security pages. */
  welcome?: boolean;
};

const DRAWN: Record<string, string> = {
  shop: "M4 9l1.500-5h13L20 9M4 9v11h16V9M4 9c0 3 4 3 4 0 0 3 4 3 4 0 0 3 4 3 4 0 0 3 4 3 4 0M9 20v-5h6v5",
  help: "M4 5h16v11H9l-5 4zM9.500 9a2.500 2.500 0 1 1 3.500 2.300M12 13.500h.01",
  spark: "M12 3l2 6.500 6.500 2.500-6.500 2.500-2 6.500-2-6.500L3.500 12 10 9.500z",
  letter: "M3 6h18v12H3zM3 7l9 7 9-7",
  rupee: "M7 5h10M7 9.500h10M9 5c6.500 0 6.500 8.500 0 8.500H7.500L14 20",
  stop: "M8 3h8l5 5v8l-5 5H8l-5-5V8zM9 12h6",
  town: "M3 20V10l5-4 5 4v10M13 20v-7l4-3 4 3v7M2 20h20M7 14h2",
};
const svg = (d: string, cls = "i") => new Safe(`<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`);
export const icon = (name: keyof typeof ICONS): Safe => svg(ICONS[name]);

/** The main pages: their group, their drawing and its colour (a class). Every other page is under "More". */
const PLACES: Readonly<Record<string, readonly [group: string, drawing: string, colour: string]>> = {
  "/": ["Your street", ICONS.home, "m-home"],
  "/companies": ["Your street", DRAWN.shop!, "m-companies"],
  "/help": ["From companies", DRAWN.help!, "m-help"],
  "/maker": ["From companies", DRAWN.spark!, "m-maker"],
  "/owner": ["From companies", DRAWN.letter!, "m-feedback"],
  "/costs": ["Money and safety", DRAWN.rupee!, "m-costs"],
  "/stop": ["Money and safety", DRAWN.stop!, "m-stop"],
};
const DOCK = ["/", "/companies", "/help", "/owner"];
const SHORT: Readonly<Record<string, string>> = { "/help": "Help", "/owner": "Feedback" };

/** The longest address in the menu that this page is, or is under. */
export function currentOf(path: string, all: readonly NavItem[]): string {
  if (path === "/" || path === "/simple") return "/";
  return all.map(([href]) => href).filter((href) => href !== "/" && (path === href || path.startsWith(`${href}/`))).sort((a, b) => b.length - a.length)[0] ?? "";
}

/** Home first, then the page this one sits under. */
export function wayBack(path: string, all: readonly NavItem[]): Action[] {
  if (path === "/" || path === "/simple") return [];
  const here = currentOf(path, all);
  const parents = all.filter(([href]) => href !== "/" && path.startsWith(`${href}/`)).sort((a, b) => a[0].length - b[0].length);
  const list: Action[] = [{ href: "/", label: "Back to home" }, ...parents.map(([href, label]) => ({ href, label }))];
  return here ? list : [{ href: "/", label: "Back to home" }];
}

const count = (n: number | undefined) => (n ? html`<b>${n}<span class="sr"> waiting</span></b>` : "");
const current = (on: boolean) => (on ? html` aria-current="page"` : "");

function directory(main: readonly NavItem[], more: readonly NavItem[], here: string, badges: Readonly<Record<string, number>>): Safe {
  const groups: Array<{ name: string; items: NavItem[] }> = [];
  for (const item of main) {
    const name = PLACES[item[0]]?.[0] ?? "Pages";
    if (groups.at(-1)?.name !== name) groups.push({ name, items: [] });
    groups.at(-1)!.items.push(item);
  }
  const moreOpen = more.some(([href]) => href === here);
  const waiting = more.reduce((n, [href]) => n + (badges[href] ?? 0), 0);
  return html`<nav>${groups.map((g) => html`<p class="group">${g.name}</p><ul>${g.items.map(([href, label]) => {
    const [, drawing, colour] = PLACES[href] ?? ["", DRAWN.town!, "m-more"];
    return html`<li><a href="${href}"${current(href === here)}><span class="mark ${colour}">${svg(drawing)}</span><span class="label">${label}</span>${count(badges[href])}</a></li>`;
  })}</ul>`)}${more.length ? html`<details${moreOpen ? html` open` : ""}><summary>More</summary>${more.map(([href, label]) => html`<a href="${href}"${current(href === here)}>${label}</a>${count(badges[href])}`)}</details>` : ""}${waiting && !moreOpen ? html`<p class="more-waiting">${waiting} waiting under More</p>` : ""}</nav>`;
}

const MARK = new Safe(`<svg class="logo" viewBox="0 0 40 40" aria-hidden="true"><rect x="2" y="17" width="12" height="19" rx="2" fill="#fffaf1"/><path d="M1 18l7-7 7 7z" fill="#ff7f6b"/><rect x="15" y="10" width="11" height="26" rx="2" fill="#fffaf1"/><rect x="14" y="7" width="13" height="5" rx="2" fill="#ffd66b"/><rect x="27" y="20" width="11" height="16" rx="2" fill="#fffaf1"/><path d="M26 21l6.500-6 6.500 6z" fill="#53c08f"/><rect x="6" y="26" width="4" height="10" fill="#2c2a3b"/><rect x="18.500" y="16" width="4" height="4" fill="#3f86e0"/><rect x="18.500" y="24" width="4" height="4" fill="#3f86e0"/><rect x="30.500" y="26" width="4" height="5" fill="#3f86e0"/></svg>`);

function shell(title: string, body: Safe, o: LayoutOptions): Safe {
  const main = o.nav ?? [];
  const more = o.more ?? [];
  const all = [...main, ...more];
  const path = o.path ?? "";
  const here = currentOf(path, all);
  const badges = o.badges ?? {};
  const brand = html`<a class="brand" href="/">${MARK}<span>Workforce console</span></a>`;
  const out = html`<form class="signout" method="post" action="/logout">${csrfField(o.csrf ?? "")}<button>${o.signOut ?? "Log out"} ${o.user}</button></form>`;
  const back = wayBack(path, all);
  const list = directory(main, more, here, badges);
  return html`<body><a class="skip" href="#main">Skip to the page</a><div class="app">
<header class="rail">${brand}${list}${out}</header>
<header class="phone">${brand}<details class="menu"><summary>Menu</summary><div class="sheet">${list}${out}</div></details></header>
<div class="floor"><main id="main">
<div class="top">${back.length ? html`<p class="back">${back.map((a, i) => html`<a href="${a.href}">${i ? "" : svg("M15 5l-7 7 7 7")}${a.label}</a>`)}</p>` : html`<span></span>`}<div class="view-slot">${o.viewSwitch ?? ""}</div></div>
<div class="title"><h1>${o.heading ?? title}</h1>${o.action ? html`<a class="btn go" href="${o.action.href}">${svg(ICONS.plus)}${o.action.label}</a>` : ""}</div>
${body}</main></div>
<div class="dock">${DOCK.flatMap((href) => main.filter(([h]) => h === href)).map(([href, label]) => html`<a href="${href}"${current(href === here)}><span class="mark ${PLACES[href]![2]}">${svg(PLACES[href]![1])}</span><span>${SHORT[href] ?? label}</span>${count(badges[href])}</a>`)}</div>
</div></body>`;
}

const street = () => new Safe(`<div class="little-street">${["reports", "sales", "front_desk"].map((s) => BUILDINGS[s] ?? "").join("")}</div>`);

export function layout(title: string, body: Safe, opts: LayoutOptions = {}): string {
  const refresh = opts.refreshSeconds ? html`<meta http-equiv="refresh" content="${opts.refreshSeconds}">` : "";
  const inside = opts.user
    ? shell(title, body, opts)
    : html`<body class="outside"><main id="main">${opts.welcome ? street() : ""}<div class="card"><h1>${title}</h1>${body}</div></main></body>`;
  return html`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">${refresh}<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><meta name="robots" content="noindex"><title>${title} · ${opts.product ?? "Workforce console"}</title><link rel="stylesheet" href="/static/console.css"></head>${inside}</html>`.value;
}
