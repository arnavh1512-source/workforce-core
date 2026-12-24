import { uploadForm } from "./agent-pages.ts";
import { passkeyButton, PASSKEY_SCRIPT } from "./passkey-pages.ts";
import { agentBar, AGENT_STYLE } from "./key-agents.ts";
import { CSS, csrfField, html, layout, postForm, table, when, type NavItem, type Safe } from "../console/html.ts";
import type { AgentCounts, Change, Department, Device, HelpStatus, Me, Notice, Person, State, StopStatus } from "./store.ts";
import { namedOwner, ownerName, ownerWhoRuns } from "../console/owner-name.ts";

/** The workspace site's pages (ADR-0042): the console's look and escaping, no scripts. */
export const STYLE = `${CSS}
.cards{display:flex;flex-wrap:wrap;gap:.75rem}.cards a.outcome{background:#fff6d6;border-color:#c99700}.cards a{display:block;min-width:11rem;padding:1rem;background:#fff;border:1px solid #ddd;border-radius:6px;color:#111;text-decoration:none;font-weight:600}

.note{background:#eaf4ff;border-left:4px solid #1f6fc4;padding:.5rem .75rem;margin:.5rem 0}.note,div.warn:has(>form){display:flex;gap:.5rem;align-items:center;justify-content:space-between}.note p,div.warn p{margin:.2rem 0}.person{background:#fff;border:1px solid #ddd;border-radius:6px;padding:.3rem .75rem;margin:.3rem 0;display:flex;flex-wrap:wrap;gap:0 1rem;align-items:center;justify-content:space-between}.person p{margin:.2rem 0;overflow-wrap:anywhere}.person details[open]{flex-basis:100%}summary{cursor:pointer;color:#1f6fc4}
fieldset{border:1px solid #ddd;margin:.3rem 0}fieldset label{display:inline-block;margin-right:.8rem}${AGENT_STYLE}
@media(max-width:40rem){.cards{gap:.4rem}.cards a{min-width:8.5rem;flex:1;padding:.5rem}h1{margin:.3rem 0}h2{margin:.6rem 0 .4rem}}`;

const PRODUCT = "Workforce";
const nav = (me: Me, help: HelpStatus & { from?: string }): NavItem[] => [["/", "Home"], ["/outcome", "Outcome"], ["/account", "My account"], ...(me.passkeys ? ([["/devices", "My devices"]] as NavItem[]) : []), ["/maker", "Our agents"], ["/feedback", "Give feedback"], ["/help", help.unread ? `Get help (${help.unread} new)` : "Get help"], ...(me.isAdmin ? ([["/people", "People"], ["/changes", "Changes"], ["/stop", "Stop agents"], ["/ai-key", "AI key"]] as NavItem[]) : [])];

export const signedOut = (title: string, body: Safe) => layout(title, body, { product: PRODUCT });
/** These are warnings; every other notice is news. */
const SECURITY = new Set(["password_reset", "owner_reset"]);
/** The person's notices, above every page: warnings first, then the newest; three at most, the rest folded. The text comes from the database and is escaped. */
const notices = (me: Me, list: Notice[]): Safe => {
  const one = (n: Notice) => html`<div class="${SECURITY.has(n.kind) ? "warn" : "note"}"><p>${namedOwner(n.text, n.kind === "owner_reset" || n.kind === "password_reset" ? `${ownerWhoRuns()},` : ownerName())}${n.department ? html` <a href="${n.kind.startsWith("result_") ? `/outcome?department=${n.department}` : `/d/${n.department}`}">Open</a>` : ""}</p><form method="post" action="/notices/${n.id}/dismiss">${csrfField(me.csrf)}<button>Dismiss</button></form></div>`;
  const sorted = [...list].sort((a, b) => Number(b.security) - Number(a.security) || Number(b.id) - Number(a.id));
  const rest = sorted.slice(3);
  return html`${sorted.slice(0, 3).map(one)}${rest.length ? html`<details class="more"><summary>and ${rest.length} more</summary>${rest.map(one)}</details>` : ""}`;
};
/** ADR-0051: on every page while agents are stopped. `null`: the switch could not be read, which counts as stopped. */
export function stopBanner(me: Me, s: StopStatus | null): Safe | "" {
  if (s && !s.stopped) return "";
  if (!s) return html`<div class="warn stopped"><p><strong>Whether agents are stopped cannot be checked.</strong> Until it can, they do nothing.</p></div>`;
  return html`<div class="warn stopped"><p><strong>Agents are stopped.</strong> ${s.byOwner ? ownerName() : "A company admin"} stopped them${s.at ? html` on ${when(s.at)}` : ""}. No agent reads, suggests or sends until they are started again. You can still open, add and work on files yourself.
    ${s.reason ? html` Reason: <bdi>${s.reason}</bdi>` : ""}${me.isAdmin ? html` <a href="/stop">Stop or start</a>` : ""}</p></div>`;
}
export const signedIn = (me: Me, title: string, body: Safe, list: Notice[] = [], counts: AgentCounts | null = null, stop: Safe | "" = "", help: HelpStatus & { from?: string } = { unread: 0, outage: null }) =>
  layout(title, html`${stop}${help.outage ? html`<p class="warn">From ${ownerName()}: ${help.outage}</p>` : ""}${notices(me, list)}${body}${help.from
    ? html`<p><a href="/help?from=${help.from}">Get help with this page</a></p>`
    : ""}`, { product: PRODUCT, user: me.name, csrf: me.csrf, nav: nav(me, help), signOut: "Sign out", top: agentBar(counts) });

