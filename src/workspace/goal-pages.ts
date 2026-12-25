import { csrfField, html, type Safe } from "../console/html.ts";
import { ownerName } from "../console/owner-name.ts";
import { why } from "./outcome-pages.ts";
import type { Goal, GoalPart, GoalRow, GoalState, GoalTask, Me } from "./store.ts";
import { key, when } from "./ui.ts";

/** Goals (ADR-0073): one goal, a part for each department, and where each one stands. No scripts. */
type Row = { department: string; task: string };
/** What was typed into the form of parts, so that a refusal or "More rows" loses nothing. */
export type Draft = { rows: Row[] };

const day = (d: string) => when(`${d}T12:00:00+05:30`, false);
const lateWords = (due: string | null, late: boolean) => (due ? html`<span>${late ? html`<strong class="warn">Late:</strong> it was for ` : "To be done by "}${day(due)}</span>` : "");
const post = (me: Me, action: string, label: string, inner: Safe | "" = "", cls = "") =>
  html`<form class="inline" method="post" action="${action}">${csrfField(me.csrf)}${inner}<button${cls ? html` class="${cls}"` : ""}>${label}</button></form>`;

const ONE = `Write what you want in your own words. Every department you give a task to can read these words.`;

/** The box for a new goal, on the Goals page and on an admin's Home. */
export const goalForm = (me: Me, words = "", due = ""): Safe => html`<form method="post" action="/goals">${csrfField(me.csrf)}
  <label>Give out work: what is your goal? <textarea name="words" rows="3" required maxlength="2000" placeholder="Sell 20% more before Diwali">${words}</textarea></label>
  <label>Done by (you may leave this empty) <input type="date" name="due" value="${due}"></label>
  <p class="quiet-line">${ONE}</p>
  <div class="links"><button class="go" name="how" value="agent">Ask an agent to split it</button><button name="how" value="hand">Split it myself</button></div></form>`;

export function goalsPage(me: Me, goals: GoalRow[], notice?: Safe, words?: string, due?: string): Safe {
  const where = (g: GoalRow) => (g.state === "closed" ? html`<span class="state">Closed</span>` : g.state === "draft" ? html`<span class="state wait">Not given out yet</span>`
    : html`<span class="state ${g.done === g.total ? "ok" : g.stuck ? "bad" : "new"}">${g.done} of ${g.total} done${g.stuck ? `, ${g.stuck} stuck` : ""}</span>`);
  return html`${notice ?? ""}<p>Write one goal. Each department gets its own task, and you see here who is done, working or stuck.</p>
    <section class="panel">${goalForm(me, words, due)}</section>
    <h2>Your goals</h2>${goals.length
      ? html`<ul class="list rows">${goals.map((g) => html`<li><div class="grow"><a class="name" href="/goals/${g.id}"><bdi>${g.words.length > 140 ? `${g.words.slice(0, 140)}…` : g.words}</bdi></a><span class="meta">${lateWords(g.due, g.late)}</span></div>${where(g)}</li>`)}</ul>`
      : html`<p class="empty">No goal yet.</p>`}`;
}

const STATE: Record<GoalState, [css: string, words: string]> = {
  waiting: ["wait", "Waiting for its agent"], working: ["new", "Agent working"], ready: ["new", "Result ready, waiting for the team"],
  done: ["ok", "Done"], stuck: ["bad", "Stuck"], taken_back: ["", "Taken back"],
};
const reason = (code: string): string => {
  const own: Record<string, string> = {
    queued: `Waiting for its turn. ${ownerName()} runs the agents.`,
    no_key: "No AI key yet. An admin adds it under AI key.",
    cancelled: "The request was cancelled.",
    nothing_new: "The agent found nothing new to make.",
    sent_back: "The agent's answer was not complete.",
  };
  return own[code] ?? (Object.hasOwn(why(), code) ? why()[code]! : why().failed!);
};
/** What a person said, or why the agent waits or failed. */
function said(p: GoalPart): Safe {
  if (p.state === "done" || p.state === "stuck" && p.by) return html`<span class="meta"><span><bdi>${p.by}</bdi> ${p.state === "done" ? "marked it done" : "said it is stuck"}</span>${p.at ? when(p.at) : ""}</span>${p.note ? html`<span class="meta"><bdi>${p.note}</bdi></span>` : ""}`;
  if (p.state === "taken_back") return html`<span class="meta"><span><bdi>${p.by}</bdi> took it back</span>${p.at ? when(p.at) : ""}</span>`;
  if (p.state === "stuck") return html`<span class="meta">The agent could not do it. ${reason(p.why ?? "failed")}</span>`;
  return p.why ? html`<span class="meta">${reason(p.why)}</span>` : html``;
}
const state = (p: GoalPart) => html`<span class="state ${STATE[p.state][0]}">${STATE[p.state][1]}</span>`;
const resultLink = (p: GoalPart) => (p.result && p.state !== "taken_back" ? html`<a class="btn quiet" href="/outcome/results/${p.result}">Read the result<span class="sr"> of ${p.departmentName}</span></a>` : "");

