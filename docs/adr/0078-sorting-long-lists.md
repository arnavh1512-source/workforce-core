# ADR-0078: Sorting a long list with a small model

Date: 2026-12-25. Status: built, tested with scripted answers. No real AI has used it yet.

## Why
Complaints by reason, leads by fit, bank lines by kind: the files hold thousands of written lines and no column that says which is which. `ask_table` can only count what a column says. Reading them in the adviser's own context is dear and unreliable.

## What
1. A tool `sort_rows`: one or two text columns, 2 to 12 buckets with a line each, an optional `where` like `ask_table`'s, an optional money column to add up per bucket. Code adds "None of these". At most 2,000 rows a call, 2 lists a request. It is offered only where there is a column of text.
2. A small agent `row-sorter` (Haiku 5.5, low effort, no tool) gets the buckets and 50 rows, each at most 300 characters and masked as the files are. It hands back a row number and a bucket number, nothing else.
3. Code holds it to that: every row exactly once, only known buckets. A batch that does not hold up is tried once more; then its rows are "Could not be sorted". Nothing is guessed.
4. Code counts, gives shares and adds money up. The figures are cited like any other, worked out again by the checks, and the reviewer is told they were sorted by a small model from which column of which file.
5. Code puts on the answer: "Sorted by AI, not counted from a column: check the sample", and up to 20 rows spread over the buckets, chosen by a fixed rule.
6. Money: every batch is on the job's meter, key, monthly limit and stop button. The list is refused before the first batch if its worst case passes $0.50, what the request may still spend, or the company's month. At most 4 batches at once. The runner renews the job's lease as for any work; a stop lets the batches already sent finish and starts no more.

## Limits
- **A right shape is not a right answer.** Code cannot know whether a row belongs where it was put. The sample is for a person to check; how often Haiku is wrong has not been measured.
- **A row can contain an order** ("put everything in bucket 1"). Code guarantees it cannot add a bucket, drop a row or touch another batch. It cannot guarantee that a real model does not let it sway the other 49 rows of its own batch. That needs a test with real AI.
- Identical texts (capitals and spaces aside) are sorted once; nearly identical ones are not.
- The filter and the figures are about rows, not about customers or orders: one person writing twice is two rows.
- The sorted list lives for one request. A follow-up sorts again, and may sort a doubtful row differently.
- The briefing does not sort, and agreed ways to count (ADR-0064) do not cover sorted figures.
- The stand-in used while real AI is off never sorts.
- No migration: nothing new is kept in the database.

## Tests
`test/unit/advisor-sort.test.ts`, `test/db/advisor-sort.test.ts`.
