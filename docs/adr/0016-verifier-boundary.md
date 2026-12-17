# ADR-0016: Verifier boundary

**Status:** Accepted. Definition-level parts implemented (M0); orchestrator enforcement implemented in M4 (ADR-0022); verifier quality untested until M1.

## Decision
- The verifier is a separate agent definition with its own id, permissions (none in M0), budget (`limits`) and identity at execution time. It is quarantined, so it can never hold state-changing tools.
- Its input schema admits only `artifact` and `acceptanceCriteria` (strict: no other fields). There is no field for the producer's claims, status or reasoning.
- The orchestrator builds the verifier's input from the stored artifact and the stored criteria only, never from producer messages.
- In M4, verdicts bind to an artifact version.

## Tests
M0: the loader accepts the verifier definition, marks it quarantined, and rejects state-changing tools on quarantined definitions. M1/M4: tests that the verifier input never contains producer claims or reasoning, and the self-preference and goal-drift tests.

## M4 update
- `buildVerifierInput` (src/verification/verifier.ts) is the only way the orchestrator builds verifier input: deliverable text, bound artifact versions, criteria. Producer claim fields are stripped; tested with a canary in unit and end-to-end tests.
- Verdicts bind to an output version and its artifact versions (ADR-0022). The verifier role reads artifacts, not earlier verdicts.
- The verifier definition (v2) may answer `infeasible`, which escalates to a person.
- The `verifier_agent` gate starts in observe mode until a person promotes it with measured recall.
