import type { Pool } from "pg";
import { companySight, humanRead, humanCall } from "../console/db.ts";
import { csrfField, html, type Safe } from "../console/html.ts";
import { table, when } from "./ui.ts";
import { homePart } from "./owner-home.ts";
import type { DomainPages, PageContext } from "../console/pages.ts";
import { newToken, tokenHash } from "./store.ts";
import { accessAnswer, accessWaiting, fromRequest } from "./access-console.ts";
import { UUID_PATTERN } from "../console/body.ts";
import {
  addForm, buildingOf, companyCards, departmentSwitches, lamp, openInMail, EMPTY_FORM, feedbackLine, health, keyWords, suggestDepartments, suggestId, welcome, workTables,
  type CompanyWork, type NewCompany, type Overview,
} from "./owner-companies.ts";

/**
 * The operator console's pages for companies (ADR-0042, registered as ADR-0033
 * describes; ADR-0080): the owner's home for all companies, add one, switch its
 * departments, see counts of its work, make a reset link for a locked-out admin,
 * disable it. The operator sees counts and the admins they invited, never a
 * company's people; only the reset-link page names the active admins.
 */
const ID = "([a-z][a-z0-9-]{1,40})";
const WHY: Record<string, [number, string]> = {
  WF151: [404, "No such company or invite."],
  WF153: [400, "Check the form: a company id is 2 to 41 lower-case letters, digits or hyphens starting with a letter; names are 1 to 100 characters; the email must be an address."],
  WF154: [409, "That company already exists."],
  WF158: [409, "Not possible as things stand: the company has an active admin or is disabled, that person already has a password, or nothing would change."],
  WF258: [409, "Outcome is always on."],
  WF330: [400, "At least one department must stay on. Tick or keep one."],
};

type Company = {
  id: string; name: string; createdAt: string; disabled: boolean; departments: number; active: number; invited: number; switchedOff: number; admins: number;
  invitedAdmins: Array<{ email: string; name: string; status: string }>;
};

const companies = (pool: Pool) => humanRead(pool, async (c) => (await c.query(`SELECT wf.ws_owner_companies() AS v`)).rows[0].v as Company[]);
const overview = (pool: Pool) => humanRead(pool, async (c) => {
  const all = (await c.query(`SELECT wf.ws_owner_overview() AS v`)).rows[0].v as Overview[];
  const { leaving } = (await c.query(`SELECT wf.ws_owner_leaving() AS v`)).rows[0].v as { leaving: Array<{ company: string; from: string; due: boolean }> };
  return all.map((x) => ({ ...x, leaving: leaving.find((l) => l.company === x.id) ?? null }));
});
const act = (pool: Pool, fn: string, args: unknown[]) => humanCall<unknown>(pool, fn, args);
const field = (f: Map<string, string[]>, k: string) => f.get(k)?.[0] ?? "";

const MAKERS: Record<string, string> = { diagnosis: "Business check-up", sales: "Sales drafts", shop_reports: "Shop reports", front_desk: "Front desk", ask: "Asked work" };
type Work = { maker: string; waiting: number; arrived: number; sentBack: number };

async function listPage(pool: Pool, c: PageContext, notice?: Safe, status = 200, form: NewCompany = EMPTY_FORM): Promise<void> {
  const all = await overview(pool);
  // "Add this company" on a request for access: the form comes filled in (ADR-0085).
  const asked = c.url.searchParams.get("request") ?? "";
  if (!notice && UUID.test(asked)) {
    const from = await fromRequest(pool, asked);
    if (from) ({ form, notice } = from);
  }
  const wanting = await accessWaiting(pool);
  // The form stands first and is shown when asked for (#add), after a refusal or a suggestion, or when there is no company.
  c.page("Companies", html`${notice ?? ""}
    ${wanting ? html`<p class="note"><a href="/access">Wants access: ${wanting}</a></p>` : ""}
    ${addForm(c.csrf, form, !!notice || !all.length)}
    <div class="list-view"><p>All your companies, those that need you first. You see numbers only: not their people, questions, answers, files or what they spent.</p>
    ${companyCards(all, c.url.searchParams.get("q") ?? "", c.url.searchParams.get("state") ?? "")}</div>`, status);
}

