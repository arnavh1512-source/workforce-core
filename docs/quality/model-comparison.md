# Comparing Claude models on the business diagnosis

This answers step 3 of [claude-models-plan.md](../milestones/claude-models-plan.md): which model should each diagnosis agent use? It runs the 12 synthetic golden businesses at least 3 times on each mix of models.

**Status:** built and tested with fakes only. No real model has been called, so there are no results yet. Real calls are switched off in code while M1 is on hold.

## The mixes
| Name | Analyst, consolidator | Challenger, verifier, synthesiser |
|---|---|---|
| `all-haiku` | Haiku 5.5, medium | Haiku 5.5, medium |
| `plan-mix` | Haiku 5.5, high | Opus 5.6, medium |
| `all-opus` | Opus 5.6, medium | Opus 5.6, medium |
| `all-sonnet` | Sonnet 5.6, medium | Sonnet 5.6, medium |

They are data, in `domains/diagnosis/src/evals/mixes.ts`. A mix applies to one run. The definitions themselves use the owner's choice ([costs.md](../costs.md)): analysts and consolidator on Sonnet 5.6, challenger, verifier and synthesiser on Opus 5.6. `plan-mix`, with Haiku reading, is kept as a cheaper option to test against it.

## Free commands (no network, no key)
```bash
pnpm diagnosis:compare                            # dry run with scripted agents
pnpm diagnosis:compare -- --estimate              # only what a real run would cost
pnpm diagnosis:compare -- --mixes all-haiku,plan-mix --runs 5
pnpm diagnosis:compare -- --write                 # also save the report here, as Markdown and JSON
```
Dry-run reports say "fakes: not a benchmark" and never name a winner. The scripted agents answer the same way whatever model they are given.

## What a real run would cost
Estimated on 2026-12-22 for 36 business runs per mix, with `--agent-cap-usd 0.60`:

| Mix | Expected per business | Expected total | Worst case |
|---|---|---|---|
| `all-haiku` | $0.04 | $1.27 | $216 |
| `plan-mix` | $0.43 | $15.60 | $216 |
| `all-opus` | $1.38 | $49.84 | $216 |
| `all-sonnet` | $0.69 | $24.92 | $216 |
| **All four** | | **$91.64** | **$864** |

- **Expected** is a guess, not a measurement. The prompt sizes are real, but thinking, extra turns, bytes per token and retries are assumed. The list is in `ASSUMPTIONS` in `evals/estimate.ts` and is printed with every estimate.
- **Worst case** is every possible agent run using its whole cost cap. The total cap stops the comparison long before that.

**The cap per agent.** Each definition's cap now suits its own model ($0.60 to $1.00), which is enough for every mix. `--agent-cap-usd` gives every mix the same cap, which makes the comparison fair. Below about $0.50, Opus analysts would be stopped before they finish, which would look like a bad model.

## A real run (owner only, after the M1 hold is lifted)
1. Connect the real provider in a reviewed change: `LIVE_PROVIDER` in `domains/diagnosis/src/cli/compare.ts`, and the tests that check it is off. The key goes in through the secure form, never in code or chat.
2. Start with `--mixes all-haiku` (about $1.25). Compare its tokens and cost with the estimate, and correct the assumptions.
3. Then run the full comparison:
```bash
pnpm diagnosis:compare -- --live --cap-usd 100 --agent-cap-usd 0.60 \
  --owner-confirmation 'I, the owner, approve up to $100.00 for 144 runs, with up to $0.60 for one agent'
```
Use single quotes, or the shell changes the `$` amounts. The owner types the confirmation; an agent must not. It names both caps and the number of runs (mixes x businesses x runs), so a bigger run needs new words.

A real run is refused, before any call, if:
- the flag, the total cap or the exact confirmation is missing;
- the expected cost is above the total cap;
- the cap per agent would stop a role before it finishes.

**The total cap covers every call of every mix.** A call is made only if its worst possible cost still fits. If not, the comparison stops. A call that fails without reporting its usage counts at its worst cost. Set a spending limit in the Anthropic account too, as a second barrier.

The report is saved after every business, under a new name for each live run.

## Reading the report
- **Cost per finished report** includes what failed runs cost. A finished report can still be wrong, so the cost per correct report is shown beside it.
- **A difference counts** only if it is larger than the spread (highest run minus lowest) of both sides. For pass rate it must also be larger than one business.
- **A mix beats another** if it is really better on pass rate or cost, and not really worse on the other.
- **Keep `plan-mix` only if it beats every single-model option.** If it is more accurate than Haiku but costs more, the report says so and does not call it a win. The owner then decides whether the accuracy is worth the money.
- **No verdict is given** on fakes, on a comparison that stopped early, without all three single-model options, or if our own cost or token limits stopped an agent.

## Limits
- Twelve synthetic businesses and 3 runs can show large differences only.
- An outage at the provider counts as a failed run. Look at "Failures by reason" before trusting a pass rate.
- The dry run cannot test prompt caching, thinking or real speed.