/** A company admin's switch for their own company. */
export function stopPage(me: Me, s: StopStatus, notice?: Safe): Safe {
  return html`${notice ?? ""}<p>Stopping takes effect at once for your company: no new job is taken, no AI model is called, no tool runs and nothing is sent. What is under way waits where it is. People can still sign in and work by hand. It is written in Changes, and every admin is told.</p>
    ${s.byCompany
      ? html`<h2>Start again</h2>${s.byOwner ? html`<p class="warn">${ownerName()} has also stopped agents. Ending your stop does not start them.</p>` : ""}
        <form method="post" action="/stop/start">${csrfField(me.csrf)}<label>Note <input type="text" name="note" maxlength="500"></label>
        <label><input type="checkbox" name="confirm" value="yes" required> Yes, let the agents carry on</label><button>Start agents again</button></form>`
      : html`${s.byOwner ? html`<p class="warn">${ownerName()} stopped the agents. Only ${ownerName()} can start them again. You can add your own stop, which stays until a company admin ends it.</p>` : ""}
        <h2>Stop our agents</h2><form method="post" action="/stop">${csrfField(me.csrf)}<label>Why <input type="text" name="reason" required maxlength="500"></label><button>Stop agents</button></form>`}`;
}

const formField = (token: string) => html`<input type="hidden" name="form_token" value="${token}">`;

const sharedBox = html`<label><input type="checkbox" name="shared" value="yes"> This is a shared computer</label>`;

/** `passkeys`: they work at this address. `added`: the person has just set a password, so offer a passkey after it. */
export function loginPage(token: string, notice?: Safe, passkeys = false, added = false): Safe {
  const password = html`<form method="post" action="/login">${formField(token)}${added ? html`<input type="hidden" name="new" value="1">` : ""}
    <label>Company id <input type="text" name="company" autocomplete="organization" required maxlength="41"></label>
    <label>Email <input type="text" name="email" autocomplete="username" required maxlength="254"></label>
    <label>Password <input type="password" name="password" autocomplete="current-password" required></label>${sharedBox}<button>Sign in</button></form>
    <p>Forgot your password? Ask your company admin for a reset link.</p>`;
  if (!passkeys) return html`${notice ?? ""}${password}<p><a href="/login/code">Sign in with a backup code</a></p>`;
  return html`${notice ?? ""}<form method="post" action="/login/passkey">
    ${passkeyButton("get", "/login/passkey/options", "Use your fingerprint, face or PIN")}${sharedBox}</form>
    <p>No sensor on this computer? Press the button and choose your phone: your browser shows a code to scan with a phone that is near.
    Your fingerprint or face never leaves your device, and we never receive it.</p>
    <details${added ? html` open` : ""}><summary>Use a password instead</summary>${password}</details>
    <p><a href="/login/code">Sign in with a backup code</a></p>${PASSKEY_SCRIPT}`;
}

