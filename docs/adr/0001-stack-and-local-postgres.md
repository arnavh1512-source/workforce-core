# ADR-0001: Stack and local PostgreSQL

**Status:** Accepted, implemented (M0)

## Decision
TypeScript on Node.js 22 (environment: v22.23.5), pnpm 10.28, PostgreSQL 16 (local cluster), `pg` with raw SQL (no ORM), Zod 4 for schemas, Vitest 5 and fast-check 5 for tests, `@anthropic-ai/sdk` for the first real provider. All versions are pinned exactly in `package.json`. No orchestration framework.

## Why
- Claiming, fencing and transition guards need exact control of SQL and locking; an ORM would hide it.
- Local PostgreSQL lets reliability tests kill processes, stall connections and control timing. The SQL is plain PostgreSQL, so Supabase stays possible later.
- Zod gives runtime validation, static types and JSON Schema from one source.

## Consequences
- TypeScript 7.0.2 (the version pnpm resolved) is used for type checking only (`noEmit`); code runs through Node's type stripping (`erasableSyntaxOnly`), so enums and parameter properties are not allowed.
- Tests need a running PostgreSQL 16 reachable through `PGHOST`/`PGUSER` (or `DATABASE_URL`).
