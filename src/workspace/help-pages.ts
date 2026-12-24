import { csrfField, html, type Safe, postForm } from "../console/html.ts";
import { MAX_HELP, said, SAY, SEVERITIES, type Severity } from "../help/agent.ts";
import type { HelpRow, HelpThreadView, Me } from "./store.ts";
import { ownerName, ownerWhoRuns } from "../console/owner-name.ts";
import { avatar } from "./ui.ts";

/** Get help (ADR-0053): the company site's pages. */
const toOwner = () => `This goes to ${ownerName()}.`;
const severityName = (s: string) => SEVERITIES[s as Severity] ?? s;
const CONTEXT: Record<string, string> = { page: "Page", at: "Time", version: "App version", ref: "Error reference" };
const facts = (c: Record<string, string>): Safe => html`<ul>${Object.entries(c).map(([k, v]) => html`<li>${CONTEXT[k] ?? k}: ${v}</li>`)}</ul>`;
const hidden = (fields: Record<string, string>) => html`${Object.entries(fields).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}`;

export function helpPage(me: Me, list: HelpRow[], pageFacts: Record<string, string>, notice?: Safe): Safe {
  return html`${notice ?? ""}<p class="warn">This goes to ${ownerWhoRuns()}. A Help Agent reads it first. Your company's admins can see it; other people cannot. Never write passwords, keys or full account or card numbers.</p>
    <form method="post" action="/help/preview">${csrfField(me.csrf)}${hidden(pageFacts)}
      <label>What is wrong, in your own words (2,000 characters at most) <textarea name="text" rows="6" cols="60" maxlength="${MAX_HELP}" required></textarea></label>
      <fieldset><legend>How bad is it?</legend>${Object.entries(SEVERITIES).map(([k, v]) => html`<label><input type="radio" name="severity" value="${k}" required> ${v}</label>`)}</fieldset>
      <button>Show what will be sent</button></form>
    <h2>Your messages${me.isAdmin ? " and your company's" : ""}</h2>
    ${list.length
      ? html`<ul>${list.map((t) => html`<li><a href="/help/t/${t.id}">${t.date}: <bdi>${t.first}</bdi></a> (${severityName(t.severity)}, ${t.state}${t.mine ? "" : `, by ${t.by ?? ""}`})${t.unread ? html` <strong>new reply</strong>` : ""}</li>`)}</ul>`
      : html`<p class="empty">None yet.</p>`}`;
}

/** Exactly what will leave the company. The file, if any, is chosen and confirmed here. */
export function previewPage(me: Me, shared: string, severity: string, pageFacts: Record<string, string>, changed: boolean, canAttach: boolean, notice?: Safe): Safe {
  return html`${notice ?? ""}<p class="warn">${toOwner()} Nothing has been sent yet. If the Help Agent can answer from the Guide, it does so first, and your message stays here unless you say it did not help.</p>
    <p>How bad: ${severityName(severity)}. Exactly this text:</p><pre><bdi>${shared}</bdi></pre>
    ${changed ? html`<p>Numbers, email addresses, secrets or hidden characters were masked or removed.</p>` : ""}
    <p>Read it once more: <strong>names cannot be removed for certain</strong>.</p>
    <form method="post" action="/help/send" enctype="${canAttach ? "multipart/form-data" : "application/x-www-form-urlencoded"}">${csrfField(me.csrf)}${hidden({ text: shared, severity, ...pageFacts })}
      ${Object.keys(pageFacts).length ? html`<p>The page also knows this:</p>${facts(pageFacts)}<label><input type="checkbox" name="attach_facts" value="yes"> Send these facts too</label>` : ""}
      ${canAttach
        ? html`<label>One screenshot or file, if it helps (10 MB at most) <input type="file" name="file"></label>
          <label><input type="checkbox" name="send_file" value="yes"> Yes, send this file to ${ownerName()}. What is inside it is not masked.</label>`
        : ""}
      <button>Send it to ${ownerName()}</button></form>
    <p><a href="/help">Do not send</a></p>`;
}

export function replyPreviewPage(me: Me, thread: string, shared: string, changed: boolean): Safe {
  return html`<p class="warn">${toOwner()} Nothing has been sent yet.</p><pre><bdi>${shared}</bdi></pre>
    ${changed ? html`<p>Numbers, email addresses, secrets or hidden characters were masked or removed.</p>` : ""}
    <form method="post" action="/help/t/${thread}/send">${csrfField(me.csrf)}${hidden({ text: shared })}<button>Send it to ${ownerName()}</button></form>
    <p><a href="/help/t/${thread}">Do not send</a></p>`;
}

export function threadPage(me: Me, t: HelpThreadView, notice?: Safe): Safe {
  const post = (path: string, inner: Safe) => postForm(me.csrf, `/help/t/${t.id}/${path}`, inner);
  const links = (hrefs: Array<[string, string]>) =>
    hrefs.flatMap(([href, label]) => (href.includes("{department}") ? me.departments.map((d) => [href.replace("{department}", d.slug), `${label}: ${d.name}`]) : [[href, label]]))
      .map(([href, label]) => html` <a href="${href}">${label}</a>`);
  const agent = said(t).map((s) => html`<p><bdi>${s.text}</bdi>${s.topic ? links(s.topic.links) : ""}</p>`);
  const [first, ...rest] = t.messages;
  const message = (m: HelpThreadView["messages"][number]) => html`<div class="said${m.author === "person" && t.mine ? " me" : ""}">${avatar(m.author === "owner" ? ownerName() : t.mine ? me.name : (t.by ?? "?"))}<div class="bubble">
    <p><strong>${m.author === "owner" ? ownerName() : t.mine ? "You" : "They"}</strong> <span class="quiet-line">${m.at}${m.author === "person" && m.read ? " · read" : ""}</span></p>
    ${m.text === null ? html`<p class="empty">Taken back.</p>` : html`<p class="typed"><bdi>${m.text}</bdi></p>`}</div></div>`;
  return html`${notice ?? ""}<p><a href="/help">Back to Get help</a></p>
    <p>${severityName(t.severity)} · ${t.state}${t.mine ? "" : ` · written by ${t.by ?? ""}`} · ${t.sent ? SAY.forwarded : `Not sent to ${ownerName()}.`}</p>
    ${Object.keys(t.context).length ? html`<p>Sent with it:</p>${facts(t.context)}` : ""}
    ${t.file ? html`<p>A file (${t.file.kind}, ${Math.ceil(t.file.size / 1024)} KB) was sent with it${t.file.deleted ? ", and has since been deleted" : ""}.</p>` : ""}
    ${first ? message(first) : ""}
    ${agent.length || t.known ? html`<div class="note"><p><strong>Help Agent</strong></p>
      ${!t.sent ? html`<p>${SAY.held}</p>` : ""}${agent}
      ${t.known ? html`<p>${t.known.resolved ? SAY.resolvedKnown : SAY.known}</p><pre><bdi>${t.known.status}</bdi></pre>` : ""}</div>` : ""}
    ${rest.map(message)}
    ${t.mine && !t.sent ? post("forward", html`<button>${SAY.notHelped}</button>`) : ""}
    ${t.mine && t.sent
      ? post("preview", html`<label>Write more (${toOwner()}) <textarea name="text" rows="4" cols="60" maxlength="${MAX_HELP}" required></textarea></label><button>Show what will be sent</button>`)
      : ""}
    ${t.mine ? (t.state === "open" ? post("close", html`<button>Close: it is solved</button>`) : post("reopen", html`<button>Reopen</button>`)) : ""}`;
}
