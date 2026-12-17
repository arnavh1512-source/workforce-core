# ADR-0009: Provider exhaustion moves a task to BLOCKED

**Status:** Accepted. Database transition and reason exist (M0); runtime behaviour planned (M1/M2).

## Decision
With one provider there is nothing to fail over to. When `provider_attempt` reaches its limit, the task moves IN_PROGRESS → BLOCKED with reason `provider_unavailable`. This never consumes `task_attempt`. When the provider recovers, BLOCKED → READY. Provider errors are classified by the adapter into retryable (`rate_limit`, `overloaded`, `outage`, `timeout`) and non-retryable kinds (tested against synthesized fixtures).
