# ADR-0005: Verification method `none` is a recorded policy pass

**Status:** Accepted, implemented in the database (M0)

## Decision
Every task records a `verification_method` at creation (immutable). A task with method `none` still passes through REVIEW and completes with `completion_kind = 'policy_pass'`. The trigger refuses `verified` for method `none`, and `policy_pass` for any other method (`WF039`). Benchmarks never count `policy_pass` as verified.