/** On a department's page: its own tasks and nothing about other departments. */
export function tasksSection(me: Me, tasks: GoalTask[]): Safe {
  if (!tasks.length) return html``;
  const act = (t: GoalTask, what: string) => `/goal-parts/${t.id}/${what}`;
  const note = (t: GoalTask, what: "done" | "stuck", label: string, button: string) => html`<form class="row" method="post" action="${act(t, what)}">${csrfField(me.csrf)}
    <label>${label} <input type="text" name="note" maxlength="500"${what === "stuck" ? html` required` : ""}></label><button${what === "done" ? html` class="go"` : ""}>${button}</button></form>`;
  return html`<section id="tasks"><h2>Tasks from your admin</h2>${tasks.map((t) => html`<div class="panel block">
    <p><strong><bdi>${t.task}</bdi></strong></p>
    <p class="quiet-line">The goal: <bdi>${t.words}</bdi></p>
    <p>${state(t)} ${lateWords(t.due, t.late)}</p>${said(t)}
    <div class="links">${resultLink(t)}${t.state === "done" || t.state === "stuck" && t.by ? post(me, act(t, "undo"), "Undo") : ""}</div>
    ${t.state !== "done" ? note(t, "done", "Note (you may leave this empty)", "Done") : ""}
    ${t.state !== "done" && !(t.state === "stuck" && t.by) ? html`<details><summary>We are stuck</summary>${note(t, "stuck", "What stops you?", "We are stuck")}</details>` : ""}</div>`)}</section>`;
}

const options = (me: Me, chosen: string) => html`<option value="">Choose a department</option>${me.departments.map((d) => html`<option value="${d.slug}"${d.slug === chosen ? html` selected` : ""}>${d.name}</option>`)}`;

/** The split, to change before anything is given out. An empty task is left out. */
function splitForm(me: Me, g: Goal, typed: Draft | undefined): Safe {
  const rows: Row[] = typed?.rows.length ? typed.rows : [...(g.proposal?.parts ?? [])];
  const show = typed?.rows.length ? rows : [...rows, ...Array.from({ length: Math.max(2, 4 - rows.length) }, () => ({ department: "", task: "" }))];
  return html`<form method="post" action="/goals/${g.id}/give">${csrfField(me.csrf)}
    <p>One row for each task, at most two for a department. Change the words or the department. Clear the words of a row to leave it out.</p>
    ${show.slice(0, 13).map((r, i) => html`<div class="panel block" role="group" aria-label="Task ${i + 1}">
      <p><label>Department <select name="department">${options(me, r.department)}</select></label></p>
      <p><label>Task <textarea name="task" rows="2" maxlength="500">${r.task}</textarea></label></p></div>`)}
    <div class="links"><button class="go" name="do" value="give">Give out the work</button>${show.length < 13 ? html`<button name="do" value="more">More rows</button>` : ""}</div>
    <p class="quiet-line">Nothing is given out until you press Give out the work. Then each department's agent starts, and its people are told.</p></form>`;
}

