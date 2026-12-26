import type { ServerResponse } from "node:http";
import { BadRequest, first } from "../console/body.ts";
import { csrfField, html, type Safe } from "../console/html.ts";
import { checkExport } from "./export/check.ts";
import { draftText, masked, toDocument, type ResultData } from "./export/document.ts";
import { docx } from "./export/docx.ts";
import { pdf, pdfCan } from "./export/pdf.ts";
import { xlsx } from "./export/xlsx.ts";
import { attachment, SLUG, UUID, uuidOr } from "./file-routes.ts";
import type { WorkspaceFiles } from "./files.ts";
import * as view from "./outcome-pages.ts";
import { changesSection } from "./change-pages.ts";
import { worthSection } from "./worth-pages.ts";
import type { Tool } from "../connectors/types.ts";
import { WORDS } from "./guide-words.ts";
import { examplesFor, pick, WEEKLY } from "./file-questions.ts";
import { askList } from "./start-pages.ts";
import type { Me, Result, WorkspaceStore } from "./store.ts";

/** The Outcome pages (ADR-0055). Sign-in, origin and the form token are checked before these run; the database decides who sees what. */
export type OutcomeCtx = { res: ServerResponse; url: URL; params: string[]; me: Me; session: string; form: Map<string, string[]> };
export type OutcomeSite = {
  store: WorkspaceStore;
  /** For the names of what may be changed (ADR-0070). */
  tools: readonly Tool[];
  /** The addresses of the checked free tools, shown as links (ADR-0072). */
  sites: ReadonlySet<string>;
  /** Without it (no master key) results can be downloaded but not put into the files. */
  files: WorkspaceFiles | null;
  /** The money lines (ADR-0059): before asking, and on a result. */
  before(session: string, department: string): Promise<Safe>;
  after(session: string, result: string): Promise<Safe>;
  /** What was kept from a reply to this result (ADR-0077); "" when nothing was. */
  kept(session: string, me: Me, result: string): Promise<Safe | "">;
  /** The kind of business the company's admin chose, if any (ADR-0075). */
  kind?(session: string): Promise<string | null>;
  on(method: "GET" | "POST", path: RegExp, handler: (c: OutcomeCtx) => Promise<void>): void;
  show(c: OutcomeCtx, title: string, body: Safe, status?: number): Promise<void>;
  redirect(res: ServerResponse, to: string): void;
  bytes(res: ServerResponse, headers: Record<string, string>, data: Buffer): void;
  notFound(res: ServerResponse): void;
};

const REFUSED: Record<string, [status: number, text: string]> = {
  WF153: [400, "Check what you entered: something is missing or too long."],
  WF160: [403, "You are not in that department, so nothing was put into its files."],
  WF161: [409, "Your company has no space left for files. Nothing was added."],
  WF252: [409, "That is not possible for this result as it stands. Reload the page. Nothing was changed."],
  WF253: [409, "This cannot be undone: a later step came after it, or it was undone already."],
  WF254: [409, "Too many requests are open for that department. Cancel one first."],
  WF304: [429, "You have asked a hundred times in the last 24 hours. Ask again tomorrow. Nothing was asked."],
  WF258: [400, "Choose a department, not Outcome."],
  WF259: [409, "That request is not open any more. Reload the page."],
  export_differs: [500, "The file did not come out the same as the result, so it was not given to you. Copy the text instead, or try another kind of file."],
};
const TYPES = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
} as const;
type Format = keyof typeof TYPES;
const day = (s: string | null) => (s && /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s)) && new Date(s).toISOString().startsWith(s) ? s : null);

