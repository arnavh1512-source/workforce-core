import { html, csrfField, Safe } from "../console/html.ts";
import { icon, sign, table } from "./ui.ts";
import { BUILDINGS, TOWN_ORDER } from "./look/art.ts";
import { weekChart } from "./week-chart.ts";
import { BUSINESS_KINDS } from "./business-kinds.ts";
import { inviteMail, mailto, WHO_CAN_USE } from "./mailto.ts";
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
  /** It asked to be erased (ADR-0099). `due`: the waiting time is over. */
  leaving?: { from: string; due: boolean } | null;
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
  if (c.leaving?.due) why.push([2, "asked to be erased, and may be now"]);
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

const SLUG_OF = new Map(DEPARTMENT_NAMES.map(([slug, name]) => [name, slug]));
/** A company keeps the same building wherever it is drawn. Which one says nothing about it. */
export function buildingOf(id: string): Safe {
  let n = 0;
  for (const ch of id) n = (n * 31 + ch.codePointAt(0)!) % 9973;
  return new Safe(`<span class="building">${BUILDINGS[TOWN_ORDER[n % TOWN_ORDER.length]!] ?? ""}</span>`);
}

const DAY = 86_400_000;
const indiaDay = (at: number) => Math.floor((at + 5.5 * 3_600_000) / DAY);
/** When a company was last used, in words; days are India's. */
export function lastUsedWords(at: string | null, now = Date.now()): string {
  if (!at) return "Never used";
  const days = Math.max(0, indiaDay(now) - indiaDay(Date.parse(at)));
  return days === 0 ? "Last used today" : days === 1 ? "Last used yesterday" : `Last used ${days} days ago`;
}

const LAMPS: Record<Health["level"], Parameters<typeof icon>[0]> = { needs: "warn", quiet: "clock", fine: "check", closed: "lock" };
/** A state by colour, drawing and word together. */
export const lamp = (level: Health["level"], words: string): Safe => html`<span class="lamp ${level}">${icon(LAMPS[level])}${words}</span>`;

/** Asked work as one bar: finished, failed (striped) and still open. The numbers are beside it in words. */
export function workBar(w: { asked: number; finished: number; failed: number }): Safe {
  if (!w.asked) return html``;
  const part = (n: number) => Math.round((n / w.asked) * 1000) / 10;
  const done = part(w.finished), failed = part(w.failed);
  return new Safe(`<svg class="share" viewBox="0 0 100 8" preserveAspectRatio="none" aria-hidden="true"><rect class="rest" width="100" height="8"/><rect class="finished" width="${done}" height="8"/><rect class="failed" x="${done}" width="${failed}" height="8"/></svg>`);
}
function workLine(w: Overview["work"]): string {
  if (!w.asked) return "Nothing asked in 30 days";
  return [`${w.asked} asked`, w.finished ? `${w.finished} finished` : "", w.failed ? `${w.failed} failed` : "", w.waiting ? `${w.waiting} waiting` : ""].filter(Boolean).join(" \u00b7 ");
}

const signs = (names: readonly string[]) => html`<ul class="signs" aria-hidden="true">${names.map((n) => {
  const slug = SLUG_OF.get(n) ?? "other";
  return html`<li class="d-${slug}" title="${n}">${sign(slug)}</li>`;
})}</ul>`;

const STATES: ReadonlyArray<readonly [Health["level"] | "", string]> = [["", "All"], ["needs", "Needs you"], ["quiet", "Quiet"], ["fine", "Fine"], ["closed", "Closed"]];

