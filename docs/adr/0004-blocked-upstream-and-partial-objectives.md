# ADR-0004: Failed upstream blocks downstream; objective becomes partial

**Status:** Accepted. Database rules and CLI implemented (M0); propagation logic planned (M2).

## Decision
- When a task FAILS, its downstream tasks (transitively) move to BLOCKED with reason `upstream_failed` and wait for a decision.
- A task blocked this way can never become READY (terminal states do not reopen); it can only be CANCELLED or FAILED by a decision. The trigger enforces this (`WF031`, and `WF030` because its dependency is not COMPLETED).
- The objective is marked `PARTIAL`.
- The objective's deadline or budget limit still ends it.
- An upstream CANCELLED cancels its downstream tasks.
- `pnpm blocked [--project p] [--objective id] [--json]` lists blocked tasks with their reason, when they were blocked, and the failed upstream tasks.

A new dependency on a task that has already FAILED or been CANCELLED is refused (`WF053`), so no task can start out unable to run (M0.1, R6).

## Implemented in M0
The `BLOCKED` reasons, the guards, and the listing query and CLI (tested, including the CLI as a subprocess).

## Planned (M2)
The orchestrator code that performs the propagation, marks objectives `PARTIAL`, and ends objectives at their deadline or budget.
