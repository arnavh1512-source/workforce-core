# ADR-0012: Separate retry counters and bounded schema re-ask

**Status:** Accepted. Policy function and DB counters implemented (M0); runtime use planned (M1).

## Decision
Tasks carry `task_attempt`, `provider_attempt` and `correction_round` (plus `unstarted_expiries`, ADR-0015), each with its own immutable limit. All counters only move forward; `provider_attempt` restarts with each new claim.

When model output fails its schema, the runtime re-asks with the validation issues, up to `maxSchemaReasks` (default 2). Each re-ask is charged to `provider_attempt`. When either budget is spent, the execution fails and is charged to `task_attempt`. `decideOnInvalidOutput` has no other outcome, so it cannot loop; a property test checks termination within `maxSchemaReasks + 1` steps from any state.

Provider failures (timeouts, rate limits, outages, schema-invalid output) never consume `task_attempt` directly.
