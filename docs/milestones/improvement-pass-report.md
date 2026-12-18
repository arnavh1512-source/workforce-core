# Improvement pass: report

**Scope:** batches 1–7 of the improvement-pass task, plus the add-on (A–E) as batch 8. That covers the self-improving loop spec as well.
**Mode:** fakes and recorded fixtures only. No real model calls, no credentials, no spend.
**Decisions:** ADR-0026 (the pass) and ADR-0027 (sandbox). Rules and their tests: [never-break.md](../security/never-break.md). Gates and promotion steps: [gates-catalogue.md](../gates-catalogue.md).

## What changed
| Batch | Commit | What | Migration |
|---|---|---|---|
| 1. Completion checks and loop limits | `c7e7c9d` | Findings tagged style, pre-existing or new (only new findings fail); "still open (round k)" feedback; escalations carry rounds and everything tried; later rounds show the verifier the change since the previous version | 0016 |
| 2. Trusted verification | `0a327df` | Quorum (2 of 3, fail closed); real-check gate; verifier-independence preflight; check timeouts, unknown results fail, flaky checks reported; "How it was verified" on the console | 0017 |
| 3. Lean harness | `829fc71` | `pnpm harness:audit` (per gate: runs, changed outcomes, false alarms, cost); fixture A/B of each review step; quality log; candidates to remove marked, never removed | none |
| 4. Money and model hygiene | `259a4a9` | Routing by step type; model locked per task; frozen tool list; client notes after stable parts; spend caps at 3–5× a normal run with alerts; cache hit rate on Alerts; warning above 15 tools | 0018 |
| 5. Unattended-run safety | `b6b56e2` | `report_problem`; "unreadable" never "nothing found"; recheck before an approved outside write; sign-offs by risk; untrusted readers cannot write; "maybe sent" decided by a person | 0019 |
| 6. Bounded self-improvement | `f95c891` | Failure capture; golden, must-pass and held-out sets (judge-only); versioned wording and client notes; library-only proposer; auto-apply rules (both sets beyond noise, 1 per 24 h, one client); live rollback; `/improvements` with Undo; c4 anti-gaming check | 0020 |
| 8. Add-on A–E | `9db86a0` | A fail closed; B wording-proof gateway with a free-form audit; C sandbox gate; D locked verifier rules, verifier never a writer, wrong-check fixture; E deny rules, Stop hook, CODEOWNERS | 0021 |
| 7. Docs | this commit | ADR-0026, ADR-0027, never-break rules, gates catalogue, README, M1 checklist, this report | none |

Every new gate is in observe mode: `quorum`, `real_check`, `verifier_independence`, `spend_caps`, `risk_review`, `sandbox_required` and `locked_rules`. The step a person takes to promote each one is in the gates catalogue.

## Found and fixed along the way
- **Phone numbers followed by a full stop were not masked** (`maskPhones` in the console). Found by a batch 6 test; fixed, with a unit test.
- **A review that threw an error left the task in REVIEW indefinitely.** Only an audit entry was written. It now escalates (batch 8, A).
- **"Nothing checked" passed:** an empty set of criteria under an executable method passed. It now fails (A).
- **A verifier finding with `met: "yes"` counted as met.** Only an exact `true` counts now (A).
- **The verifier could be named as a task's agent.** The shipped verifier is quarantined, so this never happened in practice, but nothing in plan validation stopped it. It is now refused (D).
- **A preflight warning showed only 12 characters of the fingerprint** a person needs to lock. It now shows all of it.

## Deviations, with reasons
- **Where the specs conflicted, the later spec won.** In practice:
  - 1 automatic change per 24 hours (not 3);
  - no few-shot examples;
  - training and held-out must both improve beyond noise;
  - a global rule needs 2 or more clients plus a person;
  - transcripts are never pasted into prompts;
  - the digest is on the console.
