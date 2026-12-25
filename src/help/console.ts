import type { Pool } from "pg";
import { html, untrusted, type Safe, postForm } from "../console/html.ts";
import { table } from "../workspace/ui.ts";
import type { DomainPages, DomainRoute, PageContext } from "../console/pages.ts";
import { helpKeyPath } from "./attachment.ts";
import { said } from "./agent.ts";
import {
  alertState, ALERTS, helpAttachment, helpBox, helpKnown, helpOutage, helpReply, helpState, helpTakeBack, helpThread, helpUnknown,
  severityName, summaryOf, sweepHelp, TEMPLATES, tried, type HelpBox, type HelpThread,
} from "./owner.ts";
import { UUID_PATTERN } from "../console/body.ts";

/**
 * The owner's message box in the operator console (ADR-0053), registered as
 * ADR-0033 describes. What people wrote is shown as untrusted text.
 */
const WHY: Record<string, [number, string]> = {
  WF151: [404, "Not found."],
  WF153: [400, "Check the form: a reply is 1 to 4,000 characters, a title 1 to 200, a status text or note 500 at most."],
  WF231: [409, "That is not possible as things stand now. Nothing was changed."],
  WF233: [409, "Nothing would change."],
  WF234: [410, "The attachment has been deleted."],
};
const UUID = `(${UUID_PATTERN})`;
const field = (f: Map<string, string[]>, k: string) => f.get(k)?.[0] ?? "";

const post = (c: PageContext, path: string, inner: Safe, inline = true) => postForm(c.csrf, path, inner, inline ? "inline" : "");

function boxPage(c: PageContext, b: HelpBox, notice?: Safe, status = 200): void {
  const companies = new Map<string, string>(b.threads.map((t) => [t.company, t.companyName]));
  c.page("Help messages", html`${notice ?? ""}
    <p>${b.urgent} urgent and ${b.waiting} waiting in all. Urgent first, then by company.</p>
    ${table(["", "Company", "Summary", "Tried", "Companies with it", "State"], b.threads.map((t) => [
      t.waiting && t.severity === "blocked" ? html`<strong class="warn">URGENT</strong>` : severityName(t.severity),
      companies.get(t.company) ?? t.company,
      html`<a href="/help/t/${t.id}">Open</a> ${untrusted(summaryOf(t))}`,
      tried(t).join(" · ") || "-",
      t.companies,
      t.state === "closed" ? "closed" : t.waiting ? "waiting for you" : "answered",
    ]))}
    <h2>Alerts from the system</h2>
    ${table(["What", "Company", "How many", "First", "Last", "Latest ids", ""], b.alerts.map((a) => [
      ALERTS[a.kind] ?? a.kind, a.company ?? "-", a.count, a.firstAt, a.lastAt, a.subjects.join(", "),
      a.closed ? post(c, `/help/alerts/${a.id}/reopen`, html`<button>Reopen</button>`) : post(c, `/help/alerts/${a.id}/close`, html`<button>Close</button>`),
    ]))}
    <h2>Known problems</h2>
    ${table(["Title (yours only)", "Status text shown to those affected", "Companies", ""], b.problems.map((p) => [
      p.title, p.status, p.companies, post(c, `/help/problems/${p.id}/undo`, html`<button>Unmark</button>`),
    ]))}
    <h2>Outage note</h2>
    ${b.outage ? html`<p class="warn">Shown to every company since ${b.outage.since}: ${b.outage.text}</p>${post(c, "/help/outage", html`<input type="hidden" name="text" value=""><button>Take it down</button>`)}` : ""}
    ${post(c, "/help/outage", html`<label>Note for all companies (500 characters) <textarea name="text" rows="3" maxlength="500" required></textarea></label><button>Show to all companies</button>`, false)}`, status);
}

