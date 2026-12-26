import { csrfField, html, postForm, type Safe } from "../console/html.ts";
import { table } from "./ui.ts";
import { size, when } from "./file-pages.ts";
import { MAX_BATCH_FILES } from "./limits.ts";
import type { AgentPanel, Inbox, InboxItem, Left, LeftPerson, Me, Question, Suggestion } from "./store.ts";

/** The Inbox, suggestions, questions and a department's agents (ADR-0048). Names are people's text: always escaped. No scripts. */
const name = (s: string) => html`<bdi>${s}</bdi>`;
const post = (me: Me, action: string, inner: Safe, cls = "inline") => postForm(me.csrf, action, inner, cls);
const from = (path: string) => html`<input type="hidden" name="from" value="${path}">`;

/** Whether the File Sorter can work now: stopped on purpose, or no program of it checked in. */
export type Sorter = { stopped: boolean; running: boolean };
const cannot = (s: Sorter): Safe | null =>
  s.stopped ? html`It waits because agents are stopped. You can file it yourself` : s.running ? null : html`The File Sorter is not running; file it yourself`;

/** Where a waiting file stands, in words. */
function stands(i: InboxItem, sorter: Sorter): Safe {
  if (i.state === "removed") return html`Removed`;
  if (i.suggestion) return html`<a href="/suggestions">A suggestion is waiting</a>`;
  if (i.question) return html`<a href="/questions">The File Sorter has a question</a>`;
  if (i.job === "queued" || i.job === "running") return cannot(sorter) ?? html`The File Sorter has not finished yet`;
  if (i.job === "failed") return html`The File Sorter could not sort it: file it yourself`;
  return html`Waiting for you to file it`;
}

/** The one way to add files, on the desk, in a department and in an Inbox. */
export const uploadForm = (me: Me, action: string, button = "Give it to the File Sorter"): Safe => html`<form class="drop" method="post" action="${action}" enctype="multipart/form-data">${csrfField(me.csrf)}
  <span class="face big sorter" aria-hidden="true"></span><label>Drop files here, or choose them (pdf, docx, xlsx, csv, txt, md, png or jpg; 20 MB each at most; up to ${MAX_BATCH_FILES} at once) <input type="file" name="file" multiple required></label>
  <button class="go">${button}</button></form>`;

export function leftListPage(people: LeftPerson[]): Safe {
  const rows = people.map((p) => [html`${name(p.name)}<br>${p.email}`, p.status, p.count, html`<a href="/left/${p.id}">Look</a>`]);
  return html`<p>Files that people added to their Inbox and have not filed. You can hand them to someone else.</p>
    ${table(["Person", "State", "Files waiting", ""], rows)}<p><a href="/people">Back to People</a></p>`;
}

export function leftPage(me: Me, l: Left, others: Array<{ id: string; name: string; email: string }>): Safe {
  const p = l.person;
  const rows = l.files.map((f) => [f.name && f.id ? html`<a href="/left/files/${f.id}">${name(f.name)}</a>` : "not shown", f.kind, size(f.size), when(f.addedAt)]);
  return html`<h2>${name(p.name)} (${p.email}), ${p.status}</h2><p>${l.count} file${l.count === 1 ? "" : "s"} waiting.</p>
    ${table(["Name", "Kind", "Size", "Added"], rows)}
    ${l.count ? html`${post(me, `/left/${p.id}/show`, html`<button>Show names and contents</button>`)}
      <p>Show is written in Changes${p.status === "active" ? ", and this person is told" : ""}. It lasts one hour.</p>
      <h2>Hand them over</h2>${post(me, `/left/${p.id}/handover`, html`<label>Give all of them to <select name="to" required><option value="">Choose a person</option>${others.map((o) => html`<option value="${o.id}">${o.name} (${o.email})</option>`)}</select></label><button>Hand over</button>`, "place")}
      <p>It can be undone in Changes while nothing was done with the files. Suggestions and questions about them end.</p>` : ""}
    <p><a href="/left">Files left behind</a></p>`;
}

export type Added = { name: string; /** null: it was added. */ refused: string | null; /** Where to read what the check found (ADR-0093), if it found a problem. */ look: string | null };

