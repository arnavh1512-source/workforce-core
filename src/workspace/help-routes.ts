import { readFileSync } from "node:fs";
import type { ServerResponse } from "node:http";
import { BadRequest, first } from "../console/body.ts";
import { html, type Safe } from "../console/html.ts";
import { decide, helpText, isSeverity, MAX_HELP, safePage } from "../help/agent.ts";
import { MAX_ATTACHMENT, sealAttachment } from "../help/attachment.ts";
import { fileKind, KindRefused } from "./file-kind.ts";
import type { FileCtx } from "./file-routes.ts";
import * as view from "./help-pages.ts";
import type { WorkspaceStore } from "./store.ts";

/** Get help (ADR-0053). Sign-in, origin and the form token are checked before these run. */
export type HelpSite = {
  store: WorkspaceStore;
  keyFile: string | null;
  on(method: "GET" | "POST", path: RegExp, handler: (c: FileCtx) => Promise<void>, upload?: number): void;
  show(c: FileCtx, title: string, body: Safe, status?: number): Promise<void>;
  redirect(res: ServerResponse, to: string): void;
};

export const APP_VERSION = (JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }).version;

const REFUSED: Record<string, [status: number, text: string]> = {
  WF153: [400, "Write what is wrong, in 2,000 characters at most, and say how bad it is."],
  WF230: [429, "That is a lot of messages for one day, so nothing was sent. If you cannot work, choose \"I can't work\": that still gets through."],
  WF231: [409, "Nothing was done: that is not possible for this conversation. Reload the page."],
  WF232: [409, "The message was sent, but the file was not accepted."],
  WF233: [409, "Nothing was done: it is already so. Reload the page."],
};
const UUID = "([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})";

export function helpRoutes(site: HelpSite): void {
  const { store } = site;
  const on = (method: "GET" | "POST", path: string, handler: (c: FileCtx) => Promise<void>, upload?: number) =>
    site.on(method, new RegExp(`^${path}$`), async (c) => {
      try {
        await handler(c);
      } catch (err) {
        const refused = err instanceof KindRefused ? ([400, `${err.message} Nothing was sent.`] as const) : REFUSED[(err as { code?: string }).code ?? ""];
        if (!refused) throw err;
        await site.show(c, "Not done", html`<p class="warn">${refused[1]}</p><p><a href="/help">Back to Get help</a></p>`, refused[0]);
      }
    }, upload);
  const typed = (c: FileCtx) => {
    const text = (first(c.form, "text") ?? "").replace(/\r\n?/g, "\n");
    if (text.length > MAX_HELP) throw Object.assign(new Error("too long"), { code: "WF153" });
    const shared = helpText(text);
    if (!shared) throw Object.assign(new Error("empty"), { code: "WF153" });
    return { text, shared };
  };
  const severity = (c: FileCtx) => {
    const s = first(c.form, "severity") ?? "";
    if (!isSeverity(s)) throw new BadRequest("say how bad it is");
    return s;
  };
  /** Only facts in their own shape; anything else is left out. */
  const facts = (values: (k: string) => string | undefined): Record<string, string> => {
    const out: Record<string, string> = {};
    const page = values("page"), at = values("at"), version = values("version"), ref = values("ref");
    if (page && safePage(page) === page) out.page = page;
    if (at && /^\d{4}-\d\d-\d\d \d\d:\d\d UTC$/.test(at)) out.at = at;
    if (version === APP_VERSION) out.version = version;
    if (ref && /^[0-9a-f]{8}$/.test(ref)) out.ref = ref;
    return out;
  };

  on("GET", "/help", async (c) => {
    const from = c.url.searchParams.get("from");
    const known = facts((k) => ({
      page: from ? (safePage(from) ?? undefined) : undefined,
      at: `${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`,
      version: APP_VERSION,
      ref: c.url.searchParams.get("ref") ?? undefined,
    })[k as "page"]);
    await site.show(c, "Get help", view.helpPage(c.me, await store.helpList(c.session), known));
  });
  on("POST", "/help/preview", async (c) => {
    const t = typed(c);
    await site.show(c, "Check before sending", view.previewPage(c.me, t.shared, severity(c), facts((k) => first(c.form, k)), t.shared !== t.text.trim(), !!site.keyFile));
  });

  on("POST", "/help/send", async (c) => {
    const t = typed(c);
    const how = severity(c);
    const known = facts((k) => first(c.form, k));
    const file = c.file && c.file.fileName ? c.file : null;
    const again = (status: number, text: string) =>
      site.show(c, "Check before sending", view.previewPage(c.me, t.shared, how, known, false, !!site.keyFile, html`<p class="warn">${text}</p>`), status);
    // Only what was shown is sent: anything else is shown first.
    if (t.shared !== t.text) return again(200, "The text changed. Read it again. Choose the file again if you had one.");
    let kind: string | null = null;
    if (file) {
      if (!site.keyFile) return again(400, "Files cannot be sent from this site. Nothing was sent.");
      if (first(c.form, "send_file") !== "yes") return again(400, "You chose a file but did not tick the box to send it. Nothing was sent.");
      if (file.data.length > MAX_ATTACHMENT) return again(413, "A file may be 10 MB at most. Nothing was sent.");
      kind = fileKind(file.fileName, file.data);
    }
    const sent = await store.helpSend(c.session, how, t.shared, decide(t.shared, how, c.me.isAdmin), first(c.form, "attach_facts") === "yes" ? known : {});
    if (file && kind && site.keyFile) {
      const s = sealAttachment(site.keyFile, c.me.company, file.data);
      await store.helpFileAdd(c.session, sent.thread, s.id, kind, s.version, s.nonce, s.content);
    }
    site.redirect(c.res, `/help/t/${sent.thread}`);
  }, site.keyFile ? MAX_ATTACHMENT + 64 * 1024 : undefined); // without a key there is no file, and the form is a plain one

  const thread = `/help/t/${UUID}`;
  on("GET", thread, async (c) => {
    const t = await store.helpThread(c.session, c.params[0]!);
    await site.show(c, "Help message", view.threadPage(c.me, t));
  });
  on("POST", `${thread}/preview`, async (c) => {
    const t = typed(c);
    await site.show(c, "Check before sending", view.replyPreviewPage(c.me, c.params[0]!, t.shared, t.shared !== t.text.trim()));
  });
  on("POST", `${thread}/send`, async (c) => {
    const t = typed(c);
    if (t.shared !== t.text) return site.show(c, "Check before sending", view.replyPreviewPage(c.me, c.params[0]!, t.shared, true));
    await store.helpReply(c.session, c.params[0]!, t.shared);
    site.redirect(c.res, `/help/t/${c.params[0]}`);
  });
  const act = (what: string, run: (c: FileCtx, id: string) => Promise<unknown>) =>
    on("POST", `${thread}/${what}`, async (c) => {
      await run(c, c.params[0]!);
      site.redirect(c.res, `/help/t/${c.params[0]}`);
    });
  act("forward", (c, id) => store.helpForward(c.session, id));
  act("close", (c, id) => store.helpState(c.session, id, false));
  act("reopen", (c, id) => store.helpState(c.session, id, true));
}
