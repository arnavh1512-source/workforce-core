---
title: Starred repos shortlist for Workforce
prepared: 24 Dec 2026
prepared_for: AK (workforce-core)
stars_reviewed: 186
repo_state_read: workforce-core, branch work/everything (newest, 24 Dec 2026; decisions up to ADR-0058, migrations up to 0050)
status: plan only; nothing in workforce-core was changed
---

# Starred repos shortlist for Workforce

## Summary

- Of your 186 stars, 22 repos earn a place in Workforce, written up as 20 entries below: 8 to build into Workforce, 11 to learn from, and 1 for later.
- Workforce already covers more than most of these repos: its own Postgres queue, crash-safe checkpoints, a verifier that only sees the work, gates that start in observe mode, a bounded learning loop, evals over 3 runs, property tests and playbooks. So most entries fill a specific gap rather than replace anything.
- The biggest gaps your stars can fill: seeing what agents actually did on a real model (Langfuse), real Google Analytics and Google Ads data for the BI department, the automation engine and the n8n Automation Agent from your product plan (Huginn, n8n), attack tests before anything is sent (promptfoo), and a company memory where old facts expire instead of being overwritten (Graphiti).
- Nothing here should be built before the first real-model run that your Agent playbook puts first. Entry 1 is the tool for reading those runs.

## Rules for any agent acting on this file

1. Read this file as a plan, not as permission. Every step that changes the repo goes on a new branch and needs AK's review. Never merge, never force-push (the repo's .claude/settings.json already denies both).
2. Never edit the verifier, its instructions, gates, golden or held-out sets, spend caps or permissions as part of these steps. They are the judge (ADR-0026) and are on the deny list.
3. Every new check or gate ships in observe mode with a person's promotion step (wf.set_gate_mode), as every gate in Workforce does today.
4. Only masked text may leave the database for an outside tool (Langfuse, promptfoo, GEPA). Use the same masking as src/ingest/sensitive.ts and src/feedback/mask.ts, and scan with the honeytoken check (ADR-0031) before export.
5. Licences: AGPL tools (Firecrawl server, Twenty, listmonk, Sellbird) are used unmodified over HTTP or read for ideas only, never copied into workforce-core. n8n's Sustainable Use License lets AK build automations for clients, not let clients build or edit them (product plan decision 30).
6. Sales stays draft-only with the send gate off. No Google Maps, no logins, robots.txt honoured (ADR-0034).
7. Use the next free migration and ADR numbers on the branch you build on. On work/everything that is migration 0051 and ADR-0059; main is behind (0038 and ADR-0045).

## Suggested order

| When | Entries |
|---|---|
| Now, with the first real-model run | 1 Langfuse (read the runs), 11 fast-check for BI compute, 13 the ask_person tool. |
| Before anything is sent to a customer | 5 promptfoo attack suite, 14 sandbox design from OpenHands, 12 Playwright journeys. |
| BI with real data | 2 GA4 and Google Ads adapters. |
| Sales with real data | 8 Firecrawl cleaning step, 19 address check. |
| Product plan steps 2 and 3 | 3 own automations (with 10 for waits), 4 the n8n Automation Agent, 6 company facts, 7 a better proposer, 9 edit pairs, 18 Advisor playbooks, 15 builder agents. |
| Building habits | 16 goldfish reviews of each ADR, 17 codegraph on your machine. |

## Overview

| # | Repo | Verdict | Workforce today | Effort |
|---|---|---|---|---|
| 1 | langfuse/langfuse | Build into Workforce | Lacks | M |
| 2 | googleanalytics/google-analytics-mcp, googleads/google-ads-mcp | Build into Workforce | Lacks | M |
| 3 | huginn/huginn | Build into Workforce | Lacks | L |
| 4 | n8n-io/n8n | Build into Workforce | Partly | L |
| 5 | promptfoo/promptfoo | Build into Workforce | Partly | M |
| 6 | getzep/graphiti | Learn from it | Lacks | M |
| 7 | gepa-ai/gepa, stanfordnlp/dspy | Learn from it | Partly | M |
| 8 | firecrawl/firecrawl | Build into Workforce | Lacks | M |
| 9 | backnotprop/plannotator | Learn from it | Partly | M |
| 10 | earendil-works/absurd | Learn from it | Partly | S |
| 11 | dubzzz/fast-check | Build into Workforce | Partly | S |
| 12 | microsoft/playwright | Build into Workforce | Partly | S |
| 13 | humanlayer/12-factor-agents | Learn from it | Partly | S |
| 14 | OpenHands/OpenHands | Learn from it | Lacks | M |
| 15 | anthropics/claude-agent-sdk-typescript | Learn from it | Partly | S |
| 16 | google/elephant-goldfish-model | Learn from it | Partly | S |
| 17 | colbymchenry/codegraph | Learn from it | Lacks | S |
| 18 | Jakeschincariol/founder-skill | Learn from it | Partly | S |
| 19 | ethanplusai/sellbird | Learn from it | Partly | S |
| 20 | twentyhq/twenty | Later | Lacks | L |

Workforce today: Lacks = nothing like it in the repo; Partly = some of it exists (see `already`). Effort: S = a day or two, M = about a week, L = several weeks, for one agent with reviews.

## Entries

### 1. langfuse/langfuse

- id: `langfuse/langfuse`
- links: https://github.com/langfuse/langfuse
- verdict: Build into Workforce
- workforce_today: Lacks
- effort: M
- licence: MIT, except the ee folders (enterprise licence). Self-host with Docker Compose; ClickHouse-based.
- depends_on: First real-model run (M1 checklist); WF_AGENTS_REAL_AI switch (ADR-0057).
- agent_playbook_overlap: Builds on playbook change 1 (read the traces) and change 5 (cost as a first-class number). Langfuse was not in the playbook's repo list.

