# M0 report (updated for M0.1)

Date: 2026-12-17. Everything below was run in this environment; nothing is estimated.

## Scope delivered
- **Providers:** vendor-neutral interface; deterministic `MockProvider`; `ReplayProvider` with provenance-labelled cassettes; `RecordingProvider`, which refuses non-live sources; `AnthropicProvider` with SDK retries disabled and errors classified into retryable and non-retryable kinds.
- **Fixtures:** synthesized only, type-checked against `@anthropic-ai/sdk` 1.22.0 types and served at the HTTP layer through the real SDK (ADR-0002).
- **Agents:** definitions as JSON data with Markdown instructions; one generic loader; planner, worker and verifier are default definitions, not code. The supported JSON Schema subset fails closed. Structured-output validation gives plain-language issues, and the bounded re-ask policy is in place (ADR-0012).
- **Tools:** typed adapter interface (permissions, side effects, idempotency class, output trust, interruptibility, timeout, approval flag); registry with a 30-tool limit per agent and strict input schemas; gateway enforcing binding, permissions, quarantine, taint, approval (fail closed), input validation, preconditions, timeouts and cancellation, with an event sink.
- **Database:** migration runner with paired rollbacks; 0001 core schema with the state machine in a trigger; 0002 roles and privileges; 0003 review fixes; blocked-task query and CLI.
- **ADRs:** 18, in `docs/adr/`.

## Test results (actual)
```
M0   (b8ea72f): pnpm test -> 10 files, 93 tests passed (54 unit, 39 db); 93/93 on 3 repeat runs
M0.1 (current): clean install (pnpm install --frozen-lockfile), pnpm typecheck OK,
                pnpm test -> 13 files, 135 tests passed (85 unit, 50 db); 135/135 on each of 3 runs
```
The suite runs against real PostgreSQL 16.15. Notable tests:
- Exhaustive illegal transitions: all 47 illegal (from, to) pairs rejected; the rule table has 25 legal transitions.
- Property test on real PostgreSQL: 40 random graphs × up to 30 operations. In the recorded run, 184 updates were accepted and 315 rejected, with six invariants checked after every operation. **Mutation check:** with the dependency guard removed from the trigger, the property test failed and shrank to a two-task counterexample (I1). The guard was restored, and `git diff` was clean.
- Leases: real 0.15 s leases and real waits, with no trigger bypass. Expired leases cannot be extended, started or submitted (stale write rejected).
- Privileges: worker, verifier and human cannot write tasks or acceptance criteria; the orchestrator cannot update tasks. Every `wf` function pins `search_path`, and none is executable by PUBLIC.
- Migrations: up, down to zero, then up again; edit detection; a failing migration rolls back entirely; concurrent runners serialise.

## Bugs found by tests and fixed
1. A non-strict `z.object` reports `additionalProperties: false` in output-mode JSON Schema while silently stripping unknown keys. The registry now checks input-mode schemas.
2. The event-history trigger ran with the caller's privileges, so the orchestrator could not insert tasks. It is now SECURITY DEFINER with a pinned search_path and no PUBLIC execute.
3. Per-schema default privileges cannot revoke PUBLIC execute; the role-wide form is used instead.
4. The rule check ran after field checks, so some illegal jumps reported misleading error codes. The rule check now runs first.
5. My assumption that the SDK sends `x-api-key` was wrong for SDK 1.22.0, which sends `authorization`. The test now asserts what the SDK was observed to send.

## M0.1: review fixes
The M0 review (`docs/reviews/m0-review.md`) reproduced 9 defects and 3 test gaps. All are fixed, each with a test:
- Migration 0003 handles the dependency/promotion race, the event actor, objective and task immutability, dead dependencies, ended objectives, and approval/objective consistency.
- The gateway reports ambiguous outcomes (ADR-0018).
- Provider fixes: live endpoint, credentials error, cassette integrity.
- New tests: concurrent writers and schema-keyword enforcement.

The most serious finding (R1) broke invariant I1 under concurrency. The sequential property test could not see it, which is why concurrent-writer tests now exist.

## Not done in M0 (by scope), and open issues
- The agent runtime loop, model selection, budgets shown to agents, spend caps, and the price table come in M1. No pricing has been verified yet.
- Fenced SECURITY DEFINER functions (claim, heartbeat, submit, checkpoint), the reaper, propagation logic, the idempotency ledger and the egress gateway come in M2/M3.
- Taint state is in memory; it must be persisted with checkpoints (ADR-0014).
- Statement timeouts are set per role, but the roles are NOLOGIN in M0, so they take effect only once M2 connects as those roles.
- Tests run as a PostgreSQL superuser, which bypasses privileges. The privilege tests use `SET ROLE` to non-superuser roles. Production needs a non-superuser owner.
- Tools that are irreversible or need approval are always refused until an approval flow exists.
- **M1 exit criterion:** replace the synthesized fixtures with real recordings and pass the replay tests against them.
- M0 process isolation is **NOT a sandbox**.
