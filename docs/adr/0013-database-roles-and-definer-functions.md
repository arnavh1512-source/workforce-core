# ADR-0013: Database roles, least privilege and SECURITY DEFINER hardening

**Status:** Accepted, implemented (M0)

## Decision
- Roles: `wf_worker`, `wf_verifier`, `wf_orchestrator` and `wf_human` (NOLOGIN group roles in M0).
- Workers and verifiers can only read tasks and criteria. The orchestrator can insert objectives, tasks, dependencies and criteria, but cannot update tasks. Humans can decide approvals only (the `status` and `rationale` columns). Nobody but the owner can change criteria, events, the audit log or the rule table, and those are append-only or immutable even for the owner.
- State changes by workers and the orchestrator arrive in M2 as SECURITY DEFINER functions that validate the fence token and lease in the same transaction as the write.
- Every function in `wf` sets an explicit `search_path`. PUBLIC execute is revoked on all `wf` functions and, through role-wide default privileges for the migration owner, on future ones. (Per-schema default privileges cannot revoke the global PUBLIC default; this was found by a failing test.)
- M0 has one SECURITY DEFINER function, `wf.task_after_change`, so that event history is written whoever changes a task. Inside it, `current_user` is the owner, so the acting role is captured by the invoker-rights BEFORE triggers into `last_actor` and written from there (M0.1, review R3). Callers cannot set `last_actor` themselves.
- Statement timeouts are set per role (`5s`/`10s`/`30s`) along with idle-in-transaction timeouts. They apply to sessions that log in as these roles, which M2 will do. Write-size caps are CHECK constraints on text and JSON columns.

## Tests
Worker, verifier and human cannot insert, update or delete tasks or acceptance criteria (permission denied). The orchestrator cannot update tasks, criteria or events. A catalog test checks that every `wf` function pins `search_path` and that none is executable by PUBLIC. A new function created in `wf` is not executable by `wf_worker`. The migration test checks that the role settings are applied and removed.
