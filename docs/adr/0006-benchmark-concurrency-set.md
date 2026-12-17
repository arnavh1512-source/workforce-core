# ADR-0006: Benchmark concurrency set

**Status:** Accepted, planned (M3)

## Decision
Benchmarks use concurrency caps N ∈ {1, 2, 3, 5}. Four distinct values allow fitting `T(N) = t0 + W / N^lambda`; measured wall-clock is always reported separately from the fit. Orchestrated N=1 and the single-agent baseline (one agent with tools, no orchestration) are different configurations and are reported separately.
