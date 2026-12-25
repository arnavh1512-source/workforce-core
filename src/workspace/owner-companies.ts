import { html, table, csrfField, type Safe } from "../console/html.ts";
import { BUSINESS_KINDS } from "./business-kinds.ts";
import { ownerName } from "../console/owner-name.ts";

/**
 * What the app's owner sees of all companies (ADR-0080): one card each, the form that adds one,
 * and on a company's page its departments and counts of their work. Never a question, an answer,
 * a file name, a person or an amount spent.
 */
export const DEPARTMENT_NAMES: ReadonlyArray<readonly [string, string]> = [
  ["hr", "HR"], ["finance", "Finance"], ["sales", "Sales"], ["customer_support", "Customer support"], ["legal", "Legal/Compliance"], ["it", "IT"],
  ["procurement", "Procurement"], ["marketing", "Marketing"], ["invoices", "Invoices"], ["reports", "Reports"], ["front_desk", "Front desk"],
  ["inventory", "Inventory"], ["operations", "Operations"],
];

export type Overview = {
  id: string; name: string; createdAt: string; disabled: boolean; test: boolean; active: number; admins: number; departments: string[];
  work: { asked: number; finished: number; failed: number; waiting: number };
  lastUsed: string | null; aiKey: "untested" | "working" | "not_working" | null; percent: number; help: number; feedback: number;
};
export type DepartmentWork = {
  slug: string; name: string; on: boolean; asked: number; finished: number; failed: number; waiting: number; reasons: Record<string, number>;
  averageSeconds: number | null; accepted: number; changed: number; notRight: number; regular: number; goalsOpen: number; goalsDone: number;
  filesAsked: number; filesAskedOfIt: number;
};
export type CompanyWork = { departments: DepartmentWork[]; weeks: Array<{ week: string; asked: number; finished: number; failed: number }> };

export type Health = { level: "needs" | "quiet" | "fine" | "closed"; words: string; rank: number };
const QUIET_DAYS = 14;

/** One plain word for a company, and why. `rank`: the smaller, the further up the list. */
export function health(c: Overview, now = Date.now()): Health {
  if (c.disabled) return { level: "closed", words: "Closed", rank: 100 };
  const why: Array<[number, string]> = [];
  if (c.admins === 0) why.push([1, "no admin yet"]);
  if (c.help > 0) why.push([2, `${c.help} help message${c.help === 1 ? "" : "s"} waiting`]);
  if (c.percent >= 100) why.push([3, "AI limit reached"]);
  if (c.admins > 0 && !c.aiKey) why.push([4, "no AI key"]);
  if (c.aiKey === "not_working") why.push([4, "AI key not working"]);
  // Three or more, and at least a third of what ended.
  if (c.work.failed >= 3 && c.work.failed * 3 >= c.work.failed + c.work.finished) why.push([5, `many failures (${c.work.failed} in 30 days)`]);
  if (why.length) {
    why.sort((a, b) => a[0] - b[0]);
    return { level: "needs", words: `Needs you: ${why.map((x) => x[1]).join(", ")}`, rank: why[0]![0] };
  }
  const since = Date.parse(c.lastUsed ?? c.createdAt);
  if (now - since > QUIET_DAYS * 86_400_000) return { level: "quiet", words: `Quiet: not used for ${QUIET_DAYS} days`, rank: 50 };
  return { level: "fine", words: "Fine", rank: 60 };
}

const KEY_WORDS = { untested: "set, not tested", working: "set, working", not_working: "set, not working" } as const;
export const keyWords = (k: Overview["aiKey"]) => (k ? KEY_WORDS[k] : "not set");
/** What the company wrote on its Feedback page that has not been checked yet: read and checked on the owner's Feedback review. */
export const feedbackLine = (n: number): Safe => (n ? html`<a href="/owner">${n} new feedback message${n === 1 ? "" : "s"}</a>` : html`No new feedback`);

const day = (at: string) => new Date(at).toISOString().slice(0, 10);
const workLine = (w: Overview["work"]) => (w.asked ? `asked ${w.asked}, finished ${w.finished}, failed ${w.failed}, waiting ${w.waiting}` : "nothing asked");

