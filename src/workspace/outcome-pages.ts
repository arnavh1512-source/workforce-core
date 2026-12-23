import { csrfField, html, table, type Safe } from "../console/html.ts";
import { draftText, masked, toDocument, toText } from "./export/document.ts";
import { pdfCan } from "./export/pdf.ts";
import type { AskLine, Evidence, Me, OutcomeFilter, OutcomePage, Result, Schedule } from "./store.ts";

/**
 * The Outcome pages (ADR-0055). Everything from a result is people's or an
 * agent's text: escaped, and long numbers masked as in the downloads. No scripts.
 */
const t = (v: unknown) => html`<bdi>${masked(v)}</bdi>`;
const day = (at: string) => new Date(at).toISOString().slice(0, 10);
const KIND = { report: "Report", list: "List", text: "Text" } as const;
const STATUS = { new: "New", accepted: "Accepted", not_right: "Not right" } as const;
const STATE: Record<AskLine["state"], string> = { asked: "Asked", working: "Working", being_carried: "Being carried", arrived: "Arrived", sent_back: "Sent back: incomplete", cancelled: "Cancelled" };
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const scheduleWhen = (s: Schedule) => (s.every === "week" ? `Every ${WEEKDAYS[s.day - 1]}` : `Day ${s.day} of every month`);

const post = (me: Me, action: string, inner: Safe) => html`<form class="inline" method="post" action="${action}">${csrfField(me.csrf)}${inner}</form>`;

function askLines(me: Me, asks: AskLine[]): Safe {
  if (!asks.length) return html`<p class="empty">Nothing has been asked.</p>`;
  return table(["Asked", "Department", "What", "By", "Where it is", ""], asks.map((a) => [
    day(a.at), a.departmentName, html`${t(a.question)}${a.regular ? html` <small>(regular)</small>` : ""}`, a.by,
    a.result ? html`<a href="/outcome/results/${a.result}">${STATE[a.state]}</a>` : STATE[a.state],
    a.state === "asked" && (me.isAdmin || a.by === me.name) ? post(me, `/outcome/asks/${a.id}/cancel`, html`<button>Cancel</button>`) : "",
  ]));
}

export function outcomePage(me: Me, page: OutcomePage, f: OutcomeFilter): Safe {
  const option = (value: string, label: string, chosen: string | null | undefined) => html`<option value="${value}" ${value === (chosen ?? "") ? html`selected` : ""}>${label}</option>`;
  const last = page.results.at(-1);
  const keep = Object.entries(f).filter(([k, v]) => v && k !== "before") as Array<[string, string]>;
  return html`${page.testCompany ? html`<p class="note">This is a test company of the maker of the app: the maker can see its work.</p>` : ""}
    <p>Finished work of your departments arrives here, carried by Dash. Newest first.</p>
    ${page.departments.length ? html`<div class="cards">${page.departments.filter((d) => d.count).map((d) => html`<a href="/outcome?department=${d.slug}">${d.name}<br><small>${d.count} result${d.count === 1 ? "" : "s"}${d.new ? `, ${d.new} new` : ""}</small></a>`)}</div>` : html`<p class="empty">You are not in a department yet, so there is nothing to show. Ask a company admin to add you.</p>`}
    <form method="get" action="/outcome">
      <label>Words <input type="text" name="q" value="${f.q ?? ""}" maxlength="200"></label>
      <label>Department <select name="department">${option("", "All", f.department)}${page.departments.map((d) => option(d.slug, d.name, f.department))}</select></label>
      <label>Kind <select name="kind">${option("", "All", f.kind)}${Object.entries(KIND).map(([k, v]) => option(k, v, f.kind))}</select></label>
      <label>Arrived from <input type="date" name="from" value="${f.from ?? ""}"> to <input type="date" name="to" value="${f.to ?? ""}"></label>
      <button>Search</button> <a href="/outcome">Show all</a></form>
    ${table(["Arrived", "Department", "Kind", "Result", "State"], page.results.map((r) => [
      day(r.arrivedAt), r.departmentName, KIND[r.kind],
      html`<a href="/outcome/results/${r.id}">${t(r.title)}</a><br><small>${t(r.answer)}</small>${r.adminsOnly ? html`<br><small>Company admins only</small>` : ""}`,
      `${STATUS[r.status]}${r.changed ? ", changed" : ""}`,
    ]))}
    ${page.more && last ? html`<p><a href="/outcome?${new URLSearchParams([...keep, ["before", last.id]]).toString()}">Older results</a></p>` : ""}
    <h2>What was asked for</h2>${askLines(me, page.asks)}`;
}