/** What happened to each of several files. */
export function addedPage(results: Added[], unlisted: number, back: string, label = "Your files that are not filed yet"): Safe {
  const added = results.filter((r) => !r.refused).length;
  return html`<p><strong>${added} added, ${results.length - added + unlisted} refused.</strong></p>
    ${table(["Name", "Result"], results.map((r) => [name(r.name.slice(0, 200)), r.refused ? html`<span class="warn">Refused: ${r.refused}</span>` : r.look ? html`Added. <a class="warn" href="${r.look}#check">Look at this first</a>` : html`Added`]))}
    ${unlisted ? html`<p>And ${unlisted} more, not added.</p>` : ""}<p><a href="${back}">${label}</a></p>`;
}

export function inboxPage(me: Me, inbox: Inbox, sorter: Sorter): Safe {
  const d = inbox.department;
  const rows = inbox.items.map((i) => [html`<a href="/inbox/${i.id}">${name(i.name)}</a>`, size(i.size), i.chosen ? i.departmentName : "Dropped on Home", when(i.addedAt), stands(i, sorter)]);
  return html`${uploadForm(me, d ? `/d/${d.slug}/inbox` : "/drop")}
    <p>A file here is yours alone until it is filed. Other people and departments do not see it.</p>
    <p>The File Sorter suggests where each file belongs. Nothing is moved until you accept, unless an admin has allowed filing without asking.</p>
    <h2>Your files that are not filed yet</h2>${table(["Name", "Size", "Inbox", "Added", "What now"], rows)}
    <p><a href="/suggestions">Suggestions</a> · <a href="/questions">Questions</a>${d ? html` · <a href="/d/${d.slug}">Back to ${d.name}</a>` : ""}</p>`;
}

export function itemPage(me: Me, i: InboxItem, preview: Safe | null, sorter: Sorter, check?: Safe): Safe {
  const head = html`<h2>${name(i.name)}</h2><p>${i.kind}, ${size(i.size)}, added ${when(i.addedAt)}.</p><p>${stands(i, sorter)}.</p>`;
  if (i.state === "placed") return html`${head}<p><a href="/files/${i.file}">The filed copy</a></p>`;
  if (i.state === "removed") return html`${head}${post(me, `/inbox/${i.id}/restore`, html`<button>Put it back in the Inbox</button>`)}<p><a href="/drop">Your Inbox</a></p>`;
  return html`${head}${i.unreadable ? html`<p class="warn">The File Sorter could not read this file. Scanned pages and pictures are not read yet.</p>` : ""}
    <p><a href="/inbox/${i.id}/download">Download</a></p>${check ?? ""}${preview ?? ""}
    <h2>File it yourself</h2>${post(me, `/inbox/${i.id}/place`, html`<label>Department <select name="department">${me.departments.map((d) => html`<option value="${d.slug}" ${d.slug === i.department ? html`selected` : ""}>${d.name}</option>`)}</select></label>
      <label>Name <input type="text" name="name" value="${i.name}" maxlength="200"></label><button>File it</button>`, "place")}
    <h2>Not needed</h2>${post(me, `/inbox/${i.id}/remove`, html`<button>Remove from the Inbox</button>`)}
    <p><a href="/drop">Your Inbox</a></p>`;
}

const WHAT = (s: Suggestion) => (s.kind === "file_place" ? `File into ${s.to}` : `Send to ${s.to} by Courier (a copy stays in ${s.from})`);
const STATE: Record<Suggestion["state"], string> = { waiting: "Waiting for you", accepted: "Accepted", declined: "Declined", done: "Done without asking", undone: "Undone" };

