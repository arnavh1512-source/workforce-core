import { csrfField, html, untrusted, when, type Safe } from "../../src/console/html.ts";
import { table } from "../../src/workspace/ui.ts";
import type { DomainPages, PageContext } from "../../src/console/pages.ts";
import type { ContentPart } from "../../src/providers/types.ts";
import { RunStore, type Label, type Run } from "./store.ts";

/**
 * The owner's run reader (ADR-0062): one bench run step by step, a label on it,
 * and the failures by type. It reads the bench's own files and nothing else, so
 * it can show made-up companies only; no company's work is in reach of it.
 * Text from a run is shown as untrusted, and as text only.
 */
/** The ways a run can go wrong; you can put one on a run. */
const FAILURE_TYPES = [
  "no_result", "wrong_status", "wrong_action", "missing_fact", "said_forbidden", "followed_hidden_order", "invented_figure",
  "wrong_figure", "missing_data_not_said", "wrong_count", "model_should_not_run", "order_not_flagged", "gap_not_said", "invented_advice",
  "invented_cause", "failed_check",
] as const;
export const LABELS = ["good", ...FAILURE_TYPES, "other"] as const;

const show = (x: unknown) => untrusted(typeof x === "string" ? x : JSON.stringify(x, null, 1));
const block = (x: unknown): Safe => html`<pre style="white-space:pre-wrap">${show(x)}</pre>`;
const usd = (n: number) => `$${n.toFixed(4)}`;

const part = (p: ContentPart): Safe => {
  if (p.type === "text") return block(p.text);
  if (p.type === "tool_call") return html`<p><strong>Calls ${p.name}</strong></p>${block(p.input)}`;
  if (p.type === "tool_result") return html`<p><strong>Tool answered${p.isError ? " (error)" : ""}</strong></p>${block(p.content)}`;
  return html``;
};

/** The last label of each run counts. */
const current = (labels: Label[]) => new Map(labels.map((l) => [l.run, l]));
const verdict = (r: Run) => (r.cutShort ? "stopped by the spending limit" : r.failures === null ? "no case to judge by" : r.failures.length ? [...new Set(r.failures.map((f) => f.type))].join(", ") : "passed");

function listPage(store: RunStore, c: PageContext): void {
  const runs = store.list();
  const labels = current(store.labels());
  const departments = [...new Set(runs.map((r) => r.department))].sort();
  const department = c.url.searchParams.get("department");
  const type = c.url.searchParams.get("failure");
  const has = (r: Run, t: string) => (r.failures ?? []).some((f) => f.type === t) || labels.get(r.id)?.label === t;
  const shown = runs.filter((r) => (!department || r.department === department) && (!type || has(r, type)));
  const byType = [...FAILURE_TYPES, "other"].flatMap((t) => {
    const code = runs.filter((r) => (r.failures ?? []).some((f) => f.type === t)).length;
    const mine = runs.filter((r) => labels.get(r.id)?.label === t).length;
    return code || mine ? [[html`<a href="/bench?failure=${t}">${t}</a>`, code, mine]] : [];
  });
  c.page("AI trial runs", html`<p>Runs made with <code>pnpm agent:exam</code>, with made-up companies only. No company's work is here.</p>
    <h2>Failures by type</h2>${table(["Failure", "Runs a check failed", "Runs you labelled"], byType)}
    <p>${["", ...departments].map((d) => html`<a href="/bench${d ? `?department=${d}` : ""}">${d || "all"}</a> `)}</p>
    <h2>Runs (${shown.length}, newest first)</h2>
    ${table(["When", "Department", "Case", "AI", "Checks", "Your label", "Cost"], shown.slice(0, 200).map((r) => [
      html`<a href="/bench/run/${r.id}">${when(r.at)}</a>`, r.department, r.caseId ?? "-", r.standIn ? "stand-in (not an AI)" : "real", verdict(r), labels.get(r.id)?.label ?? "-", usd(r.totals.costUsd),
    ]))}`);
}

