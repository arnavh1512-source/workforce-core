/**
 * Seasons, festivals and small fun on the pages (ADR-0082): the person's choice, what a page is
 * dressed with, and the files served for it. The pages themselves are written as before.
 */
import type { ServerResponse } from "node:http";
import type { Pool } from "pg";
import { first } from "../console/body.ts";
import { callFn } from "../console/db.ts";
import { csrfField, html, Safe } from "../console/html.ts";
import { breakPanel } from "./look/activities.ts";
import { FACES } from "./look/art.ts";
import { mochi, mochiPage } from "./look/mochi.ts";
import { emptyScene, festivalMark, townOverlay, townStrip } from "./look/scenes.ts";
import { greeting, momentAt, SEASONS, THEMES, type Moment, type Theme } from "./look/seasons.ts";
import { seasonCss } from "./look/season-css.ts";
import { tokenHash, type Me } from "./store.ts";

export type Choice = "on" | "quiet" | "off";
export type Look = { choice: Choice; company: Choice; working: string[] };

export const lookStore = (pool: Pool) => {
  const call = <T>(fn: string, session: string, ...args: unknown[]) => callFn<T>(pool, fn, [tokenHash(session), ...args]);
  return {
    get: (session: string) => call<Look>("ws_look", session),
    set: (session: string, choice: string) => call<void>("ws_look_set", session, choice),
    setCompany: (session: string, choice: string) => call<void>("ws_look_company_set", session, choice),
  };
};

type LookCtx = { res: ServerResponse; session: string; form: Map<string, string[]> };
export function lookRoutes(on: (method: "POST", path: RegExp, handler: (c: LookCtx) => Promise<void>) => void, redirect: (res: ServerResponse, to: string) => void, pool: Pool): void {
  const store = lookStore(pool);
  on("POST", /^\/look$/, async (c) => {
    await store.set(c.session, first(c.form, "choice") ?? "");
    redirect(c.res, "/account?saved=1");
  });
  on("POST", /^\/look\/company$/, async (c) => {
    await store.setCompany(c.session, first(c.form, "choice") ?? "");
    redirect(c.res, "/account?saved=1");
  });
}

const CHOICES: Array<[Choice, string]> = [["on", "On"], ["quiet", "Only quiet pictures"], ["off", "Off"]];
/** On My account. */
export function lookChoices(me: Me, look: Look): Safe {
  const radios = (chosen: Choice) => CHOICES.map(([v, label]) => html`<label><input type="radio" name="choice" value="${v}" ${v === chosen ? html`checked` : ""}> ${label}</label>`);
  return html`<section id="seasons"><h2>Seasons and small fun</h2><p>The town changes with the seasons and festivals, and there are a few small things to find. None of it shows on pages about security, money or help.</p>
    <form method="post" action="/look">${csrfField(me.csrf)}<fieldset><legend>For me</legend>${radios(look.choice)}</fieldset><button>Save</button></form>
    ${me.isAdmin ? html`<form method="post" action="/look/company">${csrfField(me.csrf)}<fieldset><legend>Starting choice for the company</legend><p class="quiet-line">For everyone who has not chosen for themselves.</p>${radios(look.company)}</fieldset><button>Save for the company</button></form>` : ""}</section>`;
}

/**
 * The only pages that may be dressed. Anything not named here stays plain, so a new page is
 * plain until someone adds it: security, money, errors, Stop agents and Help never appear.
 */