/** Shown once, straight after a company was made. */
function readyPage(c: PageContext, id: string, name: string, notice: Safe): void {
  c.page(`${name} is ready`, html`<div class="ready-head">${buildingOf(id)}${notice}</div>
    <p class="links"><a class="btn" href="/companies/${id}">Open ${name}</a> <a class="btn" href="/companies">All companies</a></p>`);
}

async function companyPage(pool: Pool, c: PageContext, id: string, notice?: Safe, status = 200): Promise<void> {
  const x = (await companies(pool)).find((y) => y.id === id);
  if (!x) return c.page("No such company", html`<p class="warn">No such company.</p>`, 404);
  const own = (await companySight(pool)).test.has(x.id);
  const counts = await humanRead(pool, async (db) => (await db.query(`SELECT wf.ws_owner_company_work($1) AS v`, [id])).rows[0].v as CompanyWork);
  const one = (await overview(pool)).find((y) => y.id === id)!;
  const state = health(one);
  const work = await humanRead(pool, async (db) => (await db.query(`SELECT wf.ws_owner_work($1) AS v`, [id])).rows[0].v as Work[]);
  // Set or not, working or not: never the key or any part of it.
  const keys = await humanRead(pool, async (db) => (await db.query(`SELECT wf.ws_owner_ai_keys() AS v`)).rows[0].v as Record<string, string>);
  const aiKey = keyWords((keys[id] ?? null) as Overview["aiKey"]);
  // The limit, how much of it is used, and nothing else: never a job or an amount spent (ADR-0059).
  const money = await humanRead(pool, async (db) => (await db.query(`SELECT wf.ws_owner_ai_money() AS v`)).rows[0].v as Record<string, { capMicro: number; percent: number }>);
  const limit = money[id] ? `, monthly limit $${(money[id].capMicro / 1_000_000).toFixed(2)}, ${money[id].percent}% used this month` : "";
  // Repeated work (ADR-0087): how many, never who or what.
  const repeats = await humanRead(pool, async (db) => (await db.query(`SELECT wf.ws_owner_repeats($1) AS v`, [id])).rows[0].v as { found: number; taken: number; stopped: number });
  const admins = x.invitedAdmins.map((a) => [a.name, a.email, a.status, a.status === "invited"
    ? html`<form class="inline" method="post" action="/companies/${x.id}/cancel-invite">${csrfField(c.csrf)}<input type="hidden" name="email" value="${a.email}"><button>Cancel invite</button></form>`
    : "-"]);
  c.page(x.name, html`${notice ?? ""}
    <div class="hero ${state.level}">${buildingOf(x.id)}<div>
      <p class="health">${lamp(state.level, state.words)}</p>
      <p>Company id <code>${x.id}</code> · ${x.disabled ? "DISABLED: nobody can sign in" : "open"} · ${x.departments} departments · ${x.active} ${x.active === 1 ? "person" : "people"} active, ${x.admins} of them ${x.admins === 1 ? "an admin" : "admins"}${x.invited ? `, ${x.invited} invited` : ""}${x.switchedOff ? `, ${x.switchedOff} disabled` : ""}.</p>
      <p>Their AI key: ${aiKey}${limit}.</p>
      <p>${feedbackLine(one.feedback)}</p>
      <p>Repeated work: ${repeats.found} found, ${repeats.taken} taken over by an agent, ${repeats.stopped} stopped.</p>
      ${own ? html`<p><strong>Your own test company.</strong> Its contents are shown to you on the other pages.</p>` : html`<p class="muted">You see numbers about its work, never what is in it.</p>`}</div></div>
    ${one.leaving ? html`<section><h2>Asked to be erased</h2><p class="${one.leaving.due ? "warn" : "note"}">${one.leaving.due ? "The waiting time is over." : html`Its admins can take it back. It may be erased from ${when(one.leaving.from, false)}.`} You erase it by hand, on the server:</p>
      <p><code>pnpm company:erase ${x.id}</code></p></section>` : ""}
    ${departmentSwitches(c.csrf, x.id, counts)}
    ${workTables(counts)}
    <section><h2>Work carried to Outcome</h2>${table(["Made by", "Waiting", "Arrived", "Sent back as incomplete"], work.map((w) => [MAKERS[w.maker] ?? w.maker, w.waiting, w.arrived, w.sentBack]))}</section>
    <section><h2>Admins you invited</h2>${table(["Name", "Email", "State", "Undo"], admins)}
    ${x.admins > 0 || x.disabled
      ? html`<p>${x.disabled ? "Enable the company before inviting." : "The company has an active admin, who invites everyone else."}</p>`
      : html`<h3>Invite the first admin</h3><p>A new link replaces any earlier one. No email is sent: the link is shown once for you to pass on.</p>
        <form method="post" action="/companies/${x.id}/invite-admin">${csrfField(c.csrf)}<label>Email <input type="text" name="email" required maxlength="254"></label>
        <label>Name <input type="text" name="name" required maxlength="100"></label><button>Make invite link</button></form>`}</section>
    ${x.admins > 0 && !x.disabled ? html`<details class="fold"><summary>An admin is locked out</summary><div class="in"><p><a href="/companies/${x.id}/reset-link">Make a password reset link for an admin</a></p></div></details>` : ""}
    <details class="fold"${x.disabled ? html` open` : ""}><summary>${x.disabled ? "Enable" : "Disable"}</summary><div class="in">
    ${x.disabled
      ? html`<form method="post" action="/companies/${x.id}/enable">${csrfField(c.csrf)}<p>People can sign in again with their passwords. Old sessions and links stay ended.</p><button>Enable company</button></form>`
      : html`<form method="post" action="/companies/${x.id}/disable">${csrfField(c.csrf)}<p>Ends every session and unused link of this company at once. Nothing is deleted.</p>
        <label>Type the company id to confirm <input type="text" name="confirm" required></label><button>Disable company</button></form>`}</div></details>`, status);
}

