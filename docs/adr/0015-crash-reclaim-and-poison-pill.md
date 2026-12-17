# ADR-0015: Crash reclaim and poison-pill guard

**Status:** Accepted. Rules implemented in the database (M0); reaper process planned (M2/M3).

## Decision
- **Expired before start** (CLAIMED, lease expired): back to READY. This adds one `unstarted_expiries` and no task attempt. At `max_unstarted_expiries` (default 3) the task must go to FAILED. Without this guard, a task that kills workers before they mark it IN_PROGRESS would loop forever.
- **Expired or crashed during execution** (IN_PROGRESS): back to READY, consuming exactly one `task_attempt`. If that would reach `max_task_attempts`, the requeue is refused and the task must go to FAILED. A task that repeatedly crashes workers therefore fails after its maximum attempts.
- Reclaim is allowed only after the lease has expired by the database clock. A live lease cannot be reclaimed.

## Tests (run)
Reclaiming a live claim is refused. An unstarted reclaim that also consumes a task attempt is refused. Unstarted expiries stop at the limit, and the task can then only fail. A task crashed three times with `max_task_attempts = 3` has its last requeue refused (`WF035`) and is failed. Requeue without consuming an attempt is refused (`WF036`). These tests use real short leases (0.15 s) and real waits; no trigger is bypassed.

## Planned
The reaper that scans expired leases and applies these transitions, and the chaos test that kills worker processes (M3).