export function setPasswordPage(action: string, token: string, who: { companyName: string; company: string; email: string; purpose: string }, problem?: string, lost?: { required: boolean; devices: Device[] }): Safe {
  return html`${problem ? html`<p class="warn">${problem}</p>` : ""}
    <p>${who.purpose === "reset" ? "Choose a new password" : "Welcome. Choose your password"} for <strong>${who.email}</strong> at <strong>${who.companyName}</strong>.</p>
    <p>You sign in with the company id <code>${who.company}</code>, your email and this password.</p>
    <form method="post" action="${action}">${formField(token)}
      <label>New password (12 characters or more) <input type="password" name="password" autocomplete="new-password" required minlength="12"></label>
      <label>The same again <input type="password" name="again" autocomplete="new-password" required minlength="12"></label>${lost?.devices.length ? lostDevices(lost) : ""}<button>Save password</button></form>`;
}

const lostDevices = (lost: { required: boolean; devices: Device[] }): Safe =>
  html`<fieldset><legend>Devices that can sign in as you</legend><p>Tick every device you no longer have. It is removed when you save.
    ${lost.required ? html`Your company signs you in with a passkey, so all are ticked: untick only a device you still have.` : ""}</p>
    ${lost.devices.map((d) => html`<label><input type="checkbox" name="remove" value="${d.id}" ${lost.required ? html`checked` : ""}> <bdi>${d.name}</bdi> (added ${d.added}${d.lastUsed ? `, last used ${d.lastUsed}` : ""})</label>`)}</fieldset>`;

/** In the owner's order: drop files, my departments, then what waits for me. `drop`: whether files can be added here. */
export function homePage(me: Me, waiting: Record<string, number> = {}, counts: AgentCounts | null = null, drop = false): Safe {
  return html`${drop && me.departments.length ? html`<h2>Drop files</h2>${uploadForm(me, "/drop")}` : ""}<h2>Your departments</h2>
    ${me.departments.length ? html`<div class="cards"><a class="outcome" href="/outcome">Outcome<br><small>Finished work</small></a>${me.departments.map((d) => html`<a href="/d/${d.slug}">${d.name}${waiting[d.slug] ? html`<br><small>${waiting[d.slug]} new in the Courier</small>` : ""}</a>`)}</div>` : html`<p class="empty">You are not in a department yet. Ask a company admin to add you.</p>`}
    <h2>Waiting for you</h2>${counts ? html`<p><a href="/suggestions">${counts.suggestions} suggestion${counts.suggestions === 1 ? "" : "s"} waiting</a> · <a href="/questions">${counts.questions} question${counts.questions === 1 ? "" : "s"} waiting</a></p>` : ""}
    ${drop && me.departments.length ? html`<p><a href="/drop">Your files that are not filed yet</a></p>` : ""}
    <p class="empty">Hello ${me.name}. You are signed in at ${me.companyName}.</p>`;
}

export function accountPage(me: Me, notice?: Safe): Safe {
  return html`${notice ?? ""}<p>${me.name}, ${me.email}, at ${me.companyName}${me.isAdmin ? " (company admin)" : ""}.</p>
    <h2>Change password</h2><form method="post" action="/account/password">${csrfField(me.csrf)}
      <label>Current password <input type="password" name="current" autocomplete="current-password" required></label>
      <label>New password (12 characters or more) <input type="password" name="password" autocomplete="new-password" required minlength="12"></label>
      <label>The same again <input type="password" name="again" autocomplete="new-password" required minlength="12"></label><button>Change password</button></form>
    <h2>Sign out everywhere</h2><form method="post" action="/account/sign-out-everywhere">${csrfField(me.csrf)}<p>Ends every session of yours, this one too.</p><button>Sign out everywhere</button></form>`;
}

const boxes = (all: Department[], chosen: readonly string[]): Safe =>
  html`<fieldset><legend>Departments</legend>${all.map((d) => html`<label><input type="checkbox" name="department" value="${d.slug}" ${chosen.includes(d.slug) ? html`checked` : ""}> ${d.name}</label>`)}</fieldset>`;

