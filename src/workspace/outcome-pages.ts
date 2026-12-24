import { csrfField, html, type Safe } from "../console/html.ts";
import { table } from "./ui.ts";
import { draftText, masked, toDocument, toText } from "./export/document.ts";
import { pdfCan } from "./export/pdf.ts";
import type { AskLine, Evidence, Me, OutcomeFilter, OutcomePage, Result, ResultRow, Schedule } from "./store.ts";
import { AGENT_DEPARTMENTS, type AgentDepartment } from "./runner-pages.ts";
import { ownerName } from "../console/owner-name.ts";
import { avatar, building, face, fileIcon, icon, key, tag, when } from "./ui.ts";
import { WORDS } from "./guide-words.ts";

const practiceTag = html`<span class="state new">${WORDS.practiceTag}</span> `;

/**
 * The Outcome pages (ADR-0055). Everything from a result is people's or an
 * agent's text: escaped, and long numbers masked as in the downloads. No scripts.
 */
const t = (v: unknown) => html`<bdi>${masked(v)}</bdi>`;
const day = (at: string) => when(at, false);
const KIND = { report: "Report", list: "List", text: "Text" } as const;
const STATUS = { new: "New", accepted: "Accepted", not_right: "Not right" } as const;
const STATE: Record<AskLine["state"], string> = { asked: "Asked", working: "Working", being_carried: "Being carried", arrived: "Arrived", sent_back: "Sent back: incomplete", cancelled: "Cancelled", failed: "Failed", nothing_new: "Done: nothing new to make" };
/** Why a request waits or failed, and what to do (ADR-0057). */
export const why = (): Record<string, string> => ({
  no_key: "Your admin must add an AI key.",
  no_answerer: "No agent answers questions about a result yet. Cancel it, or wait.",
  no_files: "Your admin must choose the files this agent works from.",
  no_info: "Your admin must fill in what this agent works from.",
  stopped: "Agents are stopped. It runs after they are started again.",
  queued: `Waiting for its turn. ${ownerName()} runs the agents.`,
  bad_file: "A chosen file could not be read. Choose another file, then ask again.",
  bad_info: "What the agent works from is not written as expected. Your admin can correct it, then ask again.",
  no_data: "There was nothing usable in the chosen files. Choose other files, then ask again.",
  no_contact_key: `${ownerName()} has not finished setting up Sales. Tell ${ownerName()}, then ask again.`,
  no_customer_key: `The export holds customer ids, which are not set up to be stored. Remove that column, or ask ${ownerName()}.`,
  dates: "The dates or payment words in the export can be read two ways. Upload a standard orders export, then ask again.",
  spend_cap: `The monthly AI limit is reached. A waiting job runs when the limit is raised or a new month starts; a failed one must be asked again. See AI money.`,
  budget: "The job would have cost more than one job may. Use smaller files, then ask again.",
  provider: "The AI service refused or could not be reached. Ask your admin to test the AI key, then ask again.",
  key: "The AI key could not be opened. Your admin should enter it again, then ask again.",
  crashed: `The job stopped three times. Tell ${ownerName()}, then ask again.`,
  failed: "Something went wrong. Ask again; if it fails again, use Get help.",
});
/** Said on every result that no real AI made (ADR-0057). */
export const STAND_IN = "Test result made without real AI";
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const scheduleWhen = (s: Schedule) => (s.every === "week" ? `Every ${WEEKDAYS[s.day - 1]}` : `Day ${s.day} of every month`);

const post = (me: Me, action: string, inner: Safe) => html`<form class="inline" method="post" action="${action}">${csrfField(me.csrf)}${inner}</form>`;

function askLines(me: Me, asks: AskLine[]): Safe {
  if (!asks.length) return html`<p class="empty">Nothing has been asked.</p>`;
  return table(["Asked", "Department", "What", "By", "Where it is", ""], asks.map((a) => [
    day(a.at), a.departmentName, html`${a.practice ? practiceTag : ""}${t(a.question)}${a.regular ? html` <small>(regular)</small>` : ""}`, a.by,
    html`${a.result ? html`<a href="/outcome/results/${a.result}">${STATE[a.state]}</a>` : STATE[a.state]}${a.why && Object.hasOwn(why(), a.why) ? html`<br><small>${why()[a.why]}</small>` : ""}`,
    a.state === "asked" && (me.isAdmin || a.by === me.name) ? post(me, `/outcome/asks/${a.id}/cancel`, html`<button>Cancel</button>`) : "",
  ]));
}

const STATE_TAG: Record<ResultRow["status"], string> = { new: "new", accepted: "ok", not_right: "bad" };