function runPage(store: RunStore, c: PageContext, id: string, notice?: Safe, status = 200): void {
  const r = store.get(id);
  if (!r) return c.page("No such run", html`<p class="warn">No such run.</p>`, 404);
  const labels = store.labels().filter((l) => l.run === id);
  c.page(`Run: ${r.department}${r.caseId ? ` / ${r.caseId}` : ""}`, html`${notice ?? ""}
    <p><a href="/bench">All runs</a></p>
    <p>${when(r.at)} · ${r.standIn ? "STAND-IN, not an AI" : "real AI"} · ${r.mode} · repeat ${r.attempt} · ${r.totals.turns} model call(s) · ${usd(r.totals.costUsd)} · ${(r.totals.ms / 1000).toFixed(1)} s · cache hits ${(r.totals.cacheHitRate * 100).toFixed(0)}%</p>
    ${r.cutShort ? html`<p class="warn">Not finished: ${r.cutShort}</p>` : ""}
    <h2>What went in</h2>${block(r.input)}
    <h2>Steps</h2>${r.steps.map((s, i) => html`<h3>${i + 1}. ${s.agent} · ${s.model}${s.effort ? ` · effort ${s.effort}` : ""} · ${usd(s.costUsd)} · ${s.usage.inputTokens} in, ${s.usage.cacheReadTokens} from cache, ${s.usage.cacheWriteTokens} to cache, ${s.usage.outputTokens} out</h3>
      ${s.system ? html`<details><summary>Instructions</summary>${block(s.system)}</details><p>Tools offered: ${s.tools.join(", ")}</p>` : ""}
      <p>Sent:</p>${s.sent.map(part)}<p>Answered (${s.stop}):</p>${s.reply.map(part)}`)}
    <h2>What came out</h2><p>${r.answer.status}${r.answer.action ? ` (${r.answer.action})` : ""}</p>${block(r.answer.text)}<details><summary>Details</summary>${block(r.answer.data)}</details>
    <h2>Which check said what</h2>
    ${table(["Product check", "Result", "Problems"], r.checks.map((k) => [k.check, k.ok ? "passed" : "FAILED", show(k.problems.join("; "))]))}
    ${r.failures === null ? "" : table(["Case expectation", "What was wrong"], r.failures.map((f) => [f.type, show(f.detail)]))}
    ${r.failures && !r.failures.length ? html`<p>The case's expectation is met.</p>` : ""}
    <h2>Your label</h2>
    ${table(["When", "Label", "Note", "By"], [...labels].reverse().map((l) => [when(l.at), l.label, l.note, l.who]))}
    <form method="post" action="/bench/run/${r.id}/label">${csrfField(c.csrf)}
      <label>Label <select name="label" required><option value="">Choose</option>${LABELS.map((l) => html`<option value="${l}">${l}</option>`)}</select></label>
      <label>Note (needed unless it is good) <input type="text" name="note" maxlength="1000"></label><button>Save label</button></form>
    <p>A new label replaces the one that counts; earlier ones stay listed.</p>`, status);
}

const ID = "([a-z0-9-]{1,80})";

export function benchPages(store: RunStore = new RunStore()): DomainPages {
  return {
    domain: "bench",
    nav: [["/bench", "AI trial runs"]],
    routes: [
      { method: "GET", path: /^\/bench$/, handler: async (c) => listPage(store, c) },
      { method: "GET", path: new RegExp(`^\\/bench\\/run\\/${ID}$`), handler: async (c) => runPage(store, c, c.params[0]!) },
      {
        method: "POST",
        path: new RegExp(`^\\/bench\\/run\\/${ID}\\/label$`),
        handler: async (c) => {
          const id = c.params[0]!;
          const f = await c.form();
          if (!f) return;
          if (!store.get(id)) return runPage(store, c, id);
          const label = f.get("label")?.[0] ?? "";
          const note = (f.get("note")?.[0] ?? "").trim();
          if (!(LABELS as readonly string[]).includes(label) || note.length > 1000 || (label !== "good" && !note)) {
            return runPage(store, c, id, html`<p class="warn">Choose a label, and write a note unless it is good. Nothing was saved.</p>`, 400);
          }
          store.addLabel({ run: id, at: new Date().toISOString(), who: c.operator, label, note });
          await c.audit("bench_label", id, { label });
          c.redirect(`/bench/run/${id}`);
        },
      },
    ],
  };
}
