# Workforce operations guide

Reusable infrastructure for coordinating AI agents: a durable task queue in PostgreSQL, an orchestrator, parallel workers, a generic agent runtime, a tool gateway, and verification. It is built on Node.js, PostgreSQL and the Anthropic SDK, with no orchestration framework.

## Status

| Milestone | State |
|---|---|
| M0 / M0.1: providers, agent definitions, tool gateway, schema, state machine | Done; review findings fixed |
| **M1: real-provider runs** | **Open.** Blocked until an API key is supplied. See the [M1 checklist](docs/milestones/m1-checklist.md) and the [offline rehearsal](docs/quality/provider-rehearsal.md) |
| M2: durable queue, orchestrator, basic acceptance checks | Done |
| M3: parallel workers, recovery, invariants, chaos tests | Infrastructure done; **benchmarks open** (need a real model) |
| M4: shared artifacts, messaging, full verification | Done with fake agents, approved 2026-12-17. Verifier quality needs M1 ([report](docs/milestones/m4-report.md)) |
| Shopify BI tool set (batches 0-7) | Built with fakes only ([report](docs/milestones/bi-tools-report.md), [catalogue](docs/bi-tools-catalogue.md)) |
| Operator console | Built with fakes, fixtures and uploaded exports; review findings C1–C15 fixed, awaiting approval ([review](docs/reviews/console-review.md), [report](docs/milestones/console-report.md), ADR-0025) |
| Improvement pass (batches 1–8) | Built with fakes and fixtures only; every new gate in observe mode ([report](docs/milestones/improvement-pass-report.md), ADR-0026, ADR-0027, [gates](docs/gates-catalogue.md), [never-break rules](docs/security/never-break.md)) |
| Business diagnosis domain (batches 0–9): a small business hands in its own files and gets evidence-backed advice | Built with fakes and synthetic files only; advice, never an action; all new gates in observe ([report](docs/milestones/diagnosis-report.md), ADR-0036) |
| Sales domain (batches 0–9): draft-only outreach for the owner's freelance business | Built with fakes only; nothing is sent; send gate off by default; all new gates in observe ([report](docs/milestones/sales-report.md), ADR-0033 to ADR-0035) |
| Add-on (batches A–H): ownership, shared limits, rule hygiene, lean concurrency, honeytokens, evals, inbound responder | Built with fakes and fixtures only; no new engine gate ([report](docs/milestones/addon-report.md), ADR-0028 to ADR-0032, [compliance assumptions](docs/compliance-assumptions.md)) |

**Everything so far is tested with scripted fake agents and a fake Messages API. No real model has been called.** Nothing here measures model quality, speed or cost (ADR-0019). The Anthropic adapter has only been tested against synthesized fixtures and the fake API.

## What is here

