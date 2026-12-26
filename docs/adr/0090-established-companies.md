# ADR-0090: made for established companies

Date: 2026-12-26. Status: built, tried with made-up data only; no real AI. Code: migration 0072_established, `src/workspace/{business-kinds,practice,demo-books,demo-day,demo-files}.ts`. Decision 57 of the product plan. Changes the kinds of ADR-0075 and the practice files of ADR-0061.

## Context
The owner: "We are not targeting cafes and clinics any more". The first buyers are Indian companies of perhaps 50 to 1,000 people with several departments, a finance head, a sales head, accounting or ERP software and much money in receivables.

## What
1. **Ten kinds of established business**, each with five first files (where they are found) and three questions for five to seven departments, as their head would ask. The nine older kinds keep their names for companies that chose them, are not offered again, and those companies see the general questions until an admin chooses anew.
2. **Practice files** look like such a company's: a debtors ledger of forty invoices, open quotations, a dispatch log, a service call. Each answer is added up from its file by code.
3. **The demo** is a made-up pump and valve maker with a finished working day. Its answers are prepared by code from its own files and marked as made without AI.
4. **For companies with much work**, three database functions were rewritten to give the same answers faster, after measuring (below).

## Measured (made-up data: 1,000 people, 5,000 files in one department, 50,000 requests and answers, 50,000 changes; one small machine, one reader at a time)

| Page or step | Before | After |
|---|---|---|
| Home | 10.5 s | 0.8 s |
| A department | 4.5 s | 0.4 s |
| What it was worth | refused after 14 s | 0.5 s |
| The owner's companies, and a company's page | refused after 30 s (the question behind them took 69 s and 83 s) | 0.8 s and 1.1 s |
| People (1,000) | 5.7 s | 0.6 s, but one page of 3 MB |
| Excel of 100,000 rows | refused whole ("too large") | unchanged |
| Excel of 50,000 rows | first 49,996 read, and it says so | unchanged |
| CSV of 100,000 rows (5 MB) | read in 1.4 s | unchanged |

## Not done yet
- **An Excel sheet over 20 MB inside is refused** (about 55,000 rows of six columns, fewer with more). The limit protects the server's memory. Say CSV; reading a large sheet piece by piece is a few days' work, and a plain message in place of the technical one a few hours.
- **An agent reads the newest 100 files of what it may read, 40 MB together**, and the answer does not say that older ones were left out. Saying so is half a day; choosing files by the question is several days.
- **People** is one long page: pages and a search are half a day. People are invited one at a time: adding many from a sheet is one to two days.
- Every page still counts all of the company's answers once for the number beside Outcome: a kept count is a day, and is needed well past 50,000.
- Not measured: many people at once, and the agents with real AI on files of this size.

## Limits of the rest
- Menu paths are named for Tally Prime only; other software is described in words. None was tried against a real installation.
- The questions have not been put to any department head.
- Practice exists for four departments, as before.