export function outcomePage(me: Me, page: OutcomePage, f: OutcomeFilter): Safe {
  const option = (value: string, label: string, chosen: string | null | undefined) => html`<option value="${value}" ${value === (chosen ?? "") ? html`selected` : ""}>${label}</option>`;
  const last = page.results.at(-1);
  const keep = Object.entries(f).filter(([k, v]) => v && k !== "before") as Array<[string, string]>;
  const filtered = !!(f.department || f.kind || f.from || f.to);
  const row = (r: ResultRow) => html`<li class="d-${r.department}">${key(r.department)}<div class="grow">${r.practice ? practiceTag : ""}${r.standIn ? html`<strong class="warn">${STAND_IN}</strong> ` : ""}<a class="name" href="/outcome/results/${r.id}">${t(r.title)}</a>
    <span class="meta">${t(r.answer)}</span><span class="meta"><span>${KIND[r.kind]}</span>${day(r.arrivedAt)}${r.adminsOnly ? html`<span>Company admins only</span>` : ""}</span></div>
    <span class="side">${tag(r.department, r.departmentName)}<span class="state ${STATE_TAG[r.status]}">${STATUS[r.status]}${r.changed ? ", changed" : ""}</span></span></li>`;
  return html`${page.testCompany ? html`<p class="note">This is a test company of ${ownerName()}: ${ownerName()} can see its work.</p>` : ""}
    <p>Finished work of your departments arrives here, carried by Dash. Newest first.</p>
    ${page.departments.length ? html`<ul class="chips">${page.departments.filter((d) => d.count).map((d) => html`<li class="d-${d.slug}"><a href="/outcome?department=${d.slug}">${key(d.slug)}<span>${d.name}<small>${d.count} result${d.count === 1 ? "" : "s"}${d.new ? `, ${d.new} new` : ""}</small></span></a></li>`)}</ul>` : html`<p class="empty">You are not in a department yet, so there is nothing to show. Ask a company admin to add you.</p>`}
    <form method="get" action="/outcome" role="search">
      <div class="row search"><input type="text" name="q" aria-label="Words to find" placeholder="Search results" value="${f.q ?? ""}" maxlength="200"><button class="go">Search</button></div>
      <details class="fold"${filtered ? html` open` : ""}><summary>Filters${icon("chev", "i chev")}</summary><div class="in field-row">
        <label>Department <select name="department">${option("", "All", f.department)}${page.departments.map((d) => option(d.slug, d.name, f.department))}</select></label>
        <label>Kind <select name="kind">${option("", "All", f.kind)}${Object.entries(KIND).map(([k, v]) => option(k, v, f.kind))}</select></label>
        <label>Arrived from <input type="date" name="from" value="${f.from ?? ""}"></label><label>to <input type="date" name="to" value="${f.to ?? ""}"></label></div></details>
      ${keep.length ? html`<p><a href="/outcome">Show all</a></p>` : ""}</form>
    ${page.results.length ? html`<ul class="list rows results">${page.results.map(row)}</ul>` : html`<div class="empty-room">${building("outcome")}<p>Nothing here yet. Finished work of your departments arrives by itself.</p></div>`}
    ${page.more && last ? html`<p><a href="/outcome?${new URLSearchParams([...keep, ["before", last.id]]).toString()}">Older results</a></p>` : ""}
    <h2>What was asked for</h2>${askLines(me, page.asks)}`;
}

const HISTORY = { accepted: "accepted it", changed: "changed it", not_right: "said it is not right", asked: "asked about it", saved: "saved a copy into the files", sent: "sent a copy", undo: "undid a step" } as const;

/** A report's words as a page: paragraphs, lists and tables. Only the shapes agents write; everything else is a paragraph. */
export function prose(text: string): Safe {
  const shape = (l: string) => (/^- /.test(l) ? "ul" : /^\d{1,2}\. /.test(l) ? "ol" : /^\|.*\|$/.test(l) ? "table" : "p");
  const groups: { as: string; lines: string[] }[] = [];
  for (const l of masked(text).split("\n").map((x) => x.trim())) {
    const as = l ? shape(l) : "gap";
    if (as !== "p" && groups.at(-1)?.as === as) groups.at(-1)!.lines.push(l);
    else groups.push({ as, lines: [l] });
  }
  const cells = (l: string) => l.slice(1, -1).split("|").map((c) => c.trim());
  return html`${groups.map(({ as, lines }) =>
    as === "gap" ? "" : as === "ul" ? html`<ul>${lines.map((l) => html`<li>${l.slice(2)}</li>`)}</ul>`
    : as === "ol" ? html`<ol start="${parseInt(lines[0]!, 10)}">${lines.map((l) => html`<li>${l.replace(/^\d+\. /, "")}</li>`)}</ol>`
    : as === "table" && lines.length > 1 ? table(cells(lines[0]!), lines.slice(1).map(cells))
    : lines.map((l) => html`<p>${l}</p>`))}`;
}

