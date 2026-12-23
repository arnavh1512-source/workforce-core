import { BadRequest, first } from "../console/body.ts";
import { html } from "../console/html.ts";
import { MAX_FEEDBACK, shareText } from "../feedback/mask.ts";
import { isTopic } from "../feedback/topics.ts";
import * as view from "./feedback-pages.ts";
import type { FileCtx, FileSite } from "./file-routes.ts";

/** Sending, answering and withdrawing feedback (ADR-0049). Sign-in, origin and the form token are checked before these run. */
export type FeedbackSite = Pick<FileSite, "store" | "on" | "show" | "redirect">;

const REFUSED: Record<string, [status: number, text: string]> = {
  WF153: [400, "Check what you entered: a rating of 1 to 5 and at most 2,000 characters."],
  WF200: [429, "That is a lot of feedback for one day. Try again tomorrow. Nothing was sent."],
  WF201: [409, "Nothing was done: it is already withdrawn or answered. Reload the page."],
};

export function feedbackRoutes(site: FeedbackSite): void {
  const { store } = site;
  const on = (method: "GET" | "POST", path: string, handler: (c: FileCtx) => Promise<void>) =>
    site.on(method, new RegExp(`^${path}$`), async (c) => {
      try {
        await handler(c);
      } catch (err) {
        const refused = REFUSED[(err as { code?: string }).code ?? ""];
        if (!refused) throw err;
        await site.show(c, "Not done", html`<p class="warn">${refused[1]}</p><p><a href="/feedback">Back to feedback</a></p>`, refused[0]);
      }
    });
  const typed = (c: FileCtx) => {
    const text = (first(c.form, "text") ?? "").replace(/\r\n?/g, "\n");
    if (text.length > MAX_FEEDBACK) throw Object.assign(new Error("too long"), { code: "WF153" });
    return { text, shared: shareText(text) };
  };
  const chosen = (c: FileCtx) => {
    const rating = first(c.form, "rating") ?? "", topic = first(c.form, "topic") ?? "";
    if (!/^[1-5]$/.test(rating) || !isTopic(topic)) throw new BadRequest("choose a rating and a topic");
    return { rating, topic };
  };
  const preview = (c: FileCtx, action: string, fields: Record<string, string>, t: { text: string; shared: string }, facts = html``) =>
    site.show(c, "Check before sending", view.previewPage(c.me, action, fields, t.shared, facts, t.shared !== t.text.trim()));

  on("GET", "/feedback", async (c) => {
    const done = c.url.searchParams.has("sent") ? html`<p class="ok">Sent. Thank you.</p>` : c.url.searchParams.has("withdrawn") ? html`<p class="ok">Withdrawn.</p>` : undefined;
    const company = c.me.isAdmin ? await store.companyFeedback(c.session) : null;
    await site.show(c, "Give feedback", view.feedbackPage(c.me, await store.myFeedback(c.session), company, done));
  });
  on("POST", "/feedback/preview", async (c) => {
    const { rating, topic } = chosen(c);
    await preview(c, "/feedback/send", { rating, topic }, typed(c), view.facts(c.me, rating, topic));
  });
  on("POST", "/feedback/send", async (c) => {
    const { rating, topic } = chosen(c);
    const t = typed(c);
    // Only what was shown is sent: anything else is shown first.
    if (t.shared !== t.text) return preview(c, "/feedback/send", { rating, topic }, t, view.facts(c.me, rating, topic));
    await store.sendFeedback(c.session, Number(rating), topic, t.shared);
    site.redirect(c.res, "/feedback?sent=1");
  });
  on("POST", "/feedback/(\\d{1,15})/answer", async (c) => {
    await preview(c, `/feedback/${c.params[0]!}/answer-send`, {}, typed(c));
  });
  on("POST", "/feedback/(\\d{1,15})/answer-send", async (c) => {
    const t = typed(c);
    if (t.shared !== t.text) return preview(c, `/feedback/${c.params[0]!}/answer-send`, {}, t);
    await store.answerFeedback(c.session, Number(c.params[0]), t.shared);
    site.redirect(c.res, "/feedback?sent=1");
  });
  on("POST", "/feedback/(\\d{1,15})/withdraw", async (c) => {
    await store.withdrawFeedback(c.session, Number(c.params[0]));
    site.redirect(c.res, "/feedback?withdrawn=1");
  });
}
