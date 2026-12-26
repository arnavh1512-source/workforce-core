import type { ServerResponse } from "node:http";
import type { Pool } from "pg";
import { first } from "../console/body.ts";
import { callFn } from "../console/db.ts";
import { csrfField, html, type Safe } from "../console/html.ts";
import { ownerName } from "../console/owner-name.ts";
import { indiaDay } from "../core/india.ts";
import { docx } from "./export/docx.ts";
import { toDocument, toText } from "./export/document.ts";
import { fits, ZipStream } from "./export/zip-stream.ts";
import { attachment } from "./file-routes.ts";
import type { WorkspaceFiles } from "./files.ts";
import { planCopy, type Taken } from "./leave-copy.ts";
import { tokenHash, type Me, type Result } from "./store.ts";
import { when } from "./ui.ts";

/**
 * "Your company's data" (ADR-0099): an admin takes a copy of everything, or asks for everything to
 * be erased. Sign-in, origin, the form token and "Confirm it is you" are checked before these run;
 * the database says who may. Nothing is erased from here: this only asks.
 */
export type LeaveCtx = { res: ServerResponse; url: URL; me: Me; session: string; form: Map<string, string[]> };
export type LeaveSite = {
  files: WorkspaceFiles | null;
  on(method: "GET" | "POST", path: RegExp, handler: (c: LeaveCtx) => Promise<void>): void;
  show(c: LeaveCtx, title: string, body: Safe, status?: number): Promise<void>;
  redirect(res: ServerResponse, to: string): void;
  /** The site's security headers, for an answer that is written bit by bit. */
  begin(res: ServerResponse, headers: Record<string, string>): void;
  /** An action of the history in words. */
  says(action: string): string;
};
export type LeaveState = {
  files: number; bytes: number; results: number;
  taken: { at: string; by: string | null } | null;
  leaving: { at: string; by: string | null; from: string } | null;
};

const size = (n: number) => (n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : n >= 1e6 ? `${Math.round(n / 1e6)} MB` : `${Math.max(1, Math.ceil(n / 1000))} KB`);
const things = (n: number, one: string) => `${n.toLocaleString("en-IN")} ${one}${n === 1 ? "" : "s"}`;

export function leavePage(me: Me, s: LeaveState, canCopy: boolean, notice?: Safe): Safe {
  const waiting = s.leaving && html`<section class="panel"><h2>Asked to be erased</h2>
      <p class="warn">${s.leaving.by ?? ownerName()} asked on ${when(s.leaving.at, false)} for everything of ${me.companyName} to be erased for good. It can happen from <strong>${when(s.leaving.from, false)}</strong>.</p>
      <p>Until it is done everything works as before, and any admin can take this back.</p>
      <form method="post" action="/your-data/keep">${csrfField(me.csrf)}<button class="go">Keep our data</button></form></section>`;
  return html`${notice ?? ""}${waiting || ""}
    <section class="panel"><h2>Take a copy</h2>
      <p>One zip file with ${things(s.files, "file")} (${size(s.bytes)}), ${things(s.results, "answer")} as Word files, and lists of your people, requests, goals and changes that Excel opens.</p>
      ${canCopy ? html`<form method="post" action="/your-data/copy">${csrfField(me.csrf)}<button${s.leaving ? "" : html` class="go"`}>Download everything</button></form>
      <p class="quiet-line">With many files this takes some minutes. The other admins are told, and it is written in Changes. Keep the file safe: everything of your company is in it.</p>`
        : html`<p class="warn">Files cannot be opened on this installation at the moment. Ask ${ownerName()}.</p>`}
      ${s.taken ? html`<p class="quiet-line">Last taken by ${s.taken.by ?? "somebody"}, ${when(s.taken.at)}.</p>` : ""}</section>
    ${s.leaving ? "" : html`<details class="more"><summary>Erase everything</summary><section class="panel"><h2>Erase everything of ${me.companyName}</h2>
      <p>For a company that stops using this. All files, answers, people and lists are erased, for good. Take a copy first.</p>
      <ol><li>You ask here. All admins are told.</li><li>Fourteen days pass. Any admin can take it back, and everything works as before.</li><li>${ownerName()} then erases it by hand and sends you a written confirmation.</li></ol>
      <p>Backups made before that day still hold the data, locked. They are used for nothing else and go one by one, the last after a year.</p>
      <form method="post" action="/your-data/erase">${csrfField(me.csrf)}<label>Type your company id, <code>${me.company}</code>, to ask for it <input type="text" name="company" autocomplete="off" required maxlength="60"></label>
      <button>Ask for everything to be erased</button></form></section></details>`}`;
}

