# M4 report: shared artifacts, structured messaging, full verification (fake agents only)

Date: 2026-12-17. **Status: approved 2026-12-17.** **Built and tested with scripted fake agents only. No real-model calls, no benchmarks** (ADR-0019). Every number below measures the infrastructure or a scripted fake. None measures a model. What still needs a real model is listed in `m1-checklist.md` ("M4: what still needs a real model").

## Pre-M4 items (done before M4 started)
1. Thinking-block handling in the Anthropic adapter, with a multi-turn tool test against the fake Messages API (`7346648`).
2. Tests no longer assume user `root`, the Unix socket or port 5432. The full suite was also run on a second cluster (port 5433, password over TCP) (`cc0b403`).
3. README updated (`03b040c`).

## Delivered (migration 0009, ADR-0022)
1. **Shared artifacts.**
   - Each artifact has an owner, immutable versions (source task, fence token, worker, stamped actor, time, trust) and explicit grants by name. Plans declare access, and the orchestrator can grant more.
   - Every write names the version it read. A stale write is refused with the current version (`WF091`, `ArtifactConflictError`), so nothing is ever silently overwritten.
   - Writes are fenced. A downstream task may read exactly the version bound into its input.
   - Plan validation rejects concurrent writers of one artifact.
   - Tools: `artifact_read`, `artifact_write`, `send_message` (`src/tools/workspace.ts`). They act through task-bound host services, never through identities the model supplies.
2. **Structured messages.**
   - Six types with exact payload shapes, checked by the database (no free-form chatter).
   - Each message carries a sender stamped by the database, a recipient, objective, task, correlation id and reply threading.
   - Messages are append-only. Agents may send at most 200 per objective; system escalations are exempt from that cap.
3. **Artifact-bound verdicts.**
   - Every verdict names the output version it judged, plus the artifact versions bound into that deliverable.
   - A verdict for a version that is not current is refused (`WF094`).
   - If a bound artifact moved after submission, the deliverable is voided and sent back.
   - `wf.verdict_validity` shows when a passing verdict no longer speaks for current versions.
   - Dependents receive exactly the delivered (verified or accepted) version.
4. **Gates and observe mode.**
   - New gates start in observe mode. In observe mode a gate only records observations, and the task goes to a person.
   - Only a person can switch a gate's mode, and must give a note; the change is audited.
   - The `verifier_agent` gate starts in observe mode. Observations never reach the producer.
5. **Correction loops.**
   - A failed review sends a typed `correction_request`. The default limit is 3 rounds.
   - **Oscillation:** a deliverable identical to an earlier failed one escalates at once.
   - **Repeated failure:** the same criteria failing two rounds running escalates at once.
   - Every escalation posts an `escalation` message proposing the best attempt (fewest unmet criteria).
   - A person can accept that version with caveats. This needs an approved approval, and it is never counted as verified.
   - `pnpm blocked` shows the escalation kind and the proposed version.
6. **Verifier boundary in the orchestrator.**
   - Verifier input contains only the deliverable text, the bound artifact versions and the criteria. Producer claims are stripped (canary-tested).
   - Answers are read conservatively. `infeasible` escalates and never cancels.
   - A shadow-verifier option records verifier observations on tasks that other gates verify.
7. **Recall harness** (`src/verification/recall.ts`) and a **synthetic seeded corpus** (`src/testing/seeded-corpus.ts`: 10 known-bad, 5 clean, hand-written).

## Found and fixed during M4
- **Ledger replay across correction rounds (test infrastructure).**
  - The fake provider issued tool-call ids `call-<turn>-<i>`, which repeat across a task's correction rounds.
  - The idempotency ledger keys side-effecting calls by task and call id, so a corrected attempt's `artifact_write` returned the previous attempt's recorded result instead of running.
  - Fake ids are now unique. Regression test: `a corrected attempt's artifact write really runs`; it fails with the old ids.
  - Real API ids are expected to be unique; confirming that is on the M1 list.
- **Changed existing test (behaviour change, not a weakening):** the M2 test "at the correction limit the task is escalated" resubmitted the same empty deliverable each round. That is now oscillation and escalates earlier. The test now submits a different failing deliverable each round, so it still tests the round limit; oscillation has its own tests.
- Expectations for `task_context` were extended for the new fields (input `version`/`artifacts`; `lastVerdict.decision`/`failedCriteria`; `messages`).

## Test results (actual output)
```
pnpm typecheck -> OK
pnpm test      -> 27 files, 292 tests passed (127 unit, 144 db, 21 chaos);
                  identical on 3 consecutive runs (111.7 s, 113.8 s, 115.9 s);
                  no unhandled errors; no leftover test databases or login roles
```
New tests: 6 unit (`verification.m4`), 12 db (`m4-artifacts-messages`), 9 db (`m4-verdicts`), 9 db (`m4-flow`). Migration 0009 is covered by the existing up/down exactness test.

**Mutation checks.** Each rule was disabled in turn, and the named tests failed:

| Rule disabled | Tests that failed |
| --- | --- |
| Oscillation | 3 |
| Repeated failure | 2 |
| Void on artifact move | 1 |
| Observe-mode refusal | 1 |
| Write-conflict check | 3 |
| Unique fake call ids | 1 |

**Seeded corpus numbers (synthetic; they measure the checks and the wiring, not a model):**
- Deterministic acceptance checks, offline harness: recall 10/10, every case caught for its seeded reason, false positives 0/5.
- A judge that trusts the producer's `status`: recall 0/10. This shows the harness detects a weak judge.
- Whole pipeline (11 cases without artifacts, one objective each): no known-bad deliverable completed, all 3 clean ones completed.
  - A deliberately lenient scripted shadow verifier (it notices only `TODO`) recorded recall 2/8 from its database observations.
  - That equals the offline harness on the same judge.

## What still needs a real model
See `m1-checklist.md`, section "M4: what still needs a real model":
- verifier recall and false positives on the corpus and on real outputs, before anyone promotes the gate;
- verifier answer consistency;
- self-preference;
- prompt injection in deliverables;
- goal drift across handoffs;
- whether real workers act on feedback, and whether the oscillation and repeat thresholds suit them;
- read-modify-write after conflicts;
- message discipline;
- planner use of artifacts;
- unique real tool-call ids;
- cost of verification.

## Known limits
- The repeated-failure threshold (two consecutive rounds) is fixed, not configurable per objective.
- The M2 `review_task` wrapper passes no criterion ids, so only callers that pass them (the orchestrator does) get repeated-failure detection.
- Pre-existing and unchanged: untrusted inputs in a task's envelope do not taint its tool session. They only mark the artifacts it writes untrusted.
- A passing verdict that becomes non-current (a bound artifact moved later) is reported by `wf.verdict_validity`. The task is not reopened, because completed is terminal; its dependents keep the verified versions.