/** The result as a file, or null where that format cannot hold it. One that reads back differently is not given (ADR-0092). */
export function made(r: ResultData & { id: string }, format: string, writers = { pdf, docx, xlsx }): { name: string; data: Buffer; format: Format } | null {
  const doc = toDocument(r);
  if (format !== "pdf" && format !== "docx" && format !== "xlsx") return null;
  if ((format === "pdf" && !pdfCan(doc)) || (format === "xlsx" && !r.table)) return null;
  const data = writers[format](doc);
  const why = checkExport(doc, format, data);
  if (why) {
    console.error(`workspace: a download was refused, result ${r.id} as ${format}: ${why}`);
    throw Object.assign(new Error("the file differs from the result"), { code: "export_differs" });
  }
  // Cut between letters: half an emoji cannot be written into a file name.
  const stem = [...doc.title.replace(/[/\\\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim()].slice(0, 150).join("") || "result";
  return { name: `${stem}.${format}`, data, format };
}

export function outcomeRoutes(site: OutcomeSite): void {
  const { store } = site;
  const on = (method: "GET" | "POST", path: string, handler: (c: OutcomeCtx) => Promise<void>) =>
    site.on(method, new RegExp(`^${path}$`), async (c) => {
      try {
        await handler(c);
      } catch (err) {
        const refused = REFUSED[(err as { code?: string }).code ?? ""];
        if (!refused) throw err;
        await site.show(c, "Not done", html`<p class="warn">${refused[1]}</p><p><a href="/outcome">Back to Outcome</a></p>`, refused[0]);
      }
    });
  const field = (c: OutcomeCtx, what: string) => first(c.form, what) ?? "";

  // The Outcome department has no files of its own: its page is this one.
  on("GET", "/d/outcome", async (c) => site.redirect(c.res, "/outcome"));
  on("GET", "/outcome", async (c) => {
    const q = (k: string) => c.url.searchParams.get(k);
    const department = q("department");
    const kind = q("kind");
    const filter = {
      department: department && new RegExp(`^${SLUG}$`).test(department) ? department : null,
      kind: kind === "report" || kind === "list" || kind === "text" ? kind : null,
      q: (q("q") ?? "").replaceAll("\u0000", "").slice(0, 200) || null,
      from: day(q("from")), to: day(q("to")), before: uuidOr(q("before")),
    };
    await site.show(c, "Outcome", view.outcomePage(c.me, await store.outcome(c.session, filter), filter));
  });

  const R = `/outcome/results/(${UUID})`;
  /** Found good, by an admin, in a department with no regular work yet: the same thing every Monday, with one press. */
  const weeklyOffer = async (c: OutcomeCtx, r: Result): Promise<Safe | ""> => {
    const question = Object.hasOwn(WEEKLY, r.department) ? WEEKLY[r.department]! : null;
    if (!question || !c.me.isAdmin || r.practice || r.status !== "accepted" || (await store.schedules(c.session)).some((s) => s.department === r.department)) return "";
    return html`<section class="further"><h2>Want this every Monday?</h2><p>${question}</p><form method="post" action="/d/${r.department}/regular">${csrfField(c.me.csrf)}<input type="hidden" name="question" value="${question}"><input type="hidden" name="when" value="week:1"><button>Yes, every Monday</button></form>
      <p class="quiet-line">Each one costs about as much as asking once. You can stop it any time under Ask for work.</p></section>`;
  };
  const open = async (c: OutcomeCtx, notice?: Safe, status?: number) => {
    const r = await store.result(c.session, c.params[0]!);
    const kept = await site.kept(c.session, c.me, r.id);
    if (kept) notice = html`${notice ?? ""}${kept}`;
    // The page says "made without real AI" in a banner of its own; copies and downloads carry it in the title.
    await site.show(c, toDocument({ ...r, standIn: false }).title, view.resultPage(c.me, r, !!site.files, notice, await site.after(c.session, r.id), changesSection(c.me, r.id, await store.resultChanges(c.session, r.id), site.tools), worthSection(c.me, r.id, await store.worthOf(c.session, r.id)), site.sites, await weeklyOffer(c, r)), status);
  };
  on("GET", R, (c) => open(c));
  on("GET", `${R}/evidence/(\\d{1,4})`, async (c) => {
    await site.show(c, "Evidence", view.evidencePage(c.params[0]!, await store.resultEvidence(c.session, c.params[0]!, Number(c.params[1]))));
  });
  on("GET", `${R}/copy`, async (c) => {
    await site.show(c, "Copy", view.copyPage(await store.result(c.session, c.params[0]!)));
  });
  on("GET", `${R}/(pdf|docx|xlsx)`, async (c) => {
    const file = made(await store.result(c.session, c.params[0]!), c.params[1]!);
    if (!file) return site.notFound(c.res);
    site.bytes(c.res, { "Content-Type": TYPES[file.format], "Content-Disposition": attachment(file.name), "Content-Security-Policy": "default-src 'none'; sandbox" }, file.data);
  });

  const act = (what: string, run: (c: OutcomeCtx, id: string) => Promise<unknown>) =>
    on("POST", `${R}/${what}`, async (c) => {
      const to = await run(c, c.params[0]!);
      site.redirect(c.res, typeof to === "string" ? to : `/outcome/results/${c.params[0]}`);
    });
  // Yes or no to prepared changes; apart from the decision about the result itself.
  on("POST", `${R}/changes`, async (c) => {
    // First what this person may see of this result: anyone else gets "not found".
    const mine = await store.resultChanges(c.session, c.params[0]!);
    if (!c.me.isAdmin) throw Object.assign(new Error("admins only"), { code: "WF152" });
    const answer = field(c, "answer");
    if (answer !== "yes" && answer !== "no") throw new BadRequest("yes or no");
    const ticked = [...new Set(c.form.get("change") ?? [])];
    if (!ticked.length) return open(c, html`<p class="warn">Tick at least one.</p>`, 400);
    if (ticked.some((id) => !mine.some((m) => m.id === id))) return site.notFound(c.res);
    // One that failed can be tried again, but there is nothing to say no to.
    const ids = answer === "yes" ? ticked : ticked.filter((id) => mine.find((m) => m.id === id)!.state !== "failed");
    if (ids.length) await store.changeDecide(c.session, ids, answer === "yes");
    site.redirect(c.res, `/outcome/results/${c.params[0]}#changes`);
  });
  act("accept", async (c, id) => void (await store.resultAccept(c.session, id)));
  act("not-right", async (c, id) => void (await store.resultNotRight(c.session, id, field(c, "reason"))));
  act("change", async (c, id) => {
    const r = await store.result(c.session, id);
    // Only what the person really changed: a box left as it was shown is not an edit.
    const changed = (name: string, now: string) => {
      const sent = first(c.form, name)?.replaceAll("\r\n", "\n").trim();
      return sent && sent !== masked(now).replaceAll("\r\n", "\n").trim() ? sent : null;
    };
    await store.resultChange(c.session, id,
      changed("answer", r.edited?.answer ?? r.answer),
      changed("nextStep", r.edited?.nextStep ?? r.nextStep),
      r.kind === "text" ? changed("text", draftText(r)) : null);
  });
  act("ask", async (c, id) => {
    await store.resultAsk(c.session, id, field(c, "question"));
    // A reply that was kept is shown where it can be taken back.
    return (await site.kept(c.session, c.me, id)) ? `/outcome/results/${id}` : "/outcome#asked";
  });
  act("keep", async (c, id) => {
    const r = await store.result(c.session, id);
    // Department files are read by the whole department; an admins-only result stays out of them.
    if (!site.files || r.adminsOnly || r.practice) throw Object.assign(new Error("not kept"), { code: "WF252" });
    const file = made(r, field(c, "format"));
    if (!file) throw new BadRequest("choose a format");
    const kept = await site.files.add(c.session, r.department, file.name, file.data);
    await store.resultTaken(c.session, id, "saved");
    return field(c, "then") === "send" ? `/d/${r.department}/courier/send?file=${kept}` : `/files/${kept}`;
  });
  on("POST", `/outcome/changes/(\\d{1,15})/undo`, async (c) => {
    site.redirect(c.res, `/outcome/results/${await store.resultUndo(c.session, Number(c.params[0]))}`);
  });

  const askPage = async (c: OutcomeCtx) => {
    const slug = c.params[0]!;
    const department = await store.department(c.session, slug);
    const [page, regular] = [await store.outcome(c.session, { department: slug }), await store.schedules(c.session)];
    // "Try this" (ADR-0061): a number picks one of our own examples; nothing from the address is put into the box.
    const n = c.url.searchParams.get("try");
    // The kind of business the admin chose has its own questions (ADR-0075).
    const examples = examplesFor(site.kind ? await site.kind(c.session) : null, slug);
    const can = site.files ? pick(await site.files.tables(c.session, slug), 3) : [];
    const filled = n && /^[123]$/.test(n) ? examples[Number(n) - 1] ?? "" : "";
    await site.show(c, `${department.name}: ask for work`, view.askPage(c.me, department, page.asks, regular.filter((s) => s.department === slug), filled ? html`<p class="note">${WORDS.tried}</p>` : undefined, await site.before(c.session, slug), filled, examples, can.length ? html`<h2>Your files can answer these</h2>${askList(c.me, can)}` : ""));
  };
  on("GET", `/d/(${SLUG})/ask`, askPage);
  on("POST", `/d/(${SLUG})/ask`, async (c) => {
    await store.askRole(c.session, c.params[0]!, field(c, "question"));
    site.redirect(c.res, field(c, "then") === "start" ? "/" : `/d/${c.params[0]}/ask`);
  });
  on("POST", "/ask", async (c) => {
    // From the desk of somebody who is no admin: one of their departments.
    if (c.form.has("department")) await store.askRole(c.session, field(c, "department"), field(c, "question"));
    else await store.askAdvisor(c.session, field(c, "question"));
    site.redirect(c.res, field(c, "then") === "start" ? "/" : "/outcome#asked");
  });
  on("POST", `/d/(${SLUG})/regular`, async (c) => {
    const when = /^(day|week|month):(\d{1,2})$/.exec(field(c, "when"));
    if (!when) throw new BadRequest("choose a day");
    await store.scheduleSet(c.session, c.params[0]!, field(c, "question"), when[1]!, Number(when[2]));
    site.redirect(c.res, `/d/${c.params[0]}/ask`);
  });
  on("POST", `/outcome/asks/(${UUID})/cancel`, async (c) => {
    await store.askCancel(c.session, c.params[0]!);
    site.redirect(c.res, "/outcome");
  });
  on("POST", `/outcome/regular/(${UUID})/end`, async (c) => {
    await store.scheduleEnd(c.session, c.params[0]!);
    const slug = field(c, "department");
    site.redirect(c.res, new RegExp(`^${SLUG}$`).test(slug) ? `/d/${slug}/ask` : "/outcome");
  });
}
