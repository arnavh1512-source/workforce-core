# ADR-0019: M2 and M3 infrastructure built without real-model validation

**Status:** Accepted (2026-12-17). M1 is paused at the user's request; no API key has been requested.

## Decision
M2 (durable queue, orchestrator, basic acceptance checks) and the infrastructure half of M3 (parallel workers, recovery, invariant and chaos tests) are built and tested with **scripted fake agents**. These are deterministic `ModelProvider` implementations (`live: false`) that make no model calls. They drive the same generic runtime, tool gateway and queue that real models will use.

Real-model work (M1, benchmarks, verifier quality) stays blocked until a key is supplied.

## What this does and does not show
- It shows that the queue, state machine, fencing, recovery, cancellation, propagation and orchestration behave correctly *given* agents that behave as scripted, including scripted misbehaviour (invalid output, partial work, provider failures, hangs, crashes).
- It does **not** show that real models produce the structured outputs, tool arguments or plans the infrastructure assumes, how fast or how costly they are, or whether verification catches real errors. No test result from fake agents is a benchmark, and none will be reported as one.

## Assumptions M1 must test
| # | Assumption the infrastructure relies on | How M1 tests it |
|---|---|---|
| A1 | **Structured output reliability:** agents end by calling `submit_result` with schema-valid output, within the bounded re-ask budget (default 2). | Rate of first-try valid submissions and of re-ask exhaustion, per definition, on recorded runs. |
| A2 | **Tool-argument stability:** after a crash, resuming from the checkpointed transcript re-issues the same tool call with identical arguments, so the ledger's operation key and argument hash match. A mismatch is refused (`WF080`). | Resume tests on recorded transcripts; count argument-hash mismatches. |
| A3 | **Plans fit the allowed patterns:** planners emit direct, sequential or fan-out+synthesis graphs, with executable acceptance checks where possible. Plans with only text criteria complete as `policy_pass`, never "verified". | Share of planner outputs accepted by plan validation, and share of criteria that are executable. |
| A4 | **Latency:** per-call latency fits the lease/heartbeat timing (default lease 30 s, heartbeat every 10 s, which the heartbeat timer keeps alive during long calls) and the per-definition `timeoutMs`. | Measured call latency distribution against those settings. |
| A5 | **Cost:** the spend guard's worst-case pre-call estimate (input bytes as an upper bound on input tokens, plus `maxOutputTokensPerCall`) bounds real cost. Recorded cost matches Anthropic's billing. | Compare the guard's estimates and recorded costs with `usage` and the Console. |
| A6 | **Budget visibility helps:** showing agents their token and cost budget each turn keeps them inside it. | Count runs that end with `budget_exhausted`. |
| A7 | **Thinking blocks are carried correctly** (see below). | Multi-turn tool runs on Haiku 5.5 with thinking blocks passed back unchanged. |

## Facts verified from Anthropic's official docs (fetched 2026-12-17), for M1
Sources: `platform.claude.com/docs/en/about-claude/pricing` and `.../models/overview`.
- **Model:** `claude-haiku-5-5`, 1M context, 128K max output, default effort `medium`.
- **Prices per million tokens, prompts up to 100,000 tokens:** input $0.10, output $0.50, 5-minute cache write $0.125, 1-hour cache write $0.20, cache hit $0.01. Over 100,000 tokens: $0.50 / $2.50 / $0.625 / $1.00 / $0.05. The threshold counts all input tokens, including cache reads and writes.
- **Tool use:** adds 286 system-prompt input tokens with `tool_choice: auto` (406 with `any` or `tool`).
- **Behaviour M1 must handle:**
  - Thinking is on by default, so responses can start with `thinking` blocks whose text is empty and which carry a signature. They must be passed back unchanged with tool results.
  - Implemented before M1 (with no real calls): thinking blocks become opaque parts and are sent back unchanged. Other unknown block types still fail closed. Behaviour against the real API is still to be confirmed in M1.
  - Thinking counts toward `max_tokens`.
  - Forced `tool_choice` skips thinking, so use `auto`.
  - Non-default `temperature`/`top_p`/`top_k` and assistant prefill return 400; the runtime sends none of them.
