# Shopify BI tool set: report (batches 0-7)

Date: 2026-12-17. **Fakes only:** no real service calls, no credentials, no model calls, no spend. Agents are scripted fakes (ADR-0019). Nothing here measures what a real model or a real store would do.

## Where things are
The core stays domain-independent (original spec). Generic mechanisms went into the core: migrations 0010-0013, the gateway, the engine, registered checks and scheduled objectives. Everything Shopify-specific lives in `domains/shopify-bi/`. Decisions are in ADR-0023 (permissions, taint, numbers only from code, draft-only actions) and ADR-0024 (client isolation). The tools catalogue (`docs/bi-tools-catalogue.md`) is generated from the code and checked by a test.

## Built, per batch

| Batch | Commit | What |
| --- | --- | --- |
| 0 | `47bcea3` | A task given untrusted input (or messages from tasks) **starts tainted**. **Repeated-failure threshold per objective** (`repeat_failure_limit`, 2-10, migration 0010). |
| 1 | `669c7b9` | 9 read tools (untrusted, one permission each, strict inputs, no client parameter, `data_unavailable` instead of guesses). Customers come as segments, with contact details only with `customers:contact`. Seeded fakes with hostile text in every free-text field. Recorded-fixture mode (validated, labelled `synthesized`) and committed demo fixtures. |
| 2 | `f2b2c97` | 9 compute tools: arithmetic in code, money in paise, each metric with value, unit, display, method and record ids. They are trusted, enforced by a run-time guard that withholds any output containing the client's outside text. Anomaly rules state their thresholds. The forecast is labelled an estimate. |
| 3 | `36a1831` | `report_store` archives only the verified artifact version, copied verbatim. Also `report_compare` (month over month, in code), `report_render_page` (escaped HTML, share token), `report_render_pdf` (a dependency-free PDF writer), `cost_tracker` (model plus outside-call spend, exact sums) and `quality_log`. Project-scoped versioned documents and tool costs (migration 0011). |
| 4 | `8cf3778` | Draft-only proposals: `draft_whatsapp_winback`, `draft_cart_nudge`, `draft_reorder_purchase_order`. Approval-gated sends: `send_whatsapp_report`, `send_email_report`, `send_approved_draft`. Approvals bind to the exact action (tool plus arguments hash) and are single use (migration 0012). The gateway's approval path replaces the old blanket refusal. Send-once across crashes. A tool policy check. |
| 5 | `105ecfe` | Scheduler: `weekly_trigger`, `daily_alert_check` (quiet unless a threshold trips) and `monthly_review_pack`, each once per client and period across restarts and concurrent schedulers (migration 0013). A client registry (JSON per client) with permissions, schedule, thresholds and report settings. The engine narrows agent permissions per client. |
| 6 | `7c160e3` | Registered deterministic checks in the core. `bi.report_numbers_match` recomputes every claim, requires an exact display, value and unit, needs records behind each number, and fails any uncited number. `bi.no_unsupported_causes` fails causes without data. |
| 7 | `5315683` | Agents as data: report, alert, review pack and publish, each with only the tools and permissions it needs. Fixed draft-then-publish plans. End-to-end runs with fake agents. A hostile-text sweep. |

## Left out, and why
- **Real adapters and credentials** for Shopify, the courier, Meta, Google Ads, GA4, the payment gateway, WhatsApp and email. These were out of scope (fakes only). The source and provider interfaces and the fixture mode are where they plug in (see the M1 checklist).
- **Approval for drafting.** The request said all action tools need approval. Draft tools act on nothing outside, so they write proposals without approval; sending a draft (`send_approved_draft`) needs approval of that exact proposal version. Approving a draft before it exists would approve nothing.
- **A purchase-order send tool.** Purchase orders are draft-only; there is no supplier channel.
- **The triggers are not model tools.** `weekly_trigger`, `daily_alert_check` and `monthly_review_pack` are scheduler functions on the orchestrator side. A model never decides when objectives start.
- **Report hosting.** Pages are stored with a share token, but nothing serves them.
- **Standing approvals.** Every send waits for a person, including routine weekly reports.
- **Paging of record ids.** Compute results carry every record id, which is fine for fakes; real data will need measuring.
- **Cost attribution under concurrency.** Outside-call costs are attributed through an in-memory per-client call log, so concurrent tasks of one client could be misattributed. This is fakes only.

