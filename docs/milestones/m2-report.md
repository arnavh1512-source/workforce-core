# M2 report: durable queue, orchestrator, basic acceptance checks

Date: 2026-12-17. Built and tested **with scripted fake agents only (no model calls)**; see ADR-0019. Nothing here is a benchmark, and real-model behaviour is untested until M1.

## Delivered
- **Durable queue** (migrations 0004 and 0005), PostgreSQL as the source of truth:
  - claiming with `FOR UPDATE SKIP LOCKED`, ordered by priority;
  - leases with heartbeats and monotonic fence tokens;
  - SECURITY DEFINER functions that check status, owner, live lease (database clock) and fence in the same transaction as every worker write;
  - immutable versioned outputs, and verdicts bound to an output version;
  - fenced checkpoints that carry taint, resumed only for crashed executions;
  - an idempotency ledger that checks argument hashes;
  - usage records with an objective budget cap; task cap; deadline enforcement;
  - failure propagation (downstream BLOCKED, objective PARTIAL) and cancellation propagation;
  - a reaper with poison-pill limits, and human decisions on blocked tasks.
- **Generic runtime:** one loop for every definition, showing each agent its budget. It has a worst-case spend guard before every call, provider retries with full-jitter backoff on `provider_attempt`, the bounded schema re-ask, checkpoint and resume, and it distinguishes timeout, cancellation and a lost lease.
- **Orchestrator:** asks the planner definition for a plan and validates it (allowed patterns only, acyclic, caps, delegation rationale, shared-resource independence). It re-plans at most once with the stated problems, then persists the plan in one transaction. It runs basic acceptance checks and a monitoring loop. It does none of the delegated work.
- **Worker engine:** a concurrency cap (it claims only when a slot is free), heartbeats, stop on cancellation or a lost lease, no further writes after a crash, and an audit log of every gateway event.
- **Basic acceptance checks:** typed executable checks (`non_empty`, `contains`, `not_contains`, `equals`, `one_of`, `min_length`, `max_length`). A task is "verified" only when all its criteria are executable; otherwise it is a recorded `policy_pass`.
- **Price table** with the verified Haiku 5.5 rates; unknown models are refused.

## Test results (actual)
> **Correction (M3):** the runs below were checked for pass/fail counts only, not for Vitest's "Unhandled Errors" section. The fencing test, unchanged since M2, produced unhandled rejections when M3 checked for them, so these runs very likely did too. The assertions themselves were valid. See `m3-report.md`.

```
pnpm typecheck  -> OK
pnpm test       -> 17 files, 208 tests passed (115 unit, 92 db as counted by the verbose reporter); 208/208 on 3 consecutive runs
```
Notable tests:
- **The specification's five-step fencing test, through the real functions.** A worker's lease expires; the task is reaped and claimed by a second worker. The first worker's submit, checkpoint, fail, block, ledger and context calls are all rejected as stale; its heartbeat reports `lost`; only the second worker's output exists.
- **Concurrency on separate connections:**
  - 40 claimers on 30 tasks: no task claimed twice, and 30 distinct fence tokens;
  - diamond completion, 20 rounds: D promoted exactly once;
  - dependency insert against promotion, in both orders;
  - 8 simultaneous claims of one task: exactly one wins.
- **Propagation and decisions:**
  - a failed task blocks its downstream transitively, and retrying a task blocked by upstream failure is refused;
  - cancelling a task cancels its downstream;
  - cancelling an objective makes running workers' heartbeats return `cancelled` and their commits stale.
- **Reaper:** unstarted expiries requeue without using attempts, up to the limit; repeated crashes fail the task after its maximum attempts and block its downstream.
- **Budgets:** usage reaching the cap cancels the objective; usage with a forged fence token is refused; a passed deadline cancels the objective; the task cap is all-or-nothing.
- **Roles:** every call runs under `wf_worker`, `wf_orchestrator` or `wf_human`; cross-role calls are denied.
- **End to end with fake agents:**
  - single-agent and fan-out objectives complete; fan-out runs in parallel and the synthesis sees every part;
  - the concurrency cap is never exceeded;
  - the correction loop delivers feedback;
  - partial work fails, and an infeasible report escalates;
  - a provider outage blocks (no task attempt used); an auth error fails the task and blocks its downstream;
  - cancellation stops a running agent in well under a second, with nothing committed;
  - the spend guard stops before the cap;
  - bounded re-planning; failed planning ends the objective.
- **Crash recovery** (in-process crash: the engine aborts and writes nothing more):
  - a side effect is not repeated after resume (ledger replay);
  - an effect interrupted mid-execution on a non-idempotent tool is escalated as ambiguous rather than retried;
  - a natively idempotent tool deduplicates by the reused key;
  - taint survives the crash, so the resumed task still cannot write.

## Bugs found by tests during M2 and fixed
1. **Deadlock** between concurrent reviews in a diamond (lock order; ADR-0020).
2. **A new attempt resumed a finished attempt's transcript**, so correction feedback never arrived (migration 0005; ADR-0020).
3. **The orchestrator waited forever** when the only remaining task was blocked by a provider outage (settle rule; ADR-0020).
4. **The orchestrator could not insert dependencies** after the M0.1 row-lock fix, because it has no UPDATE privilege. The dependency trigger is now SECURITY DEFINER (0004).

## Known limitations and open items
- **Real-model behaviour is untested** (ADR-0019, assumptions A1 to A7). The Anthropic adapter still refuses `thinking` blocks, which Haiku 5.5 returns by default, so it is not ready for M1 as is.
- **Crash tests here are in-process.** Killing real worker processes, stalling the database and injecting provider faults over HTTP are M3.
- **The per-objective `max_agents` cap is not enforced yet.** Concurrency is capped per engine. Approval-request caps are also M3.
- **Executable checks are deliberately limited** (no regular expressions, no code execution). Text-only criteria complete as unverified policy passes.
- **The spend guard bounds input tokens by request bytes** (assumption A5): conservative, and unvalidated against real tokenization.
- **Tests run as a PostgreSQL superuser.** Role behaviour is tested with `SET ROLE`; production needs a non-superuser owner and per-role logins.