/** The cards, those that need the owner first. A search box once there are more than ten. */
export function companyCards(all: Overview[], query: string, state = ""): Safe {
  const q = query.trim().toLowerCase();
  const want = STATES.some(([s]) => s === state) ? state : "";
  const judged = all.map((c) => ({ c, h: health(c) }));
  const shown = judged.filter(({ c, h }) => (!q || c.id.includes(q) || c.name.toLowerCase().includes(q)) && (!want || h.level === want))
    .sort((a, b) => a.h.rank - b.h.rank || a.c.name.localeCompare(b.c.name));
  const chips = all.length > 1 ? html`<nav class="filter" aria-label="Show companies by state">${STATES.map(([s, label]) => {
    const n = s ? judged.filter((x) => x.h.level === s).length : all.length;
    return n ? html`<a href="/companies${s ? `?state=${s}` : ""}"${s === want && !q ? html` aria-current="true"` : ""}>${label} <span>${n}</span></a>` : "";
  })}</nav>` : "";
  return html`<div class="toolbar">${chips}${all.length > 10 ? html`<form method="get" action="/companies" class="search"><label class="sr" for="find">Find a company by name</label><input type="search" id="find" name="q" value="${query}" maxlength="100" placeholder="Find a company by name"><button>Search</button></form>` : ""}</div>
    ${q || want ? html`<p class="muted">${shown.length} of ${all.length} companies. <a href="/companies">Show all</a></p>` : ""}
    ${shown.length ? html`<div class="companies">${shown.map(({ c, h }) => html`<section class="co ${h.level}">
      <div class="co-top">${buildingOf(c.id)}<div><h2><a href="/companies/${c.id}">${c.name}</a></h2>
      <p class="cid">Company id <a href="/companies/${c.id}">${c.id}</a>${c.test ? " (your test company)" : ""}</p></div></div>
      <p class="health">${lamp(h.level, h.words)}</p>
      ${signs(c.departments)}
      <p class="names"><strong>Departments:</strong> ${c.departments.join(", ")}</p>
      ${workBar(c.work)}<p class="nums">${workLine(c.work)}</p>
      <p class="meta">${c.disabled ? "Closed: nobody can sign in. " : ""}${lastUsedWords(c.lastUsed)} \u00b7 ${c.active} ${c.active === 1 ? "person" : "people"} active${c.aiKey === "working" || c.disabled ? "" : html` \u00b7 AI key ${keyWords(c.aiKey)}`}${c.percent >= 80 ? html` \u00b7 ${c.percent}% of the AI limit used` : ""}</p>
      ${c.help || c.feedback ? html`<p class="waits">${c.help ? html`<a href="/help">${c.help} help message${c.help === 1 ? "" : "s"} waiting</a>` : ""}${c.feedback ? feedbackLine(c.feedback) : ""}</p>` : ""}</section>`)}</div>`
      : html`<p class="empty">${!all.length ? "No company yet." : q ? "No company has that name." : "No company is in this state."}</p>`}`;
}

export type NewCompany = { id: string; name: string; kind: string; departments: string[] | null; adminName: string; adminEmail: string; test: boolean; /** the request for access it was filled from */ request?: string };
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

const DOES: Record<string, string> = {
  hr: "Leave, hiring and staff papers", finance: "Money in, money out and budgets", sales: "Leads, quotes and follow-ups",
  customer_support: "Customer questions and replies", legal: "Contracts, rules and renewals", it: "Computers, accounts and access",
  procurement: "Suppliers, orders and buying", marketing: "Campaigns, posts and content", invoices: "Bills to send and bills to pay",
  reports: "Regular reports, and Ambrose's answers", front_desk: "Enquiries and appointments", inventory: "Stock and what runs low",
  operations: "The day-to-day running",
};

/** Three short steps on one page. `open`: shown without being asked for, after a refusal or a suggestion. */
export function addForm(csrf: string, f: NewCompany, open = false): Safe {
  const suggested = suggestDepartments(f.kind);
  const kind = Object.hasOwn(BUSINESS_KINDS, f.kind) ? BUSINESS_KINDS[f.kind]!.label : "";
  return html`<section id="add" class="add${open ? " open" : ""}"><h2>Add a company</h2><p class="muted">Three short steps. Nothing is made until you press "Add the company". <a href="/companies">Back to all companies</a></p>
  <form method="post" action="/companies">${csrfField(csrf)}${f.request ? html`<input type="hidden" name="request" value="${f.request}">` : ""}
    <fieldset class="step"><legend><span>1</span> The company</legend>
      <label>Company name <input type="text" name="name" required maxlength="100" value="${f.name}"></label>
      <label>Company id (optional) <input type="text" name="id" maxlength="41" value="${f.id}" aria-describedby="id-help"></label>
      <p class="help" id="id-help">Its people type this to sign in. Leave empty to make it from the name.</p>
      <label>Kind of business (optional) <select name="kind"><option value="">Not chosen</option>${Object.entries(BUSINESS_KINDS).map(([k, v]) => html`<option value="${k}" ${f.kind === k ? html`selected` : ""}>${v.label}</option>`)}</select></label>
      <button name="suggest" value="yes" formnovalidate>Suggest departments for this kind</button>
    </fieldset>
    <fieldset class="step"><legend><span>2</span> Departments they get</legend>
      <p class="help">${suggested ? `The ones marked "Suggested" fit this kind of business: ${kind}. ` : ""}You can change this later. Outcome, where finished work arrives, is always there.</p>
      <div class="tiles">${DEPARTMENT_NAMES.map(([slug, name]) =>
        html`<label class="tile d-${slug}"><input type="checkbox" name="department" value="${slug}" ${!f.departments || f.departments.includes(slug) ? html`checked` : ""}>${sign(slug)}<span><b>${name}</b><small>${DOES[slug]}</small>${suggested?.includes(slug) ? html`<em>Suggested</em>` : ""}</span></label>`)}</div>
    </fieldset>
    <fieldset class="step"><legend><span>3</span> First admin</legend>
      <p class="help">The one person you invite. They invite everyone else.</p>
      <label>First admin's name <input type="text" name="admin_name" required maxlength="100" value="${f.adminName}"></label>
      <label>First admin's email <input type="text" name="admin_email" required maxlength="254" value="${f.adminEmail}"></label>
      <label class="check"><input type="checkbox" name="test" value="yes" ${f.test ? html`checked` : ""}> My own test company: I will see its work. This cannot be chosen later, and its people are told.</label>
    </fieldset>
    <button class="go">Add the company</button></form></section>`;
}

