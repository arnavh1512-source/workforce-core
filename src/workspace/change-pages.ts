import { csrfField, html, type Safe } from "../console/html.ts";
import type { Action, Tool } from "../connectors/types.ts";
import { masked } from "./export/document.ts";
import type { Me, ToolChange } from "./store.ts";
import { when } from "./ui.ts";

/**
 * Changes in a connected tool, each with a person's yes (ADR-0070). No scripts. What a change
 * applies to, its values and the agent's reason come from outside: escaped, long numbers masked.
 * How big a change is and what it costs is worked out here by code, never by an agent.
 */
const t = (v: unknown) => html`<bdi>${masked(v)}</bdi>`;

/** Why a change was not made, and what to do. */
export const CHANGE_WHY: Record<NonNullable<ToolChange["reason"]>, string> = {
  moved: "The value has changed meanwhile. Ask again for fresh numbers.",
  not_one: "It could not be found exactly once in the tool. Check it there, then ask again.",
  many_places: "The stock lies in more than one place. Change it in the tool.",
  rejected: "The tool said no to this change. Make it in the tool.",
  refused: "The tool did not accept the key. Replace the key under Connected tools, then try again.",
  no_access: "The key lacks the right to change this. Give it that right, then try again.",
  not_found: "The shop or account was not found. Check the connection under Connected tools.",
  unreachable: "The tool did not answer. Wait a while, then try again.",
  changed: "The tool answered in a way we do not understand. Look in the tool, then try again.",
  too_big: "The tool sent more than we can take. Make the change in the tool.",
  settings: "The connection is not set up right. Connect the tool again, then ask again.",
  crashed: "We do not know whether it was made. Look in the tool.",
  not_allowed: "Changes were not allowed any more. Allow them under Connected tools, then try again.",
};
/** Where the same yes may work a second time. The value is looked at again anyway. */
const RETRY: ReadonlySet<string> = new Set(["refused", "no_access", "unreachable", "changed", "crashed", "not_allowed"]);
const WEEK = 7 * 86_400_000;

const actionOf = (tools: readonly Tool[], c: ToolChange): Action | undefined => tools.find((x) => x.id === c.tool)?.actions?.find((a) => a.id === c.action);
/** An unknown one is shown by its id. */
const does = (tools: readonly Tool[], c: ToolChange) => actionOf(tools, c)?.does ?? c.action;
const toolName = (tools: readonly Tool[], c: ToolChange) => tools.find((x) => x.id === c.tool)?.name ?? c.tool;

function target(tools: readonly Tool[], c: ToolChange): Safe {
  const columns = actionOf(tools, c)?.target ?? [];
  // In the tool's own order, the name of the thing first; what we do not know comes last.
  const place = (name: string) => (columns.findIndex((x) => x.name === name) + 1 || 99);
  return html`${Object.entries(c.target).toSorted(([a], [b]) => place(a) - place(b)).map(([name, value]) => html`<p>${columns.find((x) => x.name === name)?.column ?? name}: <strong>${t(value)}</strong></p>`)}`;
}

const values = (c: ToolChange) => html`<p class="values">${t(c.from)} <span aria-hidden="true">&#8594;</span><span class="sr"> becomes </span> ${t(c.to)}</p>`;

/** How much more or less, and whether to look twice. Only for prices and stock. */
function size(c: ToolChange): Safe {
  if (c.action === "set_campaign") return c.to === "active" ? html`<p class="warn">This spends money.</p>` : html``;
  if (c.action !== "set_price" && c.action !== "set_stock") return html``;
  const from = Number(c.from.replaceAll(",", ""));
  const to = Number(c.to.replaceAll(",", ""));
  if (!Number.isFinite(from) || !Number.isFinite(to)) return html`<p class="warn">Check this one twice: the size of the change could not be worked out.</p>`;
  const percent = from === 0 ? Infinity : ((to - from) / Math.abs(from)) * 100;
  const shown = Math.round(Math.abs(percent));
  return html`${Number.isFinite(percent) ? html`<p>${shown ? `${shown} percent` : "Less than 1 percent"} ${percent > 0 ? "more" : "less"}</p>` : html`<p>It was 0 before.</p>`}
    ${Math.abs(percent) > 30 ? html`<p class="warn">Big change: check it twice.</p>` : ""}`;
}