- **"Count as FAILED" means "never passed, goes to a person".** An error, a timeout or an unknown verdict escalates rather than failing the writer: the work was not shown to be wrong either, and a correction round would blame the writer for a broken judge. Nothing passes on an error.
- **The wrong-check fixture cannot assert that a real agent escalates.** With scripted agents it proves the mechanics: workarounds are refused, and reporting the check then stopping escalates. A separate test pins the known limit: an agent that writes exactly what the wrong check wants passes it. Whether a real model avoids that is an M1 measurement.
- **The "golden and acceptance test folders" are the folders that exist:**
  - `test/fixtures/`, `domains/shopify-bi/fixtures/`;
  - the seeded corpus and the wrong-check fixture;
  - the checks (`src/verification/`, `domains/shopify-bi/src/verification/`);
  - the verifier's definition and instructions.
  The golden, must-pass and held-out sets themselves live in the database, protected by grants.
- **The stop check runs typecheck plus unit tests, not the database tests:** those need PostgreSQL and about 2 minutes. CI and the 3-run check cover them.
- **CODEOWNERS only takes effect** once branch protection requires code-owner review. That is a GitHub setting for the owner, listed on the M1 checklist.

## Tests (actual output)
Baseline before the pass: 475 on 3 runs.

| After | Tests passing on each of 3 consecutive runs |
|---|---|
| Batch 1 | 487 |
| Batch 2 | 504 |
| Batch 3 | 509 |
| Batch 4 | 520 |
| Batch 5 | 534 |
| Batch 6 | 564 |
| Batch 8 | 672 |
| Final (with batch 7 docs) | 672 |

```
pnpm typecheck -> OK
run 1: Tests 672 passed (672) 122.03 s, unhandled errors 0
run 2: Tests 672 passed (672) 121.30 s, unhandled errors 0
run 3: Tests 672 passed (672) 123.97 s, unhandled errors 0
leftover test databases: 0, leftover test roles: 0
```
Each run: no failed tests, no unhandled errors, no leftover databases or roles.

Batch 8's new test files hold 107 tests:
- `test/unit/fail-closed.test.ts` (13);
- `test/unit/wording-attacks.test.ts` (8);
- `domains/shopify-bi/test/unit/wording-attacks.test.ts` (69: 34 tools × 2 attacks, plus the audit);
- `test/db/review-separation.test.ts` (13);
- `test/unit/dev-setup.test.ts` (4).

(An earlier version of this report said 108 and 14 for `review-separation.test.ts`; the run shows 13.)

`review-separation.test.ts` no longer assumes the database role is called `root`. Its append-only check runs as whatever admin role the test pool logs in as, and first confirms that role owns the table, so it is the guard, not a missing grant, that refuses. It passes both as `root` and as a differently named superuser login.

One existing test changed: the observe-mode preflight test in `trusted-verification.test.ts` now also expects the new "no locked copy" warning. It still checks the independence warning exactly, so nothing was loosened. The Stop hook was also run by hand: a passing tree gives exit 0; with a type error it gives exit 2, then exit 2, then on the third try exit 0 with a message naming the error.

## Mutation results
Each rule was switched off in the code or the database, and the named tests were run. **All 71 mutants were caught.**

### Batches 1–6 (49 mutants)
| Batch | Rule switched off | Tests failing |
|---|---|---|
| 1 | Pre-existing findings blamed / style findings not dropped / repeats raised as new / tags not applied / escalation without history / round cap 3→5 | 4 / 4 / 1 / 2 / 1 / 1 |
| 2 | Finding stands without quorum / too few voters counted / erroring voter counted / independence never refuses / policy pass counted as real check / real_check never enforced / unknown check result accepted / flaky check not reported / check timeout removed | 3 / 1 / 1 / 2 / 2 / 1 / 1 / 1 / 1 |
| 3 | DB audit never marks a candidate / A/B never marks a candidate / observe disagreements not counted / false alarms not counted / harness switches a step off | 1 / 2 / 1 / 1 / 1 |
| 4 | Routing ignores step type / reply from another model accepted / resume on another model accepted / tool list changes / context before client notes / cap never stops / multiplier outside 3–5 / no warning above 15 tools | 1 / 1 / 1 / 2 / 2 / 1 / 1 / 1 |
| 5 | Unreadable reported as nothing found / computation treats unreadable as empty / registered without recheck / no recheck before acting / bulk sends need one person / DB approves with too few sign-offs / agent can sign off / untrusted reader may write / engine starts with mixed agent / "it was sent" allows a resend | 1 / 1 / 1 / 1 / 3 / 1 / 1 / 3 / 1 / 1 |
| 6 | Forbidden class allowed (code) / (database) / regression gate off / held-out gate off / rollback off / client memory isolation off / 24 h limit off (database) / noise check off / loop can read held-out / pasting allowed / vaguer not flagged | 4 / 3 / 1 / 1 / 2 / 1 / 2 / 1 / 1 / 1 / 2 |

