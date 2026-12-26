import type { ServerResponse } from "node:http";
import { BadRequest, first, type Upload, UUID_PATTERN } from "../console/body.ts";
import { html, type Safe } from "../console/html.ts";
import * as view from "./file-pages.ts";
import { checkImage, KindRefused } from "./file-kind.ts";
import { FileTooLarge, type WorkspaceFiles } from "./files.ts";
import { checkSection, today } from "./file-check-pages.ts";
import { questionsFor } from "./file-questions.ts";
import { askList } from "./start-pages.ts";
import { panel } from "./agent-pages.ts";
import { agentRoutes, sorterNow } from "./agent-routes.ts";
import { courierRoutes } from "./courier-routes.ts";
import { tasksSection } from "./goal-pages.ts";
import { wantedParts, wantedRoutes } from "./wanted-routes.ts";
import { openSection } from "./wanted-pages.ts";
import { departmentLinks } from "./outcome-pages.ts";
import { summary } from "./courier-pages.ts";
import type { Receive } from "./server.ts";
import type { Me, WorkspaceStore } from "./store.ts";

/** The file pages of the workspace site (ADR-0043). Sign-in, origin and the form token are checked before these run. */
export type FileCtx = { res: ServerResponse; url: URL; params: string[]; me: Me; session: string; form: Map<string, string[]>; file?: Upload["file"]; receive?: Receive };
export type FileSite = {
  files: WorkspaceFiles;
  store: WorkspaceStore;
  /** `upload` is the most bytes a multipart body with one file may have, or "many" files read one by one. */
  on(method: "GET" | "POST", path: RegExp, handler: (c: FileCtx) => Promise<void>, upload?: number | "many"): void;
  show(c: FileCtx, title: string, body: Safe, status?: number): Promise<void>;
  redirect(res: ServerResponse, to: string): void;
  bytes(res: ServerResponse, headers: Record<string, string>, data: Buffer): void;
  notFound(res: ServerResponse): void;
};

export const UUID = UUID_PATTERN;
export const SLUG = "[a-z][a-z0-9_]{1,30}";

const REFUSED: Record<string, [status: number, text: string]> = {
  WF153: [400, "A file name is 1 to 200 characters, without line breaks, / or \\, and the file may not be empty."],
  WF157: [409, "Cannot undo: the file has changed since, or this change was already undone. Nothing was changed."],
  WF158: [409, "Nothing was done: nothing would change, or the file is in the bin. Reload the page."],
  WF160: [403, "You are not in that department. Sending a file to it comes with the Courier. Nothing was changed."],
  WF161: [409, "Your company has no space left for files. Nothing was added."],
  WF162: [413, "A file may be 20 MB at most."],
  WF163: [400, "The name must keep the ending that fits the file's kind, for example .pdf."],
  WF185: [409, "That file went back to the Inbox when the filing was undone. File it from there. Nothing was changed."],
  WF175: [409, "That copy went back with the Courier when its acceptance was undone. Accept the parcel again to have it. Nothing was changed."],
};

export const attachment = (name: string) =>
  `attachment; filename="${name.replace(/[^A-Za-z0-9 ._-]/g, "_")}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)}`;
/** Browsers write a quote or a line break in an uploaded file's name this way. */
export const uploadedName = (s: string) => s.replace(/%22/g, '"').replace(/%0D/g, "\r").replace(/%0A/g, "\n");
export const uuidOr = (s: string | null) => (s && new RegExp(`^${UUID}$`).test(s) ? s : null);

