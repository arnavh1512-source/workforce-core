# Synthesized Anthropic fixtures

**Provenance: synthesized. These are NOT recordings.**

They were written by hand. Their shape is checked at compile time against the
types in `@anthropic-ai/sdk` 1.22.0 (`Message`, `ErrorResponse`,
`MessageCreateParamsNonStreaming`) via `satisfies`. They were not derived from
memory of the API and no live call produced them.

M1 is not complete until real recordings (provenance `recorded`, made through
`RecordingProvider` against the live API) replace them and the replay tests
pass against those recordings. See ADR-0002.
