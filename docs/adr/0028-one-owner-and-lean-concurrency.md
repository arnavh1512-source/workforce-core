# ADR-0028: One owner, exactly once; lean concurrency; evals with variance

**Status:** Accepted. Built with fakes only (add-on batches A, D and F). Code: migrations 0022, 0024 and 0026; `src/queue/queue.ts` (`own*`); `src/tools/lane.ts`; `src/tools/gateway.ts`; `src/quality/fold.ts`; `src/quality/evals.ts`; `src/quality/golden.ts`.

## Context
Many agents can now run at once: up to 10 tasks per client, and in the inbound domain one conversation per customer. Three things could go wrong:
- Two agents work on the same lead or task and both act, so a customer gets two messages or a booking is made twice.
- An irreversible step (send, mark sent, status to booked, anything refund-like) runs at the same time as another for the same client, so caps, quiet hours and ordering checks race.
- More agents and more tools are added because they are cheap to add, and nobody measures whether they help.

## Decision
### One owner per lead and per task (batch A)
1. **Ownership is a database lease.** `wf.ownerships(scope, project_id, key)` holds one owner, a fence (a number that only increases) and an expiry.
   - `own_claim` returns a fence, or NULL if someone else holds a live lease.
   - After expiry another agent may take over. The takeover is audited (`ownership_reassigned`).
   - `own_renew`, `own_release` and `own_complete` all check the fence. A stale owner gets WF105.
   - Completion is recorded once in `wf.ownership_completions` (append-only, WF107). A second completion gets WF106. The completion check runs after the row lock, so two claimers cannot both pass it.
2. **Irreversible steps run in a single-owner lane, one at a time per client.** The lane is an ownership row in scope `lane_irreversible`.
   - The gateway needs a lane for every tool that is irreversible, an external write, or marked `singleOwnerLane`. With no lane the call is refused (`lane_unavailable`). The check runs after input validation.
   - The lane is taken after the ledger entry, so the in-doubt detection of ADR-0018 still works. It is a short lease (3 s), renewed every second.
   - If the lane stays busy for 5 s, the ledger attempt is closed FAILED and a retryable error is returned. Nothing was sent.
3. **The engine gives every task a database lane.** Unit tests use `MemoryLanes`, which also records the most calls seen running at once.

### Lean concurrency (batch D)
4. **Per-client concurrency has a hard cap of 10 and a low default.**
   - `wf.project_limits` (1 to 10), set only through `wf.set_project_concurrency` (orchestrator or human; WF112).
   - `claim_task` checks the client's running count under a per-client advisory lock.
   - BI clients default to 2 (`ClientConfig.concurrency`).
5. **Tools per agent:** the registry warns above 15 tools per agent and fails above 30.
6. **Every delegation records its reason.** `PlannerTask.delegationNote` is stored in `notes.delegations`, and `persistPlan` audits `task_delegated`.
7. **The fold test** (`src/quality/fold.ts`): before a sub-agent is added, run the same cases with its work folded into the parent, on the replay provider. Keep the sub-agent only if it is clearly better. This is a review practice with a tool. It is **not enforced in code**, because "clearly better" needs a person's judgement.

### Evals with variance (batch F)
8. **Every eval runs at least 3 times.** It records pass rate, cost, time and tool calls, each as a mean and a spread (`runEval`, `MIN_RUNS = 3`).
9. **The verifier eval** counts caught, missed and false alarms per run.
10. **Golden sets** live in `evals/golden/<domain>.json`.
    - Each needs at least 10 examples with unique ids.
    - They are loaded deep-frozen, so agents can read them but not change them in memory.
    - Changing the file is a person's job; the deny rule and CODEOWNERS lines for that are printed in the add-on report.
11. **Effort per role** is compared on the replay provider (`compareEffort`).
12. **Saturated cases** (every configuration passes every run) are listed by `saturatedCases`. A person retires them with `wf.retire_eval_case` (`wf_human` only, a reason is required, WF114). Retired cases are no longer run.

## Not done, deliberately
- **No distributed lock service.** Postgres row locks and leases are enough for one database.
- **The fold test is not a gate.**
- **The Anthropic adapter does not send `effort` yet.** It is fingerprinted in replay only. This is on the M1 checklist.

## Tests
- `test/db/ownership.test.ts`: 10 fake agents, 40 leads, 2 clients, and one stalled owner. Every lead is completed exactly once, and the stalled owner's late write is refused. The database refusals are tested too.
- `test/unit/lane.test.ts`.
- `test/db/lean-concurrency.test.ts`, including a race across objectives.
- `test/unit/fold.test.ts`, `test/unit/evals.test.ts`, `test/db/eval-retire.test.ts`, `domains/shopify-bi/test/unit/golden.test.ts`.
- Mutants caught: 11 in A, 11 in D and 15 in F (see `docs/milestones/addon-report.md`).
