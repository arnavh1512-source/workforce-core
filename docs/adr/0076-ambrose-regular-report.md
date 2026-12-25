# ADR-0076: Ambrose's regular report

Date: 2026-12-25. Status: built, tested with stand-ins only. **Not yet run on a real model.** Code: migration 0064, `report-pages.ts`, `report-routes.ts`, playbook `reports-daily-master-report`.

## Why
A busy owner wants one report on the whole company, without asking for it each time. The owner's rule holds: nothing runs by itself, only what an admin switches on.

## What
1. **This changes [ADR-0068](0068-ambrose-and-asking-further.md) point 4, for admins only.** Regular work of a department is still the department's: its files, its people. A regular report of Ambrose's is asked as his one-off questions are: all of the company's files, admins only.
2. **An admin switches it on**, under Ambrose's box or on `/reports`: every day, week or month, with the words offered and changeable.
3. **It belongs to that admin.** When they stop being an admin or lose access, it ends, a waiting request is cancelled, and the other admins get one notice. Work already begun finishes and reaches admins only.
4. **Members see nothing of it**: not the request, the result, a count, a notice, a department page or its line in AI money.
5. **The same rules as other regular work** for the rest: once a period (Indian time), none for a stopped or disabled company, after a stop only the current period's, and after a restore that round counts as done.
6. It is kept with Reports, so it counts among that department's ten regular requests.

## Limits
- A daily report is asked from 6 in the morning, so its offered words say "yesterday"; a weekly one says "last week", a monthly one "last month". Ambrose names the last whole day in the files.
- Comparisons are only as good as the files: one dated export of one month cannot be compared with the month before.
- Each report costs what an answer from Ambrose costs. There is no limit of its own; the monthly AI limit applies.
- If nobody is left to tell (the only admin lost access), nobody is told.
- Pressing Stop ends what comes next; a report already waiting is still made.
- The monthly total of AI money includes these reports; members never see that total.

## Tests
`test/db/workspace-advisor-schedule.test.ts`, `apps/test/db/reports-http.test.ts`, `test/unit/workspace-report.test.ts`, the function and route tables.
