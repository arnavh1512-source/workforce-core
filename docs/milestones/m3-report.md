# M3 report (infrastructure half): parallel workers, recovery, invariants, chaos

Date: 2026-12-17. **No benchmarks and no real-provider work** (ADR-0019). Agents are scripted fakes; provider faults come from a fake Messages API reached through the real Anthropic adapter. Nothing here measures model behaviour, speed or cost.

## Delivered
1. **Permission tests run as real non-superuser roles.**
   - Through **separate LOGIN roles over TCP with passwords** (`test/db/logins.test.ts`): direct writes are denied; each role can call exactly its own SECURITY DEFINER functions; a full lifecycle runs through the logins alone.
   - A meta-test shows `SET ROLE` drops superuser rights for every `wf_*` role.
   - **Changed tests:**
     - The PUBLIC-execute test now *calls* the function as each role, instead of reading `has_function_privilege()` as superuser.
     - The concurrency tests now run as `wf_orchestrator`/`wf_worker` through `wf.promote_roots`/`wf.claim_task`, instead of superuser direct writes.
   - **Unchanged on purpose:** the state-machine and trigger-defence tests act as the owner to show the triggers refuse even the owner.
2. **Per-objective caps** (migration 0006, ADR-0021): `max_agents` (concurrent, the N), `max_agent_spawns` (over the objective's life; stop and escalate) and `max_approval_requests` (`request_approval` plus a trigger backstop). 8 tests, including the worker engine honouring the cap.
3. **Real worker processes** (`src/testing/worker-process.ts`), each with its own database connections through a real `wf_worker` login.
4. **Chaos harness** (`src/testing/`):
   - an external effect service (idempotency keys, reconcile references, apply-then-stall);
   - a TCP fault proxy (pause, cut, latency, blackhole);
   - a fake Messages API (429, 529, 500, 401, hang, reset, malformed JSON).
5. **Property-based invariants** under random interleavings (11 invariants after every operation), with mutation checks.
6. **The list of what M1 must still test:** `docs/milestones/m1-checklist.md`, including the thinking-block handling from ADR-0019.

## Test results (actual output)
```
pnpm typecheck -> OK
pnpm test      -> 22 files, 250 tests passed (116 unit, 113 db, 21 chaos), no unhandled errors,
                  no leftover databases or roles; identical on 3 consecutive runs (~108 s each)
```
Numbers logged by the chaos tests in the final runs:
- **Parallel processes:** 13 tasks, 3 processes × 2 slots, each task run once, peak overlap 6 (the objective's cap), about 1.4 s (13 × 300 ms one by one would be 3.9 s).
- **SIGKILL after an effect:** resumed from the checkpoint; the effect was not repeated (ledger replay).
- **SIGKILL with the effect's reply in flight:**
  - non-idempotent tool: 1 request in total, task escalated (`ambiguous_side_effect`);
  - native key: 2 requests, 1 effect;
  - reconcilable: 2 requests (POST and lookup), 1 effect.
- **SIGSTOP past lease expiry, task reclaimed, SIGCONT:** the frozen worker's checkpoint write was rejected (outcome `lost`); only the rescuer's output exists; the frozen worker's spend is still recorded.
- **DB stall past the lease:** reclaimed; the stalled worker's writes never landed.
- **Connection cuts every 500 ms:** objective completed, at most one output per task, worker process healthy.
- **Half-open connections:** without client deadlines, 0 to 3 of 5 delivered after 8 s (stuck); with deadlines, the objective completed after 1 or 2 `Query read timeout`s.
- **Mid-transaction cuts:** 10 of 10 transactions failed cleanly; the pool was usable afterwards.
- **Provider faults:**
  - 429, 529, 500 and a hang: 5 requests, `provider_attempt` 4, `task_attempt` 0, completed;
  - persistent 529: blocked after 5 attempts;
  - 401: failed after 1 request;
  - reset and malformed body: retried once, then completed.
- **Cancellation:** a hung model call stopped in under 1 s; an in-flight non-interruptible effect stopped the run in under 1.5 s, logged `uninterruptible_cancel`, and the ledger records `AMBIGUOUS`.
- **Property invariants:** 25 runs, 624 operations: 523 accepted, 100 stale writes rejected.

## Failures found during M3, and what was done
Each was found by a test, fixed, and covered by a test. Several would have been serious in production.

| # | Failure | Found by | Fix |
|---|---|---|---|
| 1 | Workers running as a real `wf_worker` login could not read the objective budget; the spend guard failed safe to $0 and **refused every model call** | process chaos tests (first run: 8 of 8 failed) | migration 0007; the engine reports a failed budget check |
| 2 | **Malformed provider bodies** were non-retryable `unknown` and consumed task attempts | provider-fault test | retryable `malformed_response` on `provider_attempt` |
| 3 | **Overlapping heartbeats** under latency exhausted the pool and let leases expire | latency test | sequential heartbeats; single-statement calls take one round trip |
| 4 | **A query on a half-open connection waited forever** and stalled a worker | connection-cut test (intermittent) | client-side query deadlines and keepalive; a deterministic blackhole test with a negative control |
| 5 | A cancelled run reported `ambiguous_side_effect` instead of `cancelled` | while writing the cancellation test | cancellation is checked first |
| 6 | **A connection cut mid-transaction crashed the worker process** (pg emits `'error'` on a checked-out client) | the repeated full-suite run (about 1 run in 6) | `Queue.tx` listens and discards broken clients; deterministic test: 10 unhandled errors without the fix, 0 with it |
| 7 | **Audit events could be lost:** `audit_event` failed on fresh connections and the sink swallowed the error | the mid-transaction test's warm-up | migration 0008; the sink reports failures; fresh-connection test |
| 8 | Role timeouts are not inherited by members, and are not copied to databases cloned from a template | login tests | `provisionLogin` copies them; login tests migrate from scratch |
| 9 | **My property test was too weak:** it did not catch a mutant that skips the fence comparison | mutation check | composite "takeover" operation; the mutant is now caught (invariant G) |
| 10 | Test hygiene: late rejection handlers and test pools without error listeners produced unhandled errors; aborted runs left login roles | full-suite runs | fixed; the global setup sweeps stale test logins |

Mutation checks:
- **Fence comparison removed:** caught by the property test, after fix 9.
- **Lease-expiry check removed:** not caught by the property test (it only matters between expiry and reclaim); caught by the deterministic M2 fencing test, and partly blocked by the trigger.

## Correction to the M2 report
The M2 report said 208/208 passed on three runs. Those runs were checked only for the pass/fail counts, not Vitest's "Unhandled Errors" section. The fencing test that produced unhandled rejections in M3 (fix 10) is unchanged since M2, so the M2 runs very likely carried the same unhandled errors. The assertions themselves were valid (every stale write was rejected). Runs are now checked for unhandled errors too.

## Known limitations and open items
- **Timing-sensitive tests** (leases of 0.3 to 3 s, signals, proxy faults) passed on 3 consecutive full runs after the last fixes. Two of the bugs above appeared only about once in 3 to 6 runs, so three clean runs are evidence, not proof.
- **Fake agents only.** The worker processes run deterministic behaviours; real-model timing, output and cost remain for M1 (`docs/milestones/m1-checklist.md`).
- **Worker identity.** Workers share one login role per test; the worker id inside a call is the caller's claim (ADR-0020). Separate logins per worker pool would make it a database identity.
- **Production setup.** Tests still create databases and roles as a superuser; production needs a non-superuser owner, per-component logins (`provisionLogin`) and its own way of handling passwords.
- **Out of scope for M3, by your instruction:** benchmarks, real-provider runs and verifier quality.
