import type { Pool } from "pg";
import { humanAct, humanRead } from "../console/db.ts";
import { csrfField, html, table, type Safe } from "../console/html.ts";
import type { DomainPages, PageContext } from "../console/pages.ts";
import { newToken, tokenHash } from "./store.ts";

/**
 * The operator console's pages for companies (ADR-0042, registered as ADR-0033
 * describes): create a company, invite its first admin, disable it. The
 * operator sees counts and the admins they invited, never a company's people.
 */
const ID = "([a-z][a-z0-9-]{1,40})";
const WHY: Record<string, [number, string]> = {
  WF151: [404, "No such company or invite."],
  WF153: [400, "Check the form: a company id is 2 to 41 lower-case letters, digits or hyphens starting with a letter; names are 1 to 100 characters; the email must be an address."],
  WF154: [409, "That company already exists."],
  WF158: [409, "Not possible as things stand: the company has an active admin or is disabled, that person already has a password, or nothing would change."],
};

type Company = {
  id: string; name: string; createdAt: string; disabled: boolean; departments: number; active: number; invited: number; switchedOff: number; admins: number;
  invitedAdmins: Array<{ email: string; name: string; status: string }>;
};

const companies = (pool: Pool) => humanRead(pool, async (c) => (await c.query(`SELECT wf.ws_owner_companies() AS v`)).rows[0].v as Company[]);
const act = (pool: Pool, fn: string, args: unknown[]) => humanAct(pool, async (c) => void (await c.query(`SELECT wf.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")})`, args)));
const field = (f: Map<string, string[]>, k: string) => f.get(k)?.[0] ?? "";

async function listPage(pool: Pool, c: PageContext, notice?: Safe, status = 200): Promise<void> {
  const rows = (await companies(pool)).map((x) => [html`<a href="/companies/${x.id}">${x.id}</a>`, x.name, x.disabled ? "disabled" : "open", x.admins, x.active, x.invited, x.switchedOff]);
  c.page("Companies", html`${notice ?? ""}
    <p>Companies on the workspace site. You see counts only: not their people, departments or changes.</p>
    ${table(["Company id", "Name", "State", "Admins", "Active people", "Invited", "Disabled people"], rows)}
    <h2>New company</h2><form method="post" action="/companies">${csrfField(c.csrf)}
      <label>Company id (the same as the client id, if they are one) <input type="text" name="id" required maxlength="41"></label>
      <label>Name <input type="text" name="name" required maxlength="100"></label><button>Create company</button></form>`, status);
}

async function companyPage(pool: Pool, c: PageContext, id: string, notice?: Safe, status = 200): Promise<void> {
  const x = (await companies(pool)).find((y) => y.id === id);
  if (!x) return c.page("No such company", html`<p class="warn">No such company.</p>`, 404);
  const admins = x.invitedAdmins.map((a) => [a.name, a.email, a.status, a.status === "invited"
    ? html`<form class="inline" method="post" action="/companies/${x.id}/cancel-invite">${csrfField(c.csrf)}<input type="hidden" name="email" value="${a.email}"><button>Cancel invite</button></form>`
    : "-"]);
  c.page(`Company: ${x.name}`, html`${notice ?? ""}
    <p>Company id <code>${x.id}</code> · ${x.disabled ? "DISABLED: nobody can sign in" : "open"} · ${x.departments} departments · ${x.admins} active admin(s), ${x.active} active, ${x.invited} invited, ${x.switchedOff} disabled.</p>
    <h2>Admins you invited</h2>${table(["Name", "Email", "State", "Undo"], admins)}
    ${x.admins > 0 || x.disabled
      ? html`<p>${x.disabled ? "Enable the company before inviting." : "The company has an active admin, who invites everyone else."}</p>`
      : html`<h2>Invite the first admin</h2><p>A new link replaces any earlier one. No email is sent: the link is shown once for you to pass on.</p>
        <form method="post" action="/companies/${x.id}/invite-admin">${csrfField(c.csrf)}<label>Email <input type="text" name="email" required maxlength="254"></label>
        <label>Name <input type="text" name="name" required maxlength="100"></label><button>Make invite link</button></form>`}
    <h2>${x.disabled ? "Enable" : "Disable"}</h2>
    ${x.disabled
      ? html`<form method="post" action="/companies/${x.id}/enable">${csrfField(c.csrf)}<p>People can sign in again with their passwords. Old sessions and links stay ended.</p><button>Enable company</button></form>`
      : html`<form method="post" action="/companies/${x.id}/disable">${csrfField(c.csrf)}<p>Ends every session and unused link of this company at once. Nothing is deleted.</p>
        <label>Type the company id to confirm <input type="text" name="confirm" required></label><button>Disable company</button></form>`}`, status);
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
    routes: [
      { method: "GET", path: /^\/companies$/, handler: (c) => listPage(pool, c) },
      { method: "GET", path: new RegExp(`^\\/companies\\/${ID}$`), handler: (c) => companyPage(pool, c, c.params[0]!) },
      {
        method: "POST",
        path: /^\/companies$/,
        handler: async (c) => {
          const f = await c.form();
          if (!f) return;
          const id = field(f, "id").trim();
          await change(c, async () => {
            await act(pool, "ws_owner_create_company", [c.operator, id, field(f, "name")]);
            await c.audit("company_create", id, {});
            c.redirect(`/companies/${id}`);
          }, (n, s) => listPage(pool, c, n, s));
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
            await companyPage(pool, c, id, html`<div class="ok"><p>Invite link, shown only this once. Copy it and send it to them yourself; no email is sent. It works one time and expires in 7 days.</p><pre>${`${base}/invite/${token}`}</pre></div>`);
          }, (n, s) => companyPage(pool, c, id, n, s));
        },
      },
      simple("cancel-invite", "ws_owner_cancel_invite", (f) => [field(f, "email")]),
      simple("disable", "ws_owner_disable_company"),
      simple("enable", "ws_owner_enable_company"),
    ],
  };
}
