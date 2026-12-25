import { html, postForm, type Safe } from "../console/html.ts";
import type { Findable } from "./messenger.ts";
import type { Department, Me, Wanted, WantedSent, WantedWaiting } from "./store.ts";
import { fileIcon, when } from "./ui.ts";

/**
 * Asking another department for a file (ADR-0074): the messenger is Dash. The words of a request and
 * file names are people's text: always escaped. No scripts. The one who asks is never shown the other
 * department's files.
 */
const t = (s: string) => html`<bdi>${s}</bdi>`;
const post = (me: Me, action: string, inner: Safe) => postForm(me.csrf, action, inner);

/** The form, and what this person asked for from this department. */
export function askSection(me: Me, slug: string, targets: Department[], mine: Wanted[]): Safe {
  const status = (w: Wanted): Safe => {
    switch (w.state) {
      case "open": return html`<p><strong>${w.to ? `Asked ${w.to}` : "Asked around"}.</strong> Nobody has answered yet.</p>${post(me, `/wanted/${w.id}/withdraw`, html`<input type="hidden" name="back" value="${slug}"><button>Withdraw</button>`)}`;
      case "arrived": return html`<p><strong>Arrived</strong>${w.from ? ` from ${w.from}` : ""}. ${w.file ? html`<a href="/files/${w.file}">Open the file</a>` : w.parcel ? html`<a href="/parcels/${w.parcel}">See the parcel</a>` : ""}</p>`;
      case "declined": return html`<p><strong>They said no:</strong> ${t(w.reason ?? "")}</p>`;
      case "none": return html`<p><strong>They do not have it.</strong></p>`;
      case "withdrawn": return html`<p>You withdrew it.</p>`;
      case "expired": return html`<p>Nobody answered in 14 days. It is closed.</p>`;
      case "gone": return html`<p>Closed. Nothing was sent.</p>`;
    }
  };
  // Rarely needed, so folded on a long page; open while there is something of yours to see (ADR-0082).
  return html`<details class="fold ask-file" id="ask"${mine.length ? html` open` : ""}><summary>Need a file from another department?</summary><div class="in">
    <p>Ask Dash to fetch a file. The other department decides. You are told when it arrives.</p>
    ${post(me, `/d/${slug}/wanted`, html`<label>Which department? <select name="to"><option value="">I do not know which</option>${targets.map((d) => html`<option value="${d.slug}">${d.name}</option>`)}</select></label>
      <label>What do you need? (500 characters at most) <textarea name="what" rows="2" maxlength="500" required></textarea></label><button>Ask Dash to fetch a file</button>`)}
    ${mine.length ? html`<h2>What you asked for</h2><ul class="list rows">${mine.map((w) => html`<li><div class="grow"><span class="name">${t(w.what)}</span><span class="meta">${w.byAgent ? html`<span>the agent asked for you</span>` : ""}${when(w.at)}</span>${status(w)}</div></li>`)}</ul>` : ""}</div></details>`;
}

const who = (w: { asker: string; from: string; byAgent: boolean }) =>
  w.byAgent ? html`The agent asked this for <strong>${t(w.asker)}</strong> (${w.from})` : html`<strong>${t(w.asker)}</strong> (${w.from}) asks`;

const sendThis = (me: Me, id: string, f: Findable, back: string): Safe =>
  html`<li>${fileIcon(f.kind)}<div class="grow"><a class="name" href="/files/${f.id}">${t(f.name)}</a></div>${post(me, `/wanted/${id}/send`, html`<input type="hidden" name="file" value="${f.id}"><input type="hidden" name="back" value="${back}"><button class="go">Send this<span class="sr">: ${f.name}</span></button>`)}</li>`;

/** "We do not have it" and "No". `department` is empty for a request that no department is asked about. */
function refuse(me: Me, id: string, department: string, back: string): Safe {
  const hidden = (how: string) => html`<input type="hidden" name="department" value="${department}"><input type="hidden" name="back" value="${back}"><input type="hidden" name="how" value="${how}">`;
  return html`<div class="links answers">${post(me, `/wanted/${id}/answer`, html`${hidden("none")}<button>We do not have it</button>`)}</div>
    ${post(me, `/wanted/${id}/answer`, html`${hidden("no")}<label>Why not? <input type="text" name="reason" maxlength="500" required></label><button>No</button>`)}`;
}

