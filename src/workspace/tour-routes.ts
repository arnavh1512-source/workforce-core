import { tasksSection } from "./goal-pages.ts";
import type { ServerResponse } from "node:http";
import { first } from "../console/body.ts";
import { html, type Safe } from "../console/html.ts";
import { CARD, WORDS } from "./guide-words.ts";
import { SLUG } from "./file-routes.ts";
import type { Me, WorkspaceStore } from "./store.ts";
import { departmentPage, meetPage } from "./tour-pages.ts";
import { at, stopsFor } from "./tour.ts";

/** The tour and "Meet your departments" (ADR-0061). Sign-in, origin and the form token are checked before these run. */
export type TourCtx = { res: ServerResponse; url: URL; params: string[]; me: Me; session: string; form: Map<string, string[]> };
export type TourSite = {
  store: WorkspaceStore;
  on(method: "GET" | "POST", path: RegExp, handler: (c: TourCtx) => Promise<void>): void;
  show(c: TourCtx, title: string, body: Safe, status?: number): Promise<void>;
  redirect(res: ServerResponse, to: string): void;
  /** The kind of business, which chooses the example questions (ADR-0075). */
  kind(session: string): Promise<string | null>;
  notFound(res: ServerResponse): void;
};

export function tourRoutes(site: TourSite): void {
  const { store } = site;
  const on = (method: "GET" | "POST", path: string, handler: (c: TourCtx) => Promise<void>) => site.on(method, new RegExp(`^${path}$`), handler);
  /** One of my departments, or nothing: an admin's list holds them all, so looking here records no visit. */
  const mine = (c: TourCtx) => c.me.departments.find((d) => d.slug === c.params[0]);

  on("GET", "/meet", async (c) => site.show(c, WORDS.meet, meetPage(c.me, c.url.searchParams.has("toured") ? html`<p class="ok">${CARD.finished}</p>` : undefined)));
  on("GET", `/meet/(${SLUG})`, async (c) => {
    const d = mine(c);
    if (!d) return site.notFound(c.res);
    await site.show(c, d.name, html`${tasksSection(c.me, await store.goalTasks(c.session, d.slug))}${departmentPage(c.me, d, await store.tour(c.session), await site.kind(c.session))}`);
  });
  on("POST", `/meet/(${SLUG})/practice`, async (c) => {
    await store.practiceStart(c.session, c.params[0]!);
    site.redirect(c.res, `/d/${c.params[0]}/ask`);
  });
  on("POST", `/practice/(${SLUG})/remove`, async (c) => {
    await store.practiceRemove(c.session, c.params[0]!);
    site.redirect(c.res, `/meet/${c.params[0]}`);
  });

  on("POST", "/tour/next", async (c) => {
    const stops = stopsFor(c.me);
    // From the stop the button was on, so a button pressed twice moves one stop.
    const i = at(stops, first(c.form, "from") ?? "");
    const next = stops[i + 1];
    await store.tourSet(c.session, next ? "active" : "done", (next ?? stops[i]!).id);
    site.redirect(c.res, next ? next.href : "/meet?toured=1");
  });
  on("POST", "/tour/skip", async (c) => {
    const t = await store.tour(c.session);
    await store.tourSet(c.session, "skipped", t.step);
    site.redirect(c.res, "/");
  });
  on("POST", "/tour/restart", async (c) => {
    await store.tourSet(c.session, "active", "home");
    site.redirect(c.res, "/");
  });
  on("POST", "/checklist/hide", async (c) => {
    await store.checklistDismiss(c.session);
    // Closed from the town, the person stays there (ADR-0083). Only these two places.
    site.redirect(c.res, c.form.get("from")?.[0] === "town" ? "/town" : "/");
  });
}
