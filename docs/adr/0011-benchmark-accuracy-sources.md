# ADR-0011: Sources of benchmark accuracy

**Status:** Accepted, planned (M3)

## Decision
Benchmark accuracy comes only from answer keys (seeded synthetic workloads with known answers) or from a verifier independent of the system under test. The verifier being evaluated never grades the benchmark. `policy_pass` and `accepted_with_caveats` never count as success.
