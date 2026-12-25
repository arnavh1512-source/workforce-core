import { BadRequest, first } from "../console/body.ts";
import { html, type Safe } from "../console/html.ts";
import { SLUG, UUID, uuidOr, type FileCtx, type FileSite } from "./file-routes.ts";
import { candidates, type Findable } from "./messenger.ts";
import * as view from "./wanted-pages.ts";

/** Asking another department for a file (ADR-0074). Sign-in, origin and the form token are checked before these run. */
const REFUSED: Record<string, [status: number, text: string]> = {
  WF153: [400, "Check what you entered: say what you need in 1 to 500 characters, choose another department, and a \"No\" needs its reason."],
  WF158: [409, "Nothing was done: the file is in the bin, or nothing would change. Reload the page."],
  WF160: [403, "You are not in that department. Nothing was changed."],
  WF172: [409, "That department's Courier is full. Nothing was sent."],
  WF313: [429, "Your department already has 20 requests open. Withdraw one, or wait for an answer."],
  WF314: [429, "You have asked 50 times in the last 24 hours. Ask again later."],
  WF315: [409, "This request is not waiting any more: someone was quicker, or it was withdrawn or closed. Nothing was changed."],
  WF317: [403, "Files of HR, Finance, Legal/Compliance and Invoices never go without asking. Nothing was changed."],
  WF318: [409, "Cannot undo: the copy has been changed or removed since. Nothing was changed."],
};

/** What a department's page and its Courier show: what is asked of it, and this person's own requests. */
export async function wantedParts(site: FileSite, c: FileCtx, slug: string): Promise<{ incoming: Safe; ask: Safe }> {
  const incoming = await site.store.wantedIncoming(c.session, slug);
  const fits = new Map<string, Findable[]>();
  if (incoming.waiting.length) {
    const files = await site.store.wantedFiles(c.session, slug);
    for (const w of incoming.waiting) fits.set(w.id, candidates(w.what, files));
  }
  const { targets } = await site.store.parcelTargets(c.session, slug);
  return {
    incoming: view.incomingSection(c.me, slug, incoming, fits),
    ask: view.askSection(c.me, slug, targets.filter((d) => d.slug !== "outcome"), await site.store.wantedMine(c.session, slug)),
  };
}

export function wantedRoutes(site: FileSite): void {
  const { store } = site;
  const on = (method: "GET" | "POST", path: string, handler: (c: FileCtx) => Promise<void>) =>
    site.on(method, new RegExp(`^${path}$`), async (c) => {
      try {
        await handler(c);
      } catch (err) {
        const refused = REFUSED[(err as { code?: string }).code ?? ""];
        if (!refused) throw err;
        await site.show(c, "Not done", html`<p class="warn">${refused[1]}</p><p><a href="/">Back to your departments</a></p>`, refused[0]);
      }
    });
  const field = (c: FileCtx, what: string) => first(c.form, what) ?? "";
  /** Back to the department the button was on; only our own pages, never an address from outside. */
  const slugOr = (s: string) => (new RegExp(`^${SLUG}$`).test(s) ? s : null);
  const back = (c: FileCtx) => (slugOr(field(c, "back")) ? `/d/${field(c, "back")}` : c.me.isAdmin ? "/wanted" : "/");

  on("POST", `/d/(${SLUG})/wanted`, async (c) => {
    const slug = c.params[0]!;
    await store.wantedAsk(c.session, slug, field(c, "to"), field(c, "what"));
    site.redirect(c.res, `/d/${slug}#ask`);
  });
  on("GET", "/wanted", async (c) => {
    await site.show(c, "Files asked for", view.unplacedPage(c.me, await store.wantedUnplaced(c.session)));
  });
  on("GET", `/wanted/(${UUID})/choose`, async (c) => {
    const id = c.params[0]!, slug = slugOr(c.url.searchParams.get("d") ?? "");
    if (!slug) return site.notFound(c.res);
    const asked = (await store.wantedIncoming(c.session, slug)).waiting.find((w) => w.id === id);
    const loose = !asked && c.me.isAdmin ? (await store.wantedUnplaced(c.session)).find((w) => w.id === id && w.fromSlug !== slug) : undefined;
    if (!asked && !loose) return site.notFound(c.res);
    const query = (c.url.searchParams.get("q") ?? "").slice(0, 200).trim();
    const files = (await store.wantedFiles(c.session, slug)).filter((f) => f.name.toLowerCase().includes(query.toLowerCase()));
    const name = c.me.departments.find((d) => d.slug === slug)?.name ?? slug;
    await site.show(c, "Choose a file to send", view.choosePage(c.me, (asked ?? loose)!, slug, name, files, query, asked ? `/d/${slug}` : "/wanted"));
  });
  on("POST", `/wanted/(${UUID})/send`, async (c) => {
    const file = uuidOr(field(c, "file"));
    if (!file) throw new BadRequest("choose a file");
    const out = await store.wantedSend(c.session, c.params[0]!, file);
    if (!out.sent) return site.show(c, "Not sent", html`<p class="warn">Nothing was sent: the person who asked no longer works in ${out.from}, or cannot sign in. The request is closed.</p><p><a href="${back(c)}">Back</a></p>`, 409);
    site.redirect(c.res, back(c));
  });
  on("POST", `/wanted/(${UUID})/answer`, async (c) => {
    await store.wantedAnswer(c.session, c.params[0]!, field(c, "department") || null, field(c, "how"), field(c, "reason") || null);
    site.redirect(c.res, back(c));
  });
  const act = (what: string, run: (c: FileCtx, id: string) => Promise<unknown>) =>
    on("POST", `/wanted/(${UUID})/${what}`, async (c) => {
      await run(c, c.params[0]!);
      site.redirect(c.res, back(c));
    });
  act("withdraw", (c, id) => store.wantedWithdraw(c.session, id));
  act("undo", (c, id) => store.wantedUndo(c.session, id));
  on("POST", `/files/(${UUID})/open-to-all`, async (c) => {
    const allow = field(c, "allow");
    if (allow !== "yes" && allow !== "no") throw new BadRequest("say yes or no");
    await store.wantedAllow(c.session, c.params[0]!, allow === "yes");
    site.redirect(c.res, `/files/${c.params[0]}`);
  });
}
