# ADR-0039: Optional strict tool use

**Status:** Implemented with fakes only (2026-12-22). Off by default, and nothing turns it on. No real API has accepted or refused any of these schemas. Builds on [ADR-0037](0037-current-claude-models.md).

## Why
With `strict: true` on a tool, Claude can only produce arguments that match the tool's schema. That should mean fewer wasted re-asks, above all for `submit_result`. The provider refuses many ordinary schema rules, so our schemas must be converted first.

## Decisions
1. **An adapter option.** `new AnthropicProvider({ strictTools: true })`. Without it, requests are what they were before.
2. **Strict is a help, never a replacement.** Every tool call and result is still checked against the original schema.
3. **Never narrower.** Any value the original allows, the strict form allows too. A limit the provider refuses (number ranges, list sizes, formats, defaults, some patterns) moves into the field's description, such as "At least 1. At most 50."
   - `minItems` above 1 is sent as 1.
   - `oneOf` is sent as the looser `anyOf`.
4. **What cannot be converted is sent unchanged, as non-strict, with a reason.** The main case is an object with free keys: strict mode could only return it empty. Any keyword the converter does not know also counts.
5. **Per-request limits are data** (`STRICT_LIMITS`), per model. `submit_result` gets room first, then tools in listed order. A tool that does not fit is sent non-strict. A model that is not in the table gets no strict tools.
6. **Same input, same output.** The choice depends only on the tool list and the model, so a resumed run sends the same tools (ADR-0037, decision 6).

## Result for our agents
`pnpm strict:report` lists every tool of every agent. Today 95 of 99 can be strict, including every `submit_result`. The other four are `artifact_write` in four BI agents, because its `content` has free keys. All fit Haiku 5.5's limits.

## Limits
- **Do not switch the option while tasks are between attempts.** A resumed conversation would then have different tools and could be refused.
- **Cassettes do not record it.** Recordings made with and without strict look the same, so note it when recording.
- The spend guard counts bytes before the conversion. For our agents the conversion adds under 500 bytes, inside the guard's allowance of 1,000. A test checks this.
- Schema rules and limits come from the provider's documentation of 2026-12-22. M1 must check them with real calls, and measure whether strict mode helps, before it is turned on.
