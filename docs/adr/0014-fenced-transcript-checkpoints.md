# ADR-0014: Fenced transcript checkpoints

**Status:** Accepted, planned (M2)

## Decision
Each model response is saved before its tool calls run, so a reclaimed task resumes from the saved transcript instead of asking the model again. A pending tool call then keeps the same arguments and idempotency key. Checkpoint writes are fenced like any result write: one SECURITY DEFINER function checks the task's status, lease owner, live lease (database clock) and fence token in the same transaction as the insert, and rejects stale writers.

## Tests to write in M2
A stale worker (lease expired, task reclaimed) attempting a checkpoint write is rejected. A reclaimed task resumes with identical pending tool-call arguments.

## Taint must survive a resume
Found in the M0 review: taint state (ADR-0007) lives in the in-memory tool session. If a reclaimed task resumed from a checkpoint without it, a task that had read untrusted content would regain write tools. The checkpoint therefore stores the session's taint state (and which tool caused it), and resume restores it before any tool call. M2 needs a test for this.