/** The cards, those that need the owner first. A search box once there are more than ten. */
export function companyCards(all: Overview[], query: string): Safe {
  const q = query.trim().toLowerCase();
  const shown = all.filter((c) => !q || c.id.includes(q) || c.name.toLowerCase().includes(q))
    .map((c) => ({ c, h: health(c) })).sort((a, b) => a.h.rank - b.h.rank || a.c.name.localeCompare(b.c.name));
  return html`${all.length > 10 ? html`<form method="get" action="/companies"><label>Find a company by name <input type="text" name="q" value="${query}" maxlength="100"></label><button>Search</button></form>` : ""}
    ${q ? html`<p>${shown.length} of ${all.length} companies. <a href="/companies">Show all</a></p>` : ""}
    ${shown.length ? shown.map(({ c, h }) => html`<section class="card ${h.level}">
      <h2>${c.name} · <a href="/companies/${c.id}">${c.id}</a>${c.test ? " (your test company)" : ""}</h2>
      <p class="health">${h.words}</p>
      <p>${c.disabled ? "Closed: nobody can sign in" : "Open"} · ${c.active} ${c.active === 1 ? "person" : "people"} active · last used ${c.lastUsed ? day(c.lastUsed) : "never"}
        · AI key ${keyWords(c.aiKey)} · ${c.percent}% of the AI limit used${c.help ? html` · ${c.help} help message${c.help === 1 ? "" : "s"} waiting` : ""}${c.feedback ? html` · ${feedbackLine(c.feedback)}` : ""}</p>
      <p><strong>Departments:</strong> ${c.departments.join(", ")}</p>
      <p><strong>Work, last 30 days:</strong> ${workLine(c.work)}</p></section>`) : html`<p class="empty">${all.length ? "No company has that name." : "No company yet. Add the first one below."}</p>`}`;
}

export type NewCompany = { id: string; name: string; kind: string; departments: string[] | null; adminName: string; adminEmail: string; test: boolean };
export const EMPTY_FORM: NewCompany = { id: "", name: "", kind: "", departments: null, adminName: "", adminEmail: "", test: false };

/** "Acme Traders Pvt. Ltd." gives "acme-traders-pvt-ltd". Empty if no letter is left to start with. */
export function suggestId(name: string): string {
  const id = name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^[^a-z]+/, "").slice(0, 40).replace(/-+$/, "");
  return id.length >= 2 ? id : "";
}

/** The departments a kind of business has questions or first files for, and Reports, where Ambrose keeps his answers. */
export function suggestDepartments(kind: string): string[] | null {
  const k = Object.hasOwn(BUSINESS_KINDS, kind) ? BUSINESS_KINDS[kind]! : null;
  if (!k) return null;
  const wanted = new Set([...Object.keys(k.departments), ...k.files.map((f) => f.department), "reports"]);
  return DEPARTMENT_NAMES.map(([slug]) => slug).filter((s) => wanted.has(s));
}

export function addForm(csrf: string, f: NewCompany): Safe {
  return html`<h2 id="add">Add a company</h2><form method="post" action="/companies">${csrfField(csrf)}
    <label>Company name <input type="text" name="name" required maxlength="100" value="${f.name}"></label>
    <label>Company id, which its people type to sign in (leave empty to make it from the name) <input type="text" name="id" maxlength="41" value="${f.id}"></label>
    <label>Kind of business (optional) <select name="kind"><option value="">Not chosen</option>${Object.entries(BUSINESS_KINDS).map(([k, v]) => html`<option value="${k}" ${f.kind === k ? html`selected` : ""}>${v.label}</option>`)}</select></label>
    <button name="suggest" value="yes" formnovalidate>Suggest departments for this kind</button>
    <fieldset class="ticks"><legend>Departments they get</legend>${DEPARTMENT_NAMES.map(([slug, name]) =>
      html`<label><input type="checkbox" name="department" value="${slug}" ${!f.departments || f.departments.includes(slug) ? html`checked` : ""}> ${name}</label>`)}
      <p>You can change this later. Outcome, where finished work arrives, is always there.</p></fieldset>
    <label>First admin's name <input type="text" name="admin_name" required maxlength="100" value="${f.adminName}"></label>
    <label>First admin's email <input type="text" name="admin_email" required maxlength="254" value="${f.adminEmail}"></label>
    <label><input type="checkbox" name="test" value="yes" ${f.test ? html`checked` : ""}> My own test company: I will see its work. This cannot be chosen later, and its people are told.</label>
    <button>Add the company</button></form>`;
}

