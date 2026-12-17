# workforce-core

Reusable infrastructure for coordinating AI agents: a durable task queue, an orchestrator, workers, shared state and independent verification. It uses no orchestration framework; it is built from the standard library, PostgreSQL and model SDKs.

**Status: M0.1 (foundations plus review fixes).** It has no orchestrator, queue workers or agent runtime loop yet; see `docs/milestones/m0-report.md` and `docs/reviews/m0-review.md` for what exists, what was tested, and what is still open.

## What M0 contains

| Area | Where |
|---|---|
| Vendor-neutral provider interface | `src/providers/types.ts` |
| Deterministic mock provider | `src/providers/mock.ts` |
| Replay provider and recorder (provenance-labelled cassettes) | `src/providers/replay.ts`, `src/providers/cassette.ts` |
| Anthropic adapter (tested only against **synthesized** fixtures so far) | `src/providers/anthropic.ts`, `test/fixtures/synthesized/` |
| Agent definitions as data, and the generic loader | `definitions/agents/`, `src/agents/loader.ts` |
| Structured output validation and bounded re-ask policy | `src/agents/schema.ts`, `src/agents/output-policy.ts` |
| Tool adapter interface, registry and gateway (permissions, quarantine, taint) | `src/tools/` |
| Migration runner and migrations (0001–0003), each with a rollback | `src/db/migrate.ts`, `migrations/` |
| Task state machine enforced by a PostgreSQL trigger | `migrations/0001_core_schema.up.sql` |
| Database roles and privileges | `migrations/0002_roles.up.sql` |
| Blocked-task listing CLI | `src/cli/blocked.ts` |
| Architecture decisions | `docs/adr/` |

## Requirements
- Node.js ≥ 22.12 (developed on 22.23.5) and pnpm 10.28
- PostgreSQL 16, reachable through the standard `PGHOST`, `PGUSER`, `PGDATABASE` variables or `DATABASE_URL`. The test user must be able to create databases and roles.
- No provider API key is needed for M0.

## Commands
```bash
pnpm install --frozen-lockfile
```
```bash
pnpm typecheck
```
```bash
pnpm test:unit
```
```bash
PGHOST=/var/run/postgresql PGUSER=$USER pnpm test:db
```
```bash
PGDATABASE=mydb pnpm migrate up
```
```bash
PGDATABASE=mydb pnpm blocked --project my-project
```

The DB tests build one migrated template database (`wf_test_template`), clone a private database from it per test file, and drop everything at the end.

## Security notes
- M0 runs agents, tools and credentials in one Node process. **This is NOT a sandbox.**
- No secrets are stored in this repository. Fixtures use the placeholder key `synthetic-placeholder-not-a-key`.