/** The owner's own mail, ready written (the app sends nothing). */
export function openInMail(email: string, name: string, link: string): Safe {
  const mail = inviteMail(name, link);
  return html`<p><a class="btn go" href="${mailto(email, mail.subject, mail.body)}">Open in my mail</a></p><p class="help">${WHO_CAN_USE}</p>`;
}

/** Shown once: the link, and a message to send with it. `email`: the admin's, for the owner's mail program. */
export function welcome(adminName: string, link: string, email = ""): Safe {
  return html`<div class="ok ready"><p><strong>The company is ready.</strong> The invite link is shown only this once. No email is sent: open it in your own mail, or copy this message and send it to the admin yourself.</p>
    ${email ? openInMail(email, adminName, link) : ""}
    <p class="help">Press on the message once to select all of it, then copy.</p>
    <pre class="copy">Hello ${adminName}, your Workforce is ready. Open this link, choose a password, and you are in. There is nothing to install: it works in your web browser.
The link works one time, for 7 days.
${link}</pre>
    <p>The admin's next three steps:</p><ol><li>Add your company's AI key (under your name, "AI key").</li><li>Open a department and add its files.</li><li>Invite your people (People) and tick their departments.</li></ol></div>`;
}

/** Each department as a tile with its switch. The reason is asked only when a tile is opened. */
export function departmentSwitches(csrf: string, id: string, work: CompanyWork): Safe {
  return html`<section id="departments"><h2>Departments</h2>
    <p>Switching one off hides it from the company. Nothing is deleted.</p>
    <details><summary>What happens exactly</summary><p>Its files, results and history come back when you switch it on. Waiting requests are cancelled. Its regular work and connected tools pause. Work already under way finishes and waits there. Ambrose does not read its files while it is off. The company's admins are told, with your reason. Ambrose keeps his answers with Reports, so he is off while Reports is off.</p></details>
    <ul class="switches">${work.departments.map((d) => html`<li class="d-${d.slug}${d.on ? "" : " off"}">
      <div class="dept">${sign(d.slug)}<b>${d.name}</b><span class="state">${d.on ? "On" : html`<strong>Off</strong>`}</span></div>
      <details><summary>${d.on ? "Switch off" : "Switch on"}<span class="sr"> ${d.name}</span></summary>
      <form method="post" action="/companies/${id}/departments">${csrfField(csrf)}<input type="hidden" name="department" value="${d.slug}"><input type="hidden" name="on" value="${d.on ? "no" : "yes"}">
        <label>Reason (the company reads this) <input type="text" name="reason" required maxlength="500" aria-label="Reason for ${d.name}"></label><button>${d.on ? "Switch off" : "Switch on"}</button></form></details></li>`)}</ul>
    <p class="muted">Outcome, where finished work arrives, is always on.</p></section>`;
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

/** A zero is a dash, so that a row shows what happened. */
const n = (x: number): Safe | number => (x ? x : html`<span class="nil">-<span class="sr"> none</span></span>`);

export function workTables(work: CompanyWork): Safe {
  const used = work.departments.filter(busy);
  const name = (d: DepartmentWork) => html`<span class="tag d-${d.slug}">${sign(d.slug)}${d.name}${d.on ? "" : " (off)"}</span>`;
  return html`<section id="work"><h2>What they have been working on, last 30 days</h2>
    <p>Numbers only: never a question, an answer, a file name, a person or what was spent. Companies are told that ${ownerName()} sees no more than this.</p>
    ${used.length ? html`<h3>Requests to agents</h3>${table(["Department", "Asked", "Finished", "Failed", "Waiting", "Accepted", "Changed", "Not right", "Usual time to an answer"], used.map((d) => [
        name(d), html`${n(d.asked)}${workBar(d)}`, n(d.finished), html`${n(d.failed)}${Object.entries(d.reasons).map(([r, k]) => html`<small>${k}: ${reason(r)}</small>`)}`, n(d.waiting), n(d.accepted), n(d.changed), n(d.notRight), duration(d.averageSeconds)]))}
      <h3>Regular work, goals and files between departments</h3>${used.some((d) => d.regular + d.goalsOpen + d.goalsDone + d.filesAsked + d.filesAskedOfIt > 0)
        ? table(["Department", "Regular work set", "Goal tasks open", "Goal tasks done", "Files it asked for", "Files asked of it"], used.map((d) => [
          name(d), n(d.regular), n(d.goalsOpen), n(d.goalsDone), n(d.filesAsked), n(d.filesAskedOfIt)]))
        : html`<p class="muted">None set, and no files asked between departments.</p>`}`
      : html`<p class="empty">Nothing was asked or set in the last 30 days.</p>`}
    <h3>By week</h3>${weekChart(work.weeks)}</section>`;
}
