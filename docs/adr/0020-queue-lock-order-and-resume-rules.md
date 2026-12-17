# ADR-0020: Queue lock order, resume rules and settling

**Status:** Accepted, implemented (M2). Each rule was found by a failing test.

## 1. Lock order
Every queue function that touches more than one row locks in this order:
1. The objective row, with `FOR NO KEY UPDATE`.
2. Then task rows, in ascending id order.

Functions that span objectives (the reaper, limit enforcement) take objective locks in ascending id order.

**Why:** the diamond test (A → {B, C} → D, with B and C reviewed at the same moment, 20 rounds) deadlocked. Each review held its own task and waited for D. Inserting a history row also takes a key-share lock on the objective (through the foreign key), and that conflicted with the objective refresh's `FOR UPDATE`. `FOR NO KEY UPDATE` does not conflict with foreign-key share locks, and a single order removes the cycle. The test now passes 20 of 20 rounds, on three full-suite runs.

## 2. Resume only crashed executions
A claim resumes from a checkpoint only if that checkpoint's fence token is newer than `last_clean_end_fence`: the last execution that ended by submitting, failing or blocking (migration 0005). A crashed execution, whose lease expired and was reaped, has no clean end, so it is resumed. A finished one starts fresh.

**Why:** the correction-loop test found the next attempt resuming the previous, finished transcript. That transcript's input had no reviewer feedback, so the agent repeated itself until it was escalated.

## 3. Settling
`runUntilSettled` returns when the objective has ended, or when no task is READY, CLAIMED, IN_PROGRESS or REVIEW. In the second case the rest needs a decision (BLOCKED tasks) or waits on one.

**Why:** a task blocked by a provider outage leaves the objective ACTIVE, not PARTIAL. The loop waited forever.

## 4. Actor stamping in definer functions
Inside a SECURITY DEFINER function `current_user` is the owner, so each queue function stores `session_user/function/worker` in a transaction-local setting. The history trigger trusts that setting only when it runs as the schema owner, so callers outside these functions cannot spoof it. Direct writes still record `current_user`.

Limitation: with one shared `wf_worker` login role, the worker id is the caller's own claim. Separate login roles per worker pool would make it a database identity.