### Batch 8 (22 mutants)
| Part | Rule switched off | Tests failing (of 107) |
|---|---|---|
| A | An erroring or timed-out judgement passes | 4 |
| A | An unknown verdict is accepted | 1 |
| A | No review timeout | 2 |
| A | A review that errors leaves the task waiting | 1 |
| A | Nothing checked counts as a pass | 1 |
| A | A truthy `met` counts as met | 1 |
| B | Loose (non-strict) input schemas accepted | 1 |
| B | Tool names matched loosely (lookup and binding) | 34 |
| B | Request wording lowers the sign-offs | 2 |
| C | Enforce never refuses without a sandbox | 1 |
| C | Any `WF_SANDBOX` value counts as attested | 1 |
| C | Container hints dropped | 1 |
| D | `locked_rules` enforce never refuses | 1 |
| D | Rules changed after start still judged | 1 |
| D | The judge shares the caller's check map | 1 |
| D | The verifier may be given a task | 1 |
| D | The orchestrator can lock rules | 1 |
| D | Rule locks can be changed | 1 |
| E | Merges no longer denied | 1 |
| E | Golden fixtures editable | 1 |
| E | Stop check never blocks | 1 |
| E | Migrations lose their code owner | 1 |

Three first attempts were not valid and were redone. The table shows the redone results:
- **"Tool names matched loosely" survived at first.** The mutant loosened the lookup only, and the agent's own bound-tool list still refused the variant (two independent checks). The redone mutant loosens both and is caught by 34 tests.
- **"The verifier may be given a task" survived at first.** The shipped verifier is quarantined, so it was excluded anyway. The test now uses an unquarantined copy and catches it.
- **"Rule locks can be changed" broke the migration itself,** so no test ran: an invalid mutant. Redone by letting the guard allow the change; caught.

## What needs a real model to measure
All of this is on the M1 checklist, with blockers first:
- **Blockers:**
  - a sandbox before real client data;
  - spend caps from real normal-run costs;
  - a verifier model that differs from the writer's;
  - a locked copy of the verifier's rules;
  - `risk_review` promoted before the first real send;
  - branch protection on GitHub.
- **The harness audit with real numbers:** whether the quorum, the real-check gate and the shadow verifier change outcomes enough to pay for themselves. On fake runs, `real_check` and the shadow verifier are candidates to remove.
- **Real failure rates, catch rates and prompt quality:**
  - first-pass and rejection rates;
  - verifier and quorum recall and false positives;
  - whether the library wordings reduce the failures they target;
  - the spread of 3 real runs, which defines "beyond noise".
- **Agent behaviour:**
  - whether a real agent escalates on a wrong check rather than writing the wrong number;
  - whether the finding tags and "still open" feedback cut correction rounds.
- **Timing and cost:**
  - real cache hit rates;
  - the 120 s review timeout against real latency.

## Keys and secrets
- `ANTHROPIC_API_KEY` present in this environment: **no**.
- `.env` file in the repository: **no**.
- No secret was read, printed or committed.

## The single next step
Lift the M1 hold: supply an API key through the secure form, with a hard spend cap, and run the seeded corpus through the real verifier and writers. That one run fills the harness audit, measures recall, false positives, costs and noise, and gives the numbers a person needs to promote the observe-mode gates.
