import { BadRequest, first } from "../console/body.ts";
import { html } from "../console/html.ts";
import * as view from "./agent-pages.ts";
import { KindRefused } from "./file-kind.ts";
import * as fileView from "./file-pages.ts";
import { attachment, SLUG, UPLOAD_LIMIT, uploadedName, UUID, type FileCtx, type FileSite } from "./file-routes.ts";
import { FileTooLarge } from "./files.ts";

/** The Inbox, suggestions, questions and agent settings (ADR-0048). Sign-in, origin and the form token are checked before these run. */
const REFUSED: Record<string, [status: number, text: string]> = {
  WF153: [400, "Check what you entered: nothing was changed."],
  WF157: [409, "Cannot undo: the file has changed since. Nothing was changed."],
  WF158: [409, "Nothing was done: nothing would change. Reload the page."],
  WF160: [403, "You are not in that department (or not in any yet: ask a company admin to add you). Nothing was changed."],
  WF161: [409, "Your company has no space left for files. Nothing was added."],
  WF162: [413, "A file may be 20 MB at most."],
  WF163: [400, "The name must keep the ending that fits the file's kind, for example .pdf."],
  WF172: [409, "500 parcels are already waiting for that department. Nothing was sent; the file is still in your Inbox."],
  WF173: [409, "Cannot undo: the other department has already answered the parcel. Nothing was changed."],
  WF180: [409, "That file is not waiting in your Inbox any more. Reload the page."],
  WF181: [409, "That suggestion is not waiting any more, or there is nothing to undo. Reload the page."],
  WF183: [409, "That question is not open any more. Reload the page."],
};

export function agentRoutes(site: FileSite): void {
  const { files, store } = site;
  const on = (method: "GET" | "POST", path: string, handler: (c: FileCtx) => Promise<void>, upload?: number) =>
    site.on(method, new RegExp(`^${path}$`), async (c) => {
      try {
        await handler(c);
      } catch (err) {
        const code = (err as { code?: string }).code ?? "";
        const refused = err instanceof KindRefused ? ([400, err.message] as const) : err instanceof FileTooLarge ? REFUSED.WF162 : REFUSED[code];
        if (!refused) throw err;
        await site.show(c, "Not done", html`<p class="warn">${refused[1]}</p><p><a href="/">Back to Home</a></p>`, refused[0]);
      }
    }, upload);
  const field = (c: FileCtx, what: string) => first(c.form, what) ?? "";
  const upload = async (c: FileCtx, department: string | null) => {
    if (!c.file || !c.file.fileName) throw new BadRequest("choose a file");
    await files.addToInbox(c.session, department, uploadedName(c.file.fileName), c.file.data);
  };
  /** Back to the page the button was on; only our own, never an address from outside. */
  const back = (c: FileCtx) => site.redirect(c.res, new RegExp(`^(/suggestions|/d/${SLUG})$`).test(field(c, "from")) ? field(c, "from") : "/suggestions");

  on("GET", `/drop`, async (c) => site.show(c, "Drop files here", view.inboxPage(c.me, await store.inbox(c.session))));
  on("POST", `/drop`, async (c) => {
    await upload(c, null);
    site.redirect(c.res, "/drop");
  }, UPLOAD_LIMIT);
  on("GET", `/d/(${SLUG})/inbox`, async (c) => {
    const inbox = await store.inbox(c.session, c.params[0]!);
    await site.show(c, `${inbox.department!.name}: Inbox`, view.inboxPage(c.me, inbox));
  });
  on("POST", `/d/(${SLUG})/inbox`, async (c) => {
    await upload(c, c.params[0]!);
    site.redirect(c.res, `/d/${c.params[0]}/inbox`);
  }, UPLOAD_LIMIT);

  on("GET", `/inbox/(${UUID})`, async (c) => {
    const item = await store.inboxItem(c.session, c.params[0]!);
    const preview = item.state === "waiting" && fileView.TEXT_KINDS.has(item.kind) ? fileView.textPreview((await files.openItem(c.session, item.id)).data) : null;
    await site.show(c, "Inbox file", view.itemPage(c.me, item, preview));
  });
  on("GET", `/inbox/(${UUID})/download`, async (c) => {
    const f = await files.openItem(c.session, c.params[0]!);
    site.bytes(c.res, { "Content-Type": "application/octet-stream", "Content-Disposition": attachment(f.name), "Content-Security-Policy": "default-src 'none'; sandbox" }, f.data);
  });
  on("POST", `/inbox/(${UUID})/place`, async (c) => {
    site.redirect(c.res, `/files/${await store.inboxPlace(c.session, c.params[0]!, field(c, "department"), field(c, "name") || null)}`);
  });
  on("POST", `/inbox/(${UUID})/remove`, async (c) => {
    await store.inboxRemove(c.session, c.params[0]!);
    site.redirect(c.res, "/drop");
  });
  on("POST", `/inbox/(${UUID})/restore`, async (c) => {
    await store.inboxRestore(c.session, c.params[0]!);
    site.redirect(c.res, `/inbox/${c.params[0]}`);
  });

  on("GET", `/suggestions`, async (c) => site.show(c, "Suggestions", view.suggestionsPage(c.me, await store.suggestions(c.session))));
  for (const [what, run] of [["accept", store.acceptSuggestion], ["decline", store.declineSuggestion], ["undo", store.undoSuggestion]] as const) {
    on("POST", `/suggestions/(${UUID})/${what}`, async (c) => {
      await run(c.session, c.params[0]!);
      back(c);
    });
  }

  on("GET", `/questions`, async (c) => site.show(c, "Questions", view.questionsPage(c.me, await store.questions(c.session))));
  const question = (what: string, run: (c: FileCtx, id: string) => Promise<unknown>) =>
    on("POST", `/questions/(${UUID})/${what}`, async (c) => {
      await run(c, c.params[0]!);
      site.redirect(c.res, "/questions");
    });
  question("answer", (c, id) => store.answerQuestion(c.session, id, field(c, "answer")));
  question("later", (c, id) => store.questionLater(c.session, id));
  question("not-needed", (c, id) => store.questionNotNeeded(c.session, id));

  on("POST", `/d/(${SLUG})/agents/filing`, async (c) => {
    const to = field(c, "on");
    if (to !== "yes" && to !== "no") throw new BadRequest("say yes or no");
    await store.setFiling(c.session, c.params[0]!, to === "yes");
    site.redirect(c.res, `/d/${c.params[0]}`);
  });
  on("POST", `/d/(${SLUG})/agents/question-limit`, async (c) => {
    const limit = field(c, "limit");
    if (!/^\d{1,3}$/.test(limit)) throw new BadRequest("a number");
    await store.setQuestionLimit(c.session, c.params[0]!, Number(limit));
    site.redirect(c.res, `/d/${c.params[0]}`);
  });
}
