import { BadRequest, first } from "../console/body.ts";
import { html } from "../console/html.ts";
import * as view from "./courier-pages.ts";
import * as fileView from "./file-pages.ts";
import { wantedParts } from "./wanted-routes.ts";
import { attachment, SLUG, UUID, uuidOr, type FileCtx, type FileSite } from "./file-routes.ts";
import { checkImage } from "./file-kind.ts";

/** The Courier's pages (ADR-0047). Sign-in, origin and the form token are checked before these run. */
const REFUSED: Record<string, [status: number, text: string]> = {
  WF153: [400, "Check what you entered: a title is one line of 1 to 200 characters, a note or answer 2,000 at most, a reason 1 to 500, and you send to another department."],
  WF158: [409, "Nothing was done: the file is in the bin. Reload the page."],
  WF160: [403, "Your side of this parcel cannot do that. Nothing was changed."],
  WF170: [409, "This parcel is not waiting any more: someone was quicker. Nothing was changed. Reload the page."],
  WF171: [409, "The sender withdrew this parcel. Nothing was changed."],
  WF172: [409, "500 parcels are already waiting for that department. Nothing was sent or changed."],
  WF173: [409, "Cannot undo: the copy or the parcel has changed since, the sender has sent it again, or this step has no undo. Nothing was changed."],
  WF260: [429, "You have sent 50 requests in the last 24 hours. Send the rest later. Nothing was sent."],
};

export function courierRoutes(site: FileSite): void {
  const { files, store } = site;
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

  on("GET", `/d/(${SLUG})/courier`, async (c) => {
    const box = c.url.searchParams.get("box") === "sent" ? "sent" : "inbox";
    const list = await store.courier(c.session, c.params[0]!, box, uuidOr(c.url.searchParams.get("before")));
    // On the inbox's first page: what is asked of this department, and asking (ADR-0074).
    const wanted = box === "inbox" && !c.url.searchParams.has("before") ? await wantedParts(site, c, c.params[0]!) : null;
    await site.show(c, `${list.department.name}: Courier`, view.courierPage(list, box, wanted?.incoming, wanted?.ask));
  });
  on("GET", `/d/(${SLUG})/courier/send`, async (c) => {
    const slug = c.params[0]!;
    const { department, targets } = await store.parcelTargets(c.session, slug);
    const id = uuidOr(c.url.searchParams.get("file"));
    const only = id ? await files.info(c.session, id) : null;
    // A file of another department is not offered from here.
    if (only && (only.department !== slug || only.state !== "active")) return site.notFound(c.res);
    const list = only ? [] : (await files.list(c.session, slug)).files;
    await site.show(c, `${department.name}: send`, view.sendPage(c.me, department, targets, list, only));
  });
  on("POST", `/d/(${SLUG})/courier/file`, async (c) => {
    const file = uuidOr(field(c, "file"));
    if (!file) throw new BadRequest("choose a file");
    // The file must be of the department the form was for.
    if ((await files.info(c.session, file)).department !== c.params[0]) return site.notFound(c.res);
    site.redirect(c.res, `/parcels/${await store.sendFile(c.session, file, field(c, "to"), field(c, "note"))}`);
  });
  on("POST", `/d/(${SLUG})/courier/request`, async (c) => {
    site.redirect(c.res, `/parcels/${await store.sendRequest(c.session, c.params[0]!, field(c, "to"), field(c, "title"), field(c, "note"))}`);
  });

  on("GET", `/parcels/(${UUID})`, async (c) => {
    const p = await store.parcel(c.session, c.params[0]!);
    const shown = p.receiver && p.file && (p.status === "new" || p.status === "accepted") && fileView.TEXT_KINDS.has(p.file.kind);
    const preview = shown ? fileView.textPreview((await files.openParcel(c.session, p.id)).data) : null;
    await site.show(c, "Parcel", view.parcelPage(c.me, p, preview));
  });
  on("GET", `/parcels/(${UUID})/download`, async (c) => {
    const f = await files.openParcel(c.session, c.params[0]!);
    site.bytes(c.res, { "Content-Type": "application/octet-stream", "Content-Disposition": attachment(f.name), "Content-Security-Policy": "default-src 'none'; sandbox" }, f.data);
  });
  on("GET", `/parcels/(${UUID})/image`, async (c) => {
    const p = await store.parcel(c.session, c.params[0]!);
    if (!p.file || !fileView.IMAGE_KINDS.has(p.file.kind)) return site.notFound(c.res);
    const content = await files.openParcel(c.session, p.id);
    const type = checkImage(content.kind, content.data);
    if (!type) return site.notFound(c.res);
    site.bytes(c.res, { "Content-Type": type, "Content-Disposition": "inline", "Content-Security-Policy": "default-src 'none'; sandbox", "Cross-Origin-Resource-Policy": "same-origin" }, content.data);
  });

  const act = (what: string, run: (c: FileCtx, id: string) => Promise<unknown>) =>
    on("POST", `/parcels/(${UUID})/${what}`, async (c) => {
      await run(c, c.params[0]!);
      site.redirect(c.res, `/parcels/${c.params[0]}`);
    });
  act("accept", (c, id) => store.acceptParcel(c.session, id, field(c, "answer") || null));
  act("return", (c, id) => store.returnParcel(c.session, id, field(c, "reason")));
  act("withdraw", (c, id) => store.withdrawParcel(c.session, id));
  on("POST", `/parcels/changes/(\\d{1,15})/undo`, async (c) => {
    await store.undoParcel(c.session, Number(c.params[0]));
    const parcel = uuidOr(field(c, "parcel"));
    site.redirect(c.res, parcel ? `/parcels/${parcel}` : "/");
  });
}
