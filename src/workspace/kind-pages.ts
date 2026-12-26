import type { ServerResponse } from "node:http";
import type { Pool } from "pg";
import { BadRequest, first } from "../console/body.ts";
import { callFn } from "../console/db.ts";
import { csrfField, html, Safe } from "../console/html.ts";
import { BUSINESS_KINDS, RETIRED_KINDS, type FirstFile } from "./business-kinds.ts";
import { DEPARTMENTS } from "./guide-words.ts";
import { tokenHash, type Me } from "./store.ts";
import { icon, key } from "./ui.ts";

/** The kind of business (ADR-0075): the admin's choice, and "Add these files first" on Home. */
export type Business = { kind: string | null; hidden: boolean; filled: string[] };

export const businessStore = (pool: Pool) => {
  const call = <T>(fn: string, session: string, ...args: unknown[]) => callFn<T>(pool, fn, [tokenHash(session), ...args]);
  return {
    get: (session: string) => call<Business>("ws_business", session),
    set: (session: string, kind: string) => call<number>("ws_business_set", session, kind),
    /** Departments with files, work, people or tools; for an admin only. */
    used: (session: string) => call<string[]>("ws_departments_used", session),
    hide: (session: string) => call<void>("ws_business_hide", session),
  };
};

export const offered = (kind: string | null | undefined): boolean => !!kind && Object.hasOwn(BUSINESS_KINDS, kind);
export const kindLabel = (kind: string | null | undefined): string =>
  offered(kind) ? BUSINESS_KINDS[kind!]!.label : kind && Object.hasOwn(RETIRED_KINDS, kind) ? RETIRED_KINDS[kind]! : "not chosen";

/** Under "Getting started", while no kind that is offered is chosen. */
export const chooseKind = html`<p class="choose-kind"><a href="/business">What kind of business are you?</a> Choose it to see the first files to add and questions that fit.</p>`;

/** Only for the departments that are on. */
const filesOn = (me: Me, files: readonly FirstFile[]) => files.filter((f) => me.departments.some((d) => d.slug === f.department));

/** "Add these files first", until a file is in each of those departments or it is put away. */
export function firstFiles(me: Me, b: Business): Safe | "" {
  const kind = b.kind && Object.hasOwn(BUSINESS_KINDS, b.kind) ? BUSINESS_KINDS[b.kind]! : null;
  const files = kind ? filesOn(me, kind.files) : [];
  if (!me.isAdmin || !kind || b.hidden || files.every((f) => b.filled.includes(f.department))) return "";
  return html`<section class="start panel" aria-labelledby="first-files"><h2 id="first-files">Add these files first</h2><ul>${files.map((f) => {
    const done = b.filled.includes(f.department);
    return html`<li class="${done ? "is-done" : ""}">${icon(done ? "check" : "chev", "i mark")}<div><a href="/d/${f.department}">${f.name}</a><span class="sr"> (${done ? "done" : "not yet"})</span><span class="meta">${DEPARTMENTS[f.department]!.name}: ${f.where}</span></div></li>`;
  })}</ul><p class="links"><a href="/business">Change the kind</a></p>
    <form class="inline" method="post" action="/business/hide">${csrfField(me.csrf)}<button class="quiet">Hide these files</button></form></section>`;
}

export function businessPage(me: Me, b: Business, notice?: Safe): Safe {
  const kind = b.kind && Object.hasOwn(BUSINESS_KINDS, b.kind) ? BUSINESS_KINDS[b.kind]! : null;
  const retired = b.kind && !offered(b.kind) ? html`<p class="warn">Your company chose "${kindLabel(b.kind)}", which is no longer offered. Choose the one that fits best now.</p>` : "";
  return html`${notice ?? ""}${retired}<p>Choose what fits best. It changes only the example questions and the list of first files. You can change it any time, and undo it in <a href="/changes">Changes</a>.</p>
    <form method="post" action="/business">${csrfField(me.csrf)}<fieldset><legend>Kind of business</legend>${Object.entries(BUSINESS_KINDS).map(([id, k]) =>
      html`<label><input type="radio" name="kind" value="${id}" required ${b.kind === id ? html`checked` : ""}> <span><strong>${k.label}.</strong> ${k.about}</span></label>`)}</fieldset><button class="go">Save</button></form>
    ${kind ? html`<h2>Files to add first</h2><ul class="list rows">${filesOn(me, kind.files).map((f) => html`<li>${key(f.department)}<div class="grow"><span class="name">${f.name}</span><span class="meta">${DEPARTMENTS[f.department]!.name}: ${f.where}</span></div><a class="btn" href="/d/${f.department}">Open ${DEPARTMENTS[f.department]!.name}</a></li>`)}</ul>` : ""}`;
}

export type KindCtx = { res: ServerResponse; url: URL; params: string[]; me: Me; session: string; form: Map<string, string[]> };
export type KindSite = {
  on(method: "GET" | "POST", path: RegExp, handler: (c: KindCtx) => Promise<void>): void;
  show(c: KindCtx, title: string, body: Safe, status?: number): Promise<void>;
  redirect(res: ServerResponse, to: string): void;
};

export function kindRoutes(site: KindSite, pool: Pool): void {
  const store = businessStore(pool);
  const on = (method: "GET" | "POST", path: string, handler: (c: KindCtx) => Promise<void>) => site.on(method, new RegExp(`^${path}$`), handler);
  const admin = (c: KindCtx) => {
    if (!c.me.isAdmin) throw Object.assign(new Error("refused"), { code: "WF152" });
  };
  on("GET", "/business", async (c) => {
    admin(c);
    await site.show(c, "Our kind of business", businessPage(c.me, await store.get(c.session), c.url.searchParams.has("saved") ? html`<p class="ok">Saved.</p>` : undefined));
  });
  on("POST", "/business", async (c) => {
    admin(c);
    const kind = first(c.form, "kind") ?? "";
    if (!Object.hasOwn(BUSINESS_KINDS, kind)) throw new BadRequest("choose a kind");
    if ((await store.get(c.session)).kind !== kind) await store.set(c.session, kind);
    site.redirect(c.res, first(c.form, "then") === "start" ? "/" : "/business?saved=1");
  });
  on("POST", "/business/hide", async (c) => {
    await store.hide(c.session);
    site.redirect(c.res, "/");
  });
}
