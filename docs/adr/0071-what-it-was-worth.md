# ADR-0071: What it was worth

Date: 2026-12-24. Status: built, tested with made-up companies.

## Why
The owner wants proof for sales: "this company saved this much time and money". And the companies want to know whether it pays off. A number nobody can stand behind does harm to both: a customer who asks "how do you know?" must get an answer.

## What
1. **People say it, we never estimate.** Under a finished answer: how long would this have taken you, and did it save or bring in money. Money needs an amount and how they know. No AI is asked, so it costs nothing.
2. **Money counts when an admin says it or confirms it.** Time counts when anyone says it.
3. **Only real work:** no practice, nothing made without real AI, nothing that was "not right" or deleted.
4. **The company sees the sums,** by month, with every answer behind them, next to what it paid. Time is never turned into money, and no profit is worked out.
5. **The owner sees nothing by default.** A company admin may share the totals; may, apart from that, let the company be named; and may add a sentence of their own. Shared are sums by month: never a question, an answer, a file, a department or a person. When they stop sharing, it is gone from the owner's page at once.
6. **Ready sentences for sales,** written by code from the numbers, that always say it is the customer who says so, and for how many of the answers. Rounded down. Too few answers: no sentence.
7. **Once a month** the admins get one notice, if at least three real answers arrived.

This replaces decision 26 in part: "money found" is not counted, because finding is not saving.

8. **Deleted for good means all of it:** when a result is erased, what was said about its worth is wiped too, and the reasons of changes prepared with it.

## Limits
- It is what customers told us; nobody checked their books. The page says so.
- What somebody already put into a presentation cannot be called back.
- A company could say too much to be kind. The number of answers behind it and "how do you know" make that visible, not impossible.
- "Sales went up" is not worked out: whether it was because of us cannot be told from the files.

## Tests
`test/db/worth.test.ts`, `apps/test/db/workspace-worth-http.test.ts`, `test/unit/feedback-worth.test.ts`, the function table in `test/db/workspace.test.ts`.
