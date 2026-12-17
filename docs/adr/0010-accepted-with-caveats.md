# ADR-0010: `accepted_with_caveats` needs a recorded human approval

**Status:** Accepted, implemented in the database (M0)

## Decision
- A task can complete as `accepted_with_caveats` only if an `wf.approvals` row exists for it with kind `accept_with_caveats` and status `APPROVED` (`WF040`).
- Approvals are created PENDING (`WF061`). They are decided once (`WF062`), only by a member of `wf_human` (`WF064`), never by the requester (`WF065`). The database stamps `decided_by`/`decided_at`; callers cannot set them. Nothing auto-approves.
- Benchmarks never count `accepted_with_caveats` as success.

## Tests
Completion without approval and with a pending approval is rejected. Approval by `wf_human` then succeeds. Worker, verifier and orchestrator cannot decide. With a deliberately wrong grant, the trigger still refuses a non-human decider and self-approval.
