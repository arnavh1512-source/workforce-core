# ADR-0044: a caller's temporary objects never run as the owner

Status: Implemented (2026-12-22)

## Context
Most writes go through database functions that run as the schema owner (`SECURITY DEFINER`). They set `search_path = pg_catalog, wf`. PostgreSQL searches the caller's temporary schema before those when it is not listed. The second security review showed, on a throwaway database, that a worker's login could create a temporary type named `text`, call `wf.heartbeat`, and have its own code run as the owner. That would undo role separation, append-only logs and approvals. It needs a taken-over worker login; no agent can send SQL.

The first review had noted the missing entry as low and not exploitable. That was wrong.

## Decision
Migration 0035:
1. Every `wf` function that sets a path now uses `pg_catalog, wf, pg_temp`.
2. `TEMPORARY` on the database is taken from PUBLIC. Nothing here uses temporary tables.

Each fix is enough to stop this attack by itself. Privileges on a database are not copied when it is cloned, so the path is the fix to rely on.

Applied migrations are not edited, so older files still show the old path. `CREATE OR REPLACE FUNCTION` drops the setting from an earlier `ALTER`, so every later migration must write the full path. `test/db/search-path.test.ts` checks the finished schema and repeats the attack.
