# ADR-0002: Synthesized provider fixtures

**Status:** Accepted, implemented (M0). Replacement by recordings is an M1 exit criterion.

## Context
M0 needs a real provider adapter tested against fixtures, but no API key is available, so nothing can be recorded.

## Decision
- Fixtures in `test/fixtures/synthesized/anthropic/` are written by hand and typed with `satisfies` against `@anthropic-ai/sdk` 1.22.0 types (`Message`, `ErrorResponse`, `MessageCreateParamsNonStreaming`). Their shape comes from the installed SDK, not memory; the compiler rejects a fixture that drifts from the types.
- They are served at the HTTP layer through an injected `fetch`, so the real SDK parses them.
- Every cassette carries `provenance: "synthesized" | "recorded"`; the schema rejects anything else.
- `RecordingProvider` refuses to wrap a non-live provider, so only real calls can ever produce a `recorded` cassette. The Anthropic adapter is live only with no injected fetch **and** when the base URL the SDK resolved is exactly `https://api.anthropic.com`. `ANTHROPIC_BASE_URL` is ignored (M0.1, review R5).
- `ReplayProvider` recomputes each entry's fingerprint on load and refuses a cassette whose fingerprints do not match their requests (M0.1, R9).

## M1 exit criterion
M1 is not complete until real recordings (`provenance: "recorded"`) replace the synthesized fixtures and the replay tests pass against those recordings.

## Found while doing this
SDK 1.22.0 sends the API key in the `authorization` header, not `x-api-key`. The test asserts what the SDK was observed to send.