export function resultPage(me: Me, r: Result, canKeep: boolean, notice?: Safe, money?: Safe): Safe {
  const answer = r.edited?.answer ?? r.answer;
  const next = r.edited?.nextStep ?? r.nextStep;
  const text = r.kind === "text" ? (r.edited?.text ?? r.sections.at(-1)?.text ?? "") : null;
  const at = `/outcome/results/${r.id}`;
  const standing = r.history.find((h) => (h.action === "accepted" || h.action === "changed" || h.action === "not_right") && h.undoneBy === null);
  const formats: Array<[string, string]> = [...(pdfCan(toDocument(r)) ? ([["pdf", "PDF"]] as Array<[string, string]>) : []), ["docx", "Word"], ...(r.table ? ([["xlsx", "Excel"]] as Array<[string, string]>) : [])];
  const original = (label: string, was: string, changed: boolean) => (changed ? html`<details><summary>${label}, as the agent wrote it</summary><pre>${masked(was)}</pre></details>` : "");
  return html`${notice ?? ""}${r.standIn ? html`<h2 class="warn">${STAND_IN}</h2>` : ""}${r.practice ? html`<div class="note"><p>${practiceTag}${WORDS.practiceResult}</p>${post(me, `/practice/${r.department}/remove`, html`<button>${WORDS.practiceRemove}</button>`)}</div>` : ""}
    <p class="row">${tag(r.department, r.departmentName)}<span class="state ${STATE_TAG[r.status]}">${STATUS[r.status]}</span></p>
    <p class="quiet-line">${KIND[r.kind]} · made by ${r.agent} (${r.level}-level job), ${day(r.madeAt)}${r.decidedBy ? html` · ${STATUS[r.status]} by ${r.decidedBy}` : ""}. Advice: you decide.${r.adminsOnly ? " Company admins only." : ""}</p>${money ?? ""}
    <ol class="route" aria-label="Where this result has been"><li>${face("worker")}<b>Worked</b>${when(r.madeAt)}</li><li>${face("dash")}<b>Carried here</b>${when(r.arrivedAt)}</li>
      <li class="now">${avatar(me.name)}<b>Your decision</b>${r.status === "new" ? "waiting" : STATUS[r.status].toLowerCase()}</li></ol>
    <div class="cols"><article class="sheet">
    <h2>Answer</h2><p class="answer">${t(answer)}</p>${original("Answer", r.answer, r.edited?.answer !== undefined)}
    <h2>What this can save</h2><p>${t(r.saving)}</p>
    <h2>Next step</h2><p>${t(next)}</p>${original("Next step", r.nextStep, r.edited?.nextStep !== undefined)}
    <div class="decide"><h2>Your decision</h2><p><small>Accept records that you checked it. It never sends anything: no email, message or payment channel is connected.</small></p><p class="links">
      ${r.status === "new" ? post(me, `${at}/accept`, html`<button class="go">Accept</button>`) : ""}
      ${standing ? post(me, `/outcome/changes/${standing.id}/undo`, html`<button>Undo: ${HISTORY[standing.action]}</button>`) : ""}</p>
    ${r.status !== "not_right" ? html`<details><summary>Change it</summary><form method="post" action="${at}/change">${csrfField(me.csrf)}
      <label>Answer <textarea name="answer" rows="3" maxlength="1000">${masked(answer)}</textarea></label>
      <label>Next step <textarea name="nextStep" rows="3" maxlength="1000">${masked(next)}</textarea></label>
      ${text !== null ? html`<label>Text <textarea name="text" rows="10" maxlength="50000">${masked(text)}</textarea></label>` : ""}<button>Save my version</button></form></details>
    <details><summary>Not right</summary><form method="post" action="${at}/not-right">${csrfField(me.csrf)}<label>What is not right <input type="text" name="reason" required maxlength="500"></label><button>Not right</button></form></details>` : ""}
    ${r.adminsOnly || r.practice ? "" : html`<details><summary>Ask about it</summary><form method="post" action="${at}/ask">${csrfField(me.csrf)}<label>Your question <input type="text" name="question" required maxlength="2000"></label><button>Ask</button></form></details>`}</div>
    ${text !== null ? html`<h2>Text</h2><pre>${masked(text)}</pre>${original("Text", r.sections.at(-1)?.text ?? "", r.edited?.text !== undefined)}` : ""}
    ${(r.kind === "text" ? r.sections.slice(0, -1) : r.sections).map((s) => html`<h2>${masked(s.heading)}</h2>${r.kind === "report" ? prose(s.text) : html`<pre>${masked(s.text)}</pre>`}`)}
    ${r.table ? html`<h2>The list</h2>${table(r.table.columns.map((c) => masked(c)), r.table.rows.map((row) => row.map((c) => masked(c))))}` : ""}
    </article><aside>
    <h2>Take it with you</h2><p class="links">${formats.map(([ext, label]) => html`<a class="btn" href="${at}/${ext}">${label}</a>`)}<a class="btn" href="${at}/copy">Copy the text</a>${formats[0]![0] === "pdf" ? "" : " (no PDF: it holds letters the PDF font cannot write)"}</p>
    ${canKeep && !r.adminsOnly && !r.practice ? post(me, `${at}/keep`, html`<label>As <select name="format">${formats.map(([ext, label]) => html`<option value="${ext}">${label}</option>`)}</select></label><button name="then" value="save">Save to ${r.departmentName} files</button><button name="then" value="send">Send with the Courier</button>`) : ""}
    <h2>Evidence</h2><ul class="list rows">${r.sources.map((s, i) => html`<li>${fileIcon("file")}<a class="name grow" href="${at}/evidence/${i}">${t(s.label)}</a></li>`)}</ul>
    <h2>History</h2>${table(["When", "Who", "What", "Note"], r.history.map((h) => [day(h.at), h.by ?? "-", `${HISTORY[h.action]}${h.undoneBy ? " (undone)" : ""}`, h.note ? t(h.note) : ""]))}
    <p><small>Receipt ${r.receipt}: delivered once by Dash.</small></p><p><a href="/outcome">Back to Outcome</a></p></aside></div>`;
}

