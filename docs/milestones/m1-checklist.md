# What M1 must still test

M1 (real-provider work) is blocked until an API key is supplied. Everything since M0 was built and tested with scripted fake agents or a fake HTTP Messages API (ADR-0019). This list is what those tests could **not** establish. Each item names the code that relies on it.

## Must change before the first real call
- [x] **Thinking blocks: handled (pre-M1, with no real calls).** The adapter maps `thinking` and `redacted_thinking` to opaque parts (`src/providers/types.ts`) and sends them back unchanged. Checkpoints and cassettes keep them. Altered or foreign parts are refused before sending, and every other unknown block type still fails closed. Tested through the runtime, the real SDK and a fake Messages API that rejects a request dropping a block issued with a returned `tool_use`: a 3-turn tool run, a crash and resume, and a negative control (`test/unit/providers.thinking.test.ts`).
- [ ] **Confirm against the real API:** that blocks come back as this SDK version types them, that the real check matches what the fake enforces (blocks tied to the response, and to the model and conversation), and that summarized thinking (`display: "summarized"`) passes through too if it is ever enabled.
- [ ] **`max_tokens` includes thinking.** `maxOutputTokensPerCall` (planner 2048, worker 4096, verifier 2048) must leave room for thinking. Measure stop reasons on real runs.
- [ ] **Effort.** Decide `output_config.effort` per definition (the model default is `medium`). The runtime sends none today.
- [ ] **Forced tool choice skips thinking.** The runtime uses `tool_choice: auto`. Keep it so.
- [ ] **Record real cassettes** (`RecordingProvider`, provenance `recorded`) for planner, worker and verifier, and pass the replay tests against them (ADR-0002 exit criterion).

## Assumptions to measure (ADR-0019, A1 to A7)
- [ ] **A1 Structured output:** the rate of first-try valid `submit_result`, and of exhausted re-asks (bounded at 2).
- [ ] **A2 Tool-argument stability:** checkpoint resume re-issues identical arguments, so the ledger's argument-hash check (`WF082`) never fires.
- [ ] **A3 Plans:** the share of real planner outputs that pass plan validation (patterns, caps, shared resources), and the share of criteria with executable checks.
- [ ] **A4 Latency** against the lease, heartbeat and timeout defaults (lease 30 s, heartbeat ≤ lease/2, client query deadline 10 s, provider `timeoutMs` 120 s).
- [ ] **A5 Cost:** the spend guard's worst case (request bytes + 1000 overhead, × price) bounds real cost, and recorded cost matches the Console.
- [ ] **A6 Budget visibility:** how often runs end `budget_exhausted` or `turn_limit`.
- [ ] **A7 Thinking blocks** carried correctly (above).

## Classification to confirm against real responses
- [ ] Real error bodies for 429, 529, 500, 401 and 400 classify as the fake-server tests assume. So far they were checked only against SDK-typed synthesized bodies.
- [ ] The `retry-after` header format on real 429s.
- [ ] `refusal` stop reasons (with `stop_details`): the runtime fails these non-retryably. Confirm that is the right policy per definition.

## Verification (M4, needs a real model)
- [ ] Verifier quality: recall on seeded known-bad outputs, clean controls, self-preference, goal drift across handoffs.

## Rules carried forward
- Request the key only through the secure credential form; never echo, log or commit it (`.env*` is gitignored).
- Hard spend cap for M1, stop at it, and report the actual cost.
