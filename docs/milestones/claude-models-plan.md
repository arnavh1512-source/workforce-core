# Using Claude Opus 5.6 and the current models here

**Status:** the code changes are built with fakes only ([ADR-0037](../adr/0037-current-claude-models.md)). The owner has since chosen a model for each agent (the table below, and [costs.md](../costs.md) for prices, caps and who pays). Nothing here has been run against a real model, and M1 (the first real calls) is still on hold. Read on 2026-12-22 from platform.claude.com and claude.dev; links at the end.

## Models and prices (US dollars per million tokens)
| Model | Input | Output | Cache read | 5-minute cache write | Batch in / out |
|---|---|---|---|---|---|
| `claude-haiku-5-5`, prompt up to 100K tokens | 0.10 | 0.50 | 0.01 | 0.125 | 0.05 / 0.25 |
| `claude-haiku-5-5`, prompt over 100K tokens | 0.50 | 2.50 | 0.05 | 0.625 | 0.25 / 1.25 |
| `claude-sonnet-5-6` | 2 | 10 | 0.10 | 2.50 | 1 / 5 |
| `claude-opus-5-6` | 4 | 20 | 0.20 | 5 | 2 / 10 |

Opus 5.6 costs **40 times** as much per token as Haiku 5.5 on short prompts. So use it where a wrong judgement is expensive, not everywhere.

## Which agent should use which model
The owner's choice (2026-12-22). It is not measured: the comparison below still has to show it is worth the money.

| Work | Model | Why |
|---|---|---|
| Reading files, masking, arithmetic, the checks | No model | Code already does it exactly |
| Sales auditor, scorer and researcher; inbound responder; BI alert, quality, publish and test-report agents | Haiku 5.5 | Short, high volume, easy to check |
| Core worker; diagnosis analysts and consolidator; sales drafter, reviewer and follow-up planner; BI report and review-pack agents | Sonnet 5.6, `medium` | Mid-level work, still checked by code |
| Core planner and verifier; diagnosis challenger, verifier and synthesiser | **Opus 5.6, `medium`** | Few calls, and a wrong verdict or plan costs the most |

The core verifier's definition is owner-protected and stays on Haiku until the owner changes it.

Change effort before changing model. Retest effort for each model, because the levels do not carry over.

## What had to change in the code first (done, ADR-0037)
As found before the change:
1. **Effort is never sent.** Agent definitions can set `effort`, but `src/providers/anthropic.ts` drops it. Send it as `output_config.effort`. We allow `low` to `high`; the models also take `xhigh` and `max`.
2. **No caching.** The adapter never asks for it, so each turn pays full price for the whole conversation. Add `cache_control: { type: "ephemeral" }`. Example: a repeated 20,000-token prompt on Opus costs $0.08 uncached and $0.004 from cache, after one $0.10 write. The minimum is 512 tokens.
3. **The spend cap must count cache writes.** `worstCase` uses the input price, but a cache write costs 1.25 times that. With caching on, the cap could be exceeded unless this is fixed in the same change.
4. **Prices.** Only Haiku is in the price table, and an unpriced model is refused. Add Opus 5.6 and Sonnet 5.6.
5. **The cost estimate is too cautious for Opus.** It counts one token per byte. A 40 KB request with 4,096 output tokens is estimated at about $0.24, so a $0.25 run cap would allow one call. Use the free token-counting endpoint, and set caps per tier.
6. **New stop reason.** With strict tools, a 5.6 model can stop with `schema_enforcement_failed`. We would treat it as "other" and still process the tool calls. It must run no tool and ask again.
7. **Room to think.** Thinking counts towards the output limit and cannot be turned off on Opus 5.6. Our limits of 1,024 to 4,096 tokens per call may cut replies off. Raise them, and retry a cut-off reply instead of failing.
8. **SDK.** The installed `@anthropic-ai/sdk` 1.22.0 does not list the new stop reason in its types. Check the changelog, then upgrade.

**Already right:** thinking blocks go back unchanged, the runtime only adds to the conversation, and it uses `tool_choice: auto`. The 5.6 models reject forced tool choice and edited history. Still to confirm: a run resumed after a crash must send exactly the same system prompt and tools.

## Worth adding after that
- **Strict tools** (`strict: true`), for fewer badly formed calls. Our schemas need changes: limits such as `minimum` and long `minItems` are refused, so our own validation must stay.
- **Batch, at half price,** for evals. Weekly reports could use it only if each agent finished in one request; ours take several turns.
- **Fewer repeated checks.** In a small test, claude.dev found that a reviewer on every step raised cost 89% with no accuracy gain. Our code checks are cheap, so keep them. Test whether the challenger earns its cost.
- **Shorter prompts.** Remove "be careful" wording and scripted reasoning. Keep rules that say when they apply and why.

**Not recommended now:** Managed Agents (our database permissions, leases and approvals would need rebuilding around it), Fable 5.2 (twice the price of Opus 5.6; for very long unattended work), fast mode, and server-side web tools (outside text would bypass our own fetch rules).

## Before any client data goes to Opus 5.6
**Opus 5.6 needs 30-day data retention at Anthropic.** Sonnet 5.6 does not. For bank and customer files, the owner's consent must say this, or the diagnosis judges should use Sonnet 5.6.

## Order of work
1. Done: items 1 to 8 above, built and tested with fakes. The per-call limits were raised later, for the Sonnet and Opus agents only ([costs.md](../costs.md)); a cut-off reply is also asked for again with more room.
2. The owner lifts the M1 hold, sets a spending limit, and adds a key through the secure form.
3. Run the 12 golden diagnosis businesses 3 times each: all Haiku, then the mix above, then all Opus. Record pass rate and **cost per finished report**. The runner is built and tested with fakes, and also covers all Sonnet: see [model-comparison.md](../quality/model-comparison.md). Expect about $90 for all four (an estimate).
4. Keep the mix only if it beats every single-model option.

## Sources
- [Pricing](https://platform.claude.com/docs/en/about-claude/pricing), [models](https://platform.claude.com/docs/en/about-claude/models/overview), [effort](https://platform.claude.com/docs/en/build-with-claude/effort), [prompt caching](https://platform.claude.com/docs/en/build-with-claude/prompt-caching), [structured outputs](https://platform.claude.com/docs/en/build-with-claude/structured-outputs) and its [schema rules](https://platform.claude.com/docs/en/build-with-claude/structured-outputs/schema-rules)
- claude.dev: [Getting the most out of Opus 5.6](https://claude.dev/blog/getting-the-most-out-of-opus-5-6/), [Unhobbling agent harnesses](https://claude.dev/blog/unhobbling-agent-harnesses/), [Which Claude model](https://claude.dev/blog/which-claude-model-should-you-build-with/) (written for Opus 5.5), [Multi-agent teams](https://claude.dev/blog/safely-scaling-multi-agent-teams-with-fable-5-2/)
- Breaking changes, the retention rule and token counting: Anthropic's Claude API migration guide, as bundled with Claude Code