const UUID = new RegExp(`^${UUID_PATTERN}$`);
const RESET_WHY: Record<string, [number, string]> = {
  WF151: [404, "Choose an active admin of this company from the list."],
  WF153: [400, "Give a reason: 1 to 500 characters, on one line."],
  WF158: [409, "The company is disabled. Enable it first."],
};

async function resetPage(pool: Pool, c: PageContext, id: string, notice?: Safe, status = 200): Promise<void> {
  const x = (await companies(pool)).find((y) => y.id === id);
  if (!x) return c.page("No such company", html`<p class="warn">No such company.</p>`, 404);
  const admins = x.disabled ? [] : await humanRead(pool, async (db) => (await db.query(`SELECT wf.ws_owner_list_admins($1) AS v`, [id])).rows[0].v as Array<{ id: string; email: string; name: string }>);
  c.page(`Reset link: ${x.name}`, html`${notice ?? ""}
    <p>For an admin who cannot sign in. The link works one time, for 1 day, and lets whoever holds it choose that admin's password.</p>
    <p class="warn">The company will see this: it is written to their Changes list with your reason, and every active admin gets a notice. You cannot take that back.</p>
    ${admins.length
      ? html`<form method="post" action="/companies/${x.id}/reset-link">${csrfField(c.csrf)}
          <label>Admin <select name="user" required><option value="">Choose an admin</option>${admins.map((a) => html`<option value="${a.id}">${a.name} (${a.email})</option>`)}</select></label>
          <label>Reason (the company reads this) <input type="text" name="reason" required maxlength="500"></label>
          <button>Make reset link</button></form>`
      : html`<p>${x.disabled ? "The company is disabled. Enable it first." : "This company has no active admin. Invite one from the company's page."}</p>`}
    <p><a href="/companies/${x.id}">Back to the company</a></p>`, status);
}