export function fileRoutes(site: FileSite): void {
  const { files } = site;
  courierRoutes(site);
  wantedRoutes(site);
  agentRoutes(site);
  /** A refusal is shown inside the site, with the way back. */
  const on = (method: "GET" | "POST", path: string, handler: (c: FileCtx) => Promise<void>) =>
    site.on(method, new RegExp(`^${path}$`), async (c) => {
      try {
        await handler(c);
      } catch (err) {
        const code = (err as { code?: string }).code ?? "";
        const refused = err instanceof KindRefused ? ([400, err.message] as const) : err instanceof FileTooLarge ? REFUSED.WF162 : REFUSED[code];
        if (!refused) throw err;
        // A move to a department one is not in: the Courier sends it there instead.
        const send = code === "WF160" && c.url.pathname.endsWith("/move") ? await files.info(c.session, c.params[0]!) : null;
        await site.show(c, "Not done", html`<p class="warn">${refused[1]}</p>${send ? html`<p><a href="/d/${send.department}/courier/send?file=${send.id}">Send it to another department with the Courier</a></p>` : ""}<p><a href="/">Back to your departments</a></p>`, refused[0]);
      }
    });

  on("GET", `/d/(${SLUG})`, async (c) => {
    const query = (c.url.searchParams.get("q") ?? "").slice(0, 200);
    const page = await files.list(c.session, c.params[0]!, query || null, uuidOr(c.url.searchParams.get("before")));
    // Under the department's page itself, not a search or an older page of files.
    let below, top;
    if (!query && !c.url.searchParams.has("before")) {
      const { counts, activity } = summary(await site.store.dashboard(c.session, c.params[0]!));
      const { waiting, permissions } = panel(c.me, await site.store.agentPanel(c.session, c.params[0]!), await site.store.suggestions(c.session, c.params[0]!), await sorterNow(site.store, c.session));
      const wanted = await wantedParts(site, c, c.params[0]!);
      top = html`${tasksSection(c.me, await site.store.goalTasks(c.session, c.params[0]!))}${wanted.incoming}`;
      below = html`${wanted.ask}<h2>Waiting</h2>${counts}${waiting}${activity}${permissions}`;
    }
    // Only the page that lists the newest files counts as having seen them.
    if (below) await site.store.filesSeen(c.session, c.params[0]!);
    const links = query || c.url.searchParams.has("before") ? undefined : departmentLinks(c.params[0]!, view.fileLinks(c.params[0]!, true));
    await site.show(c, page.department.name, view.departmentFilesPage(c.me, page, query, below, links, top, await files.problems(c.session, page.files.map((f) => f.id))));
  });
  on("GET", `/d/(${SLUG})/bin`, async (c) => {
    const page = await files.bin(c.session, c.params[0]!, uuidOr(c.url.searchParams.get("before")));
    await site.show(c, `${page.department.name}: bin`, view.binPage(c.me, page));
  });

  on("GET", `/files/(${UUID})`, async (c) => {
    const f = await files.info(c.session, c.params[0]!);
    const preview = f.state === "active" && view.TEXT_KINDS.has(f.kind) ? view.textPreview((await files.open(c.session, f.id)).data) : null;
    const open = c.me.isAdmin && f.state === "active" ? openSection(c.me, f.id, await site.store.wantedAllowed(c.session, f.id)) : undefined;
    const checked = f.state === "active" ? await files.checked(c.session, f.id) : null;
    const can = checked?.check?.columns ? questionsFor({ department: f.department, columns: checked.check.columns, period: checked.check.period }) : [];
    const ask = can.length ? html`<h2>Ask about it</h2>${askList(c.me, can.map((question) => ({ department: f.department, question })))}<p class="quiet-line">Each is a new request. <a href="/d/${f.department}/ask">Ask something else</a></p>` : undefined;
    await site.show(c, "File", view.filePage(c.me, f, preview, open, checked ? checkSection(checked.check, checked.alike, today()) : undefined, ask));
  });
  on("GET", `/files/(${UUID})/download`, async (c) => {
    const f = await files.open(c.session, c.params[0]!);
    site.bytes(c.res, { "Content-Type": "application/octet-stream", "Content-Disposition": attachment(f.name), "Content-Security-Policy": "default-src 'none'; sandbox" }, f.data);
  });
  on("GET", `/files/(${UUID})/image`, async (c) => {
    const f = await files.info(c.session, c.params[0]!);
    if (f.state !== "active" || !view.IMAGE_KINDS.has(f.kind)) return site.notFound(c.res);
    const content = await files.open(c.session, f.id);
    const type = checkImage(content.kind, content.data);
    if (!type) return site.notFound(c.res);
    site.bytes(c.res, { "Content-Type": type, "Content-Disposition": "inline", "Content-Security-Policy": "default-src 'none'; sandbox", "Cross-Origin-Resource-Policy": "same-origin" }, content.data);
  });
  on("GET", `/files/(${UUID})/history`, async (c) => {
    const before = c.url.searchParams.get("before");
    const h = await files.history(c.session, c.params[0]!, before && /^\d{1,15}$/.test(before) ? Number(before) : null);
    await site.show(c, "History", view.historyPage(c.me, h.file, h.changes));
  });

  const act = (what: string, run: (c: FileCtx, id: string) => Promise<unknown>) =>
    on("POST", `/files/(${UUID})/${what}`, async (c) => {
      const id = c.params[0]!;
      const to = await run(c, id);
      site.redirect(c.res, typeof to === "string" ? to : `/files/${id}`);
    });
  act("rename", async (c, id) => void (await files.rename(c.session, id, first(c.form, "name") ?? "")));
  // After a move or a removal the person may no longer see the file, so go back to where it was.
  act("move", async (c, id) => {
    const from = (await files.info(c.session, id)).department;
    await files.move(c.session, id, first(c.form, "department") ?? "");
    return `/d/${from}`;
  });
  act("duplicate", async (c, id) => `/files/${await files.duplicate(c.session, id)}`);
  act("remove", async (c, id) => {
    const from = (await files.info(c.session, id)).department;
    await files.remove(c.session, id);
    return `/d/${from}`;
  });
  on("POST", `/files/changes/(\\d{1,15})/undo`, async (c) => {
    await files.undo(c.session, Number(c.params[0]));
    // Back to the page the button was on; only our own two, never an address from outside.
    const from = first(c.form, "from") ?? "";
    site.redirect(c.res, new RegExp(`^(/d/${SLUG}/bin|/files/${UUID}/history)$`).test(from) ? from : "/");
  });
}
