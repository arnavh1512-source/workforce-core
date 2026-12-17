# ADR-0016: Verifier boundary

**Status:** Accepted. Definition-level parts implemented (M0); enforcement in the orchestrator planned (M1/M4).

## Decision
- The verifier is a separate agent definition with its own id, permissions (none in M0), budget (`limits`) and identity at execution time. It is quarantined, so it can never hold state-changing tools.
- Its input schema admits only `artifact` and `acceptanceCriteria` (strict: no other fields). There is no field for the producer's claims, status or reasoning.
- The orchestrator builds the verifier's input from the stored artifact and the stored criteria only, never from producer messages.
- In M4, verdicts bind to an artifact version.

## Tests
M0: the loader accepts the verifier definition, marks it quarantined, and rejects state-changing tools on quarantined definitions. M1/M4: tests that the verifier input never contains producer claims or reasoning, and the self-preference and goal-drift tests.
