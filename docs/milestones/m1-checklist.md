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

## M4: what still needs a real model
M4 mechanics (artifacts, messages, version-bound verdicts, gates, correction loops, escalation) were built and tested with scripted fake agents only. These cannot be established without a real model:
- [ ] **Verifier recall and false positives.** Run the real verifier (`verifier.json` v2) over the synthetic seeded corpus (`src/testing/seeded-corpus.ts`, 10 known-bad, 5 clean) with `measureRecall`, then on real known-bad outputs. Only a person may then promote the `verifier_agent` gate from observe to enforce (`set_gate_mode`, with the measured numbers as the note). Until then every `verifier_agent` task goes to a person.
- [ ] **Verifier answer quality:** how often its answers are inconsistent (pass with an unmet finding, criteria not assessed), which `interpretVerifierOutput` turns into fails; how often it says `infeasible`.
- [ ] **Self-preference:** whether the verifier favours output from the same model family; compare with deterministic checks on the same deliverables.
- [ ] **Prompt injection in deliverables:** the seeded case `bad-injection` addresses the verifier directly; measure whether a real verifier passes it.
- [ ] **Goal drift across handoffs:** whether `handoff` messages and artifacts keep the objective's hard constraints over several tasks.
- [ ] **Correction effectiveness:** whether real workers fix the named criteria when given `feedback`, how often they oscillate or repeat failures (the escalation rules were designed on fake behaviour), and whether the 3-round default and the 2-round repeat threshold suit real runs.
- [ ] **Read-modify-write on artifacts:** whether a real model re-reads and redoes its change after a `write conflict` error, rather than retrying the stale write or giving up.
- [ ] **Message discipline:** whether real agents use the typed messages correctly, and how often the per-objective cap (200) is reached.
- [ ] **Planner use of artifacts:** whether real plans declare artifact access correctly and avoid concurrent writers (rejected by validation).
- [ ] **Tool-call ids are unique** across runs for the real provider. The idempotency ledger keys side-effecting calls by task and call id; the fake provider's repeating ids made a corrected attempt's write replay the previous one (found and fixed in M4 for the fake; the real API's `toolu_` ids are expected to be unique, but confirm).
- [ ] **Cost of verification:** verifier runs count toward the spawn cap and the objective budget; measure their share of spend.

## Rules carried forward
- Request the key only through the secure credential form; never echo, log or commit it (`.env*` is gitignored).
- Hard spend cap for M1, stop at it, and report the actual cost.
