# ADR-0021: Per-objective caps, login roles, and robustness rules from chaos testing

**Status:** Accepted, implemented (M3). Every rule below was found by a failing test.

## 1. Per-objective caps (migration 0006)
- **`max_agents`: agents running at once** for one objective (CLAIMED or IN_PROGRESS). This is the concurrency cap N used in the benchmark formula. It is enforced inside `claim_task`, which now takes the objective lock before the task lock (ADR-0020).
- **`max_agent_spawns`: agent executions over the objective's life.** Every claim counts, and so does every planner run (through `register_spawn`). At the cap the objective **stops and escalates**: its READY tasks move to BLOCKED (`escalated`), using the new READY → BLOCKED rule, and the objective becomes PARTIAL. Planning that reaches the cap ends the objective.
- **`max_approval_requests`** is enforced by the fenced `request_approval` function: under the cap the request is recorded and the task waits (`awaiting_approval`); at the cap the task is escalated instead. A trigger enforces the cap on any direct insert as well.
- A task waiting for approval continues only once its latest approval is granted (`WF079`). Accepting with caveats needs a deliverable (`WF078`).

## 2. Login roles
Components connect as **login roles that are members of** `wf_worker`, `wf_orchestrator`, `wf_verifier` or `wf_human`, created by `provisionLogin`.
- Logins are never superusers and cannot create roles or databases.
- PostgreSQL applies `ALTER ROLE ... IN DATABASE` settings only to the role that logs in, not to its members, so `provisionLogin` copies the group role's timeouts onto the login.
- Such settings are stored per database and are **not** copied by `CREATE DATABASE ... TEMPLATE`.
- Workers need EXECUTE on `objective_budget` (migration 0007). Without it, the spend guard failed safe and refused every call; only running as a real worker login exposed this.

## 3. Database calls always have a client-side deadline
Every pool uses `RESILIENT_POOL`: a `query_timeout` (10 s by default; one lease for worker processes), a connection timeout, and TCP keepalive.

**Why:** a connection can die without either side noticing (a half-open connection). The server's `statement_timeout` cannot help when the server never receives the query. The blackhole chaos test shows it directly:
- without client deadlines, a worker stalls for good (0 to 3 of 5 deliverables after 8 s, with connections stuck);
- with them, the dead connections time out, are discarded, and the work completes.

## 4. Heartbeats never overlap
Each heartbeat starts only after the previous one has returned, and nothing is reported after the task ends. Single-statement worker calls run as one implicitly transactional statement: one round trip instead of three.

**Why:** with 150 ms of latency each way, interval heartbeats piled up, exhausted the pool and let leases expire.

## 5. Provider responses that cannot be parsed are transient
A body that is not valid JSON becomes a retryable `malformed_response`, counted on `provider_attempt`. It used to be a non-retryable `unknown` that consumed task attempts.

## 6. Cancellation wins
If a run is cancelled while a side-effecting tool is in flight, the run reports `cancelled`. The interrupted operation is still recorded: as `AMBIGUOUS` in the ledger, and as `uninterruptible_cancel` in the audit log when the tool cannot be interrupted.

## 7. A transaction's client always has an error listener
`Queue.tx` listens for `'error'` on its checked-out client for as long as it holds it, and hands a broken client back with the error, so the pool destroys it.

**Why:** `pg` emits `'error'` on a checked-out client whenever its socket dies, even mid-query. With no listener, Node exits the process. The repeated connection-cut test crashed a worker process roughly one run in six (an `Unhandled 'error' event` from `Client._handleErrorEvent`). A deterministic test now cuts ten transactions mid-flight:
- without the listener: 10 unhandled errors;
- with it: 0 errors, and the pool remains usable.

`pool.query()` was never affected; pg-pool attaches its own listener there.

## 8. The audit log never depends on session state, and its failures are reported
`wf.audit_event` records `session_user/audit_event` (migration 0008). It used to build the actor from the transaction-local `wf.actor` setting, which does not exist on a fresh connection, so the insert failed the NOT NULL constraint. The worker's audit sink swallowed those failures, so **some audit events could be silently lost**. The sink now reports a failed audit write as an engine error. A test writes an audit event on a brand-new worker-login connection; it fails without 0008.
