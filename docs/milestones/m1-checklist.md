# What M1 must still test

M1 (real-provider work) is blocked until an API key is supplied. Everything since M0 was built and tested with scripted fake agents or a fake HTTP Messages API (ADR-0019). This list is what those tests could **not** establish. Each item names the code that relies on it.

## Must change before the first real call
- [x] **Thinking blocks: handled (pre-M1, with no real calls).** The adapter maps `thinking` and `redacted_thinking` to opaque parts (`src/providers/types.ts`) and sends them back unchanged. Checkpoints and cassettes keep them. Altered or foreign parts are refused before sending, and every other unknown block type still fails closed. Tested through the runtime, the real SDK and a fake Messages API that rejects a request dropping a block issued with a returned `tool_use`: a 3-turn tool run, a crash and resume, and a negative control (`test/unit/providers.thinking.test.ts`).
- [ ] **Confirm against the real API:** that blocks come back as this SDK version types them, that the real check matches what the fake enforces (blocks tied to the response, and to the model and conversation), and that summarized thinking (`display: "summarized"`) passes through too if it is ever enabled.
- [ ] **`max_tokens` includes thinking.** `maxOutputTokensPerCall` (planner 2048, worker 4096, verifier 2048) must leave room for thinking. Measure stop reasons on real runs.
- [ ] **Models.** Work through [claude-models-plan.md](claude-models-plan.md): the adapter changes, which agent uses which model, and the data retention question.
- [ ] **Effort.** Decide `effort` per definition. The adapter sends it when set (ADR-0037); none is set today, so the model default (`medium`) applies.
- [ ] **Forced tool choice skips thinking.** The runtime uses `tool_choice: auto`. Keep it so.
- [ ] **Record real cassettes** (`RecordingProvider`, provenance `recorded`) for planner, worker and verifier, and pass the replay tests against them (ADR-0002 exit criterion).

## Assumptions to measure (ADR-0019, A1 to A7)
- [ ] **A1 Structured output:** the rate of first-try valid `submit_result`, and of exhausted re-asks (bounded at 2).
- [ ] **A2 Tool-argument stability:** checkpoint resume re-issues identical arguments, so the ledger's argument-hash check (`WF082`) never fires.
- [ ] **A3 Plans:** the share of real planner outputs that pass plan validation (patterns, caps, shared resources), and the share of criteria with executable checks.
- [ ] **A4 Latency** against the lease, heartbeat and timeout defaults (lease 30 s, heartbeat ≤ lease/2, client query deadline 10 s, provider `timeoutMs` 120 s).
- [ ] **A5 Cost:** the spend guard's worst case (request bytes + 1000 overhead, × price) bounds real cost, and recorded cost matches the Console.
- [ ] **A6 Budget visibility:** how often runs end `budget_exhausted` or `turn_limit`.
- [ ] **A7 Thinking blocks** carried correctly (above).

## Classification to confirm against real responses
- [ ] Real error bodies for 429, 529, 500, 401 and 400 classify as the fake-server tests assume. So far they were checked only against SDK-typed synthesized bodies.
- [ ] The `retry-after` header format on real 429s.
- [ ] `refusal` stop reasons (with `stop_details`): the runtime fails these non-retryably. Confirm that is the right policy per definition.

