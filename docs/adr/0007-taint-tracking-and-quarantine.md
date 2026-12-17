# ADR-0007: Taint tracking and quarantine

**Status:** Accepted, implemented in the tool gateway (M0)

## Decision
- Every tool adapter declares `outputTrust: trusted | untrusted` and `sideEffects`.
- When a session receives output from an untrusted tool, including its error text, the session is tainted for the rest of the task. A tainted session is refused every tool with side effects (`tainted`). Read and compute tools stay available.
- `submit_result` stays available after taint. Its payload is then marked `trust: "untrusted"`, so downstream consumers treat it as data, never as instructions.
- A quarantined identity (for example the verifier) can never bind or call a state-changing tool. The loader rejects such definitions; the gateway refuses at call time as well.
- Identity comes from the host, is frozen, and is passed to adapters in their context. Tool input schemas are strict, so identity fields smuggled into input are rejected.
- Tools that are irreversible or declare `requiresApproval` fail closed (`approval_required`) until an approval path exists. Nothing auto-approves.

An interrupted side-effecting call is reported as `ambiguous` and is never retryable (ADR-0018).

## Not yet
Crossing the boundary into a privileged agent through typed payloads, and an injected-document escalation test across agents, need the runtime (M1) and orchestrator (M2).
