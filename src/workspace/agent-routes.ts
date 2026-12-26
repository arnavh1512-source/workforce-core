import { randomBytes } from "node:crypto";
import { BadRequest, first } from "../console/body.ts";
import { html, maskPhones } from "../console/html.ts";
import * as view from "./agent-pages.ts";
import { KindRefused } from "./file-kind.ts";
import * as fileView from "./file-pages.ts";
import { attachment, SLUG, uploadedName, UUID, type FileCtx, type FileSite } from "./file-routes.ts";
import { checkSection, isDoubtful, today } from "./file-check-pages.ts";
import { FileTooLarge } from "./files.ts";
import { MAX_BATCH_FILES } from "./limits.ts";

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
  WF186: [409, "That file is not waiting in your Inbox any more. Reload the page."],
  WF187: [409, "That suggestion is not waiting any more, or there is nothing to undo. Reload the page."],
  WF183: [409, "That question is not open any more. Reload the page."],
  WF196: [409, "Those files cannot be handed to that person: choose someone active, in a department, while files are waiting. Nothing was changed."],
  WF198: [403, "Press Show first. Nothing was changed."],
};

/** Why one file of several was not added, in words. */
function why(err: unknown): string {
  if (err instanceof KindRefused) return err.message;
  if (err instanceof FileTooLarge) return REFUSED.WF162![1];
  const code = (err as { code?: string }).code ?? "";
  if (code === "WF153") return "A file name is 1 to 200 characters, without line breaks, / or \\, and the file may not be empty.";
  const known = REFUSED[code];
  if (known) return known[1];
  const ref = randomBytes(4).toString("hex");
  console.error(`workspace upload error ${ref}: ${maskPhones(String((err as Error)?.stack ?? err)).slice(0, 2000)}`);
  return `Something went wrong (reference ${ref}). Try it again.`;
}

/** What a page says about the File Sorter. A switch that cannot be read counts as stopped (ADR-0051). */
export async function sorterNow(store: FileSite["store"], session: string): Promise<view.Sorter> {
  const stopped = await store.stopStatus(session).then((s) => s.stopped, () => true);
  return { stopped, running: await store.sorterRunning(session) };
}