function splitNews(me: Me, g: Goal, realAi: boolean): Safe {
  const ask = (label: string) => post(me, `/goals/${g.id}/split`, label);
  const s = g.split;
  if (g.proposal) return html`${g.standIn ? html`<p class="warn"><strong>Proposed without real AI.</strong> A plain rule picked departments from your words. It is not a plan.</p>` : ""}
    <p class="note">${g.proposal.parts.length ? "The agent's proposal is filled in below. " : "The agent proposed no task. "}<bdi>${g.proposal.left}</bdi></p>`;
  if (s.state === "waiting" || s.state === "working") {
    const held = s.why === "no_key" ? html`AI is not set up: there is no AI key. <a href="/ai-key">Add your key</a>, or write the split yourself below.`
      : s.why === "stopped" ? html`Agents are stopped, so the agent cannot propose a split now. You can write it yourself below; it can be given out after agents are started. <a href="/stop">Stop or start</a>`
      : s.why === "spend_cap" ? html`The monthly AI limit is reached, so the agent waits. You can write the split yourself below.`
      : html`The agent is working out a split. Reload this page in a minute to see it, or write it yourself below now.`;
    return html`<p class="${s.why && s.why !== "queued" ? "warn" : "note"}">${held}</p>`;
  }
  return html`${s.state === "failed" && s.why !== "cancelled" ? html`<p class="warn">The agent could not propose a split. ${reason(s.why ?? "failed")}</p>` : ""}
    ${g.stopped ? html`<p class="warn">Agents are stopped. You can write the split below; it can be given out after agents are started.</p>`
      : g.noKey ? html`<p class="warn">AI is not set up: there is no AI key. You can write and give out the split yourself; the agents start when a key is added.</p>` : ""}
    <p>${ask("Ask an agent to split it")}${realAi ? "" : html` <span class="quiet-line">Real AI is switched off: the proposal would be a test one.</span>`}</p>`;
}

export function goalPage(me: Me, g: Goal, realAi: boolean, notice?: Safe, typed?: Draft): Safe {
  const counted = g.parts.filter((p) => p.state !== "taken_back");
  const done = counted.filter((p) => p.state === "done").length;
  const at = `/goals/${g.id}`;
  const undo = (p: GoalPart) => post(me, `/goal-parts/${p.id}/undo`, "Undo", html`<input type="hidden" name="back" value="${at}">`);
  const actions = (p: GoalPart) => (g.state !== "open" ? "" : html`${p.state === "done" ? undo(p)
    : p.state === "taken_back" ? post(me, `/goal-parts/${p.id}/send-again`, "Send again")
    : html`${p.state === "stuck" ? html`${post(me, `/goal-parts/${p.id}/send-again`, "Send again")}${p.by ? undo(p) : ""}` : ""}${post(me, `/goal-parts/${p.id}/take-back`, "Take back")}`}`);
  const row = (p: GoalPart) => html`<li class="d-${p.department}">${key(p.department)}<div class="grow"><a class="name" href="/d/${p.department}">${p.departmentName}</a><span class="meta"><bdi>${p.task}</bdi></span>${said(p)}</div>
    <span class="side">${state(p)}${resultLink(p)}${actions(p)}</span></li>`;
  return html`${notice ?? ""}<p><a href="/goals">All goals</a></p>
    <section class="panel"><p><strong><bdi>${g.words}</bdi></strong></p><p class="quiet-line"><bdi>${g.by}</bdi> wrote it, ${when(g.at, false)}. ${lateWords(g.due, g.late)}</p></section>
    ${g.state === "draft" ? html`<h2>Who does what</h2>${splitNews(me, g, realAi)}${splitForm(me, g, typed)}`
      : html`<h2>${done} of ${counted.length} done</h2>
        ${g.state === "closed" ? html`<p class="note">This goal is closed. The departments no longer see it.</p>` : ""}
        ${g.stopped && g.state === "open" ? html`<p class="warn">Agents are stopped. Waiting tasks start after you start them again.</p>` : ""}
        ${g.parts.length ? html`<ul class="list rows goal-parts">${g.parts.map(row)}</ul>` : html`<p class="empty">No task was given out.</p>`}
        ${g.state === "open" ? html`<details class="fold"><summary>Add a task</summary><div class="in"><form method="post" action="${at}/add">${csrfField(me.csrf)}
          <p><label>Department <select name="department" required>${options(me, "")}</select></label></p><p><label>Task <textarea name="task" rows="2" required maxlength="500"></textarea></label></p><button class="go">Give out this task</button></form></div></details>` : ""}`}
    ${g.state === "closed" ? post(me, `${at}/reopen`, "Reopen the goal")
      : html`<h2>Finished with this goal?</h2><p class="quiet-line">Closing hides it from the departments. Work already given to an agent still finishes: take a task back first to stop it. You can reopen it.</p>${post(me, `${at}/close`, "Close the goal")}`}`;
}