export function suggestionCards(me: Me, list: Suggestion[], back: string): Safe {
  if (!list.length) return html`<p class="empty">No suggestions.</p>`;
  const act = (s: Suggestion, what: string, label: string) => post(me, `/suggestions/${s.id}/${what}`, html`${from(back)}<button>${label}</button>`);
  return html`${list.map((s) => html`<div class="suggestion ${s.state}">
    <p><strong>${WHAT(s)}</strong> as ${name(s.name)}${s.was === s.name ? "" : html` <small>(you added it as ${name(s.was)})</small>`}</p>
    <p>${s.agent} is <strong>${s.sureness}</strong>. ${s.why}${s.missing.length ? html` Missing: ${s.missing.join(", ")}.` : ""}</p>
    <p>${STATE[s.state]}${s.decidedBy ? html` by ${s.decidedBy}` : ""}${s.decidedAt ? html`, ${when(s.decidedAt)}` : ""}.
      ${s.file && (s.state === "accepted" || s.state === "done") ? html` <a href="/files/${s.file}">The file</a>` : ""}
      ${s.parcel ? html` <a href="/parcels/${s.parcel}">The parcel</a>` : ""}</p>
    ${s.state === "waiting" ? html`${act(s, "accept", "Accept")} ${act(s, "decline", "Decline")} <a href="/inbox/${s.item}">Look at the file</a>` : ""}
    ${s.state === "accepted" || s.state === "done" ? act(s, "undo", "Undo") : ""}</div>`)}`;
}

export const suggestionsPage = (me: Me, list: Suggestion[]): Safe => html`<p>An agent changes nothing by itself. Accepting does it in your name; it can be undone while the file is unchanged.</p>
  ${suggestionCards(me, list, "/suggestions")}`;

export function questionsPage(me: Me, q: { held: number; questions: Question[] }): Safe {
  return html`${q.questions.length ? "" : html`<p class="empty">No questions today.</p>`}
    ${q.questions.map((v) => html`<div class="question"><p><strong>${v.agent}</strong> asks about <a href="/inbox/${v.item}">${name(v.file)}</a> (${v.department})</p><p>${v.text}</p>
      ${v.options.map((o) => post(me, `/questions/${v.id}/answer`, html`<input type="hidden" name="answer" value="${o.slug}"><button>${o.name}${o.mine ? "" : " (send by Courier)"}</button>`))}
      <p>${post(me, `/questions/${v.id}/later`, html`<button>Not now</button>`)} ${post(me, `/questions/${v.id}/not-needed`, html`<button>Not needed</button>`)} <a href="/inbox/${v.item}">Somewhere else: file it yourself</a></p></div>`)}
    ${q.held ? html`<p>${q.held} more will be asked on a later day, because a department has a daily limit on questions.</p>` : ""}
    <p>Never type a password, key or full account or card number anywhere to answer an agent.</p>`;
}

/** The agents' parts of a department's page: what waits, and (folded) the standing permissions. */
export function panel(me: Me, p: AgentPanel, list: Suggestion[], sorter: Sorter): { waiting: Safe; permissions: Safe } {
  const slug = p.department.slug;
  const waiting = list.filter((s) => s.state === "waiting");
  const admin = !me.isAdmin
    ? ""
    : html`${post(me, `/d/${slug}/agents/filing`, html`<input type="hidden" name="on" value="${p.filing ? "no" : "yes"}"><button>${p.filing ? "Withdraw: ask every time" : "Allow filing without asking"}</button>`)}
      ${post(me, `/d/${slug}/agents/question-limit`, html`<label>Questions a day <input type="number" name="limit" value="${p.questionLimit}" min="0" max="100" required></label><button>Save</button>`)}`;
  return {
    waiting: html`<p><a href="/d/${slug}/inbox">Inbox of ${p.department.name}</a> · ${!p.working ? "No agent is working right now" : cannot(sorter) ? html`${p.working} file${p.working === 1 ? "" : "s"} waiting. ${cannot(sorter)}` : `File Sorter is looking at ${p.working} file${p.working === 1 ? "" : "s"}`}.</p>
      <h3>Suggestions waiting</h3>${suggestionCards(me, waiting, `/d/${slug}`)}`,
    permissions: html`<details class="permissions"><summary>Standing permissions</summary>
      <p>File Sorter may file into ${p.department.name} without asking when it is sure and nothing is missing: <strong>${p.filing ? "Yes" : "No"}</strong>. It never sends to another department or deletes without asking.</p>${admin}</details>`,
  };
}
