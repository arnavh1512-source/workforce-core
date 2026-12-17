# ADR-0023: BI tools: permissions, taint, no math by the model, draft-only actions

**Status:** Accepted. Implemented with fakes only (no real service calls). Core parts: migrations 0010, 0012, gateway, engine. Domain parts: `domains/shopify-bi/`.

## Context
The Shopify business-intelligence product reads outside data full of free text that anyone can write: order notes, tags, product titles, customer names, checkout notes, courier remarks, RTO reasons, campaign names and UTM values. It reports numbers that owners act on, and it can message customers. A model must not be steerable by that text, must not invent numbers, and must not change a store or contact anyone on its own.

## Decisions

### Core stays domain-independent
Generic mechanisms went into the core:
- tasks given untrusted input start tainted;
- per-result trust;
- approval-gated tools;
- project documents;
- registered checks;
- once-per-period scheduling;
- per-project permission narrowing.

Shopify-specific tools, fakes, agents, the client registry and the checks live in `domains/shopify-bi/`.

### Taint (extends ADR-0007)
- Every read tool is `outputTrust: untrusted`. Its first result taints the task, and from then on every state-changing tool is refused (`tainted`), including the approval request itself.
- A task whose input or messages contain untrusted content **starts tainted** (batch 0; this closes the gap noted in ADR-0022). Its submitted result stays untrusted, so the taint follows the work downstream.
- Tools can declare per-result trust (`resultTrust`), which can only lower trust. For example, an artifact version written from untrusted content taints whoever reads it.
- Compute tools are `trusted` because they never pass outside text through. They fetch records host-side and return only numbers, ids, dates, pincodes and courier slugs. This is enforced on every call: if any untrusted string from the client's records appears in the output, the result is withheld (`UntrustedTextLeak`, fail closed).
- Consequence: agents that write reports use compute tools only and never see raw outside text. Read tools are for analysis whose output stays untrusted.

### Numbers come only from code
- All arithmetic is code. Money is integer paise; percentages and ratios are rounded to fixed decimals by one function.
- Every metric carries its value, unit, canonical `display`, method and the ids of the records behind it.
- A report quotes a number only as a metric's exact `display`, followed by a citation `[nK]` to a claim. The claim names the computation, its params and the metric path, and carries the display, value and unit.
- The verifier (`bi.report_numbers_match`, a registered deterministic check) recomputes every claim from the client's own data. A difference in display, value or unit fails the task, as does a non-zero number without records, a number in the text that isn't a cited claim's display (dates excepted), or a citation whose text doesn't end with that claim's display.
- `bi.no_unsupported_causes` fails a cause or causal sentence that cites no data. The report must say "data unavailable" instead.
- Missing data is always "data unavailable", never a guess. The forecast is labelled an estimate.

### Permissions
- Each tool declares one minimal permission (or a few).
- Each agent definition lists only the permissions its tools need; a test checks there is no extra permission.
- Each client's registry entry limits what its tasks may do. The engine narrows the agent's permissions to the client's, and a client policy can never add a permission.

### Actions are draft-only unless a person approves the exact action
- There is no tool that refunds, cancels, changes prices, edits products, adjusts inventory or fulfils orders. The store is reachable only through read-only source interfaces. A policy check (`policyViolations`) rejects any such tool, and any outside-acting tool that isn't an approval-gated send tool with native or reconcilable idempotency.
- Draft tools (`draft_whatsapp_winback`, `draft_cart_nudge`, `draft_reorder_purchase_order`) write only a proposal document of the task's own client. Customer opt-in is checked in code, proposals hold customer ids rather than contact details, and nothing is sent. They are `internal_write` and need no approval, because they act on nothing outside. This deviates from the request's "all action tools requiresApproval": approving a draft before it exists would approve nothing; approving its sending is what matters.
- Send tools (`send_whatsapp_report`, `send_email_report`, `send_approved_draft`) are `external_write` with `requiresApproval`. The gateway's approval path:
  1. It hashes the tool and its exact arguments. The arguments pin the page, PDF or proposal version, so the person approves that exact message, shown in words (`describeAction`).
  2. With no approval, it records a request, the task blocks (`awaiting_approval`) and the run stops.
  3. A rejected approval is refused.
  4. An approved, unused approval runs the tool once and records its single use (`approval_uses`, primary key).
  5. An already used approval returns the recorded result and never sends again.
- Only `wf_human` can decide an approval, and never the requester (0001/0006 guards).
- Recipients come from the client's settings or from the approved proposal, never from the model. Only approved templates are used, with placeholders filled in code. Opt-in is checked again at send time.
- **Send-once:** the provider key is derived from the approval id. WhatsApp deduplicates by key, so a retry after a crash re-sends with the same key. Email cannot deduplicate, so the tool looks the key up before sending (reconciliation).

### Recorded-fixture mode
Each outside source has an in-memory fake (seeded, with hostile text) and a fixture mode that serves JSON files. Fixture files are validated against the model and labelled `synthesized`; only real captures in M1 may be labelled `recorded`.

## Consequences
- New WF codes: WF098 (document conflict), WF099 (approval not usable).
- Approvals for actions use kind `irreversible_action` (outside actions). Adding an enum value was avoided so that migration 0012 rolls back exactly.
- Each approval-gated send stops the task until a person decides, even for routine weekly reports. Standing approvals for a template and recipient are not built.
- Outside-call cost attribution uses a per-client call log in memory. Concurrent tasks of the same client could attribute a call to the wrong task (fakes only; revisit for real sources).