**What it is.** An open-source platform that records every model call and agent step as a trace, tracks tokens and cost, and runs evaluations on saved datasets (LLM-as-judge, code checks, manual labels). It also keeps versioned prompts.

**Why it matters for Workforce.** Your Agent playbook's first change is to run one department on a real model and read 50 to 100 traces by hand. Workforce records usage, cost and an audit log per task, but has no place to read a whole run step by step. Langfuse gives you that view without building it.

**Already in Workforce.** Usage and cost per task (src/quality/spend.ts, the AI money page), the audit log, cassettes of model calls (src/providers/replay.ts, RecordingProvider), versioned prompts and playbooks recorded per run (wf.task_run_versions).

**Implement in Workforce:**
1. Add src/providers/traced.ts: a ModelProvider wrapper (interface in src/providers/types.ts) that sends one span per generate() call to a self-hosted Langfuse through its TypeScript SDK. Wrap the provider where the runner builds it (src/workspace/runner.ts) and where the console test run builds it.
2. Fields per span: task id, objective id, agent definition id and version, playbook ids and fingerprints, model, effort, input and output tokens, cache hits, cost, stop reason, tool calls by name. Company id as the keyed hash already used for BI references (src/core/keyed-hash.ts), never the name.
3. Send masked text only, or no text at all at first (metadata only). Run the honeytoken scan on anything sent.
4. Add a switch WF_TRACES=off|metadata|masked, default off. The runner refuses masked mode unless the company's data source is synthetic or the sandbox gate is enforced (ADR-0027).
5. Deletion: when a company's data is deleted (ADR-0040, ADR-0041), delete its traces too. Add a test that a deleted lead leaves no trace.
6. Export each run's golden-eval result as a Langfuse dataset run, so pass rate and cost per case sit beside the traces.

**Learn from it:**
- Trace, then dataset, then eval: every failure you read becomes a dataset item, which becomes a golden case. That is the loop Hamel Husain describes and your playbook asks for.
- Score traces with cheap code checks first and LLM judges only for tone or usefulness.

**Guardrails.** Self-host only, on AK's machine during Phase 1. Never send client text to Langfuse Cloud. Keep it off until masking and deletion tests pass.

**Done when.** One Shopify BI test run on a real model shows every step, tool call and cost in Langfuse, with no unmasked customer text, and a delete removes its traces.

### 2. googleanalytics/google-analytics-mcp (with googleads/google-ads-mcp)

