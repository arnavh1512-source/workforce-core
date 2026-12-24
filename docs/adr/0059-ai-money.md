# ADR-0059: The AI money page: what a company's key was spent on, job by job, and what is left

**Status:** Implemented with made-up data only (2026-12-24). No real model has been called, so no figure has been compared with an Anthropic bill. Code: migration 0051_ai_money, `src/workspace/money-*.ts`, the runner's metering in `runner.ts`. On ADR-0045, ADR-0055 and ADR-0057.

## Context
The owner asked that companies can see how much they have spent with their key, how much is left and on what work it went. Anthropic gives no balance to an ordinary key; its cost reports need an admin key, which we do not ask for (docs read 2026-12-24, not re-read while building: no network).

## Decisions
1. **One line per usage record.** A trigger on `wf.usage_records` writes a line for every record of a company with a site, in whole millionths of a dollar (rounded up), with the cost as worked out that day. A new price never changes an old line. The runner puts the job into the record's correlation id, so record and line are one transaction. A second settlement of one reservation is not recorded, here or against the limit. A record with no job is shown as **not matched**, with its amount.
2. **Unknown usage is counted at its worst case and marked "at most".** Only an explicit refusal (rate limit, overload, key, bad request, billing) releases a reservation. A time-out, a cut connection, a cancelled or unreadable reply, a reply from a model with no price, and a runner that dies in a call are all counted. This changes `runAgent` for every meter that can record it; only the runner's can.
3. **Test runs** (real AI off) are recorded at no cost, shown apart, and in no sum.
4. **Two "left" figures, never mixed.** (a) The month's limit: the figure the database enforces (ADR-0045), month in UTC. A company admin may set a lower limit, never a higher one than the owner's (or the default 100 USD). (b) The credit at Anthropic: only from what an admin typed, either "I loaded $x on a date" or "the Console shows $x left now", less what was measured since, always called "about". With no entry, no figure. A later entry replaces the earlier one; each can be undone. The table has a provider column, so a second provider keeps its own "left".
5. **Rupees** only at a rate an admin typed, shown with its date. No rate is looked up.
6. **Who sees what, in the database.** Admins: everything of their company. Staff: the jobs of departments they may open, with no company total, limit or credit. A job whose result is for admins only is not named to others. The owner: each company's limit and percent used (and, as before, whether the key works).
7. **Before and after.** "Ask for work" shows the average of the company's last 20 real finished jobs of that department, once there are 5; before that our estimate from `docs/costs.md`, said to be one. A result shows its job's cost.
8. **Warnings** to admins at 50, 80 and 100 percent, once per level, month and limit; and once per credit entry when what is left is below 2 USD or an average week (last four weeks).
9. **At the limit, jobs wait.** A job the limit refuses after money has gone this month goes back to the queue without using a try, and no further job of the company starts until the limit or the month changes. A job refused when nothing has been spent is too big on its own and fails, as before.
10. Error codes WF285 to WF287.

## Limits
- Use of the key outside this app is not counted. Calls a console run makes under the same company id are counted as "not matched", though another key paid for them.
- A job that waits and runs again pays again for what it had done (Finance and Reports start over).
- A job's month is the month of its calls (UTC); a job over midnight on the 1st appears in both.
- A record settled after its reservation was already counted as lost is not added: the worst case stands.
- The job list holds 2,000 jobs a month.
- The owner's Costs page (ADR-0045) still shows dollar amounts per company and per run, for closed companies too. Not changed here: it is in a protected file.

## Tests
`test/db/workspace-money.test.ts`, `apps/test/db/workspace-money-http.test.ts`, the operator case in `workspace-operator.test.ts`, the function and route tables of `workspace.test.ts` and `workspace-http.test.ts`.