export function agentRoutes(site: FileSite): void {
  const { files, store } = site;
  const on = (method: "GET" | "POST", path: string, handler: (c: FileCtx) => Promise<void>, upload?: number | "many") =>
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
  /**
   * Up to 50 files, each on its own: a bad one is refused with its reason and
   * the rest go on. One file alone is answered as before. `straight`: dropped on
   * a department's page, so the files go into that department, not to an Inbox.
   */
  const upload = async (c: FileCtx, department: string | null, straight = false) => {
    const find = c.url.searchParams.get("find") === "1";
    const to = c.url.searchParams.get("start") === "1" ? "/" : find ? "/find-money" : straight ? `/d/${department}` : department ? `/d/${department}/inbox` : "/drop";
    if (department) await store.inbox(c.session, department); // not my department: not found, before anything
    const results: view.Added[] = [];
    let unlisted = 0;
    let failure: unknown;
    await c.receive!(async (file) => {
      if (!file.fileName) return; // nothing was chosen
      if (results.length >= 2 * MAX_BATCH_FILES) return void unlisted++;
      const name = uploadedName(file.fileName);
      try {
        if (results.length >= MAX_BATCH_FILES) return void results.push({ name, refused: `Only ${MAX_BATCH_FILES} files can be added at once. Choose it again.`, look: null });
        if (!file.data) throw new FileTooLarge("a file is 20 MB at most");
        const id = straight ? await files.add(c.session, department!, name, file.data) : await files.addToInbox(c.session, department, name, file.data);
        // The file is in: nothing about its check may say otherwise.
        const checked = await files.checked(c.session, id, !straight).catch(() => null);
        results.push({ name, refused: null, look: checked && isDoubtful(checked.check, checked.alike) ? `/${straight ? "files" : "inbox"}/${id}` : null });
      } catch (err) {
        if ((err as { code?: string }).code === "WF150") throw err; // signed out meanwhile
        failure = err;
        results.push({ name, refused: why(err), look: null });
      }
    });
    if (!results.length) throw new BadRequest("choose a file");
    if (results.length === 1) {
      // WF153 means something more exact for a file than for a form.
      if ((failure as { code?: string })?.code === "WF153") return site.show(c, "Not done", html`<p class="warn">${why(failure)}</p><p><a href="${to}">Back</a></p>`, 400);
      if (failure) throw failure;
      // A file with a problem opens at what was found; any other goes back to the list.
      return site.redirect(c.res, results[0]!.look ? `${results[0]!.look}#check` : to);
    }
    await site.show(c, "Files added", view.addedPage(results, unlisted, to, to === "/" || find ? "Go on" : straight ? "Back to the department" : undefined));
  };
  /** Back to the page the button was on; only our own, never an address from outside. */
  const back = (c: FileCtx) => site.redirect(c.res, new RegExp(`^(/suggestions|/d/${SLUG})$`).test(field(c, "from")) ? field(c, "from") : "/suggestions");

  on("GET", `/drop`, async (c) => site.show(c, "Drop files here", view.inboxPage(c.me, await store.inbox(c.session), await sorterNow(store, c.session))));
  on("POST", `/drop`, (c) => upload(c, null), "many");
  on("GET", `/d/(${SLUG})/inbox`, async (c) => {
    const inbox = await store.inbox(c.session, c.params[0]!);
    await site.show(c, `${inbox.department!.name}: Inbox`, view.inboxPage(c.me, inbox, await sorterNow(store, c.session)));
  });
  on("POST", `/d/(${SLUG})/inbox`, (c) => upload(c, c.params[0]!), "many");
  on("POST", `/d/(${SLUG})/files`, (c) => upload(c, c.params[0]!, true), "many");

  on("GET", `/inbox/(${UUID})`, async (c) => {
    const item = await store.inboxItem(c.session, c.params[0]!);
    const preview = item.state === "waiting" && fileView.TEXT_KINDS.has(item.kind) ? fileView.textPreview((await files.openItem(c.session, item.id)).data) : null;
    const checked = item.state === "waiting" ? await files.checked(c.session, item.id, true) : null;
    await site.show(c, "Inbox file", view.itemPage(c.me, item, preview, await sorterNow(store, c.session), checked ? checkSection(checked.check, checked.alike, today()) : undefined));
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

  // Files left behind: the database asks for a company admin in every one of these.
  on("GET", `/left`, async (c) => site.show(c, "Files left behind", view.leftListPage(await store.leftList(c.session))));
  on("GET", `/left/(${UUID})`, async (c) => {
    const left = await store.leftPerson(c.session, c.params[0]!);
    const others = (await store.listUsers(c.session)).filter((u) => u.status === "active" && u.id !== left.person.id);
    await site.show(c, "Files left behind", view.leftPage(c.me, left, others));
  });
  on("GET", `/left/files/(${UUID})`, async (c) => {
    const f = await files.openLeft(c.session, c.params[0]!);
    site.bytes(c.res, { "Content-Type": "application/octet-stream", "Content-Disposition": attachment(f.name), "Content-Security-Policy": "default-src 'none'; sandbox" }, f.data);
  });
  on("POST", `/left/(${UUID})/show`, async (c) => {
    await store.leftShow(c.session, c.params[0]!);
    site.redirect(c.res, `/left/${c.params[0]}`);
  });
  on("POST", `/left/(${UUID})/handover`, async (c) => {
    const to = field(c, "to");
    if (!new RegExp(`^${UUID}$`).test(to)) throw new BadRequest("choose a person");
    await store.leftHandover(c.session, c.params[0]!, to);
    site.redirect(c.res, "/changes");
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