/** Shown once: the link, and a message to copy and send with it. */
export function welcome(adminName: string, link: string): Safe {
  return html`<div class="ok"><p><strong>The company is ready.</strong> The invite link is shown only this once. No email is sent: copy this message and send it to the admin yourself.</p>
    <pre>Hello ${adminName}, your Workforce is ready. Open this link, choose a password, and you are in. There is nothing to install: it works in your web browser.
The link works one time, for 7 days.
${link}</pre>
    <p>The admin's next three steps:</p><ol><li>Add your company's AI key (under your name, "AI key").</li><li>Open a department and add its files.</li><li>Invite your people (People) and tick their departments.</li></ol></div>`;
}

/** Each department with its switch. */
export function departmentSwitches(csrf: string, id: string, work: CompanyWork): Safe {
  return html`<h2 id="departments">Departments</h2>
    <p>Switching one off hides it from the company. Nothing is deleted: its files, results and history come back when you switch it on. Waiting requests are cancelled. Its regular work and connected tools pause. Work already under way finishes and waits there. Ambrose does not read its files while it is off. The company's admins are told, with your reason. Ambrose keeps his answers with Reports, so he is off while Reports is off.</p>
    ${table(["Department", "Now", "Reason (the company reads this), then press"], work.departments.map((d) => [d.name, d.on ? "On" : html`<strong>Off</strong>`,
      html`<form class="inline reason" method="post" action="/companies/${id}/departments">${csrfField(csrf)}<input type="hidden" name="department" value="${d.slug}"><input type="hidden" name="on" value="${d.on ? "no" : "yes"}">
        <input type="text" name="reason" required maxlength="500" aria-label="Reason for ${d.name}"><button>${d.on ? "Switch off" : "Switch on"}</button></form>`]))}
    <p>Outcome, where finished work arrives, is always on.</p>`;
}

const REASONS: Record<string, string> = {
  no_key: "no AI key", bad_file: "files could not be read", no_data: "no files to work from", spend_cap: "AI limit reached", budget: "job too big",
  provider: "AI service refused or was down", key: "AI key could not be opened", crashed: "stopped three times", failed: "something went wrong",
};
const reason = (r: string) => REASONS[r] ?? "something went wrong";
function duration(seconds: number | null): string {
  if (seconds === null) return "-";
  if (seconds < 90) return "1 minute or less";
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} minutes`;
  if (seconds < 48 * 3600) return `${Math.round(seconds / 3600)} hours`;
  return `${Math.round(seconds / 86_400)} days`;
}
const busy = (d: DepartmentWork) => d.asked + d.accepted + d.changed + d.notRight + d.regular + d.goalsOpen + d.goalsDone + d.filesAsked + d.filesAskedOfIt > 0;

export function workTables(work: CompanyWork): Safe {
  const used = work.departments.filter(busy);
  const name = (d: DepartmentWork) => `${d.name}${d.on ? "" : " (off)"}`;
  return html`<h2 id="work">What they have been working on, last 30 days</h2>
    <p>Numbers only: never a question, an answer, a file name, a person or what was spent. Companies are told that ${ownerName()} sees no more than this.</p>
    ${used.length ? html`<h3>Requests to agents</h3>${table(["Department", "Asked", "Finished", "Failed", "Waiting", "Accepted", "Changed", "Not right", "Usual time to an answer"], used.map((d) => [
        name(d), d.asked, d.finished, html`${d.failed}${Object.entries(d.reasons).map(([r, n]) => html`<small>${n}: ${reason(r)}</small>`)}`, d.waiting, d.accepted, d.changed, d.notRight, duration(d.averageSeconds)]))}
      <h3>Regular work, goals and files between departments</h3>${table(["Department", "Regular work set", "Goal tasks open", "Goal tasks done", "Files it asked for", "Files asked of it"], used.map((d) => [
        name(d), d.regular, d.goalsOpen, d.goalsDone, d.filesAsked, d.filesAskedOfIt]))}`
      : html`<p class="empty">Nothing was asked or set in the last 30 days.</p>`}
    <h3>By week</h3>${table(["Week from", "Asked", "Finished", "Failed"], work.weeks.map((w) => [w.week, w.asked, w.finished, w.failed]))}`;
}