const DRESSED = [/^\/$/, /^\/(outcome|news|guide|meet|drop|goals|suggestions|questions|feedback|business|reports|wanted)(\/|$)/, /^\/files\//, /^\/d\/[a-z_]+(\/(ask|courier|how|regular|files|bin|goals))?$/];
export const playful = (path: string): boolean => DRESSED.some((r) => r.test(path));

/** What signedIn puts around a page. */
export type Dress = { cls: string; theme: Theme; top: Safe; before: Safe; after: Safe };

export type Cookies = { get(name: string): string | undefined; set(name: string, value: string, maxAge: number): void };

const DONE_DRESS = (m: Moment): Safe | "" => (m.festival ? new Safe(`<img class="dress" src="/static/mark-${m.theme}.svg" alt="">`) : "");
const TICK = new Safe('<svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="19" fill="#17663f"/><g transform="translate(10 20) rotate(45)"><rect class="stroke first" x="0" y="-2.500" width="11" height="5" rx="2.500" fill="#fff"/></g><g transform="translate(17 27) rotate(-48)"><rect class="stroke second" x="0" y="-2.500" width="21" height="5" rx="2.500" fill="#fff"/></g></svg>');
const atWork = (name: string): Safe => html`<div class="at-work">${new Safe(`<span class="face big">${FACES.worker}</span>`)}<p>Your ${name} agent is working.<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span></p></div>`;

export function dressPage(o: { me: Me; path: string; body: Safe; look: Look; now: Date; cookies: Cookies }): Dress | null {
  const { me, path, look, now, cookies } = o;
  if (look.choice === "off" || !playful(path)) return null;
  const m = momentAt(now);
  const fun = look.choice === "on";
  const lamps = look.working.map((s) => ` lamp-${s}`).join("");
  const top: Safe[] = [];
  const before: Safe[] = [];
  const after: Safe[] = [];
  const department = /^\/(?:d|meet)\/([a-z_]+)(?:\/ask)?$/.exec(path)?.[1];
  const named = department ? me.departments.find((d) => d.slug === department) : undefined;
  if (named && look.working.includes(named.slug)) before.push(atWork(named.name));
  if (/^\/goals\//.test(path) && o.body.value.includes("The agent is working out a split")) before.push(atWork("planning"));
  if (path === "/") {
    top.push(new Safe(townStrip(m)));
    if (fun) {
      // Once a day is enough.
      const said = `${m.date}.${me.userId}`;
      if (cookies.get("wfw_greet") !== said) {
        before.push(html`<p class="greeting">${greeting(m, me.name.split(" ")[0]!)}</p>`);
        cookies.set("wfw_greet", said, 86_400);
      }
      after.push(breakPanel(m.activity));
    }
  }
  const result = /^\/outcome\/results\/([0-9a-f-]+)$/.exec(path)?.[1];
  if (fun && result && cookies.get("wfw_done") === result && o.body.value.includes('class="state ok">Accepted')) {
    before.push(html`<div class="done-moment" role="status">${TICK}<p>Accepted. That one is done.</p>${DONE_DRESS(m)}</div>`);
    cookies.set("wfw_done", "", 0);
  }
  if (fun && path === mochiPage(m.date)) after.push(mochi(m.date));
  const join = (list: Safe[]) => new Safe(list.map((s) => s.value).join(""));
  return { cls: `${fun ? "fun" : "quiet"}${lamps}`, theme: m.theme, top: join(top), before: join(before), after: join(after) };
}

/** Accepting a result: remembered for a moment, so that the page it returns to can say "done" once. */
export function noteAccept(method: string, path: string, cookies: Cookies): void {
  const id = method === "POST" ? /^\/outcome\/results\/([0-9a-f-]+)\/accept$/.exec(path)?.[1] : undefined;
  if (id) cookies.set("wfw_done", id, 30);
}

/** The sign-in page's town picture in the season. */
export function welcome(now: Date): { theme: Theme; over: Safe } {
  const m = momentAt(now);
  return { theme: m.theme, over: new Safe(townOverlay(m)) };
}

/** The files the dressing needs: all our own, made here. */
export function lookFiles(): Array<{ path: RegExp; type: string; body: string }> {
  const seasonFor = (theme: Theme) => ((SEASONS as readonly string[]).includes(theme) ? (theme as Moment["season"]) : theme === "christmas" || theme === "newyear" || theme === "uttarayan" || theme === "republic" ? "winter" : "autumn");
  return THEMES.flatMap((t) => [
    { path: new RegExp(`^\\/static\\/season-${t}\\.css$`), type: "text/css; charset=utf-8", body: seasonCss(t) },
    { path: new RegExp(`^\\/static\\/scene-${t}\\.svg$`), type: "image/svg+xml", body: emptyScene(t, seasonFor(t)) },
    { path: new RegExp(`^\\/static\\/mark-${t}\\.svg$`), type: "image/svg+xml", body: festivalMark(t) },
  ]);
}
