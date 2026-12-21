# First provider run rehearsal

This procedure covers synthetic inputs only. Completing it gives no authorization to contact a provider or spend money.

## Offline checks

1. Use the locked install and an isolated local PostgreSQL 16 cluster reserved for tests. Install the Playwright Chromium headless shell and its platform libraries for the console test. The database suite creates and drops test databases and roles.
2. Run `pnpm typecheck` followed by `pnpm test` three times. Record the commit, tool versions, exit codes, any failing assertion and the seed for a property test. A successful retry does not erase a failure.
3. Run `pnpm evals:run`, `pnpm bi:evals`, `pnpm inbound:evals` and `pnpm allocator:sim`. Review missed bad examples, false alarms, throttling and waiting times separately. The scripted effort comparison cannot predict real latency, spend or accuracy.
4. Apply migrations in sequence, including 0030 and 0031. Verify the rollback tests and the worker and orchestrator grants. Deploy the database changes before workers use fenced usage audits. Stop affected workers before rolling back those functions.
5. Drain older in-flight tasks before switching workers where possible. A legacy assistant turn without a stored stop reason can only be classified by the presence of tool calls. Its original refusal or truncation cannot be reconstructed.

## Decision before any paid trial

Keep live trials blocked until the owner explicitly approves a model, a total budget and a reporting window. Verify the rate table, date, units and eligibility of dated model names against the actual agreement. A dated name can inherit its requested model's price if it has no separate entry. Never assume identical pricing without checking. An observed spend gate only logs. Confirm enforcement and test a denied request with fakes first.

For a separately approved trial, use one isolated objective with synthetic data, one worker and no outbound actions. Start with a single known-answer case. Record the definition and prompt versions, requested and returned model, provider request ID, effort, stop reason, input, output, cache usage, calculated cost and independently verified expected answer. Reconcile the provider charge before scheduling another case. Stop on unexpected model identity, missing price, ambiguous usage, a price discrepancy, failure of a deterministic check or exhaustion of the approved budget. Review `unpriced_provider_usage` events separately. They do not add to recorded dollar spend.

Only real responses collected by the approved recording adapter qualify as recorded cassettes. Keep synthetic fixtures labelled as such. Complete the [M1 checklist](../milestones/m1-checklist.md) before expanding to more agents.