/** What other departments ask this one for, with the files that fit, and what it sent. Nothing when there is nothing. */
export function incomingSection(me: Me, slug: string, data: { waiting: WantedWaiting[]; sent: WantedSent[] }, fits: Map<string, Findable[]>): Safe {
  const one = (w: WantedWaiting) => {
    const found = fits.get(w.id) ?? [];
    return html`<li><p>${who(w)}, ${when(w.at)}:</p><pre>${w.what}</pre>
      ${w.around ? html`<p>They did not know which department has it.</p>` : ""}
      ${found.length ? html`<p>Files here that may fit. Send one only if it is right:</p><ul class="list rows files">${found.map((f) => sendThis(me, w.id, f, slug))}</ul>` : html`<p>No file here seems to fit.</p>`}
      <p><a href="/wanted/${w.id}/choose?d=${slug}">Choose another file</a></p>
      ${refuse(me, w.id, slug, slug)}</li>`;
  };
  return html`${data.waiting.length ? html`<h2 id="wanted">Files other departments ask for</h2><p>Sending gives them a copy. They see nothing else of yours.</p><ul class="list changes">${data.waiting.map(one)}</ul>` : ""}
    ${data.sent.length ? html`<h2>Sent when asked</h2><ul class="list rows">${data.sent.map((s) => html`<li><div class="grow"><a class="name" href="/parcels/${s.parcel}">${t(s.name)}</a><span class="meta"><span>to ${t(s.asker)} (${s.from})</span>${when(s.at)}</span></div>
      ${s.undo ? post(me, `/wanted/${s.id}/undo`, html`<input type="hidden" name="back" value="${slug}"><button>Undo<span class="sr">: take back ${s.name}</span></button>`) : ""}</li>`)}</ul>` : ""}`;
}

/** An admin's list: requests that no department is asked about. */
export function unplacedPage(me: Me, list: WantedWaiting[]): Safe {
  return html`<p>Nobody knows which department has these. Choose a department to look in, or answer.</p>
    ${list.length ? html`<ul class="list changes">${list.map((w) => html`<li><p>${who(w)}, ${when(w.at)}:</p><pre>${w.what}</pre>
      <p>Look in: ${me.departments.filter((d) => d.slug !== w.fromSlug).map((d, i) => html`${i ? " · " : ""}<a href="/wanted/${w.id}/choose?d=${d.slug}">${d.name}</a>`)}</p>
      ${refuse(me, w.id, "", "")}</li>`)}</ul>` : html`<p class="empty">Nothing waits here.</p>`}`;
}

export function choosePage(me: Me, w: WantedWaiting, slug: string, name: string, files: Findable[], query: string, back: string): Safe {
  return html`<p>${who(w)}:</p><pre>${w.what}</pre>
    <form class="row" role="search" method="get" action="/wanted/${w.id}/choose"><input type="hidden" name="d" value="${slug}"><label>Name contains <input type="text" name="q" value="${query}" maxlength="200"></label><button>Search ${name}</button></form>
    ${files.length ? html`<ul class="list rows files">${files.slice(0, 50).map((f) => sendThis(me, w.id, f, slug))}</ul>` : html`<p class="empty">No file has those words in its name.</p>`}
    ${files.length > 50 ? html`<p>Only the 50 newest are listed. Search by name for another.</p>` : ""}
    <p><a href="${back}">Back</a></p>`;
}

/** On a file's page, for a company admin. */
export function openSection(me: Me, file: string, state: { allowed: boolean; possible: boolean }): Safe {
  const form = (allow: boolean, label: string) => post(me, `/files/${file}/open-to-all`, html`<input type="hidden" name="allow" value="${allow ? "yes" : "no"}"><button>${label}</button>`);
  return html`<h2>Without asking</h2>${state.allowed
    ? html`<p><strong>Other departments may have this without asking.</strong> When somebody asks for clearly this file, Dash sends it at once and tells both sides.</p>${form(false, "Undo: ask us first again")}`
    : state.possible ? html`<p>Now somebody in this department says yes to each request.</p>${form(true, "Other departments may have this without asking")}`
      : html`<p>Not offered for HR, Finance, Legal/Compliance or Invoices files.</p>`}`;
}
