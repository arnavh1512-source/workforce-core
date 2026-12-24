# Security fixes: common rules
Findings: /tmp/claude-0/s/827574268745/scratchpad/secreview/report.md (from another worker: verify each yourself first; proof scripts beside it). This is defensive work on the owner's own repo.
- Work only in your own worktree and branch (named in your task; based on work/integration). node_modules is a symlink: never install, never `git add` it.
- NEVER edit: src/verification/**, domains/*/src/verification/**, domains/*/fixtures/**, test/fixtures/**, evals/golden/**, src/testing/seeded-corpus.ts, src/testing/workaround-fixture.ts, definitions/agents/verifier.json and its instructions, .claude/**, scripts/stop-check.sh, .github/CODEOWNERS, .env*, domains/shopify-bi/src/console/auth.ts. Also not src/ingest/sensitive.ts or domains/diagnosis/src/ingest/common.ts unless your task says so. If one is needed, report exact lines for the owner.
- No push, no `git merge`, no `reset --hard`, no network, keys, real sends or model calls, no further agents. No new migration: 0031 to 0034 are taken by other work; report instead if one is unavoidable. New gates observe only. Fakes and synthetic data only.
- For each finding: a failing test first, then the smallest fix, then break the fix on purpose and confirm the test catches it. Timing tests must not depend on machine speed: prefer input-size scaling or a generous bound far below the broken time. Existing behaviour and tests must keep working; never weaken a test. Update docs/security/never-break.md rows and ADRs where a claim changes; do not overclaim.
- Tests ONLY through `WF_TEST_TEMPLATE=wf_test_<yourname> /tmp/claude-0/s/827574268745/scratchpad/vt.sh --project <unit|db> <files>`; relevant files only. Typecheck: node_modules/.bin/tsc -p tsconfig.json --noEmit. Do not stop processes or drop databases that are not yours.
- Commit per finding, message ending with:
Co-Authored-By: Claude Opus 5.6 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01SrnwmNVCVK9bvRGGCwcT7W
- Report per finding: fixed / partly / not, how, tests, mutation results, what remains.