const HISTORY = { accepted: "accepted it", changed: "changed it", not_right: "said it is not right", asked: "asked about it", saved: "saved a copy into the files", sent: "sent a copy", undo: "undid a step" } as const;

export function resultPage(me: Me, r: Result, canKeep: boolean, notice?: Safe): Safe {
  const answer = r.edited?.answer ?? r.answer;
  const next = r.edited?.nextStep ?? r.nextStep;
  const text = r.kind === "text" ? (r.edited?.text ?? r.sections.at(-1)?.text ?? "") : null;
  const at = `/outcome/results/${r.id}`;
  const standing = r.history.find((h) => (h.action === "accepted" || h.action === "changed" || h.action === "not_right") && h.undoneBy === null);
  const formats: Array<[string, string]> = [...(pdfCan(toDocument(r)) ? ([["pdf", "PDF"]] as Array<[string, string]>) : []), ["docx", "Word"], ...(r.table ? ([["xlsx", "Excel"]] as Array<[string, string]>) : [])];
  const original = (label: string, was: string, changed: boolean) => (changed ? html`<details><summary>${label}, as the agent wrote it</summary><pre>${masked(was)}</pre></details>` : "");
  return html`${notice ?? ""}<p>${r.departmentName} · ${KIND[r.kind]} · made by ${r.agent} (${r.level}-level job) on ${day(r.madeAt)} · arrived ${day(r.arrivedAt)} · <strong>${STATUS[r.status]}</strong>${r.decidedBy ? ` by ${r.decidedBy}` : ""}. Advice: you decide.${r.adminsOnly ? " Company admins only." : ""}</p>
    <h2>Answer</h2><p>${t(answer)}</p>${original("Answer", r.answer, r.edited?.answer !== undefined)}
    <h2>What this can save</h2><p>${t(r.saving)}</p>
    <h2>Next step</h2><p>${t(next)}</p>${original("Next step", r.nextStep, r.edited?.nextStep !== undefined)}
    ${text !== null ? html`<h2>Text</h2><pre>${masked(text)}</pre>${original("Text", r.sections.at(-1)?.text ?? "", r.edited?.text !== undefined)}` : ""}
    ${(r.kind === "text" ? r.sections.slice(0, -1) : r.sections).map((s) => html`<h2>${masked(s.heading)}</h2><pre>${masked(s.text)}</pre>`)}
    ${r.table ? html`<h2>The list</h2>${table(r.table.columns.map((c) => masked(c)), r.table.rows.map((row) => row.map((c) => masked(c))))}` : ""}
    <h2>Evidence</h2><ul>${r.sources.map((s, i) => html`<li><a href="${at}/evidence/${i}">${t(s.label)}</a></li>`)}</ul>
    <h2>Your decision</h2><p>
      ${r.status === "new" ? post(me, `${at}/accept`, html`<button>Accept</button>`) : ""}
      ${standing ? post(me, `/outcome/changes/${standing.id}/undo`, html`<button>Undo: ${HISTORY[standing.action]}</button>`) : ""}</p>
    ${r.status !== "not_right" ? html`<details><summary>Change it</summary><form method="post" action="${at}/change">${csrfField(me.csrf)}
      <label>Answer <textarea name="answer" rows="3" maxlength="1000">${masked(answer)}</textarea></label>
      <label>Next step <textarea name="nextStep" rows="3" maxlength="1000">${masked(next)}</textarea></label>
      ${text !== null ? html`<label>Text <textarea name="text" rows="10" maxlength="50000">${masked(text)}</textarea></label>` : ""}<button>Save my version</button></form></details>
    <details><summary>Not right</summary><form method="post" action="${at}/not-right">${csrfField(me.csrf)}<label>What is not right <input type="text" name="reason" required maxlength="500"></label><button>Not right</button></form></details>` : ""}
    ${r.adminsOnly ? "" : html`<details><summary>Ask about it</summary><form method="post" action="${at}/ask">${csrfField(me.csrf)}<label>Your question <input type="text" name="question" required maxlength="2000"></label><button>Ask</button></form></details>`}
    <h2>Take it with you</h2><p>${formats.map(([ext, label]) => html`<a href="${at}/${ext}">${label}</a> · `)}<a href="${at}/copy">Copy the text</a>${formats[0]![0] === "pdf" ? "" : " (no PDF: it holds letters the PDF font cannot write)"}</p>
    ${canKeep && !r.adminsOnly ? post(me, `${at}/keep`, html`<label>As <select name="format">${formats.map(([ext, label]) => html`<option value="${ext}">${label}</option>`)}</select></label><button name="then" value="save">Save to ${r.departmentName} files</button><button name="then" value="send">Send with the Courier</button>`) : ""}
    <h2>History</h2>${table(["When", "Who", "What", "Note"], r.history.map((h) => [day(h.at), h.by ?? "-", `${HISTORY[h.action]}${h.undoneBy ? " (undone)" : ""}`, h.note ? t(h.note) : ""]))}
    <p><small>Receipt ${r.receipt}: delivered once by Dash.</small></p><p><a href="/outcome">Back to Outcome</a></p>`;
}