export function copyPage(r: Result): Safe {
  return html`${r.standIn ? html`<h2 class="warn">${STAND_IN}</h2>` : ""}<p>Click in the box, select all, and copy.</p>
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

export function askPage(me: Me, department: { slug: string; name: string }, asks: AskLine[], regular: Schedule[], notice?: Safe, money?: Safe, filled = ""): Safe {
  const connected = Object.hasOwn(AGENT_DEPARTMENTS, department.slug) ? AGENT_DEPARTMENTS[department.slug as AgentDepartment] : null;
  return html`${notice ?? ""}<p>Ask your ${department.name} agent anything, in your own words: a report, a reason, a plan, a message, or what to do next. It goes through ${me.isAdmin ? "all of the company's files" : `${department.name}'s files`} and the answer arrives in Outcome.</p>
    <form method="post" action="/d/${department.slug}/ask">${csrfField(me.csrf)}<label>What do you want <textarea name="question" rows="3" required maxlength="2000">${filled}</textarea></label><button>Ask for work</button></form>${money ?? ""}
    ${connected ? html`<details><summary>Or the usual job</summary><p>${connected.does} <a href="/d/${department.slug}/agent">What it works from</a></p>
      <form method="post" action="/d/${department.slug}/ask">${csrfField(me.csrf)}<input type="hidden" name="usual" value="1"><label>${department.slug === "front_desk" ? "The customer's message" : "A note for it"} <textarea name="question" rows="2" required maxlength="2000"></textarea></label><button>Start the usual job</button></form></details>` : ""}
    <h2>Asked for</h2>${askLines(me, asks)}
    <h2>Regular work</h2>${table(["What", "When", ""], regular.map((s) => [t(s.question), scheduleWhen(s), me.isAdmin ? post(me, `/outcome/regular/${s.id}/end`, html`<input type="hidden" name="department" value="${department.slug}"><button>Stop repeating</button>`) : ""]))}
    ${me.isAdmin ? html`<form method="post" action="/d/${department.slug}/regular">${csrfField(me.csrf)}
      <label>What, every time <input type="text" name="question" required maxlength="2000"></label>
      <label>Day <select name="when">${WEEKDAYS.map((w, i) => html`<option value="week:${i + 1}">Every ${w}</option>`)}${Array.from({ length: 28 }, (_, i) => html`<option value="month:${i + 1}">Day ${i + 1} of every month</option>`)}</select></label><button>Set regular work</button></form>` : html`<p>A company admin sets regular work.</p>`}
    <p><a href="/d/${department.slug}">Back to ${department.name}</a></p>`;
}

/** On each department's page. */
export const departmentLinks = (slug: string): Safe => html`<p class="links"><a class="btn go" href="/d/${slug}/ask">Ask for work</a><a class="btn" href="/outcome?department=${slug}">Finished work</a>${Object.hasOwn(AGENT_DEPARTMENTS, slug) ? html`<a class="btn" href="/d/${slug}/agent">The agent</a>` : ""}<a class="btn" href="/meet/${slug}">What it can do</a></p>`;
