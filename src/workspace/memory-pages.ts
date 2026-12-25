import { csrfField, html, type Safe } from "../console/html.ts";
import { ownerName } from "../console/owner-name.ts";
import { why } from "./outcome-pages.ts";
import type { Me } from "./store.ts";
import { when } from "./ui.ts";

/** "How we do it" and "What we told the agents" (ADR-0077). No scripts. */
export type Kept = { id: string; question: string; reply: string; at: string; adminsOnly: boolean; by: string | null; mine: boolean; mayEdit: boolean; mayDelete: boolean; result: string | null; gone: boolean };
export type HowTo = {
  department: string; name: string; canBack: boolean;
  inUse: { version: number; body: string; at: string; by: string | null } | null;
  draft: { body: string; at: string; by: string | null; fromFiles: boolean; standIn: boolean } | null;
  job: { state: "waiting" | "working" | "done" | "failed"; why: string | null } | null;
  answers: Kept[];
};

const post = (me: Me, action: string, label: string, inner: Safe | "" = "", cls = "") =>
  html`<form class="inline" method="post" action="${action}">${csrfField(me.csrf)}${inner}<button${cls ? html` class="${cls}"` : ""}>${label}</button></form>`;
const note = (body: string) => html`<pre><bdi>${body}</bdi></pre>`;

function draftNews(h: HowTo): Safe {
  const j = h.job;
  if (j?.state === "working" || (j?.state === "waiting" && j.why === "queued")) return html`<p class="note">An agent is reading the files of ${h.name}. Reload this page in a minute to see its draft. ${ownerName()} runs the agents.</p>`;
  if (j?.state === "waiting") {
    const held = j.why === "no_key" ? html`there is no AI key. <a href="/ai-key">Add your key</a>.` : j.why === "stopped" ? html`agents are stopped. <a href="/stop">Stop or start</a>` : j.why === "spend_cap" ? "the monthly AI limit is reached." : "it waits for its turn.";
    return html`<p class="warn">The draft is waiting: ${held}</p>`;
  }
  if (j?.state !== "failed" || j.why === "cancelled") return html``;
  return html`<p class="warn">No draft was made. ${j.why === "no_data" || j.why === "bad_file" ? `It needs files in ${h.name} that can be read, and they must stay while the agent reads them.` : Object.hasOwn(why(), j.why ?? "") ? why()[j.why!]! : why().failed!}</p>`;
}

/** The form an admin writes, changes and approves in. */
function editor(me: Me, h: HowTo, at: string): Safe {
  const reading = h.job?.state === "waiting" || h.job?.state === "working";
  const d = h.draft;
  return html`<h2>${d ? "Draft: Not used yet" : h.inUse ? "Change it" : "Write it"}</h2><section class="panel">
    ${d?.standIn ? html`<p class="warn"><strong>Made without real AI.</strong> It is a sample of the shape, not your way of working.</p>` : ""}
    ${d ? html`<p class="quiet-line">${d.fromFiles ? "An agent drafted this from the files. Check every line." : html`<bdi>${d.by}</bdi> saved this, ${when(d.at)}.`} Only admins see a draft.</p>` : ""}
    <form method="post" action="${at}">${csrfField(me.csrf)}
      <label>How ${h.name} does its work <textarea name="body" rows="16" required maxlength="6000" placeholder="What good looks like&#10;Steps&#10;Checks&#10;Mistakes to avoid&#10;Ask a person when">${d?.body ?? h.inUse?.body ?? ""}</textarea></label>
      <div class="links"><button class="go" name="do" value="use">Use this</button><button name="do" value="save">Save the draft</button></div></form>
    <p class="quiet-line">Nothing is used until you press Use this. An agent can also write a draft for you: it reads the files of ${h.name} only.${h.draft ? " It replaces the draft above." : ""}</p>
    <div class="links">${reading ? "" : post(me, `${at}/draft`, "Draft it from our files")}${d || reading ? post(me, `${at}/discard`, reading ? "Stop the draft" : "Discard the draft") : ""}</div></section>`;
}

function kept(me: Me, a: Kept, at: string): Safe {
  return html`<li><div class="grow"><strong><bdi>${a.question}</bdi></strong><p><bdi>${a.reply}</bdi></p>
    <span class="meta"><span>${a.by === null ? "Someone who has left" : html`<bdi>${a.by}</bdi>`}</span>${when(a.at, false)}${a.adminsOnly ? html`<span>For admins' questions only</span>` : ""}
      ${a.gone ? html`<span>From a result: the result is gone</span>` : a.result ? html`<a href="/outcome/results/${a.result}">From this result</a>` : ""}</span>
    ${a.mayEdit ? html`<details><summary>Change the answer</summary><form method="post" action="/answers/${a.id}/edit">${csrfField(me.csrf)}<label>Answer <textarea name="reply" rows="3" required maxlength="2000">${a.reply}</textarea></label><button>Save</button></form></details>` : ""}</div>
    ${a.mayDelete ? html`<span class="side">${post(me, `/answers/${a.id}/delete`, "Delete", html`<input type="hidden" name="back" value="${at}">`)}</span>` : ""}</li>`;
}

export function howToPage(me: Me, h: HowTo, notice?: Safe): Safe {
  const at = `/d/${h.department}/how`;
  return html`${notice ?? ""}<p><a href="/d/${h.department}">Back to ${h.name}</a></p>
    <p>Your own way of doing this work. The ${h.name} agent reads it as advice. It never changes what the agent may do or how its figures are checked.</p>
    <h2>In use now</h2>${h.inUse
      ? html`<p class="quiet-line">Version ${h.inUse.version}. <bdi>${h.inUse.by}</bdi> approved it, ${when(h.inUse.at, false)}.</p>${note(h.inUse.body)}`
      : html`<p class="empty">Nothing is in use yet.</p>`}
    ${me.isAdmin ? html`<div class="links">${h.inUse ? post(me, `${at}/stop`, "Stop using it") : ""}${h.canBack ? post(me, `${at}/back`, h.inUse ? "Undo: go back to the version before" : "Undo: use it again") : ""}</div>
      ${draftNews(h)}${editor(me, h, at)}` : html`<p class="quiet-line">A company admin writes and changes it.</p>`}
    <h2 id="told">What we told the agents</h2>
    <p class="quiet-line">When an agent asks something back and you reply with Ask further, your reply is kept, so that it need not ask again.</p>
    ${h.answers.length ? html`<ul class="list rows">${h.answers.map((a) => kept(me, a, at))}</ul>` : html`<p class="empty">Nothing is kept yet.</p>`}`;
}

/** On a result's page, after a reply that was kept. */
export function keptNote(me: Me, result: string, answers: Kept[]): Safe {
  return html`${answers.map((a) => html`<div class="note"><p><strong>Kept, so that the agent need not ask again.</strong> <bdi>${a.reply}</bdi>${a.adminsOnly ? " For admins' questions only." : ""}</p>
    ${a.mayDelete ? post(me, `/answers/${a.id}/delete`, "Do not keep it", html`<input type="hidden" name="back" value="/outcome/results/${result}">`) : ""}</div>`)}`;
}