export function copyPage(r: Result): Safe {
  return html`<p>Click in the box, select all, and copy.</p>
    ${r.kind === "text" ? html`<label>The text alone <textarea readonly rows="12" cols="90">${draftText(r)}</textarea></label>` : ""}
    <label>The whole result <textarea readonly rows="24" cols="90">${toText(r)}</textarea></label>
    <p><a href="/outcome/results/${r.id}">Back to the result</a></p>`;
}

export function evidencePage(id: string, e: Evidence): Safe {
  return html`<p>Evidence for: ${t(e.title)}</p><h2>${t(e.label)}</h2>
    ${e.detail ? html`<pre>${masked(e.detail)}</pre>` : ""}
    ${(e.figures ?? []).map((g) => html`<h3>${t(g.label)}: ${t(g.value)} ${g.unit ?? ""}</h3>
      ${g.tool ? html`<p>Worked out by ${g.tool}.</p>` : ""}${g.calc ? html`<pre>${masked(g.calc)}</pre>` : ""}
      ${g.records.length ? table(["File", "Row", "Record"], g.records.map((x) => [t(x.file), x.row, t(x.data)])) : html`<p class="empty">No record is kept for this figure.</p>`}`)}
    ${!e.detail && !e.figures?.length ? html`<p class="empty">Nothing more is kept for this.</p>` : ""}
    <p><a href="/outcome/results/${id}">Back to the result</a></p>`;
}

export function askPage(me: Me, department: { slug: string; name: string }, asks: AskLine[], regular: Schedule[], notice?: Safe): Safe {
  return html`${notice ?? ""}<p>Say what you want done. It shows below as asked, working, being carried and arrived, and arrives in Outcome. It waits as "Asked" until an agent for ${department.name} takes it.</p>
    <form method="post" action="/d/${department.slug}/ask">${csrfField(me.csrf)}<label>What do you want <textarea name="question" rows="3" required maxlength="2000"></textarea></label><button>Ask for work</button></form>
    <h2>Asked for</h2>${askLines(me, asks)}
    <h2>Regular work</h2>${table(["What", "When", ""], regular.map((s) => [t(s.question), scheduleWhen(s), me.isAdmin ? post(me, `/outcome/regular/${s.id}/end`, html`<input type="hidden" name="department" value="${department.slug}"><button>Stop repeating</button>`) : ""]))}
    ${me.isAdmin ? html`<form method="post" action="/d/${department.slug}/regular">${csrfField(me.csrf)}
      <label>What, every time <input type="text" name="question" required maxlength="2000"></label>
      <label>Day <select name="when">${WEEKDAYS.map((w, i) => html`<option value="week:${i + 1}">Every ${w}</option>`)}${Array.from({ length: 28 }, (_, i) => html`<option value="month:${i + 1}">Day ${i + 1} of every month</option>`)}</select></label><button>Set regular work</button></form>` : html`<p>A company admin sets regular work.</p>`}
    <p><a href="/d/${department.slug}">Back to ${department.name}</a></p>`;
}

/** On each department's page. */
export const departmentLinks = (slug: string): Safe => html`<p><a href="/d/${slug}/ask">Ask for work</a> · <a href="/outcome?department=${slug}">Finished work</a></p>`;