| Area | Where |
|---|---|
| Vendor-neutral provider interface (text, tool calls, opaque thinking blocks) | `src/providers/types.ts` |
| Anthropic adapter (SDK retries off; errors classified; thinking blocks carried back unchanged) | `src/providers/anthropic.ts` |
| Mock, replay and recording providers (provenance-labelled cassettes) | `src/providers/mock.ts`, `replay.ts`, `cassette.ts` |
| Price table (verified Haiku 5.5 rates; unknown models refused) | `src/providers/pricing.ts` |
| Agent definitions as data; one generic loader | `definitions/agents/`, `src/agents/loader.ts` |
| Generic runtime: budgets shown to the agent, worst-case spend guard, retries, bounded re-ask, checkpoints | `src/agents/runtime.ts` |
| Tool registry and gateway: permissions, quarantine, taint, approvals, idempotency ledger; shared-artifact and message tools | `src/tools/` |
| Durable queue: fenced SECURITY DEFINER functions, leases, reaper, caps | `migrations/0004`–`0008`, `src/queue/queue.ts` |
| Shared artifacts, typed messages, version-bound verdicts, gates, correction-loop escalation | `migrations/0009`, `src/queue/queue.ts`, `src/orchestrator/` |
| Task state machine enforced by a trigger | `migrations/0001_core_schema.up.sql` |
| Database roles and login provisioning | `migrations/0002_roles.up.sql`, `src/db/logins.ts` |
| Orchestrator (plans, validates and persists; reviews; never does the work) | `src/orchestrator/` |
| Worker engine (concurrency cap, heartbeats, crash-safe) | `src/workers/engine.ts` |
| Verification: acceptance checks (incl. on artifacts), verifier boundary, seeded-recall harness | `src/verification/` |
| Test infrastructure: fake agents, fake Messages API, effect service, database fault proxy, worker process, synthetic seeded corpus | `src/testing/` |
| CLIs: migrations, blocked-task list | `src/cli/` |
| Core for actions and clients: approval-gated tools bound to the exact action and single use, project-scoped documents, tool costs, once-per-period schedules, registered checks, per-project permissions | `migrations/0010`–`0013`, `src/tools/gateway.ts`, `src/workers/engine.ts` |
| Operator console (localhost, one operator): approvals, runs, verifier, costs, alerts, test runs, CSV import, clients | `domains/shopify-bi/src/console/`, `migrations/0014` |
| Quality: finding tags, quorum, independence, harness audit, routing, spend caps, review timeout and fail-closed judging, locked verifier rules | `src/quality/`, `src/orchestrator/orchestrator.ts`, `migrations/0016`–`0018`, `0021` |
| Bounded self-improvement: failure capture, golden, must-pass and held-out sets, versioned wording and client notes, auto-apply rules, rollback (console `/improvements`) | `src/improve/`, `domains/shopify-bi/src/improve/`, `migrations/0020` |
| Sandbox startup check | `src/core/sandbox.ts` (ADR-0027) |
| One owner per lead and task (leases with fences), single-owner lane for irreversible steps, per-client concurrency cap | `migrations/0022`, `0024`, `src/tools/lane.ts` (ADR-0028) |
| Shared-limit allocator (model API, fetches, per host) | `src/core/allocator.ts` (ADR-0029) |
| Rule hygiene: evidence minimum, caps, sunset, withdrawn notices, raw-evidence board | `migrations/0023`, `src/improve/` (ADR-0030) |
| Honeytokens: per-client tokens, every prompt and tool result scanned, trips cancel and alert | `src/core/honeytokens.ts`, `migrations/0025` (ADR-0031) |
| Evals over 3+ runs, verifier eval, golden sets, effort comparison, case retirement | `src/quality/evals.ts`, `golden.ts`, `evals/golden/`, `migrations/0026` |
| **Shopify BI domain** (separate from the core): read, compute, report, action tools; fakes with hostile text and fixture mode; client registry; scheduler; report checks; agents | `domains/shopify-bi/` ([catalogue](docs/bi-tools-catalogue.md)) |
| **Business diagnosis domain** (separate from the core): nine file readers with masking, ten deterministic computations (two look for duplicate invoices and payments), a six-step team with verdicts, five checks, console upload with preview, findings with evidence, reports | `domains/diagnosis/` (ADR-0036) |
| **Sales domain** (separate from the core): lead search and import, polite page reading, deterministic site audit and score, draft-only outreach with four checks, send gate off by default, console board, lead detail and digest | `domains/sales/` (ADR-0034) |
| Shared ingest (CSV, Indian amounts, dates and phones, column mapping, row reports) and per-domain console pages | `src/ingest/` (ADR-0035), `src/console/` (ADR-0033), `apps/` |
| **Inbound responder domain** (clinics, cafes; separate from the core): answers from the business's knowledge base, books or hands off; urgent symptoms to a person; fake web chat and WhatsApp | `domains/inbound/` (ADR-0032) |

## Requirements
- Node.js ≥ 22.12 and pnpm 10.28 (exact versions are pinned in `package.json`).
- PostgreSQL 16.
- The tests connect with the standard libpq variables `PGHOST`, `PGPORT`, `PGUSER` and `PGPASSWORD`, or with `DATABASE_URL`. With no `PGUSER`, the OS user is used. That admin user must be able to create databases and roles; the tests create and drop their own.
- The login and chaos tests also connect over **TCP with password authentication**, as the login roles they create. The port is read from the server. The host is `PGHOST` when that is a host name, otherwise `127.0.0.1`; set `WF_TEST_PG_TCP_HOST` to change it. `pg_hba.conf` must allow password (scram) logins from that host.
- No provider API key is needed for any test.

## Database upgrades
Check `pnpm migrate status` against the intended database before `pnpm migrate up`, and apply the migrations before starting updated workers. Two change what workers call:
- **0031** limits a heartbeat to the 3,600 seconds a claim may ask for. Workers configured with a longer lease are refused (WF072).
- **0032** adds `wf.audit_unpriced_usage`, which updated workers need: it records the usage of a reply whose model has no verified price, even if the worker has lost its lease since.

To roll back, stop the updated workers first, then run `pnpm migrate down 1` once per migration.

## Operator console
The console is for one trusted operator on this machine. It binds to a loopback address (127.77.0.1 on Linux, 127.0.0.1 elsewhere) and uses fakes, recorded fixtures and uploaded exports only.

Create the database login the console runs as. Run this with an admin connection (`PG*` variables). The login is a member of `wf_human`, `wf_orchestrator` and `wf_worker` only. Its generated password is written only to a pgpass file with mode 0600 outside the repository, and is never printed:
```bash
pnpm console:login
```
Create the operator account (the password is not echoed; only an scrypt hash is written, outside the repository):
```bash
pnpm console:passwd owner
```
Start the console as that login. The command `console:login` prints the exact `PGUSER` and `PGPASSFILE` values to use:
```bash
PGUSER=wf_console PGPASSFILE=~/.workforce/console.pgpass pnpm console
```
The console refuses to start as a superuser, a BYPASSRLS role or the owner of the `wf` schema.

