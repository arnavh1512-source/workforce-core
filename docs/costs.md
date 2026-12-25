# What the AI costs

Prices are facts, read from Anthropic on 2026-12-22. What is measured and what is a guess is said each time.

## Who pays
- **Each company uses its own Anthropic key and pays Anthropic directly.** There is no fallback to your key or another company's.
- **You charge the company for the software only.** You pay for your own tests.
- **Each company sees what it spent** on its **AI money** page, request by request, and what is left of its limit ([ADR-0059](adr/0059-ai-money.md)). You see its limit and the percentage only.

## Which model does the work
A small agent reads each request once and says how hard it is; code picks the model ([ADR-0067](adr/0067-the-model-that-fits.md)).

| The request | Model | Cost of one request |
|---|---|---|
| Quick | Haiku 5.5 | **Measured once: about $0.02,** the second reader on Sonnet included |
| Normal | Sonnet 5.6 | **Measured: $0.24 on average,** $0.06 to $0.53 (33 runs, 2026-12-24) |
| Hard | Opus 5.6 | Not measured. Its prices are twice Sonnet's |

- Judging the size costs well under a cent (a guess).
- **The briefing:** the first request, and the first after files change, also goes through all files once. Measured once, with two small files: $0.17. Guess for a full set: about $0.35. It is then shared by every answer for up to a week.
- **Opus 5.6 needs 30-day data retention** on the company's own Anthropic account. Without it, Sonnet does the hard work.
- A company that asks 20 normal questions a week would pay about **$20 a month** (20 × 4.3 × $0.24, without the briefing).

## Sorting a long list
The adviser can have Haiku 5.5 sort written texts into buckets ([ADR-0078](adr/0078-sorting-long-lists.md)). **Not measured; worked out from the prices below,** 50 rows a batch, on top of the request's own cost.

| Rows | Short texts (about 80 characters) | Long texts (300 characters) | Most the price guard would hold, long texts |
|---|---|---|---|
| 1,000 (20 batches) | about $0.015 | about $0.026 | $0.09 English, $0.17 Hindi |
| 2,000 (40 batches) | about $0.03 | about $0.05 | $0.18 English, $0.34 Hindi |

The first two columns assume 2,500 tokens in and 1,000 out a batch (short), 5,500 and 1,500 (long), thinking included; both are guesses. A batch tried once more is paid twice. One list may never cost more than $0.50. Identical texts are sorted once, so a list that repeats itself costs less.

## Price per million tokens (US dollars)
A token is roughly three quarters of a word. Output includes the model's thinking.

| Model | Input | Output | Read from cache | Write to cache |
|---|---|---|---|---|
| Haiku 5.5 (prompt up to 100K) | 0.10 | 0.50 | 0.01 | 0.125 |
| Haiku 5.5 (longer prompt) | 0.50 | 2.50 | 0.05 | 0.625 |
| Sonnet 5.6 | 2 | 10 | 0.10 | 2.50 |
| Opus 5.6 | 4 | 20 | 0.20 | 5 |

## The limits that stop a surprise bill
| Limit | What it stops | Today |
|---|---|---|
| Per reply | One reply that never ends | Enforced |
| Per run | An agent's own limit (below). A call is refused if its worst case could pass it | Enforced |
| Per company and month | Every call together. 100 dollars unless a person sets another; the company's admin may set a lower one | **Only warns** until you enforce the gate `spend_caps`. Real AI on the site refuses to start before that |

Also set a spending limit in each Anthropic account: it is the one barrier outside this software.

| Agent | Model | Normal run | Stops at |
|---|---|---|---|
| Department agent, each round | the one that fits | $0.35 | $1.50; hard work $3.00 |
| Briefing | Sonnet | $0.35 | $1.50 |
| Second reader of each draft | Sonnet | $0.06 | $0.40 |
| Judging the size | Haiku | under $0.01 | $0.02 |
| Sorting, each batch of 50 rows | Haiku | under $0.01 | $0.02; one list $0.50 |
| Shop report, monthly pack (your console) | Sonnet | $0.25, $0.30 | $1.00 |
| Planner, worker (the engine) | Opus, Sonnet | $0.12, $0.15 | $0.75 |

A normal run is a guess in `src/quality/cost-estimate.ts`, and `test/unit/model-tiers.test.ts` checks that every limit leaves room for it. An answer may go back for correction at most twice.