/** An admin's departments are all of the company's, so `me.departments` is the full list here. */
export function peoplePage(me: Me, people: Person[], notice?: Safe, devices?: Record<string, number>): Safe {
  const post = (p: Person, what: string, inner: Safe) => postForm(me.csrf, `/people/${p.id}/${what}`, inner, "inline");
  const called = new Map(me.departments.map((d) => [d.slug, d.name]));
  const row = (p: Person) => html`<div class="person"><p><strong><bdi>${p.name}</bdi></strong> ${p.email} · ${p.status}${p.isAdmin ? ", admin" : ""} · ${p.departments.map((d) => called.get(d) ?? d).join(", ") || "no department"}</p>
    <details><summary>Edit</summary>
      ${post(p, "departments", html`${boxes(me.departments, p.departments)}<button>Save departments</button>`)}
      ${post(p, "rename", html`<p><input type="text" name="name" value="${p.name}" maxlength="100" required><button>Rename</button></p>`)}
      ${post(p, "admin", html`<input type="hidden" name="admin" value="${p.isAdmin ? "no" : "yes"}"><button>${p.isAdmin ? "Remove admin" : "Make admin"}</button>`)}
      ${p.status === "disabled" ? post(p, "enable", html`<button>Enable</button>`) : html`${post(p, "disable", html`<button>Disable</button>`)} ${post(p, "link", html`<button>${p.status === "invited" ? "New invite link" : "Password reset link"}</button>`)}`}
      ${devices ? html`<p><small>Devices: ${devices[p.id] ?? 0}</small></p>` : ""}</details></div>`;
  return html`${notice ?? ""}<p>There is no email sending: a link is shown to you once, and you pass it to the person yourself.</p>
    <p><a href="/left">Files left behind in Inboxes</a>${me.passkeys ? html` · <a href="/sign-in-rules">Sign-in rules</a>` : ""}</p>
    ${people.map(row)}
    <h2>Invite someone</h2><form method="post" action="/people/invite">${csrfField(me.csrf)}
      <label>Email <input type="text" name="email" required maxlength="254"></label>
      <label>Name <input type="text" name="name" required maxlength="100"></label>
      ${boxes(me.departments, [])}
      <label><input type="checkbox" name="admin" value="yes"> Company admin (sees every department and manages people)</label>
      <button>Invite</button></form>`;
}

export function linkNotice(link: string, purpose: "invite" | "reset", email: string): Safe {
  return html`<div class="ok"><p>${purpose === "invite" ? "Invite link" : "Password reset link"} for ${email}. It is shown only this once: copy it now and send it to them yourself. No email is sent. It works one time and expires in ${purpose === "invite" ? "7 days" : "1 day"}.</p><pre>${link}</pre></div>`;
}

/** Read when a page is made, so it carries the owner's name as set. */
const what = (): Record<string, string> => ({
  invited: "Invited", departments: "Changed departments", admin: "Changed admin rights", renamed: "Renamed", disabled: "Disabled", enabled: "Enabled", undo: "Undid a change",
  signed_in: "Signed in", signed_out: "Signed out", signed_out_everywhere: "Signed out everywhere", password_changed: "Changed their password", password_reset: "Reset their password",
  invite_accepted: "Accepted the invite", invite_link_made: "Made a new invite link", reset_link_made: "Made a password reset link", company_created: "Created the company",
  viewed_department: "Opened a department they are not in",
  viewed_file: "Opened a file in a department they are not in",
  viewed_parcel: "Opened a Courier parcel of a department they are not in",
  owner_reset_link_made: `${ownerWhoRuns()}, made a password reset link`, notice_dismissed: "Dismissed a password reset notice",
  agent_permission_on: "Allowed filing without asking", agent_permission_off: "Withdrew filing without asking", question_limit: "Changed the daily limit of questions",
  agent_requested: "Asked for a new agent", agent_request_cancelled: "Dropped an agent request", agent_quote_accepted: "Accepted an agent quote", agent_quote_declined: "Declined an agent quote",
  ai_key_added: "Added the AI key", ai_key_replaced: "Replaced the AI key", ai_key_removed: "Removed the AI key", agent_setup: "Changed what an agent works from", agent_setup_undone: "Undid a change to what an agent works from",
  lead_do_not_contact: "Put a Sales lead on the do-not-contact list", lead_removed: "Removed a Sales lead",
  agent_switched_on: "Switched an agent on", agent_paused: "Paused an agent", agent_resumed: "Let an agent carry on", agent_version_undone: "Went back to an agent's earlier version", agent_removed: "Removed an agent",
  agents_stopped: "Stopped the agents", agents_started: "Started the agents again",
  left_shown: "Opened the list of files waiting in an Inbox", left_handover: "Handed over waiting files", left_handover_undone: "Took back handed-over files",
  help_file_sent: `Sent a file with a help message to ${ownerName()}`, help_file_opened: `${ownerName()} opened a file sent with a help message`, help_file_deleted: "A file sent with a help message was deleted",
  signed_in_passkey: "Signed in with a passkey", signed_in_code: "Signed in with a backup code", passkey_added: "Added a passkey device", passkey_removed: "Removed a passkey device",
  backup_codes_made: "Made new backup codes", passkey_clone_warning: "A copied passkey was suspected and refused", signin_rules: "Changed how people sign in",
  company_disabled: "Disabled the company", company_enabled: "Enabled the company", first_admin_invited: "Invited the first admin", invite_cancelled: "Cancelled an invite",
});