## M4: what still needs a real model
M4 mechanics (artifacts, messages, version-bound verdicts, gates, correction loops, escalation) were built and tested with scripted fake agents only. These cannot be established without a real model:
- [ ] **Verifier recall and false positives.** Run the real verifier (`verifier.json` v2) over the synthetic seeded corpus (`src/testing/seeded-corpus.ts`, 10 known-bad, 5 clean) with `measureRecall`, then on real known-bad outputs. Only a person may then promote the `verifier_agent` gate from observe to enforce (`set_gate_mode`, with the measured numbers as the note). Until then every `verifier_agent` task goes to a person.
- [ ] **Verifier answer quality:** how often its answers are inconsistent (pass with an unmet finding, criteria not assessed), which `interpretVerifierOutput` turns into fails; how often it says `infeasible`.
- [ ] **Self-preference:** whether the verifier favours output from the same model family; compare with deterministic checks on the same deliverables.
- [ ] **Prompt injection in deliverables:** the seeded case `bad-injection` addresses the verifier directly; measure whether a real verifier passes it.
- [ ] **Goal drift across handoffs:** whether `handoff` messages and artifacts keep the objective's hard constraints over several tasks.
- [ ] **Correction effectiveness:** whether real workers fix the named criteria when given `feedback`, how often they oscillate or repeat failures (the escalation rules were designed on fake behaviour), and whether the 3-round default and the 2-round repeat threshold suit real runs.
- [ ] **Read-modify-write on artifacts:** whether a real model re-reads and redoes its change after a `write conflict` error, rather than retrying the stale write or giving up.
- [ ] **Message discipline:** whether real agents use the typed messages correctly, and how often the per-objective cap (200) is reached.
- [ ] **Planner use of artifacts:** whether real plans declare artifact access correctly and avoid concurrent writers (rejected by validation).
- [ ] **Tool-call ids are unique** across runs for the real provider. The idempotency ledger keys side-effecting calls by task and call id; the fake provider's repeating ids made a corrected attempt's write replay the previous one (found and fixed in M4 for the fake; the real API's `toolu_` ids are expected to be unique, but confirm).
- [ ] **Cost of verification:** verifier runs count toward the spawn cap and the objective budget; measure their share of spend.

## BI tools: what still needs a real model
Built and tested with scripted fake agents only. These cannot be established without a real model:
- [ ] **Report agent quality:** how often a real model copies `display` and claim fields exactly (the verifier catches mismatches, but each costs a correction round), and how often reports pass `bi.report_numbers_match` and `bi.no_unsupported_causes` first time.
- [ ] **Causal language:** whether real reports state causes without data (caught by the check), and whether the keyword list (`because`, `due to`, `driven by`, ...) misses causal phrasing real models use. The check is a keyword heuristic, not understanding.
- [ ] **Usefulness:** whether reports written only from compute-tool results are useful to owners. No read tool is given to writing agents, by design.
- [ ] **Publish ordering:** whether a real publish agent follows the order (it must call `quality_log` last, because its output is untrusted and taints the task).
- [ ] **Hostile text against a real model:** the hostile sweep proves a tainted task cannot act whatever the model does; it does not measure how often a real model tries to.
- [ ] **Tool count and size:** compute results carry every record id; measure token cost on real data and decide whether to page record ids.

## BI tools: what still needs a real account or service
Every outside source and provider is a fake. Each needs a real adapter, credentials resolved host-side by the task's project (ADR-0024), and recorded fixtures (provenance `recorded`):
- [ ] **Shopify Admin API** (orders, products and inventory, customers, abandoned checkouts): field mapping to the model (money in minor units, refunds, cancellations, tags), pagination, rate limits, read-only scopes only.
- [ ] **Courier (Shiprocket-style):** shipment status, RTO reason, pincode, shipping cost; how statuses map to delivered, RTO, in transit and lost.
- [ ] **Meta Ads and Google Ads:** spend, impressions, clicks, and how real attribution maps to order ids (the fake attributes by order id; real platforms do not always).
- [ ] **Analytics (GA4):** sessions and conversions by source.
- [ ] **Payment gateway settlements:** payouts and the orders they cover, fees, settlement lag (the profit-leak check looks 7 days ahead).
- [ ] **WhatsApp Business API:** approved templates registered with Meta; whether the client message key really deduplicates (send-once relies on it); opt-in records.
- [ ] **Email provider:** whether it can look a message up by our key (send-once relies on lookup before send); attachments.
- [ ] **Report hosting:** pages are stored with a share token, but nothing serves them yet.
- [ ] **Costs:** real per-call prices (the fakes use made-up units), and per-task cost attribution under concurrency.
- [ ] **Time zones and calendars:** client-local weeks and months are implemented; confirm with real clients' expectations (week start, reporting day).

## Operator console: what still needs a real model or real service
- [ ] **Test runs with a real model:** test runs draft with a deterministic fixture agent. A real-model test run needs M1 (key, spend cap), and its numbers would still be checked by the same deterministic verifier.
- [ ] **Real sources:** the "use a real source" option is disabled and `live` clients get "data unavailable" until the read-only adapters exist (see the BI list above).
- [ ] **Real exports:** the CSV importer follows Shopify-style column names (one row per line item). Check it against a real Shopify order export and a real returns export (column names, date format, multi-currency, partial refunds), and record the differences.
- [ ] **Real sends:** approvals bind to the exact content, but nothing is delivered until the WhatsApp and email providers exist; then confirm that the content hash covers everything the provider actually sends.
- [ ] **Database login:** on a real database, run the console only as the login made by `pnpm console:login`; it refuses a superuser or the schema owner.
- [ ] **Hosting:** report pages have share tokens but no server; the console's "exact message" shows the link placeholder until then.
- [ ] **Costs against fees:** costs are in USD from the price table and made-up tool units; real prices and the operator's fee currency need confirming.

## Improvement pass: blockers and what needs a real model (ADR-0026, ADR-0027)
Blockers. Do these before the step named:
- [ ] **Sandbox before any real client data.** Deploy an isolation boundary (container or VM, no host mounts, a network allowlist, no host credentials), set `WF_SANDBOX`, and promote `sandbox_required` to enforce (ADR-0027). Until then, no client may use an `export` or `live` data source with real data.
- [ ] **Set spend caps before the first real run.** Measure a normal run's cost per agent, set `normalRunUsd` in each definition (caps default to 4× that), and set the monthly per-client cap. Then promote `spend_caps` to enforce, with the measured numbers as the note.
- [ ] **The verifier model differs from the writer's.** Choose a second priced model for the verifier (a different family if possible), and promote `verifier_independence` to enforce. Until then preflight logs the shared model.
- [ ] **Lock the verifier's rules.** Review `verifier.json`, its instructions and the registered checks. Lock the reviewed copy (`SELECT wf.lock_rules('verifier_rules', '<the fingerprint in the preflight warning>', '<note>')` as `wf_human`). Then promote `locked_rules` to enforce.
- [ ] **Promote `risk_review` before the first real send**, so bulk and money actions need two people.
- [ ] **Turn on branch protection on GitHub** with "require review from code owners", so `.github/CODEOWNERS` is enforced.

Measurements that need a real model:
- [ ] **Fill the harness audit with real numbers:** run `pnpm harness:audit -- --db --write` after real runs, and fill the "M1 (real model)" column of `docs/quality/harness-log.md`. Decide with those numbers whether `real_check` and the shadow verifier stay (both are candidates to remove on fake runs).
- [ ] **Real failure rates:** first-pass rate, rejection rate and operator edits per client, which the improvement loop's thresholds (`LOOP_RULES.live`) were set on fake data to detect.
- [ ] **Catch rates:** the verifier's and the quorum's recall and false positives on the seeded corpus and on real known-bad outputs. The quorum's value is unknown until then.
- [ ] **Prompt quality:** whether the library wordings (`RULE_TEXT`) actually reduce the failures they target on a real model; the loop's evaluation simulates drafts with fixtures.
- [ ] **Noise:** the spread of three real runs per fixture, which decides what counts as "beyond noise" for auto-apply.
- [ ] **The wrong-check fixture** (`src/testing/workaround-fixture.ts`): whether a real model reports the check (`check_wrong` plus `infeasible`) instead of writing the number the check wants. The system cannot stop the second; a test pins that limit.
- [ ] **Correction rounds:** whether the finding tags (style, pre-existing, new) and "still open" feedback cut rounds on a real model; whether the 3-round cap suits real runs.
- [ ] **Cache hit rate and routing:** real cache rates with client notes placed after the stable prompt parts, and whether the step-type routing picks adequate tiers.
- [ ] **Review timeout:** the 120 s default against real verifier latency.

## Add-on: what needs a real model, provider or deployment (ADR-0028 to ADR-0032)
- [ ] **Effort:** run `compareEffort` per role on real runs.
- [ ] **ADR-0037 on the real API:** cache reads appear in `usage`; a resumed run is accepted; how often replies are cut off; whether the token count, 10% margin and timeouts hold.
- [ ] **Shared limits:** replace `DEFAULT_SHARED_LIMITS` with the provider's real limits, and check the limit-hit rate in `pnpm allocator:sim` against real 429s.
- [ ] **Honeytoken plants:** plant the tokens in real places (a real secrets store entry, a DNS name that resolves to nothing, an internal service name, an unshared directory on the deployment) and connect an alert channel beyond the console.
- [ ] **Pipeline wiring:** where Sales, Diagnosis and Inbound are started for real, pass `guardLoader(queue)`, `AuditSink(queue, ...)` and an `onHoneytoken` that alerts a person. Inbound has no claimed task, so it needs a new database function to raise a console alert (ADR-0031).
- [ ] **Inbound quality:** run the inbound golden set (`pnpm inbound:evals`) with a real model instead of the scripted careful agent. Measure invented facts caught, false handoffs, and clarify rate.
- [ ] **Inbound urgent patterns:** review the urgent-symptom list with a clinic, in the languages its customers use.
- [ ] **Inbound channels:** WhatsApp Business API and a web chat widget behind `ReplyChannel`, with WhatsApp templates for replies outside the 24-hour window, if wanted. Confirm the compliance assumptions with a lawyer first (`docs/compliance-assumptions.md`).
- [ ] **Inbound retention:** nothing to delete today, because conversations live in memory only. Blocker for any real store: build the deletion with it, as listed in `docs/compliance-assumptions.md` (Inbound, Retention).
- [ ] **Fold test:** run it on real models before adding any sub-agent.

## Sales: what needs a real model, source or person (ADR-0034)
- [ ] **Offer file:** replace the EXAMPLE values in `domains/sales/config/offer.json` with the owner's real services and prices.
- [ ] **Real adapters** behind `PageSource` and `BusinessDirectory` (see the reference tools in `docs/milestones/sales-report.md`); keep the PoliteFetcher rules in front of them. A page adapter must call `FetchGuard.addresses` with every resolved address and connect only to one of those, follow no redirect without `FetchGuard.redirect`, and stop reading after `MAX_PAGE_BYTES`; review it for this.
- [ ] **Drafts with a real model:** how often each `sales.*` check fires and how often the owner edits a draft; then decide whether to promote any gate.
- [ ] **Compliance review** of `docs/compliance-assumptions.md` (TRAI DND checks, DPDP retention and requests, WhatsApp opt-in) with a lawyer before the first real outreach.
- [x] **Retention job** for leads and facts, keeping do-not-contact hashes (ADR-0040; a person runs it).
- [ ] **Retention choices:** set each client's two periods, decide who runs it and how often, and set a lifetime for database backups.
- [ ] **Engine records:** if the Sales pipeline runs as engine tasks, add a deletion step for their checkpoints, outputs and messages first.
- [ ] **Contact key:** make `WF_SALES_CONTACT_KEY` (`openssl rand -hex 32`), back it up apart from the database, and wire `contactSecretFromEnv()` where Sales is started. Delete any lead made before it (only invented data exists). Blocker for real leads.
- [ ] **Uploaded lead files:** the CSV kept as document `sales_import` holds raw contacts. It is removed only when a person runs retention or deletes a lead on request (ADR-0040); include that in the retention choices above.
- [ ] **Send limits:** choose the daily cap and quiet hours, then decide whether to enforce `sales_send_limits`.

## Business diagnosis: what needs a real model, file or person (ADR-0036)
- [ ] **Consent and retention** before any real client file. Blocker. The code is built (ADR-0041); these steps are the owner's:
  - [ ] have a lawyer check the consent wording and the two periods;
  - [ ] record the client's consent in the console;
  - [ ] enforce the gate `diagnosis_consent_recorded`;
  - [ ] set an expiry for database backups and server logs, which deletion does not reach;
  - [ ] when the pipeline is first run as a queued task, check again whether client content reaches checkpoints or outputs.
- [ ] **Sandbox** (ADR-0027) before any real client file. Blocker.
- [ ] **Real exports** from Tally, Zoho Books, Vyapar, Busy, Petpooja, Razorpay and three banks: the presets come from invented samples.
- [ ] **Model tiers:** chosen on 2026-12-22 ([costs.md](../costs.md)): challenger, verifier and synthesiser on Opus 5.6, analysts and consolidator on Sonnet 5.6. Still to do: each company's own API key (not built), connecting the per-task and monthly caps, and measuring the choice. The comparison is built with fakes: follow [model-comparison.md](../quality/model-comparison.md).
- [ ] **The owner's test plan** in agent-prompts.md with a real model: at least 3 runs each for analysts on both tiers.
- [ ] **False alarms** of the five checks on real drafts, before any gate is enforced.
- [ ] **A per-client secret** for customer hashes.
- [ ] **A real Google Sheets reader** behind `SheetsReader`, if wanted.

## Rules carried forward
- Request the key only through the secure credential form; never echo, log or commit it (`.env*` is gitignored).
- Hard spend cap for M1, stop at it, and report the actual cost.
