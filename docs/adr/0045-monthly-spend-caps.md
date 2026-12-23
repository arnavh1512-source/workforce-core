# ADR-0045: a monthly spending cap per client that works

Status: Implemented (2026-12-23), with fakes only. The default amount and the time limits are proposals.

## Context
The engine had a task cap and a monthly cap behind the `spend_caps` gate (ADR-0028), but no running program passed them in. The Sales, Inbound and Diagnosis pipelines recorded no usage at all. Each company will use its own API key, so a runaway would run up a client's bill.

## Decision

### Per task
The engine applies `defaultTaskCap` (4 times `normalRunUsd`) unless it is given something else. No program has to switch it on.

### Per client per month (migration 0038)
- The cap is in the database (`wf.project_spend_caps`), in USD, per calendar month in UTC.
- Only a person sets it: `wf.set_project_spend_cap` (role `wf_human`), with a reason, a name and an audit row. The console's Costs page shows used, held and cap per company and changes it.
- **Proposed default when none is set: 100 USD.** `docs/costs.md` estimates 15 to 60 USD a month for one company, so this leaves room for a heavy month and still ends a runaway. The owner should choose.
- Every model call of the engine, planner, verifier and the three pipelines takes one path (`src/quality/spend.ts`): the worst case of the call is reserved under a per-client lock, then settled to the real cost, which is also what records the usage. So calls in parallel cannot pass the cap together.
- A reservation that is never settled (a crash) expires after the agent's time limit plus 2 minutes. A settle that comes late still records the money.
- At 80% of the cap a warning is recorded once per month and amount.
- If the cap cannot be checked, the call is not made.

### Observe and enforce
The gate `spend_caps` is unchanged and starts in **observe: nothing is stopped**, and what would have been is recorded. Only a person promotes it. In enforce:
- an engine task waits for a person (`BLOCKED`, `spend_cap`) and keeps its checkpoint; raising the cap makes it ready again;
- a refused verifier leaves the work in review without a verdict until the cap is raised or the month changes;
- a refused planner leaves the objective as it is;
- Sales returns `spend_cap` for the lead, Inbound hands the conversation to a person with the reason, Diagnosis ends the run as failed with the reason.

Tasks are released only by a cap higher than the one before. In a new month, or after the gate goes back to observe, a person retries the blocked task.

### sales-scorer and sales-auditor
No change. They make no model call: the pipeline runs their one tool directly (a test asserts zero model runs). Their `maxCostUsd` of 0.001 is below the worst case of one Haiku call, so if one were ever given to a model by mistake it would be refused before the first call.

### Time limits
A run's limit now covers one full reply at the pace the provider adapter allows for (25 ms per token) plus the retry of a cut-off reply with doubled room:

| Agents | Reply room (tokens) | Limit before | Limit now |
|---|---|---|---|
| planner, worker, BI report and review pack, diagnosis (all five) | 8,000 then 16,000 | 120 to 300 s | 600 s |
| sales drafter, reviewer, follow-up planner | 4,000 then 8,000 | 120 s | 300 s |
| inbound responder | 1,024 then 2,048 | 60 s | 90 s |

The changed definitions have their version raised. It is a limit for one retry, not for every turn of a long run.

What a worker holds now lasts as long as the runs it covers, so **a worker that crashes leaves its work waiting longer**:

| Held | Before | Now |
|---|---|---|
| A diagnosis run (renewed between steps) | 15 min | 45 min |
| A sales lead (research, two drafts, two reviews) | 5 min | 23 min |
| A sales follow-up | 2 min | 6 min |
| An inbound conversation | 1 min | 2 min |

Renewing between the steps of a lead would shorten this; it is not built. The orchestrator's review limit is now at least the verifier's time limit plus 30 s. Engine task leases are unchanged: the heartbeat renews them.

## Limits
- A call that is aborted or times out is not recorded, though the provider may bill it. A reply from a model with no price is audited but not counted. Both as before.
- Sales and Diagnosis have no checkpoint: after a cap is raised, a Diagnosis run starts again and a sales lead redoes its drafting, so calls already made are paid for again. A lead can end up with an extra draft version. Nothing is sent.
- The offline comparison and eval commands call providers directly and are not a client's work, so they are not counted.
- The reservation is the worst case, so a cap close to used up refuses a call that would probably have fitted.
- This is not a substitute for a spending limit in each Anthropic account.

## Two related changes
- **BI customer references** (`domains/shopify-bi`) are keyed hashes, with the key code shared with Sales (`src/core/keyed-hash.ts`). Set `WF_BI_CUSTOMER_KEY`; without it an export with customer ids is refused. References stored earlier are unkeyed (no `k` after the client id) and stay in the append-only document versions: uploading the export again replaces what is read, not what is kept. Only the database owner can remove the old versions.
- **Refused logins** need no sign-in, so they are not one audit row each. The first of a kind from an address is written at once; the rest of a 15 minute window become one `..._summary` row with the count, the times and how many named the right account. Beyond 200 addresses the rest share a row with a sample of 20. The counts are in memory: a crash loses them, never the first row.
