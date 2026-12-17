# ADR-0018: Ambiguous tool outcomes are never retryable

**Status:** Accepted, implemented in the tool gateway (M0.1). Reconciliation planned (M2).

## Context
Review finding R2. A side-effecting tool that times out or is cancelled after it started may still complete. The gateway used to report a timeout as `retryable: true`, and a test showed the effect landing after the "timeout", so a retry would duplicate it.

## Decision
- When a call to a tool with side effects is interrupted after it started (timeout or cancellation), the gateway returns `{ status: "ambiguous", retryable: false }`, logs an `ambiguous_outcome` event, and tells the agent in plain language not to retry.
- This applies even to tools declared natively idempotent. Native idempotency only makes a retry safe when the same idempotency key is passed again, and nothing supplies stable keys until the ledger exists (M2).
- Cancelling before the call starts is a clean `cancelled` refusal; nothing ran.
- Side-effect-free calls that time out stay retryable.

## Planned (M2)
The idempotency ledger records each side-effecting operation with a stable key derived from the task's idempotency key and the checkpointed tool call (ADR-0014). An ambiguous outcome is then reconciled through the adapter (`reconcilable` tools) or retried with the same key (`native` tools). If neither is possible, the task moves to BLOCKED with reason `ambiguous_side_effect` and is escalated.
