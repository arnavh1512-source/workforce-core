# ADR-0037: Ready for the current Claude models (Opus 5.6, Sonnet 5.6, Haiku 5.5)

**Status:** Implemented with fakes only (2026-12-22). No key, no real call, no spend. At the time no agent had changed model (the owner chose the tiers later: [costs.md](../costs.md)). Extends ADR-0019. The wider plan is in [claude-models-plan.md](../milestones/claude-models-plan.md).

## Decisions
1. **Effort is sent** as `output_config.effort`, when a run or definition sets it (`low` to `max`). Unset means the model's default, which is `medium` on these three.
2. **Prompt caching.** The runtime asks for it whenever an agent can take more than one turn, because each turn resends the conversation. Only the 5-minute cache is used. It changes cost, not the reply, so it is not part of a cassette's fingerprint.
3. **The spend guard counts cache writes.** The worst case prices the whole prompt at the dearest input rate.
4. **Exact token counts, only when needed.** Request bytes are still the first estimate. If that alone would refuse a call, the provider's token counter is asked, with a 10% margin plus 1,000 tokens. If counting fails, the byte estimate stands and the call is refused; if the counter was only busy, the task is tried again later. The honeytoken scan now runs before this, because counting also sends the prompt out.
5. **Only complete replies are used.** A reply is saved and acted on only if it stopped with `tool_use`, or ended normally without tool calls. All others are paid for and counted, then thrown away:
   - **Cut off (`max_tokens`):** the same conversation is sent again with up to twice the room, at most 16,000 tokens and never more than the run has left. If it could not have more room, it is not tried again. The verifier (2,048 of 4,000) and the BI quality agent (4,096 of 4,000) therefore get no second try until their totals are raised.
   - **`schema_enforcement_failed` or an unknown reason:** sent again unchanged.
   - Both use the existing bounded re-ask budget, then fail as retryable.
   - **Refused, or context full:** final, as before.
6. **A resumed run sends the same prompt.** The system prompt is saved with the checkpoint, and tool arguments are sent with sorted keys, because `jsonb` reorders them. These models can refuse a conversation whose earlier parts changed.
7. **Longer timeout for longer replies:** 25 ms per allowed output token, never under 2 minutes. An agent's own time limit still applies.
8. **SDK 1.24.0**, pinned. It is the first release that has the new models and stop reason.

## The bug this fixed
Before this, a tool call in a cut-off or refused reply could run. A cut-off call can look valid with half its arguments. It could also run later, because the reply was saved in the checkpoint. No real model had been used, so nothing was affected.

9. **Cached tokens count towards an agent's input limit.** The provider reports them apart from plain input.

## Not done, on purpose
- **Strict tools.** They need schema changes first. Our own validation stays either way. Built later as an option that is off: [ADR-0039](0039-strict-tools.md).
- **Model fallback after a refusal.** It would switch models in the middle of a task, which ADR-0026 forbids.
- **Streaming.** Needed before any agent may use more than 16,000 output tokens in one call.

## Limits
- Guidance that a person rolls back stays in force for a task already under way that resumes after a crash. The versions recorded with the task are the ones it really used.
- Checkpoints written before this change did not record why a reply stopped. None come from a real model; start M1 with no unfinished tasks.
- If an agent's tool definitions change while one of its tasks is between attempts, the resumed conversation could be refused.
- The timeout, margin and 16,000 limit are reasoned choices, not measurements. M1 must check them.