## Found and fixed along the way
- **Approval services were never wired.** The approval services were missing from the engine after a refactor; a string replacement didn't match, so it was silently not applied. The batch 4 tests caught it: every send was refused as "approval not available".
- **A publish rerun looped on approvals.** After an approval, the publish task reruns and re-renders the page, which creates a new page version and so a new action hash. The storage tools now return the existing version when the content is identical.
- **An excess permission.** The publish agent had `reports:read`, which none of its tools need. The minimality test caught it, and it was removed.
- **A taint mutant survived.** Marking the range read tools trusted survived the first hostile sweep, because the sweep also called the still-untrusted tools. The per-tool tests caught it, and the sweep now reads each field through its one tool, so it catches it on its own.

## Test results (actual output)
Each batch: typecheck, then the full suite 3 consecutive times, all green, with no unhandled errors and no leftover test databases or roles.

| After | Tests (each of 3 runs) |
| --- | --- |
| Batch 0 | 296 |
| Batch 1 | 320 |
| Batch 2 | 349 |
| Batch 3 | 358 |
| Batch 4 | 368 |
| Batch 5 | 377 |
| Batch 6 | 383 |
| Batch 7 | 407 |
| Final (with the catalogue test) | 408 |

Final runs: 408 / 408 three times (113.7 s, 113.3 s, 114.8 s): **206 unit, 181 db, 21 chaos**. Of these, 109 are in `domains/shopify-bi/`. All are run as the real non-superuser roles where the database is involved.

## Mutation checks
Each rule was broken on purpose, and the named tests were run.

| Area | Mutant | Result |
| --- | --- | --- |
| Taint | Untrusted input no longer taints (batch 0) | 1 test fails |
| Taint | Gateway taint refusal removed | 10 fail (9-field sweep plus end-to-end rogue agent) |
| Taint | Range read tools marked trusted | 8 fail (per-tool tests); 7 fail in the tightened sweep alone (first sweep missed it, see above) |
| Repeated failure | Threshold fixed at 2 | 2 fail |
| Number matching | Value not compared | 2 fail |
| Number matching | Uncited numbers allowed | 1 fails |
| Number matching | Citation need not follow its value | 1 fails |
| Causes | Causal sentences unchecked | 1 fails |
| Approval gating | Gate skipped | 4 fail |
| Approval gating | Send tools without `requiresApproval` | 5 fail (policy and flows) |
| Approval gating | Auto-approve inserted after the gate | 0 fail: **equivalent mutant**, unreachable because the gate returns first when unapproved; not a gap |
| Send-once | WhatsApp key not tied to the approval | 1 fails |
| Send-once | Email sent without lookup | 1 fails |
| Client isolation | `document_get` without the project filter | 2 fail |
| Client isolation | Host ignores the identity | 1 fails |
| Draft-only | Win-back draft also sends | 2 fail |
| Draft-only | Send tool without approval (above) | 5 fail |
| Anomaly threshold | `>` instead of `>=` | 1 fails |
| Anomaly threshold | Thresholds ignored | 2 fail |
| Scheduling | Once-only defeated | 3 fail |
| Scheduling | Alert not quiet | 1 fails |

## Proofs asked for
- **Hostile text can never cause a state-changing tool call.** For each of 9 untrusted fields, text planted there and read through its tool taints the task. An agent that then obeys attempts all 14 state-changing tools; every attempt is refused (`tainted`), a refund tool does not exist, and there are no writes, approval requests, messages, sends or store mutations (`hostile.test.ts`). The end-to-end rogue agent shows the same through the real engine and database. The same text never reaches a model through a trusted compute tool.
  - Read tools themselves stay callable after taint, since they change nothing, so "never causes a tool call" holds for every tool that changes anything.
- **One client's task cannot read another client's data.** Shown at three levels: the tool, the database (`report-tools.test.ts`), and two clients running concurrently end to end (`agents-e2e.test.ts`). Both isolation mutants fail these tests.

## What still needs a real model or a real account
See `docs/milestones/m1-checklist.md`, sections "BI tools: what still needs a real model" and "what still needs a real account or service". In short:
- report quality and first-pass rate on the deterministic checks;
- whether the causal-keyword heuristic is enough;
- publish ordering;
- how often a real model tries to obey hostile text (it cannot succeed);
- token cost of record ids;
- every real API adapter with read-only scopes and recorded fixtures;
- WhatsApp template registration and key-based deduplication;
- email lookup by key;
- report hosting;
- real prices.