export function companyPages(pool: Pool, opts: { workspaceUrl: string }): DomainPages {
  const base = opts.workspaceUrl.replace(/\/+$/, "");
  /** Runs one change; a refusal from the database is shown on `back`, not as an error. */
  const change = async (c: PageContext, work: () => Promise<void>, back: (notice: Safe, status: number) => Promise<void>) => {
    try {
      await work();
    } catch (err) {
      const why = WHY[(err as { code?: string }).code ?? ""];
      if (!why) throw err;
      await back(html`<p class="warn">${why[1]}</p>`, why[0]);
    }
  };
  const simple = (what: string, fn: string, args: (f: Map<string, string[]>) => unknown[] = () => []): DomainPages["routes"][number] => ({
    method: "POST",
    path: new RegExp(`^\\/companies\\/${ID}\\/${what}$`),
    handler: async (c) => {
      const id = c.params[0]!;
      const f = await c.form();
      if (!f) return;
      if (what === "disable" && field(f, "confirm") !== id) return companyPage(pool, c, id, html`<p class="warn">The company id you typed does not match. Nothing was changed.</p>`, 400);
      await change(c, async () => {
        await act(pool, fn, [c.operator, id, ...args(f)]);
        await c.audit(`company_${what.replace("-", "_")}`, id, {});
        c.redirect(`/companies/${id}`);
      }, (n, s) => companyPage(pool, c, id, n, s));
    },
  });
  return {
    domain: "companies",
    nav: [["/companies", "Companies"]],
    badge: async () => ({ "/companies": (await overview(pool)).filter((c) => health(c).level === "needs").length }),
    // The home's list and chart: the counts of ADR-0080, all companies in one reading.
    home: async () => {
      const all = await overview(pool);
      const works = await humanRead(pool, async (db) => (await db.query(`SELECT wf.ws_owner_company_work(x) AS v FROM unnest($1::text[]) AS x`, [all.map((c) => c.id)])).rows.map((r) => r.v as CompanyWork));
      return homePart(all, works);
    },
    routes: [
      { method: "GET", path: /^\/companies$/, handler: (c) => listPage(pool, c) },
      { method: "GET", path: new RegExp(`^\\/companies\\/${ID}$`), handler: (c) => companyPage(pool, c, c.params[0]!) },
      {
        method: "POST",
        path: /^\/companies$/,
        handler: async (c) => {
          const f = await c.form();
          if (!f) return;
          const name = field(f, "name");
          const id = field(f, "id").trim() || suggestId(name);
          const test = field(f, "test") === "yes";
          const departments = f.get("department") ?? [];
          const request = UUID.test(field(f, "request")) ? field(f, "request") : "";
          const form: NewCompany = { id, name, kind: field(f, "kind"), departments, adminName: field(f, "admin_name"), adminEmail: field(f, "admin_email"), test, ...(request ? { request } : {}) };
          // The "suggest" button changes nothing: the form comes back filled.
          if (f.has("suggest")) {
            const suggested = suggestDepartments(form.kind);
            return listPage(pool, c, suggested
              ? html`<p class="ok">Departments ticked for this kind of business. Check them, then press "Add the company". <a href="#add">Go to the form</a></p>`
              : html`<p class="warn">Choose a kind of business first.</p>`, suggested ? 200 : 400, { ...form, departments: suggested ?? departments });
          }
          const again = (n: Safe, s: number) => listPage(pool, c, n, s, form);
          // Without departments and an admin it is the old, separate step: a company with everything, to invite into later.
          if (!f.has("admin_email") && !f.has("department")) {
            return change(c, async () => {
              await act(pool, test ? "ws_owner_create_test_company" : "ws_owner_create_company", [c.operator, id, name]);
              await c.audit("company_create", id, test ? { test: true } : {});
              c.redirect(`/companies/${id}`);
            }, again);
          }
          const token = newToken();
          await change(c, async () => {
            await act(pool, "ws_owner_create_company_with", [c.operator, id, name, form.kind, departments, form.adminEmail, form.adminName, tokenHash(token), test]);
            await c.audit("company_create", id, test ? { test: true } : {});
            await c.audit("company_invite_admin", id, {});
            // The request it came from is answered. Deleted meanwhile: the company is made all the same.
            if (request) await accessAnswer(pool, c.operator, request, "added").catch((err) => { if ((err as { code?: string }).code !== "WF151") throw err; });
            readyPage(c, id, name.trim(), welcome(form.adminName.trim(), `${base}/invite/${token}`, form.adminEmail.trim().toLowerCase()));
          }, again);
        },
      },
      {
        method: "POST",
        path: new RegExp(`^\\/companies\\/${ID}\\/invite-admin$`),
        handler: async (c) => {
          const id = c.params[0]!;
          const f = await c.form();
          if (!f) return;
          const token = newToken();
          await change(c, async () => {
            await act(pool, "ws_owner_invite_admin", [c.operator, id, field(f, "email"), field(f, "name"), tokenHash(token)]);
            await c.audit("company_invite_admin", id, {});
            await companyPage(pool, c, id, html`<div class="ok"><p>Invite link, shown only this once. Copy it and send it to them yourself; no email is sent. It works one time and expires in 7 days.</p>${openInMail(field(f, "email").trim().toLowerCase(), field(f, "name").trim(), `${base}/invite/${token}`)}<pre>${`${base}/invite/${token}`}</pre></div>`);
          }, (n, s) => companyPage(pool, c, id, n, s));
        },
      },
      { method: "GET", path: new RegExp(`^\\/companies\\/${ID}\\/reset-link$`), handler: (c) => resetPage(pool, c, c.params[0]!) },
      {
        method: "POST",
        path: new RegExp(`^\\/companies\\/${ID}\\/reset-link$`),
        handler: async (c) => {
          const id = c.params[0]!;
          const f = await c.form();
          if (!f) return;
          const user = field(f, "user");
          if (!UUID.test(user)) return resetPage(pool, c, id, html`<p class="warn">${RESET_WHY.WF151![1]}</p>`, 404);
          const token = newToken();
          try {
            await act(pool, "ws_owner_reset_link", [c.operator, id, user, field(f, "reason"), tokenHash(token)]);
          } catch (err) {
            const why = RESET_WHY[(err as { code?: string }).code ?? ""];
            if (!why) throw err;
            return resetPage(pool, c, id, html`<p class="warn">${why[1]}</p>`, why[0]);
          }
          await c.audit("company_reset_link", id, {});
          await resetPage(pool, c, id, html`<div class="ok"><p>Password reset link, shown only this once. Copy it and send it to the admin yourself; no email is sent. It works one time and expires in 1 day.</p><pre>${`${base}/invite/${token}`}</pre></div>`);
        },
      },
      {
        method: "POST",
        path: new RegExp(`^\\/companies\\/${ID}\\/departments$`),
        handler: async (c) => {
          const id = c.params[0]!;
          const f = await c.form();
          if (!f) return;
          const on = field(f, "on");
          const department = field(f, "department");
          await change(c, async () => {
            await act(pool, "ws_owner_department_set", [c.operator, id, department, on === "yes" ? true : on === "no" ? false : null, field(f, "reason")]);
            await c.audit(on === "yes" ? "company_department_on" : "company_department_off", id, {});
            c.redirect(`/companies/${id}#departments`);
          }, (n, s) => companyPage(pool, c, id, n, s));
        },
      },
      simple("cancel-invite", "ws_owner_cancel_invite", (f) => [field(f, "email")]),
      simple("disable", "ws_owner_disable_company"),
      simple("enable", "ws_owner_enable_company"),
    ],
  };
}
