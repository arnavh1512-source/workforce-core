# Running and changing Workforce

For whoever runs the programs or changes the code. What the product is: [README.md](README.md).

## How a request travels
1. The company site (`apps/workspace.ts`, `src/workspace/`) takes the request. The database decides what this person may ask and see.
2. The runner (`apps/workspace-agents.ts`, `src/workspace/runner.ts`) takes the job, opens that company's own AI key and the files the person may see.
3. The department's agent does the work (`domains/diagnosis/src/advisor/`): `roles.ts` says who it is, `size.ts` picks the model, `run.ts` runs it, `tables.ts` and `tools.ts` read files and do the arithmetic, `answer.ts` checks every figure.
4. The carrier (`apps/workspace-carrier.ts`) takes the finished answer to Outcome.

## What is where
| Area | Where |
|---|---|
| The company site: sign-in, files, Courier, Outcome, AI money, tour | `src/workspace/`, `apps/workspace*.ts` |
| The department agents | `domains/diagnosis/src/advisor/`, `domains/diagnosis/agents/` |
| Their know-how, in short notes | `playbooks/` ([how](docs/playbooks.md)) |
| Reading files: Excel, CSV, PDF, Word, masking of numbers | `src/ingest/`, `domains/diagnosis/src/ingest/` |
| The exam with owners' questions | `evals/company/`, `apps/agent-exam.ts` |
| Your console, and the shop reports built into it | `domains/shopify-bi/`, `src/console/`, `apps/console.ts` |
| Calling the AI: one adapter, prices, retries | `src/providers/` |
| Running an agent: limits, tools, checks | `src/agents/`, `src/tools/`, `src/quality/` |
| The queue, several agents on one job, review | `src/queue/`, `src/orchestrator/`, `src/workers/`, `src/verification/` |
| Backups and restore | `src/backup/` |
| The database: tables, roles, rules | `migrations/` |
| The towns and the screen helper | `apps/town/`, `apps/owner-town/`, `apps/crawler/` |
| Tests, stand-ins for the AI, broken networks | `test/`, `src/testing/` |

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

## The owner's console
The console is for you, the owner: companies, costs, alerts, messages, feedback, payments, backups and the stop button. It also holds the older shop reports, which it is built together with. It binds to a loopback address (127.77.0.1 on Linux, 127.0.0.1 elsewhere) .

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
| Command | What it does |
|---|---|
| `pnpm workspace:demo` | The whole site with a made-up company, in a throwaway database |
| `pnpm workspace:up` | The site, the agents, the carrier and the File Sorter together |
| `pnpm console` | Your console |
| `pnpm agent:exam` | The agents' exam; `--dry-run` lists the questions, `--model fit` lets the work pick the model. Real AI only with `WF_AGENTS_REAL_AI=1` and a key, under the session's money limit |
| `pnpm stop:drill` | Practises the stop button |
| `pnpm backup`, `pnpm backup:drill` | Makes a backup; practises a restore |
| `pnpm playbooks` | Lists the know-how notes and their review dates |
| `pnpm typecheck`, `pnpm test:unit` | The quick checks (they also run on GitHub for every pull request) |
| `pnpm test:db`, `pnpm test:chaos` | Against a real database, and with processes and connections that break |

The rest are in `package.json`. The database tests make their own databases and drop them at the end. A run is clean only with no failed test and no "Unhandled Errors".

## Improvements page
The console's `/improvements` page lists:
- every automatic change, with why it was made, its evaluation (training and held-out, three runs each), its live effect, and an **Undo** button;
- proposals waiting for a person (apply or reject);
- changes that were undone or rolled back;
- weekly trends and the weekly digest.
The loop may only change versioned prompt wording, report-template wording and client notes. It makes at most one automatic change in 24 hours, for one client. It never touches checks, thresholds, test sets, permissions, caps or tools (ADR-0026).

## Rules for coding agents in this repository
`.claude/settings.json` denies:
- reading `.env` files;
- hard resets, force pushes and merges;
- edits to fixtures, checks, the verifier, and the settings and hook files.
Its Stop hook (`scripts/stop-check.sh`) will not let an agent stop while the typecheck or unit tests fail; after 3 failed tries it tells the person what blocks. `.github/CODEOWNERS` marks the files that need the owner's review.

## Security notes
- **Agents are not sandboxed yet:** agents, tools and keys share one Node process. That is fine for made-up data only. Real files need an isolated server (`WF_SANDBOX`, gate `sandbox_required`, ADR-0027).
- Rights, identity, limits and approvals are enforced by the database and the tool gateway, never by a prompt. Nothing is approved automatically.
- No secret is in this repository. `.env` files are ignored, and test passwords are made for each run.
- Every rule with its test: [docs/security/never-break.md](docs/security/never-break.md).