function threadPage(c: PageContext, t: HelpThread, draft: string, notice?: Safe, status = 200): void {
  c.page("Conversation", html`${notice ?? ""}<p><a href="/help">Back to messages</a></p>
    <p><strong>${t.companyName}</strong> (${t.company}) · ${severityName(t.severity)} · ${t.state} · ${t.companies} company(ies) have this</p>
    <p>${untrusted(summaryOf(t))}</p>
    ${Object.keys(t.context).length ? html`<p>From the page: ${Object.entries(t.context).map(([k, v]) => `${k}: ${v}`).join(" · ")}</p>` : ""}
    ${said(t).length ? html`<h3>What the Help Agent did</h3><ul>${tried(t).map((x) => html`<li>${x}</li>`)}</ul>` : tried(t).map((x) => html`<p>${x}</p>`)}
    <h3>Messages</h3>
    ${t.messages.map((m) => html`<p><strong>${m.author === "owner" ? "You" : "Them"}</strong> ${m.at}${m.author === "owner" ? (m.read ? " · read" : " · not read yet") : ""}</p>
      ${m.text === null ? html`<p class="empty">Taken back.</p>` : html`<pre>${m.author === "owner" ? m.text : untrusted(m.text)}</pre>`}
      ${m.author === "owner" && !m.read && m.text !== null ? post(c, `/help/messages/${m.id}/take-back`, html`<button>Take back</button>`) : ""}`)}
    ${t.file
      ? t.file.deleted
        ? html`<p>Attachment (${t.file.kind}) deleted.</p>`
        : post(c, `/help/t/${t.id}/attachment`, html`<button>Download the attachment (${t.file.kind}, ${Math.ceil(t.file.size / 1024)} KB)</button> <span>This is written into the company's Changes. Treat the file as untrusted.</span>`)
      : ""}
    <h3>Reply</h3>
    <p>Start from: ${Object.entries(TEMPLATES).map(([k, v]) => html`<a href="/help/t/${t.id}?draft=${k}">${v.label}</a> `)}(nothing is sent until you press Send)</p>
    ${post(c, `/help/t/${t.id}/reply`, html`<label>Your words <textarea name="text" rows="6" cols="70" maxlength="4000" required>${TEMPLATES[draft]?.text ?? ""}</textarea></label><button>Send</button>`, false)}
    ${t.state === "open" ? post(c, `/help/t/${t.id}/close`, html`<button>Close</button>`) : post(c, `/help/t/${t.id}/reopen`, html`<button>Reopen</button>`)}
    <h3>Known problem</h3><p>Everyone who has this reads the status text. Write nothing there about any one company.</p>
    ${post(c, `/help/t/${t.id}/known`, html`<label>Title (yours only) <input type="text" name="title" maxlength="200" required value="${t.problem?.title ?? ""}"></label>
      <label>Status text <input type="text" name="status" maxlength="500" required value="${t.problem?.status ?? ""}"></label><button>Mark as known problem</button>`, false)}`, status);
}

export function helpPages(pool: Pool, o: { keyFile?: string } = {}): DomainPages {
  const keyFile = o.keyFile ?? helpKeyPath();
  const refused = (err: unknown) => {
    const why = WHY[(err as { code?: string }).code ?? ""];
    if (!why) throw err;
    return why;
  };
  const showBox = async (c: PageContext, notice?: Safe, status?: number) => boxPage(c, await helpBox(pool), notice, status);
  const showThread = async (c: PageContext, id: string, notice?: Safe, status?: number) =>
    threadPage(c, await helpThread(pool, c.operator, id), c.url.searchParams.get("draft") ?? "", notice, status);
  /** One change; a refusal from the database is shown, not thrown. Only ids go into the audit log. */
  const change = (path: string, action: string, work: (c: PageContext, f: Map<string, string[]>) => Promise<string>): DomainRoute => ({
    method: "POST",
    path: new RegExp(`^\\/help\\/${path}$`),
    handler: async (c) => {
      const f = await c.form();
      if (!f) return;
      let to: string;
      try {
        to = await work(c, f);
      } catch (err) {
        const why = refused(err);
        return showBox(c, html`<p class="warn">${why[1]}</p>`, why[0]);
      }
      await c.audit(action, c.params[0] ?? "-", {});
      c.redirect(to);
    },
  });
  const thread = (id: string) => `/help/t/${id}`;
  return {
    domain: "help",
    nav: [["/help", "Help messages"]],
    needsMe: async () => {
      const b = await helpBox(pool);
      return [{ label: "Urgent help messages", count: b.urgent, href: "/help" }, { label: "System warnings about companies", count: b.alerts.filter((a) => !a.closed).length, href: "/help" }];
    },
    routes: [
      { method: "GET", path: /^\/help$/, handler: async (c) => { await sweepHelp(pool, c.operator); await showBox(c); } },
      {
        method: "GET",
        path: new RegExp(`^\\/help\\/t\\/${UUID}$`),
        handler: async (c) => {
          try {
            await showThread(c, c.params[0]!);
          } catch (err) {
            const why = refused(err);
            c.page("Help messages", html`<p class="warn">${why[1]}</p>`, why[0]);
          }
        },
      },
      change(`t\\/${UUID}\\/reply`, "help_reply", async (c, f) => (await helpReply(pool, c.operator, c.params[0]!, field(f, "text")), thread(c.params[0]!))),
      change(`t\\/${UUID}\\/close`, "help_close", async (c) => (await helpState(pool, c.operator, c.params[0]!, false), thread(c.params[0]!))),
      change(`t\\/${UUID}\\/reopen`, "help_reopen", async (c) => (await helpState(pool, c.operator, c.params[0]!, true), thread(c.params[0]!))),
      change(`t\\/${UUID}\\/known`, "help_known", async (c, f) => (await helpKnown(pool, c.operator, c.params[0]!, field(f, "title"), field(f, "status")), thread(c.params[0]!))),
      change("messages\\/(\\d{1,15})\\/take-back", "help_take_back", async (c) => thread(await helpTakeBack(pool, c.operator, Number(c.params[0])))),
      change("problems\\/(\\d{1,15})\\/undo", "help_unknown", async (c) => (await helpUnknown(pool, c.operator, Number(c.params[0])), "/help")),
      change("outage", "help_outage", async (c, f) => (await helpOutage(pool, c.operator, field(f, "text")), "/help")),
      change("alerts\\/(\\d{1,15})\\/close", "help_alert_close", async (c) => (await alertState(pool, c.operator, Number(c.params[0]), false), "/help")),
      change("alerts\\/(\\d{1,15})\\/reopen", "help_alert_reopen", async (c) => (await alertState(pool, c.operator, Number(c.params[0]), true), "/help")),
      {
        method: "POST",
        path: new RegExp(`^\\/help\\/t\\/${UUID}\\/attachment$`),
        handler: async (c) => {
          if (!(await c.form())) return;
          let file;
          try {
            file = await helpAttachment(pool, c.operator, c.params[0]!, keyFile);
          } catch (err) {
            const why = refused(err);
            return showBox(c, html`<p class="warn">${why[1]}</p>`, why[0]);
          }
          await c.audit("help_attachment", c.params[0]!, {});
          c.download!(file.name, file.data);
        },
      },
    ],
  };
}