export const RULES: Record<string, string> = { either: "Passkey or password", admin_passkey: "Passkey only for admins", passkey_only: "Passkey only for everyone" };

function words(s: State | null, names: Map<string, string>): string {
  if (!s) return "-";
  const out: string[] = [];
  if (s.status !== undefined) out.push(s.status);
  if (s.rule !== undefined) out.push(RULES[s.rule] ?? s.rule);
  if (s.isAdmin !== undefined) out.push(s.isAdmin ? "admin" : "not admin");
  if (s.name !== undefined) out.push(`named ${s.name}`);
  if (s.departments !== undefined) out.push(`departments: ${s.departments.map((d) => names.get(d) ?? d).join(", ") || "none"}`);
  if (s.department !== undefined) out.push(`department: ${names.get(s.department) ?? s.department}`);
  if (s.file !== undefined) out.push(`file ${s.file}`);
  if (s.parcel !== undefined) out.push(`parcel ${s.parcel}`);
  if (s.agent !== undefined) out.push(`agent: ${s.agent}`);
  if (s.help !== undefined) out.push(`help conversation ${s.help}`);
  if (s.limit !== undefined) out.push(`${s.limit} questions a day`);
  if (s.reason) out.push(`reason: ${s.reason}`);
  if (s.files !== undefined) out.push(`${s.files} file(s)`);
  if (s.to) out.push(`to ${s.to}`);
  return out.join("; ") || "-";
}

export function changesPage(me: Me, changes: Change[], notice?: Safe): Safe {
  const names = new Map(me.departments.map((d) => [d.slug, d.name]));
  const rows = changes.map((c) => [
    c.id,
    when(c.at),
    c.by ?? ownerName(),
    c.action === "owner_reset_link_made"
      ? `${what()[c.action]} for ${c.target}. Reason: ${c.after?.reason}`
      : `${what()[c.action] ?? c.action}${c.undoes ? ` (change ${c.undoes})` : ""}`,
    c.target ?? me.companyName,
    c.action === "invited" ? "-" : words(c.before, names), // before an invite there was no person
    words(c.after, names),
    c.undoable
      ? html`<form class="inline" method="post" action="/changes/${c.id}/undo">${csrfField(me.csrf)}<button>Undo</button></form>`
      : c.undoneBy ? `Undone by change ${c.undoneBy}` : "No undo",
  ]);
  const last = changes.at(-1);
  return html`${notice ?? ""}<p>Sign-ins, passwords, links, dismissed notices and an admin opening a department or a file there when they are not in it are records of what happened: they have no undo.</p>
    ${table(["No.", "When", "Who", "What", "To whom", "Before", "After", "Undo"], rows)}
    ${changes.length === 100 && last ? html`<p><a href="/changes?before=${last.id}">Older changes</a></p>` : ""}`;
}