Settings:
- `WF_CONSOLE_OPERATOR_FILE`: the operator file (default `~/.workforce/console-operator.json`).
- `WF_CONSOLE_CLIENTS_DIR`: the client registry folder (default `~/.workforce/clients`).
- `WF_BI_CUSTOMER_KEY`: the key for customer references in uploaded exports (`openssl rand -hex 32`). Keep it out of the database backups and do not change it. Without it an export with customer ids is refused.
- `WF_CONSOLE_PORT`: the port (default 4800).
- `WF_CONSOLE_HOST`: the address. Anything that is not loopback also needs `WF_CONSOLE_ALLOW_NON_LOOPBACK=1`, and belongs behind TLS (`WF_CONSOLE_SECURE_COOKIES=1`).
- `WF_CONSOLE_ALLOWED_HOSTS`: extra host names the console may be reached under, comma-separated. Requests under any other Host get 421.

Then open http://127.77.0.1:4800 (or http://127.0.0.1:4800 outside Linux) and log in. Unfinished test runs are resumed at startup.

## Backups
`pnpm backup`, `backup:keys`, `backup:keys-back`, `backup:drill`, `backup:restore`, `backup:timer`, `backup:login`. Set `WF_BACKUP_DIR` (and `WF_BACKUP_COPY_DIR` for a second disk; `WF_PG_BIN` if PostgreSQL's programs are elsewhere). What to do once, and when something breaks: [docs/when-it-breaks.md](docs/when-it-breaks.md).

## Commands
```bash
pnpm install --frozen-lockfile
```
```bash
pnpm typecheck
```
```bash
pnpm test
```
```bash
pnpm test:unit
```
```bash
pnpm test:db
```
```bash
pnpm test:chaos
```
```bash
PGDATABASE=mydb pnpm migrate up
```
```bash
PGDATABASE=mydb pnpm blocked --project my-project
```
```bash
pnpm harness:audit
```
```bash
pnpm harness:audit -- --db --write
```
```bash
pnpm evals:run
```
```bash
pnpm bi:evals
```
```bash
pnpm inbound:evals
```
```bash
pnpm diagnosis:evals
```
```bash
pnpm allocator:sim
```
```bash
pnpm console
```
```bash
pnpm console:bi-only
```
```bash
PGDATABASE=mydb pnpm honeytokens:rotate -- --client my-client
```

- `pnpm test` runs all three projects: unit (no database), db, and chaos (real worker processes, signals, fault injection; about 2 minutes).
- The db and chaos projects build a migrated template database, give each test file its own database, and drop everything at the end.
- A run is clean only with **no failed tests and no "Unhandled Errors"** in Vitest's output.
- `pnpm harness:audit` runs the fixture A/B of each review step (quorum, real check, shadow verifier) and prints which steps changed outcomes and at what cost. `-- --db` adds per-gate numbers from the database you point it at; `-- --write` writes `docs/quality/harness-log.md`. Fake mode measures wiring, not a model; nothing is removed automatically.

### Improvements page
The console's `/improvements` page lists:
- every automatic change, with why it was made, its evaluation (training and held-out, three runs each), its live effect, and an **Undo** button;
- proposals waiting for a person (apply or reject);
- changes that were undone or rolled back;
- weekly trends and the weekly digest.
The loop may only change versioned prompt wording, report-template wording and client notes. It makes at most one automatic change in 24 hours, for one client. It never touches checks, thresholds, test sets, permissions, caps or tools (ADR-0026).

### Rules for coding agents in this repository
`.claude/settings.json` denies:
- reading `.env` files;
- hard resets, force pushes and merges;
- edits to fixtures, checks, the verifier, and the settings and hook files.
Its Stop hook (`scripts/stop-check.sh`) will not let an agent stop while the typecheck or unit tests fail; after 3 failed tries it tells the person what blocks. `.github/CODEOWNERS` marks the files that need the owner's review.

## Documentation
- `docs/adr/`: one decision record per decision (`README.md` indexes them).
- `docs/milestones/`: the M0, M2 and M3 reports with actual test output, and the M1 checklist.
- `docs/reviews/m0-review.md`: the M0 review and its resolution.
- `docs/security/never-break.md`: every rule that must never break, how it is enforced, and its test.
- `docs/gates-catalogue.md`: every gate, its mode, and the step a person takes to promote it.
- `docs/quality/provider-rehearsal.md`: the offline checks to finish before the first real model call.
- `docs/quality/harness-log.md`: the harness audit (fake mode until M1).
- `docs/quality/eval-log.md`, `bi-eval-log.md`, `inbound-eval-log.md`, `allocator-log.md`: eval and allocator logs (fakes).
- `docs/compliance-assumptions.md`: consent, opt-out and data-kept assumptions (assumed and flagged, not legal advice).

## Security notes
- Agent processes are **not sandboxed**: agents, tools and credentials share a Node process. That is acceptable only with fake and fixture data. Real client data needs an attested sandbox (`WF_SANDBOX`), and gate `sandbox_required` refuses to start without one once a person promotes it (ADR-0027). This is an M1 blocker.
- Review fails closed: an error, a timeout or an unknown verdict never passes a task (ADR-0026).
- Permissions, identity, fencing, caps and approvals are enforced outside the model, in the gateway and the database. No approval is granted automatically.
- No secrets are stored in this repository. `.env` and `.env.*` are ignored. Test passwords are generated per run and never logged.
