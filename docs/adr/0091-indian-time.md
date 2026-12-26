# ADR-0091: India's time everywhere

Date: 2026-12-26. Status: built, tried with made-up data only; no real AI. Code: migration 0073_india_time, `src/core/india.ts`.

## Context
The owner: "use Indian times in the software". The buyers are in India. Times were printed in UTC, and the month of the AI limit, a day's questions and several dates turned at 05:30 in the morning.

## What
1. **Every time a person reads is India's** (Asia/Kolkata), on a 24-hour clock: "26 Dec 2026, 13:16". Security notices add "(India time)". A help message carries "2026-12-26 13:16 IST".
2. **Every day, week and month the software counts starts at midnight in India**: the monthly AI limit and every page that shows spend, a day's questions and "later", how long a price holds, how long a client's files are kept, a playbook's review date, the operator's cost and cache pages, and the light of a company's town.
3. **The month is worked out in one place**, `wf._month_of`, which `wf._month_start` calls, so the limit and the pages cannot disagree.

## Not changed
- Stored times stay instants. Stored text (old notices, old help messages) stays as written.
- Ids, backup file names and audit data stay in UTC. So do plain dates, which have no zone.
- A time zone chosen for one client (sales sending hours, Shopify reports) is that client's and stays.
- The desktop crawler (`apps/crawler`) follows its own computer's clock.

## When 0073 is applied
The current month then starts five and a half hours earlier. A warning already sent this month may be sent once more, and a job that was waiting for the limit is tried once and waits again: the limit itself is checked as before.