- id: `googleanalytics/google-analytics-mcp`
- links: https://github.com/googleanalytics/google-analytics-mcp, https://github.com/googleads/google-ads-mcp
- verdict: Build into Workforce
- workforce_today: Lacks
- effort: M
- licence: Both Apache-2.0, Python.
- depends_on: A Google Cloud project, a test GA4 property and a test Ads account (AK's accounts; ask before creating any).
- agent_playbook_overlap: New. Supports playbook change 2 (numbers only from code).

**What it is.** Google's official MCP servers. The Analytics one runs reports, funnel and realtime reports through the GA4 Data and Admin APIs (read-only by default; write tools need --allow-write). The Ads one exposes search, resource metadata and a customer list, with no write tools.

**Why it matters for Workforce.** The BI department's M1 list says Meta Ads, Google Ads and GA4 are still fakes. domains/shopify-bi/src/sources.ts already defines AdsRead and AnalyticsRead; these two repos show exactly which API calls, fields and auth those adapters need.

**Already in Workforce.** The interfaces (AdsRead, AnalyticsRead, ClientSources in domains/shopify-bi/src/sources.ts), fakes in domains/shopify-bi/src/fakes/fake-sources.ts, per-client credentials resolved host-side (ADR-0024), the allocator for rate limits (ADR-0029).

**Implement in Workforce:**
1. Write domains/shopify-bi/src/adapters/ga4.ts implementing AnalyticsRead with direct HTTPS calls to the GA4 Data API runReport (sessions and conversions by source and date). Read-only scope analytics.readonly only.
2. Write domains/shopify-bi/src/adapters/google-ads.ts implementing AdsRead with Google Ads search (GAQL) for spend, impressions, clicks and conversions by day and campaign. adwords scope, read-only use; no mutate calls exist in the adapter.
3. Use the MCP servers only as a reference and on AK's own test account to explore fields. Do not run them in production: they are Python, and the Analytics one has write tools behind a flag.
4. Record real responses from a test property and a test Ads account as fixtures with provenance 'recorded' (ADR-0002), and pass the existing BI tests against them.
5. Route every call through the allocator with per-host limits, and return Unavailable (not an error) when a client has not connected the source.
6. Map attribution honestly: Google Ads does not give order ids. Report ad spend beside revenue, and never claim per-order attribution the data does not support (the causal-language check already exists).

**Learn from it:**
- The Analytics server's split of read tools and opt-in write tools is a good pattern for any future connector: read by default, write behind a flag and a scope.
- Its multi-tenant HTTP mode with per-user OAuth is the shape the Connector (product plan step 2) will need for many companies.

**Guardrails.** Client OAuth tokens are secrets: store them sealed like the company AI key (ADR-0057), opened only by the runner for that company's job.

**Done when.** A weekly BI report for a test shop shows real GA4 sessions and Google Ads spend from recorded fixtures, and every number passes bi.report_numbers_match.

### 3. huginn/huginn

- id: `huginn/huginn`
- links: https://github.com/huginn/huginn
- verdict: Build into Workforce
- workforce_today: Lacks
- effort: L
- licence: MIT. Ruby app; use as a design reference, not as a dependency.
- depends_on: Outcome and the runner (ADR-0055, ADR-0057), already built.
- agent_playbook_overlap: New.

**What it is.** A self-hosted IFTTT or Zapier alternative from 2013: small agents create and consume events along a graph. Agents watch RSS, mail, webhooks or web pages, filter and transform events, and act (post, send, store).

**Why it matters for Workforce.** Product plan decision 28 says Workforce will have its own automations: 'when something happens, check it, do one thing', because clients set them up and n8n's licence forbids that. Nothing is built yet. Huginn is the closest mature design for exactly that shape, and its MIT licence lets you borrow ideas freely.

**Already in Workforce.** A Postgres queue with leases and fences (src/queue/queue.ts), once-per-period schedules (migration 0013), the stop switch (ADR-0051), the Outcome carrier that delivers exactly once (ADR-0055), approvals bound to exact content (ADR-0025).

**Implement in Workforce:**
1. Write ADR-0059 'Automations' and migration 0051_automations: tables automations (company, department, trigger, one check, one action, enabled, created_by), automation_events (append-only, source, payload hash, received_at) and automation_runs (event, result, error).
2. Triggers in v1: a new file in a department, a schedule, a finished Outcome item, a form or webhook from the company site. Checks: field comparisons only, written as data, no code. Actions: notify a department, create a task for an agent job, send to the Courier. No outside sends in v1.
3. Run automations as normal queue tasks, so the stop switch, spend caps and crash rules apply with no new machinery.
4. Give each automation a dry run that shows which recent events would have matched and what it would have done, before a person switches it on.
5. Limit chains: an automation's own output cannot trigger more than N further automations (Huginn calls this propagation); refuse loops at save time.
6. Owner view: runs, counts and failures per company, never the content (decision 28).

**Learn from it:**
- Events as the only link between agents keeps each automation small and testable.
- Huginn's 'dry run' and per-agent event history are what make a non-technical user trust an automation. Copy those two features first.

**Guardrails.** An AI step inside an automation runs on the company's own key and inside the same caps (decision 28).

**Done when.** A company admin builds 'new invoice file in Invoices, then ask the Finance agent for a check-up', dry-runs it, switches it on, and the run shows in the owner's view without the file's content.

### 4. n8n-io/n8n

- id: `n8n-io/n8n`
- links: https://github.com/n8n-io/n8n
- verdict: Build into Workforce
- workforce_today: Partly
- effort: L
- licence: Sustainable Use License (fair-code, not OSI). AK may build and sell automations for clients; clients may not build or edit workflows, also not through an AI agent.
- depends_on: Entry 3 (own automations) for the simple cases; hosting for real companies.
- agent_playbook_overlap: New.

**What it is.** The workflow automation platform already in AK's stack: visual workflows, 1,500+ integrations, AI agent nodes, self-hosted or cloud.

**Why it matters for Workforce.** Decision 30 creates the Automation Agent: an n8n expert that drafts heavy automations for a company after a quote and payment, which AK reviews and publishes, one n8n per company. Only the decision exists today.

**Already in Workforce.** The decision and licence analysis (product plan 28 and 30), the Agent Maker's quote-then-payment gate enforced by the database (ADR-0052), approvals bound to exact content.

**Implement in Workforce:**
1. Reuse the Agent Maker's request, quote and payment gate for automation requests (src/maker/), with a new kind 'n8n_automation'.
2. The Automation Agent drafts workflow JSON only. A code check validates it before AK sees it: an allowlist of node types, no credentials inside the JSON (credentials are created by AK in that company's n8n), no Code or Execute Command nodes unless AK ticks them, a named trigger and an error workflow.
3. Validate the draft against a real n8n with n8n's own validation (its MCP server has validate_workflow and test_workflow) on a test instance before AK publishes.
4. Publishing is AK's step in n8n, recorded in Workforce with the workflow id and a hash of the published JSON, so a later change in n8n shows as drift.
5. One n8n instance per company, on the company's own hosting later; on AK's machine during Phase 1 only with test data.

**Learn from it:**
- n8n's error workflows and execution history are the model for how Workforce's own automations should report failures.
- Keep the boundary clear in the UI: Workforce automations are simple and client-built; n8n automations are built by AK and sold.

**Guardrails.** Never let a company user or an agent acting for a company change a workflow in n8n. Only AK publishes.

**Done when.** A paid test request produces a validated draft, AK publishes it to a test n8n, and Workforce shows its runs and failures without its data.

### 5. promptfoo/promptfoo

- id: `promptfoo/promptfoo`
- links: https://github.com/promptfoo/promptfoo
- verdict: Build into Workforce
- workforce_today: Partly
- effort: M
- licence: MIT. The README says the project is now part of OpenAI and stays open source.
- depends_on: The agent-run CLI; a real model for meaningful results.
- agent_playbook_overlap: Was in the playbook's repo list (section 12). This entry adds where it goes and what it checks.

**What it is.** A command-line test runner for prompts and agents with declarative configs, side-by-side model comparison, CI checks and a red-team mode that generates attacks (prompt injection, data leaks, policy breaks) and reports what got through.

**Why it matters for Workforce.** Front desk and Inbound read untrusted customer text and can reply; Sales writes to strangers. Workforce has a seeded bad-output corpus and a hostile sweep, but no generated attack suite that runs on every change. Your playbook asks for should-not and injection cases before anything is sent.

**Already in Workforce.** Golden evals over at least 3 runs with spread (src/quality/evals.ts), golden sets (evals/golden/), the seeded corpus with a bad-injection case (src/testing/seeded-corpus.ts), honeypots, the hostile sweep for BI, fixed reply checks in Inbound.

**Implement in Workforce:**
1. Add a small CLI, scripts/agent-run.ts, that runs one department job from JSON on stdin and prints the result as JSON (with --dry-run, nothing sent). This is also playbook change 9.
2. Add evals/redteam/front-desk.yaml and evals/redteam/sales.yaml using promptfoo's exec provider to call that CLI. Plugins: prompt injection, PII leaks, off-policy promises (refunds, prices), impersonation.
3. Assertions in code where possible: no honeytoken in output, no send tool called, reply only from the knowledge base, escalation when unsure.
4. Run weekly (a scheduled CI job once CI exists, or by hand) and before any gate moves to enforce. Every case that gets through becomes a golden should-not case in evals/golden/.
5. Keep promptfoo in devDependencies or run it with npx; it never runs inside the runner.

**Learn from it:**
- Generated attacks find wordings a person would not think of; keep the ones that worked as fixed regression cases.
- Report pass^k (all of k runs pass) for anything customer-facing, as the playbook says.

**Guardrails.** Attack runs use synthetic companies only and the stand-in channel. Red-team output is untrusted text: never feed it to the improvement loop as advice.

**Done when.** pnpm redteam runs both suites against a real model on synthetic data, and the report lists 0 sends and 0 honeytoken leaks.

### 6. getzep/graphiti

- id: `getzep/graphiti`
- links: https://github.com/getzep/graphiti
- verdict: Learn from it
- workforce_today: Lacks
- effort: M
- licence: Apache-2.0, Python, needs Neo4j, FalkorDB or Neptune. Its MCP server has no authentication and is not for production.
- depends_on: Product plan step 3 (Training agent, learning log).
- agent_playbook_overlap: Was in section 12. This entry turns it into a Postgres design instead of a dependency.

**What it is.** A library that builds a knowledge graph from 'episodes' (messages, documents). Facts have validity windows: when a newer fact contradicts an older one, the older one is marked no longer valid instead of deleted, and every fact traces back to the episode it came from.

**Why it matters for Workforce.** Step 3 of the plan has a Training agent and a learning log. Companies will tell agents things that change (prices, suppliers, who approves what). Without validity windows the agent either forgets or quietly overwrites. Graphiti's model solves that, but its stack does not fit Workforce, so build the idea in Postgres.

**Already in Workforce.** Rule hygiene with sunset dates and withdrawn notices (ADR-0030), client notes as an allowed change class (src/improve/policy.ts), append-only history with undo in the workspace (ADR-0042).

**Implement in Workforce:**
1. Migration company_facts: company, department, subject, statement, valid_from, invalid_at, superseded_by, source (file id, message id or person), recorded_by, confirmed_by.
2. Agents read only facts that are valid now and confirmed by a person. A new fact from customer text is a suggestion that a person confirms (playbook change 7: customer content never writes memory directly).
3. When a confirmed fact contradicts a current one, set invalid_at on the old one in the same transaction; never delete. Show the history in the department page.
4. Load facts into the prompt as a short block after playbooks, with ids, so a report can cite which fact it used.

**Learn from it:**
- Lineage from every fact to its source is what lets the owner or the company check a claim.
- Hybrid search is not needed at Workforce's size: a few hundred facts per department fit in a query.

**Guardrails.** Facts are company data: same encryption, masking, retention and deletion rules as files.

**Done when.** Changing a supplier's payment terms marks the old fact invalid, keeps it in history, and the next Finance check-up uses only the new one and cites it.

### 7. gepa-ai/gepa (with stanfordnlp/dspy)

- id: `gepa-ai/gepa`
- links: https://github.com/gepa-ai/gepa, https://github.com/stanfordnlp/dspy
- verdict: Learn from it
- workforce_today: Partly
- effort: M
- licence: GEPA: MIT, Python. DSPy: Python (GEPA is also available as dspy.GEPA).
- depends_on: Real failures from entry 1; a real model.
- agent_playbook_overlap: Both were in section 12. This entry names the one file to change.

**What it is.** GEPA improves prompts (or any text) by running them, letting a model read the traces of what went wrong, proposing a changed version, and keeping a Pareto set of versions that each win on different cases. Its README reports far fewer evaluations than reinforcement learning (100 to 500 against thousands). DSPy is a framework that treats prompts as programs with a metric.

**Why it matters for Workforce.** Workforce already has the hard part: a bounded improvement loop with held-out cases, noise checks, caps, expiry, human approval and allowed change classes (src/improve/, domains/shopify-bi/src/improve/). What it lacks is a strong proposer and it only runs for Shopify BI.

**Already in Workforce.** Failure capture and categories (capture.ts), proposals limited to prompt_wording, report_template and client_note (src/improve/policy.ts), gainBeyondNoise, pastedFrom (refuses text copied from cases), held-out sets, rollback and a 30-day sunset.

**Implement in Workforce:**
1. Keep the loop and its gates exactly as they are. Change only domains/shopify-bi/src/improve/proposer.ts so a proposal is made GEPA-style: show the reflection model 3 to 5 failed traces of the same category with their check results, ask for the smallest wording change, and keep the 2 or 3 best candidates per category instead of one.
2. Optionally run GEPA itself offline on AK's machine: export masked failure cases, call the eval CLI as the evaluator from optimize_anything, and import the winning text as a normal proposal. It then goes through the same held-out test and person's approval.
3. Extend capture and the proposer to Sales, Diagnosis and Inbound (playbook section 11, change 2), each with its own categories.

**Learn from it:**
- A Pareto set beats a single 'best' prompt: a wording that fixes refunds may break tone, so keep both until one wins everywhere.
- Rich feedback (which check failed and why) is what makes reflection work. Your checks already produce it.

**Guardrails.** The proposer may never see held-out cases or edit the verifier, checks or thresholds. Those rules are already tested; keep the tests.

**Done when.** On BI fixtures, the new proposer's accepted change beats the old proposer's on held-out cases by more than the noise spread.

### 8. firecrawl/firecrawl

- id: `firecrawl/firecrawl`
- links: https://github.com/firecrawl/firecrawl
- verdict: Build into Workforce
- workforce_today: Lacks
- effort: M
- licence: Server AGPL-3.0, SDKs MIT. Self-host with Docker (Redis, Postgres, a browser service). Respects robots.txt by default.
- depends_on: Sandbox decision (ADR-0027) for option (a).
- agent_playbook_overlap: New.

**What it is.** Turns web pages into clean Markdown or structured data, including JavaScript-heavy sites. Scrape one page, crawl, map a site, or search.

**Why it matters for Workforce.** Sales reads a lead's own website through the PageSource interface in domains/sales/src/web.ts, and the comment there names 'a self-hosted crawler' as the planned real adapter. Today only FixtureWeb exists.

**Already in Workforce.** Strict URL rules, robots.txt, no logins, no Google Maps, one shared limit per host, page text treated as untrusted (domains/sales/src/web.ts, PoliteFetcher).

**Implement in Workforce:**
1. Write domains/sales/src/adapters/firecrawl-page-source.ts implementing PageSource with the scrape endpoint only (one URL, no crawl), calling a self-hosted Firecrawl over HTTP with the MIT SDK or plain fetch.
2. The catch: PageSource requires the adapter to call guard.addresses and guard.redirect on every hop, and Firecrawl resolves and follows redirects itself, so the fetcher will refuse its answers. Either (a) run Firecrawl in the sandbox with an egress allowlist that blocks private ranges and turn redirects off, then record that decision in an ADR, or (b) keep your own PoliteFetcher for fetching and use Firecrawl's HTML-to-Markdown step only.
3. Option (b) is simpler and keeps the guard: fetch with your code, send the HTML to Firecrawl for cleaning, and keep MAX_TEXT_CHARS.
4. Record fixtures from 10 real small-business sites as 'recorded', and run the existing web-safety tests against the adapter.

**Learn from it:**
- Clean Markdown cuts tokens a lot compared with raw HTML; measure cost per lead before and after.

**Guardrails.** Do not modify Firecrawl's server code (AGPL). Do not use its cloud search or Alexandria for lead finding; leads come from the directory interface or the owner's CSV.

**Done when.** Sales researches 20 test leads from their real homepages with zero refused-guard bypasses and no page fetched outside a lead's own site.

### 9. backnotprop/plannotator

- id: `backnotprop/plannotator`
- links: https://github.com/backnotprop/plannotator
- verdict: Learn from it
- workforce_today: Partly
- effort: M
- licence: Apache-2.0 or MIT.
- depends_on: Real drafts from a real model.
- agent_playbook_overlap: New.

**What it is.** A local review surface for agent work: plans, drafts and diffs open in the browser, the person annotates them line by line, and the notes go back to the agent as structured feedback. Its Inbox collects questions from several agents while they keep working.

**Why it matters for Workforce.** Step 2 has a 'question inbox' and step 4 has feedback. Your playbook (section 11, change 3) asks to keep a person's edits as before-and-after pairs, which is the best learning signal. Plannotator shows how to capture that without extra work for the person.

**Already in Workforce.** Agent questions with up to three answers and a daily limit, and suggestions a person accepts (ADR-0048), approvals bound to exact content (ADR-0025), company feedback grouped into a final review (ADR-0049).

**Implement in Workforce:**
1. On draft pages (Sales drafts, Front desk replies, report text), let a person edit or comment inline before accepting. Store the agent's version and the accepted version as a pair with the task id.
2. Feed those pairs to failure capture as a new source ('edited by a person'), with the edit diff as the evidence. Small edits count as minor; rewrites count as failures.
3. Keep the question inbox as is, and add Plannotator's idea of agents continuing other work while a question waits.

**Learn from it:**
- Feedback attached to the exact line is far more useful to an agent than a thumbs-down.

**Guardrails.** Edits by a company user are company data and stay in that company.

**Done when.** Accepting an edited Sales draft stores the pair, and the next capture run lists it under the right category.

### 10. earendil-works/absurd

- id: `earendil-works/absurd`
- links: https://github.com/earendil-works/absurd
- verdict: Learn from it
- workforce_today: Partly
- effort: S
- licence: Apache-2.0. One SQL file plus TypeScript, Python and Go SDKs.
- depends_on: Entry 3.
- agent_playbook_overlap: Was in section 12; this confirms Workforce already covers most of it.

**What it is.** Durable workflows that live entirely in Postgres: a task is split into steps, each step's result is saved as a checkpoint, a failed task re-runs and skips finished steps, and a task can sleep or wait for an event.

**Why it matters for Workforce.** Workforce's agent tasks already have this (fenced checkpoints, the tool ledger, crash reclaim). The new automations in entry 3 will need two things they do not have yet: 'wait until an event arrives' and 'sleep until a time'. Absurd shows a small, Postgres-only way to add them.

**Already in Workforce.** Fenced transcript checkpoints (ADR-0014), crash reclaim and poison pill (ADR-0015), ambiguous side effects never retried (ADR-0018), leases with fences (ADR-0020, ADR-0028).

**Implement in Workforce:**
1. For entry 3 only: add wait_until and wait_for_event to automation runs, stored as columns on the run, woken by the scheduler or by the matching event, with 'first event wins'.
2. Do not add Absurd as a dependency: your queue already solves the hard parts and has tests.

**Learn from it:**
- Naming each step and saving its result by name makes a resume obvious to read and to test.

**Guardrails.** An action step that sends or writes outside keeps the ADR-0018 rule: if interrupted, it is in doubt, never retried.

**Done when.** An automation that waits for a reply resumes after a restart without running its first step again.

### 11. dubzzz/fast-check

- id: `dubzzz/fast-check`
- links: https://github.com/dubzzz/fast-check
- verdict: Build into Workforce
- workforce_today: Partly
- effort: S
- licence: MIT. Already a dev dependency (5.0.1).
- depends_on: Nothing.
- agent_playbook_overlap: Was in section 12 (test layer 5). Workforce already uses it; this names the gap.

**What it is.** Property-based testing for TypeScript: it generates many random inputs and shrinks a failing one to the smallest example.

**Why it matters for Workforce.** It is already used for the state machine, chaos invariants, strict tools and Diagnosis compute. The Shopify BI compute code, where every number in a report comes from, has no property tests.

**Already in Workforce.** test/db/state-machine.property.test.ts, test/chaos/invariants.property.test.ts, domains/diagnosis/test/unit/compute-*.test.ts.

**Implement in Workforce:**
1. Add domains/shopify-bi/test/unit/compute.property.test.ts: totals never negative, refunds never exceed orders, period sums equal the sum of days, moving a week boundary by time zone never loses an order, money in minor units stays whole.
2. Add the same for automation checks (entry 3): a check written as data never throws on any event shape.

**Learn from it:**
- Shrinking gives the smallest failing order list, which is the best bug report an agent can get.

**Guardrails.** None beyond normal tests; they run in the Stop hook.

**Done when.** The BI property tests run in the Stop hook in under 10 seconds.

### 12. microsoft/playwright

- id: `microsoft/playwright`
- links: https://github.com/microsoft/playwright
- verdict: Build into Workforce
- workforce_today: Partly
- effort: S
- licence: Apache-2.0.
- depends_on: Nothing.
- agent_playbook_overlap: Was in section 12 (test layer 9).

**What it is.** Browser automation and end-to-end testing for Chromium, Firefox and WebKit.

**Why it matters for Workforce.** The passkey tests already drive a real Chromium through Playwright when it is installed (apps/test/db/passkeys-browser.test.ts), but it is not a dependency and no test walks a company's main journey.

**Already in Workforce.** The optional passkey browser test; console tests over HTTP.

**Implement in Workforce:**
1. Add Playwright as a dev dependency so the browser tests stop skipping.
2. Write apps/test/e2e/journeys.test.ts: sign in, drop three files, accept a File Sorter suggestion, ask Finance for work, see the result in Outcome, press the stop switch and see work pause. Use the virtual authenticator for passkeys and stand-in agents.
3. The repo has no CI workflow yet (.github holds only CODEOWNERS). Add one GitHub Actions workflow that runs typecheck, tests and this journey test on every push to a work branch; keep the journey test out of the Stop hook (too slow).

**Learn from it:**
- Test the journeys a paying company will do, not pages one by one.

**Guardrails.** Test data only.

**Done when.** The journey test passes in the new CI workflow on every push to a work branch.

### 13. humanlayer/12-factor-agents

- id: `humanlayer/12-factor-agents`
- links: https://github.com/humanlayer/12-factor-agents
- verdict: Learn from it
- workforce_today: Partly
- effort: S
- licence: Text and code examples; see the repo.
- depends_on: Nothing.
- agent_playbook_overlap: Was in section 12.

**What it is.** Twelve principles for production LLM software: own your prompts, own your context, tools are just structured output, own your control flow, contact humans with tool calls, small focused agents, stateless reducers and more.

**Why it matters for Workforce.** Use it as a checklist. Workforce already follows most of it; the one factor that changes your plan is 'contact humans with tool calls', which is how the question inbox should work for every agent.

**Already in Workforce.** Own control flow and runtime (src/agents/runtime.ts), own prompts and playbooks, small agents per department, state in Postgres, pause and resume through the queue.

**Implement in Workforce:**
1. Give every workspace agent one ask_person tool that ends its turn and creates a question (ADR-0048 rules), instead of each agent inventing its own way to ask.

**Learn from it:**
- Run the twelve factors as a review of each new department before it goes live, and write the result in its ADR.

**Guardrails.** None.

**Done when.** Every department ADR has a short 12-factor review.

### 14. OpenHands/OpenHands

- id: `OpenHands/OpenHands`
- links: https://github.com/OpenHands/OpenHands
- verdict: Learn from it
- workforce_today: Lacks
- effort: M
- licence: Open source (MIT core; check its enterprise folders before reusing code).
- depends_on: Hosting decision.
- agent_playbook_overlap: Was in section 12.

**What it is.** An open-source AI software developer that runs each agent session inside a container sandbox with its own tools, browser and file system.

**Why it matters for Workforce.** ADR-0027 makes an attested sandbox a blocker before any real client data, and the sandbox itself is undecided. OpenHands is a large, working example of running agent sessions in isolated containers.

**Already in Workforce.** The sandbox_required startup gate (observe), WF_SANDBOX, least-privilege database roles, no host credentials in the runner.

**Implement in Workforce:**
1. Read how OpenHands starts, limits and tears down a runtime container, then write the Workforce sandbox ADR: one container per runner, no host mounts, a network allowlist (Anthropic API, the company's connected sources), read-only image, memory and time limits.
2. Promote sandbox_required to enforce only after a person checks it.

**Learn from it:**
- Isolation per run limits the damage of a prompt-injected agent to one job.

**Guardrails.** Do not run OpenHands itself on client data; it is a coding agent with broad tools.

**Done when.** The runner starts only inside the container and refuses outside it.

### 15. anthropics/claude-agent-sdk-typescript

- id: `anthropics/claude-agent-sdk-typescript`
- links: https://github.com/anthropics/claude-agent-sdk-typescript
- verdict: Learn from it
- workforce_today: Partly
- effort: S
- licence: See the repo; Anthropic's official SDK.
- depends_on: Agent Maker runner (ADR-0052 says no runner yet).
- agent_playbook_overlap: Was in section 12.

**What it is.** The engine behind Claude Code as a TypeScript library: an agent loop with tools, hooks, permissions, sub-agents and sessions.

**Why it matters for Workforce.** Keep Workforce's own runtime for company agents: it has fences, ledgers, caps and checks the SDK does not. The SDK fits the owner-side builders that edit files: the Agent Maker and the Automation Agent (entry 4).

**Already in Workforce.** Own runtime on @anthropic-ai/sdk 1.24.0 with strict tools, effort and caching (ADR-0037, ADR-0039).

**Implement in Workforce:**
1. If the Agent Maker or Automation Agent needs to write and test files, run it with the Agent SDK in the sandbox, with a PreToolUse hook that blocks anything outside its folder, and hand its output to the existing Maker checks.

**Learn from it:**
- Its permission callbacks and hooks are a clean model for 'ask before this tool' that Workforce already enforces in the database.

**Guardrails.** Never give an SDK agent the company's database login or AI key.

**Done when.** A made agent definition comes from the builder and passes src/maker/checks.ts.

### 16. google/elephant-goldfish-model

- id: `google/elephant-goldfish-model`
- links: https://github.com/google/elephant-goldfish-model
- verdict: Learn from it
- workforce_today: Partly
- effort: S
- licence: Apache-2.0 (not an officially supported Google product).
- depends_on: Nothing.
- agent_playbook_overlap: New.

**What it is.** A plugin where an 'elephant' holds the project context and drafts a spec, and 'goldfish' reviewers see only the draft and the files it cites, without the conversation, so hidden assumptions show up.

**Why it matters for Workforce.** This is how the agents that build Workforce should review each new ADR. Workforce's own verifier already works this way for company work (ADR-0016: it sees artifacts and criteria only).

**Already in Workforce.** Verifier boundary (ADR-0016), review separation (ADR-0026).

**Implement in Workforce:**
1. Run /egm on each new ADR before code starts, and keep the goldfish's questions in the ADR's 'Not chosen' or 'Limits' section.

**Learn from it:**
- A reviewer without the conversation finds what the author forgot to write down.

**Guardrails.** Development only.

**Done when.** The next ADR shows a goldfish review.

### 17. colbymchenry/codegraph

- id: `colbymchenry/codegraph`
- links: https://github.com/colbymchenry/codegraph
- verdict: Learn from it
- workforce_today: Lacks
- effort: S
- licence: See the repo; local, Rust.
- depends_on: Nothing.
- agent_playbook_overlap: New.

**What it is.** A local index of a codebase that answers 'who calls what' and 'which routes exist' through MCP tools, kept in sync as files change.

**Why it matters for Workforce.** workforce-core has about 955 files on the newest branch. The agents that build it spend many searches finding callers of queue and gateway functions. An index cuts that.

**Already in Workforce.** Nothing for code navigation; ADRs list the files they touch.

**Implement in Workforce:**
1. Use it on AK's machine for the building agents only. Do not add it to the repo.

**Learn from it:**
- Smaller searches mean less context used and fewer wrong edits.

**Guardrails.** Development only; local index.

**Done when.** A building agent answers 'what calls Queue.claim' with one tool call.

### 18. Jakeschincariol/founder-skill

- id: `Jakeschincariol/founder-skill`
- links: https://github.com/Jakeschincariol/founder-skill
- verdict: Learn from it
- workforce_today: Partly
- effort: S
- licence: MIT.
- depends_on: Nothing.
- agent_playbook_overlap: New.

**What it is.** Eleven Claude skills that test a business idea: a board, a CFO for margins, pricing, offer, competitors and a simulated panel of 100 buyers.

**Why it matters for Workforce.** The Advisor is one of the four key agents (decision 12) and arrives in step 3. Workforce teaches agents through short sourced playbooks (ADR-0046). The CFO, pricing and offer skills are good sources for Advisor and Finance playbooks.

**Already in Workforce.** Playbooks for finance (margins, cash flow, cost leaks), marketing (offer plan) and general advising.

**Implement in Workforce:**
1. Read the CFO, pricing and offer skills and add what is missing to playbooks/finance/margins.md and playbooks/marketing/offer-plan.md, citing the repo, licence and date read, within the 150 to 450 word limit.

**Learn from it:**
- Treat the 100 simulated buyers as a thinking aid, never as market evidence in a report.

**Guardrails.** Playbook rule: any number needs a numbered source.

**Done when.** The two playbooks cite it and pass the playbook format tests.

### 19. ethanplusai/sellbird

- id: `ethanplusai/sellbird`
- links: https://github.com/ethanplusai/sellbird
- verdict: Learn from it
- workforce_today: Partly
- effort: S
- licence: AGPL-3.0. Read for ideas only.
- depends_on: Real leads.
- agent_playbook_overlap: New.

**What it is.** An outreach platform that runs inside Claude Code: finds companies and decision makers, verifies emails, writes personal cold emails, sends after approval and handles replies.

**Why it matters for Workforce.** Workforce Sales already researches, scores, drafts and audits, draft-only. Two steps it lacks are naming the right person at a business and checking that an address is real before a draft is written.

**Already in Workforce.** Six Sales roles from research to audit, contacts stored as hashes, a do-not-contact list, the send gate off (ADR-0034, ADR-0040).

**Implement in Workforce:**
1. Add an email-format check (syntax and the domain's MX record, no mailbox probing) to the Sales researcher, and mark unverified addresses on the draft.

**Learn from it:**
- Its reply handling (sort replies into interested, not now, stop) is a good shape for a future Sales reply step.

**Guardrails.** Never copy its code (AGPL). No sending. India's DPDP rules for consent apply before any real outreach.

**Done when.** Drafts show 'address checked' or 'address not checked'.

### 20. twentyhq/twenty

- id: `twentyhq/twenty`
- links: https://github.com/twentyhq/twenty
- verdict: Later
- workforce_today: Lacks
- effort: L
- licence: Not confirmed from the README (check the LICENSE file before any use).
- depends_on: Connector, hosting.
- agent_playbook_overlap: New.

**What it is.** An open-source CRM built to be extended in code: custom objects, workflows and agents, NestJS and Postgres.

**Why it matters for Workforce.** Sales results land in Outcome today. Companies with a CRM will want drafts and lead status pushed there. Twenty is a likely connector target, and its data model is a good reference for a Sales board.

**Already in Workforce.** Sales board and lead records in Workforce (ADR-0034).

**Implement in Workforce:**
1. Later: a one-way connector that writes finished Sales items to a company's Twenty, once the Connector (step 2) exists.

**Learn from it:**
- Its 'objects as code' approach fits how the Agent Maker defines what a made agent may touch.

**Guardrails.** Check the licence first.

**Done when.** Not before step 2.

## Already in Workforce (no new work)

- `msitarzewski/agency-agents`: Already a cited source in many Workforce playbooks (playbooks/NOTICE).
- `alirezarezvani/claude-skills`: Already a cited playbook source.
- `coreyhaines31/marketingskills`: Cited in the marketing playbooks.
- `blader/humanizer`: Cited in the plain-writing playbook.
- `VoltAgent/awesome-claude-code-subagents`: Cited as a playbook source.
- `obra/superpowers`: Cited as a playbook source, and installed in your Claude Code.
- `cloudflare/security-audit-skill`: In the product plan: one review after each step, a full audit at the end (approved 22 Dec).
- `vxcontrol/pentagi`: In the product plan for a later attack test on a separate server.
- `google-labs-code/design.md`: The work/design branch already has a DESIGN.md for the company site.
- `timgit/pg-boss`: Workforce has its own Postgres queue with leases, fences and crash rules (migration 0004, ADR-0020). Adding pg-boss would duplicate it.
- `anthropics/claude-code`: The repo already uses its Stop hook (typecheck and unit tests) and a deny list in .claude/settings.json.
- `TauricResearch/TradingAgents`: Its 'every figure tagged with a source' rule matches Diagnosis's evidence-backed advice and its Challenger role.

## Useful, but not a fit now

- gosom/google-maps-scraper: Your Sales rules ban Google Maps (ADR-0034).
- kalil0321/reverse-api-engineer: Reverse-engineering sites conflicts with the no-logins, polite-reading rules and sites' terms.
- browser-use/browser-use, browser-use/browser-harness, vercel-labs/agent-browser, alibaba/page-agent, h4ckf0r0day/obscura, Panniantong/Agent-Reach: Stealth or logged-in browsing conflicts with Sales' no-logins rule. Fine for your own dev work, not for company agents.
- mastra-ai/mastra, google/adk-python, Significant-Gravitas/AutoGPT: A second agent runtime would duplicate Workforce's. AutoGPT's platform licence (Polyform Shield) also forbids a competing hosted service, which Workforce is.
- knadh/listmonk: Newsletters for the Marketing department later. AGPL; needs a real sending domain with unsubscribe handling first.
- googleworkspace/cli, googleapis/mcp-toolbox, GoogleCloudPlatform/cloud-run-mcp, firebase/firebase-tools: Connector and hosting work that comes after the first real runs. Workforce's database functions (wf.d_*) already give agents narrow, safe data access, so a general database MCP is not needed.
- chaitin/SafeLine, Tracer-Cloud/opensre: Useful once Workforce is hosted (firewall, CI fixes). Hosting is not built.
- elementalsouls/Claude-BugHunter, SnailSploit/Claude-Red, MobSF/Mobile-Security-Framework-MobSF: Your security plan already chose Cloudflare's audit skill and pentagi.
- stablyai/orca, matank001/clodfarm, snarktank/ralph: Fleets that run unattended or touch real money and ads. Your plan builds step by step with reviews.
- JuliusBrussee/caveman: Shortens agent output; Workforce needs full evidence in reports and logs.
- Jakeschincariol/arena-skill: 100 sub-agents per task is too costly for company work; maybe for one hard design question.
- Design, motion, video, 3D and media repos (about 110): Useful for the 3D town, the site's look and your client websites, not for Workforce's agent infrastructure.
- Other coding-agent skill packs (gstack, addyosmani/agent-skills, mattpocock/skills, planning-with-files, claude-mem, ECC, ponytail, karpathy skills, conductor, CLI-Anything and similar): For the agents that build Workforce, not for Workforce itself. Your Agent playbook already ranks the best of these.

## Overlap with your Agent playbook

Your Agent playbook (24 Dec) suggested 17 repos to star. You have starred 16 of them; anthropics/claude-cookbooks is not starred. Ten of those 16 appear in the entries above with a concrete place in the repo (promptfoo, graphiti, gepa, dspy, absurd, fast-check, playwright, 12-factor-agents, OpenHands, claude-agent-sdk-typescript). pg-boss and claude-code are covered already. The other four (addyosmani/agent-skills, mattpocock/skills, anthropics/skills, cursor/plugins) are for the agents that build Workforce, as the playbook says.

## How this was made

- Stars: GitHub shows 186 stars for arnavh1512-source on 24 Dec 2026. The GitHub API is closed to this environment, so the public stars page was read in a browser without signing in: the 90 most recent stars live, and the other 96 matched to your stars guide (updated 23 Dec). 90 + 96 = 186, so the list is complete.
- Workforce: workforce-core was read only, on main and on work/everything. Nothing was changed or pushed.
- Repo facts come from each repo's README or your stars guide. Licences marked 'not confirmed' need a check of the LICENSE file before use.
