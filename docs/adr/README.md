# Architecture decision records

Each record states the decision, why, and **what is implemented now versus planned**. "Implemented" means code plus a test that was run.

| ADR | Decision | Status |
|---|---|---|
| [0001](0001-stack-and-local-postgres.md) | TypeScript, Node 22, pnpm, local PostgreSQL 16, raw SQL | Implemented (M0) |
| [0002](0002-synthesized-fixtures.md) | Synthesized fixtures, labelled, replaced by recordings in M1 | Implemented (M0); replacement due M1 |
| [0003](0003-task-state-machine.md) | Task state machine with added recovery/blocking transitions, enforced in the DB | Implemented (M0) |
| [0004](0004-blocked-upstream-and-partial-objectives.md) | Failed upstream blocks downstream for a decision; objective partial; blocked CLI | Implemented (M2): propagation, PARTIAL, deadline/budget end, human decisions |
| [0005](0005-verification-method-none.md) | Method `none` completes as a recorded policy pass, never "verified" | Implemented in DB (M0) |
| [0006](0006-benchmark-concurrency-set.md) | Benchmarks use N ∈ {1,2,3,5}; orchestrated N=1 and single-agent baseline reported separately | Planned (M3) |
| [0007](0007-taint-tracking-and-quarantine.md) | Taint tracking; quarantine; submit_result stays available, payload untrusted | Implemented in gateway (M0) |
| [0008](0008-immutable-versioned-task-outputs.md) | Immutable versioned task outputs before full artifacts | Implemented (M2): `task_outputs`, verdicts bound to a version |
| [0009](0009-provider-exhaustion-blocks.md) | Provider exhaustion moves the task to BLOCKED | Implemented (M2) |
| [0010](0010-accepted-with-caveats.md) | `accepted_with_caveats` only via recorded human approval; never a benchmark success | Implemented in DB (M0) |
| [0011](0011-benchmark-accuracy-sources.md) | Benchmark accuracy only from answer keys or an independent verifier | Planned (M3) |
| [0012](0012-retry-counters-and-schema-reask.md) | Separate retry counters; bounded schema re-ask charged to provider_attempt | Implemented (M2 runtime) |
| [0013](0013-database-roles-and-definer-functions.md) | DB roles, least privilege, SECURITY DEFINER hardening | Implemented (M0) |
| [0014](0014-fenced-transcript-checkpoints.md) | Transcript checkpoints are fenced writes | Implemented (M2), taint included |
| [0015](0015-crash-reclaim-and-poison-pill.md) | Crash-reclaim rules and poison-pill guard | Implemented (M2); real SIGKILL/SIGSTOP chaos tests (M3) |
| [0016](0016-verifier-boundary.md) | Verifier has its own identity, permissions and budget; sees artifacts and criteria only | Definition (M0); orchestrator enforcement M4; quality needs M1 |
| [0017](0017-migrations-and-rollback.md) | Paired up/down migrations, checksums, advisory lock; roles kept on rollback | Implemented (M0) |
| [0018](0018-ambiguous-tool-outcomes.md) | An interrupted side-effecting tool call is ambiguous and never retryable | Implemented (M2): ledger, reconcile, native key reuse, in-doubt escalation |
| [0019](0019-built-without-real-model-validation.md) | M2/M3 infrastructure built with scripted fake agents; assumptions M1 must test | Accepted; M1 blocked until a key is supplied |
| [0020](0020-queue-lock-order-and-resume-rules.md) | Queue lock order, resume only crashed executions, settling, actor stamping | Implemented (M2) |
| [0021](0021-caps-logins-and-runtime-robustness.md) | Per-objective caps (concurrency, spawns, approvals), login roles, client-side DB deadlines, sequential heartbeats, malformed responses retryable | Implemented (M3) |
| [0022](0022-artifacts-messages-and-bound-verdicts.md) | Shared artifacts with conflict detection, typed messages, verdicts bound to versions, gates in observe mode, oscillation and repeated-failure escalation with a best attempt | Implemented (M4, fake agents only) |
| [0023](0023-bi-tool-permissions-taint-math-drafts.md) | BI tools: minimal permissions, taint from untrusted input, numbers only from code with recomputing verification, draft-only actions and approval-gated, send-once sends | Implemented (fakes only) |
| [0024](0024-client-isolation.md) | Client isolation: client = project; no client parameter; project-scoped documents in the database; once-per-period scheduling | Implemented (fakes only) |
| [0025](0025-operator-console.md) | Operator console: one operator on localhost; scrypt login with rate limit and expiring sessions; CSRF and same-origin checks; no-script pages with untrusted text escaped and labelled; approvals bound to the exact content; safe CSV imports per client; test runs that cannot send | Implemented (fakes, fixtures and exports only) |
| [0026](0026-improvement-pass.md) | Improvement pass: loop limits, trusted verification, lean harness, money and model hygiene, unattended safety, bounded self-improvement, fail closed, wording-proof gateway, review separation, dev guardrails; what was deliberately not done | Implemented (fakes only); new gates in observe |
| [0027](0027-sandbox-required.md) | Real client data needs an attested sandbox; startup gate `sandbox_required` | Check implemented (observe); sandbox itself is an M1 deployment decision |
| [0028](0028-one-owner-and-lean-concurrency.md) | One owner per lead and task (leases with fences), a single-owner lane for irreversible steps, per-client concurrency capped at 10, tool-count limits, delegation reasons, the fold test, evals over 3+ runs with golden sets and retirement | Implemented (fakes only) |
| [0029](0029-shared-limit-allocator.md) | One allocator for shared limits (model API, page fetches, per-host rate): urgent reserve, fair shares, no starvation, limit-hit report | Implemented (fakes only; limits are placeholders for M1) |
| [0030](0030-rule-hygiene.md) | Rule hygiene: 2+ pieces of evidence and a person to apply, caps on active rule lines, sunset and re-justify, withdrawn notices flag dependent rules, churn and prune report, boards take raw evidence only | Implemented (database-enforced) |
| [0031](0031-honeytokens.md) | Honeytokens per client in four areas; every prompt and tool result scanned; a trip stops the run, cancels the objective and alerts; never logged in full; one layer, not a replacement for the sandbox and least privilege | Implemented (fakes; real plants are M1) |
| [0032](0032-inbound-responder.md) | Inbound responder domain: answers only from the business's knowledge base, urgent symptoms to a person with no model call, no medical advice, opt-out in code, holds after checks, prompt staging and rollback, weekly handoff summary, fake channels | Implemented (fakes only) |
| [0033](0033-console-per-domain-pages.md) | One console, pages registered per domain under /<domain>/ behind the same login, origin and CSRF checks; generic HTML and body helpers in src/console; apps/ is the only place that imports several domains | Implemented (BI console hosts the pages) |
| [0034](0034-sales-domain.md) | Sales domain: draft-only outreach, send gate off by default, four draft checks and send limits in observe, polite web reading (no Google Maps, robots.txt, no logins), contacts only as hashes, wf.d_* domain functions, six roles, one owner per lead | Implemented (fakes only) |
| [0035](0035-shared-ingest.md) | Shared ingest in src/ingest: CSV, Indian amounts, dates and phones, header detection, operator-decided column mapping, per-row error reports with file and row; BI re-exports it unchanged | Implemented |
| [0036](0036-business-diagnosis.md) | Business diagnosis domain: files in, evidence-backed advice out, never an action; reuses src/ingest; deterministic computation; six-step team whose rules the database enforces; five checks in observe | Implemented (fakes only) |
| [0037](0037-current-claude-models.md) | Ready for Opus 5.6, Sonnet 5.6 and Haiku 5.5: effort, prompt caching, exact token counts before refusing on budget, only complete replies used, identical prompt on resume | Implemented (fakes only) |
| [0038](0038-usage-lease-and-number-fixes.md) | Parts of pull request #7: usage recorded before a reply is refused and after a lost lease, heartbeat limit, input budget checked with real counts, whole-number matching in reply and draft checks | Implemented (fakes only) |
| [0039](0039-strict-tools.md) | Optional strict tool use for Anthropic, off by default: schemas converted without ever being narrowed, limits put into words, per-request limits as data, our own validation unchanged, a report of every agent's tools | Implemented (fakes only) |
| [0040](0040-sales-retention.md) | Deleting Sales leads: periods a person chooses per client, preview then run by a person only, one lead on request, do-not-contact hashes always kept; Inbound keeps nothing to delete yet | Implemented (synthetic leads only) |
| [0041](0041-diagnosis-consent-and-deletion.md) | Diagnosis consent history, retention periods chosen by the operator, and deletion by a person only; append-only kept for everything else; consent gate in observe | Implemented (synthetic data only) |
| [0042](0042-workspace-companies-users-departments.md) | Workspace site for company staff: companies (= client ids), users and departments; a login with no table rights; the session token is the only proof; admin views of departments recorded; history with undo | Implemented (test data only) |
| [0043](0043-workspace-company-files.md) | Company files per department: encrypted with a key per company under a master key file; move, copy, bin and undoable history; admin views recorded; size and space limits in the database | Implemented (made-up files only) |
| [0044](0044-safe-search-path.md) | Database functions list the caller's temporary schema last, and only the owner may create temporary objects, so a worker login cannot run code as the owner | Implemented |
| [0045](0045-monthly-spend-caps.md) | A monthly spending cap per client, reserved before every model call and set by a person; longer time limits; keyed BI customer references; refused logins summarised | Implemented (fakes only) |
| [0046](0046-playbooks.md) | Playbooks: short sourced know-how in files, named by a definition, added after its instructions as advice only; versions recorded; switches; law and tax notes dropped past their review date; none for verifiers | Implemented (fakes only; text not reviewed) |
| [0047](0047-department-dashboards-and-courier.md) | Department pages with a summary, and the Courier: files and requests sent between departments as fixed snapshots; accept, return, withdraw and undo; each side sees only its own part | Implemented (made-up files only) |
| [0050](0050-new-file-notices.md) | A department's members and the company's admins are told of new files: one notice per department, counted when read, ended by opening the department | Implemented (made-up files only) |