export function leaveRoutes(site: LeaveSite, pool: Pool): void {
  const call = <T>(fn: string, session: string, ...args: unknown[]) => callFn<T>(pool, fn, [tokenHash(session), ...args]);
  const page = async (c: LeaveCtx, notice?: Safe, status?: number) => site.show(c, "Your company's data", leavePage(c.me, await call<LeaveState>("ws_leave_state", c.session), !!site.files, notice), status);

  site.on("GET", /^\/your-data$/, (c) => {
    const p = c.url.searchParams;
    return page(c, p.has("asked") ? html`<p class="ok">Asked. All admins of your company were told.</p>` : p.has("kept") ? html`<p class="ok">Taken back. Nothing is erased.</p>` : undefined);
  });

  site.on("POST", /^\/your-data\/copy$/, async (c) => {
    const files = site.files;
    if (!files) return page(c, undefined, 503);
    const state = await call<LeaveState>("ws_leave_state", c.session);
    if (!fits(state.files + state.results + 100, state.bytes)) {
      return page(c, html`<p class="warn">Your data is too large for one file. Write to us under Get help, and we hand it over in parts.</p>`, 413);
    }
    const taken = await call<Taken>("ws_leave_take", c.session);
    const now = new Date(), plan = planCopy(taken, site.says, now);
    site.begin(c.res, { "Content-Type": "application/zip", "Content-Disposition": attachment(`${taken.company} data ${indiaDay(now.toISOString())}.zip`), "Content-Security-Policy": "default-src 'none'; sandbox" });
    const zip = new ZipStream(c.res), missing: string[] = [];
    try {
      for (const [path, data] of plan.ready) await zip.add(path, data, now);
      for (const r of plan.results) {
        const d = await call<Result>("ws_leave_result", c.session, r.id);
        // A result that Word's format cannot hold comes as plain text.
        const made = (() => { try { return docx(toDocument(d)); } catch { return null; } })();
        await zip.add(made ? r.path : r.path.replace(/\.docx$/, ".txt"), made ?? Buffer.from(toText(d), "utf8"), r.at);
      }
      for (const f of plan.files) {
        // One damaged file must not cost the company all the others.
        const data = await files.openForCopy(c.session, f.blob).catch((err: unknown) => { if ((err as { code?: string }).code) throw err; return null; });
        if (data) await zip.add(f.path, data, f.at);
        else missing.push(f.path);
      }
      if (missing.length) await zip.add("COULD NOT BE READ.txt", Buffer.from(`These files are damaged and could not be put in:\r\n${missing.join("\r\n")}\r\n`, "utf8"), now);
      await zip.end();
    } catch (err) {
      // Half a file must never look like a whole one: the download breaks off, and the browser says so.
      if (!c.res.destroyed) console.error(`workspace: a copy of a company's data broke off: ${String((err as Error)?.message ?? err).slice(0, 300)}`);
      c.res.destroy();
    }
  });

  site.on("POST", /^\/your-data\/erase$/, async (c) => {
    try {
      await call("ws_leave_ask", c.session, (first(c.form, "company") ?? "").trim());
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === "WF153") return page(c, html`<p class="warn">That is not your company id. Nothing was asked.</p>`, 400);
      if (code === "WF158") return page(c, html`<p class="note">It was asked for already.</p>`, 409);
      throw err;
    }
    site.redirect(c.res, "/your-data?asked=1");
  });

  site.on("POST", /^\/your-data\/keep$/, async (c) => {
    try {
      await call("ws_leave_cancel", c.session);
    } catch (err) {
      if ((err as { code?: string }).code !== "WF158") throw err;
    }
    site.redirect(c.res, "/your-data?kept=1");
  });
}
