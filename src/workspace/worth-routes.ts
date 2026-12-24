import { BadRequest, first } from "../console/body.ts";
import { html } from "../console/html.ts";
import { shareText } from "../feedback/mask.ts";
import { UUID } from "./file-routes.ts";
import type { OutcomeCtx, OutcomeSite } from "./outcome-routes.ts";
import { MAX_SENTENCE, sharePreview, TIMES, typedPaise, worthForm, worthPage, type Typed } from "./worth-pages.ts";

/** "What was it worth" (ADR-0071). Sign-in, origin and the form token are checked before these run; the database decides who sees what. */
export type WorthSite = Pick<OutcomeSite, "store" | "on" | "show" | "redirect">;

const REFUSED: Record<string, [status: number, text: string]> = {
  WF153: [400, "Say how long it would have taken. For money, say the amount and how you know."],
  WF304: [429, "That was changed very often already. Leave it as it is. Nothing was saved."],
  WF158: [409, "Nothing was done: it is not there to change any more. Reload the page."],
  WF252: [409, "Nothing is asked about this result. Nothing was saved."],
};
const refusal = (code: string) => Object.assign(new Error("refused"), { code });

export function worthRoutes(site: WorthSite): void {
  const { store } = site;
  const on = (method: "GET" | "POST", path: string, handler: (c: OutcomeCtx) => Promise<void>) =>
    site.on(method, new RegExp(`^${path}$`), async (c) => {
      try {
        await handler(c);
      } catch (err) {
        const why = REFUSED[(err as { code?: string }).code ?? ""];
        if (!why) throw err;
        await site.show(c, "Not done", html`<p class="warn">${why[1]}</p><p><a href="/worth">What it was worth</a></p>`, why[0]);
      }
    });
  const field = (c: OutcomeCtx, what: string) => (first(c.form, what) ?? "").trim();
  const admin = (c: OutcomeCtx) => {
    // The database refuses anyone else too; this is so that they are told so whatever they sent.
    if (!c.me.isAdmin) throw refusal("WF152");
  };
  const R = `/outcome/results/(${UUID})/worth`;

  on("POST", R, async (c) => {
    const id = c.params[0]!;
    // First whether this person may see the result: anyone else gets "not found", whatever they typed.
    const now = await store.worthOf(c.session, id);
    if (!now.ask) throw refusal("WF252");
    const typed: Typed = { minutes: field(c, "minutes"), kind: field(c, "kind"), amount: field(c, "amount"), how: field(c, "how") };
    const again = (text: string) => site.show(c, "Not saved", html`<p class="warn">${text}</p>${worthForm(c.me, id, typed)}<p><a href="/outcome/results/${id}">Back to the result</a></p>`, 400);
    const minutes = TIMES.find(([v]) => String(v) === typed.minutes)?.[0];
    const paise = typed.amount ? typedPaise(typed.amount) : null;
    if (typed.amount && paise === null) return again("Write the amount in rupees, like 1500 or 1,500.50. It must be more than 0 and under 1,00,00,000.");
    const kind = paise !== null && (typed.kind === "saved" || typed.kind === "earned") ? typed.kind : null;
    const how = paise !== null ? typed.how : null;
    if (minutes === undefined || (paise !== null && (!kind || [...how!].length < 3 || [...how!].length > 300)) || (paise === null && typed.how)) return again(REFUSED.WF153![1]);
    await store.worthSet(c.session, id, minutes, paise, kind, how);
    site.redirect(c.res, `/outcome/results/${id}#worth`);
  });
  on("POST", `${R}/remove`, async (c) => {
    await store.worthRemove(c.session, c.params[0]!);
    site.redirect(c.res, `/outcome/results/${c.params[0]}#worth`);
  });

  on("GET", "/worth", async (c) => {
    await site.show(c, "What it was worth", worthPage(c.me, await store.worth(c.session)));
  });
  on("POST", `/worth/(${UUID})/confirm`, async (c) => {
    admin(c);
    const answer = field(c, "answer");
    if (answer !== "yes" && answer !== "no") throw new BadRequest("yes or no");
    await store.worthConfirm(c.session, c.params[0]!, answer === "yes");
    site.redirect(c.res, "/worth");
  });

  /** What was chosen, with the sentence masked as feedback is (ADR-0049); null once the person has been told why not. */
  const chosen = async (c: OutcomeCtx) => {
    admin(c);
    const text = (first(c.form, "text") ?? "").replace(/\r\n?/g, "\n");
    const refuse = async (why: string) => {
      await site.show(c, "What it was worth", worthPage(c.me, await store.worth(c.session), html`<p class="warn">${why} Nothing was changed.</p>`), 400);
      return null;
    };
    if (field(c, "totals") !== "yes") return refuse("To share, tick “Share our totals”.");
    // Longer than the box allows is not looked at.
    const quote = text.length > 4 * MAX_SENTENCE ? null : shareText(text);
    const length = quote === null ? Infinity : [...quote].length;
    if (quote === null || length > MAX_SENTENCE || (length > 0 && length < 3)) return refuse(`The sentence needs 3 to ${MAX_SENTENCE} characters, or leave it empty.`);
    return { text, quote, mayName: field(c, "name") === "yes" };
  };
  const preview = async (c: OutcomeCtx, s: { text: string; quote: string; mayName: boolean }) =>
    site.show(c, "Check before sharing", sharePreview(c.me, await store.worth(c.session), s.mayName, s.quote, s.quote !== s.text.trim()));
  on("POST", "/worth/share/preview", async (c) => {
    const s = await chosen(c);
    if (s) await preview(c, s);
  });
  on("POST", "/worth/share", async (c) => {
    const s = await chosen(c);
    if (!s) return;
    // Only what was shown is saved: anything else is shown first.
    if (s.quote !== s.text) return preview(c, s);
    await store.worthShare(c.session, true, s.mayName, s.quote || null);
    site.redirect(c.res, "/worth#sharing");
  });
  on("POST", "/worth/share/stop", async (c) => {
    admin(c);
    await store.worthShare(c.session, false, false, null);
    site.redirect(c.res, "/worth#sharing");
  });
}
