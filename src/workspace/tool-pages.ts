import { csrfField, html, type Safe } from "../console/html.ts";
import type { Field, Tool } from "../connectors/types.ts";
import { changesMade } from "./change-pages.ts";
import type { Me, ToolChange, ToolState } from "./store.ts";
import { when } from "./ui.ts";

/** Connected tools (ADR-0069). No scripts. A key is never put into a page. */
type Department = { slug: string; name: string };

/** What went wrong, and what to do about it. */
const WHY: Record<NonNullable<ToolState["reason"]>, string> = {
  refused: "The key was not accepted. Make a new key, then replace it here.",
  no_access: "The key works but may not read this. Give the key permission to read, or make a new one and replace it here.",
  not_found: "No such shop, folder or account was found. Check what you typed, and connect it again.",
  unreachable: "The tool did not answer. Wait a while, then get fresh data.",
  changed: "The tool answered in a way we do not understand. Try again later. If it stays so, get help.",
  too_big: "There is more there than we can take. Get help, or export a file there and add it under Files.",
  settings: "What was typed cannot work. Check it, and connect it again.",
  no_space: "Your company has no space left for files. Remove files you do not need, then get fresh data.",
  crashed: "Reading stopped part way, more than once. Try again. If it stays so, get help.",
};

const post = (me: Me, to: string, label: string) => html`<form method="post" action="${to}">${csrfField(me.csrf)}<button>${label}</button></form>`;

function status(l: ToolState, on: boolean): Safe {
  if (l.reading) return on ? html`<p class="note">Being read now</p>` : html`<p class="note">Not read yet</p>`;
  if (l.status === "not_working") return html`<p class="warn">Not working. ${l.reason ? WHY[l.reason] : ""}</p>`;
  if (l.status === "new") return html`<p class="note">Not read yet</p>`;
  // A moment without an answer does not make a tool broken, but it is said.
  return html`<p class="ok">Working${l.reason ? `. Last try: ${WHY[l.reason]}` : ""}</p>`;
}

/** Off until an admin allows it; off again with one press. */
function changing(me: Me, l: ToolState, tool: Tool | undefined): Safe {
  if (l.mayChange) return html`<p>Changes: allowed, each one needs a company admin's yes.</p>${me.isAdmin ? post(me, `/tools/${l.id}/forbid`, "Only read again") : ""}`;
  if (!tool?.actions?.length) return html``;
  return html`<p>Changes: not allowed. Agents only read.</p>${me.isAdmin
    ? html`<details><summary>What could be changed</summary><ul>${tool.actions.map((a) => html`<li>${a.does}</li>`)}</ul>
      ${tool.changeNote ? html`<p>${tool.changeNote}</p>` : ""}<p>An agent only prepares a change. A company admin says yes to each one.</p>${post(me, `/tools/${l.id}/allow`, "Allow changes")}</details>`
    : ""}`;
}

function connected(me: Me, d: Department, l: ToolState, tool: Tool | undefined, on: boolean): Safe {
  const settings = Object.entries(l.settings).map(([k, v]) => ({ label: tool?.fields.find((f) => f.name === k)?.label ?? k, v }));
  return html`<h3>${tool?.name ?? l.tool}</h3>${status(l, on)}
    ${settings.map((s) => html`<p>${s.label}: ${s.v}</p>`)}
    <p>${l.syncedAt ? html`Last read ${when(l.syncedAt)}.` : "Never read."} Connected by ${l.setBy}, ${when(l.setAt, false)}.</p>
    ${post(me, `/tools/${l.id}/read`, "Get fresh data")}
    ${changing(me, l, tool)}
    ${me.isAdmin
      ? html`${tool ? post(me, `/d/${d.slug}/tools/${tool.id}/open`, "Replace the key") : ""}
        <details><summary>Disconnect</summary><p>The key is deleted at once. The files stay.</p>${post(me, `/tools/${l.id}/remove`, "Disconnect")}</details>`
      : ""}`;
}

export function toolsPage(me: Me, d: Department, links: ToolState[], tools: readonly Tool[], fitting: readonly Tool[], on: boolean, changes: ToolChange[]): Safe {
  const free = fitting.filter((t) => !links.some((l) => l.tool === t.id));
  return html`${on ? "" : html`<p class="warn">This installation is not allowed to reach outside tools yet, so nothing is read. No change is made either.</p>`}
    <p>A connected tool only reads, unless a company admin allows changes. Even then, each change needs a company admin's yes. What it reads becomes ${d.name}'s files.</p>
    <h2>Connected</h2>${links.length ? links.map((l) => connected(me, d, l, tools.find((t) => t.id === l.tool), on)) : html`<p class="empty">No tool is connected.</p>`}
    ${changesMade(me, d.slug, changes, tools)}
    ${me.isAdmin
      ? html`<h2>Connect a tool</h2>${free.map((t) => html`<h3>${t.name}</h3><p>${t.gives}</p>${post(me, `/d/${d.slug}/tools/${t.id}/open`, "Connect")}`)}
        ${fitting.length ? (free.length ? "" : html`<p class="empty">Every tool for this department is connected.</p>`) : html`<p class="empty">No tool can be connected here yet.</p>`}`
      : html`<p>A company admin connects tools.</p>`}
    <p>Any other tool works too: export a file there and add it under <a href="/d/${d.slug}">Files</a>.</p>
    ${d.slug === "outcome" ? "" : html`<p><a href="/d/${d.slug}/free-tools">Free tools for ${d.name}</a></p>`}`;
}

/** `typed`: only what is no secret is ever put back. */
function input(f: Field, typed: Readonly<Record<string, string>>): Safe {
  const name = `${f.secret ? "secret" : "set"}_${f.name}`;
  const required = f.optional ? "" : html`required`;
  const value = f.secret ? "" : (typed[f.name] ?? "");
  const box = f.long
    ? html`<textarea name="${name}" rows="6" autocomplete="off" spellcheck="false" ${required}>${value}</textarea>`
    : f.secret
      ? html`<input type="password" name="${name}" autocomplete="off" ${required}>`
      : html`<input type="text" name="${name}" autocomplete="off" value="${value}" ${required}>`;
  return html`<label>${f.label}${f.optional ? " (you may leave this empty)" : ""} ${box}</label>${f.help ? html`<p><small>${f.help}</small></p>` : ""}`;
}

export const toolForm = (me: Me, d: Department, tool: Tool, typed: Readonly<Record<string, string>> = {}, problem?: string): Safe =>
  html`${problem ? html`<p class="warn">${problem}</p>` : ""}<p>${tool.gives}</p>
    <ol>${tool.steps.map((s) => html`<li>${s}</li>`)}</ol>
    ${tool.warn ? html`<p class="warn">${tool.warn}</p>` : ""}
    <form method="post" action="/d/${d.slug}/tools/${tool.id}/set" autocomplete="off">${csrfField(me.csrf)}
    ${tool.fields.map((f) => input(f, typed))}<button>Connect</button></form>
    <p>A key is shown to nobody afterwards. <a href="/d/${d.slug}/tools">Cancel</a></p>`;