function state(c: ToolChange): Safe {
  if (c.state === "approved") return html`<p class="note">Being made now</p>`;
  if (c.state === "declined") return html`<p><strong>Not wanted</strong></p>`;
  if (c.state === "failed") return html`<p class="warn"><strong>Not made.</strong> ${c.reason ? (CHANGE_WHY[c.reason] ?? c.reason) : ""}</p>`;
  if (c.state === "done") {
    const undone = c.undone === "done" ? ", then undone" : c.undone === "approved" ? ". It is being undone now" : c.undone === "failed" ? ". Undoing it did not work" : "";
    return html`<p class="ok">Made${undone}</p>`;
  }
  return html``;
}

/** Whether there is something here to say yes to. */
const open = (c: ToolChange) =>
  c.connected && ((c.state === "prepared" && !c.old) || (c.state === "failed" && !!c.reason && RETRY.has(c.reason) && Date.now() - Date.parse(c.preparedAt) < WEEK));

/** On a result's page, between the next step and the decision about the result. */
export function changesSection(me: Me, result: string, changes: ToolChange[], tools: readonly Tool[]): Safe | undefined {
  if (!changes.length) return undefined;
  const pending = changes.some(open);
  const item = (c: ToolChange) => {
    const what = html`<strong>${does(tools, c)}</strong> <small>${toolName(tools, c)}</small>`;
    const old = c.old || (c.state === "failed" && !!c.reason && RETRY.has(c.reason) && Date.now() - Date.parse(c.preparedAt) >= WEEK);
    return html`<li>${me.isAdmin && open(c) ? html`<label><input type="checkbox" name="change" value="${c.id}"> <span>${what}</span></label>` : html`<p>${what}</p>`}
      ${target(tools, c)}${values(c)}${size(c)}
      ${c.why ? html`<p class="quiet-line">The agent's reason, in its own words: ${t(c.why)}</p>` : ""}
      ${state(c)}
      ${old ? html`<p class="warn">Too old: ask again for fresh numbers.</p>` : c.state === "prepared" && !c.connected ? html`<p class="warn">Changes are not allowed for this tool now.</p>` : ""}</li>`;
  };
  const list = html`<ul class="list changes">${changes.map(item)}</ul>`;
  const nothingYet = changes.every((c) => c.state !== "done" && c.state !== "approved");
  return html`<section id="changes"><h2>${pending ? "Changes ready for your yes" : "Changes"}</h2>
    ${pending && me.isAdmin
      ? html`<form method="post" action="/outcome/results/${result}/changes">${csrfField(me.csrf)}${list}
          <p class="links"><button class="go" name="answer" value="yes">Do the ticked ones</button>${changes.some((c) => c.state === "prepared" && open(c)) ? html`<button name="answer" value="no">Not these</button>` : ""}</p></form>`
      : list}
    ${pending && !me.isAdmin ? html`<p>A company admin can say yes to these.</p>` : ""}
    ${pending ? html`<p><small>${nothingYet ? "Nothing has been changed yet. " : ""}Just before a change is made, the value is looked at again. If it is no longer the one shown here, nothing is changed.</small></p>` : ""}</section>`;
}

/** On the tools page: what people said yes to in this department. */
export function changesMade(me: Me, department: string, changes: ToolChange[], tools: readonly Tool[]): Safe {
  const list = changes.filter((c) => c.state !== "declined");
  if (!list.length) return html``;
  const canUndo = (c: ToolChange) =>
    me.isAdmin && c.state === "done" && !c.isUndo && (c.undone === "no" || c.undone === "failed") && c.connected && (actionOf(tools, c)?.shape.test(c.from) ?? true);
  return html`<h2>Changes made</h2><ul class="list changes">${list.map((c) => html`<li><p><strong>${c.isUndo ? "Undo: " : ""}${does(tools, c)}</strong> <small>${toolName(tools, c)}</small></p>
    ${target(tools, c)}${values(c)}
    <p class="quiet-line">Yes from ${c.by ?? "-"}${c.decidedAt ? html`, ${when(c.decidedAt)}` : ""}</p>
    ${state(c)}
    ${canUndo(c)
      ? html`${c.action === "set_campaign" && c.from === "active" ? html`<p class="warn">Undo switches it on again. This spends money.</p>` : ""}
        <form method="post" action="/tools/changes/${c.id}/undo">${csrfField(me.csrf)}<input type="hidden" name="department" value="${department}"><button>Undo</button></form>`
      : ""}</li>`)}</ul>`;
}
