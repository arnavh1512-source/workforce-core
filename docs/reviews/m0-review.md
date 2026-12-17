# M0 review

Date: 2026-12-17. Every finding below was reproduced against the M0 code (commit `b8ea72f`) with a script, not inferred from reading. None is fixed yet.

## Important: these break a stated invariant or claim

| # | Finding | Reproduction (observed) | Proposed fix |
|---|---|---|---|
| R1 | **Dependency insert races with promotion.** Inserting a dependency only takes a key-share lock on the dependent task, which does not conflict with the status UPDATE. A task can become READY while its new upstream is still PENDING. This violates "dependencies cannot become READY prematurely" (I1). The property test missed it because it runs operations one at a time. | tx1 inserts dependency t→up (uncommitted); tx2 sets t READY without waiting; both commit. Final: t READY, up PENDING. | Lock the dependent task row `FOR UPDATE` in the dependency trigger, so either the insert sees READY and refuses, or the promotion waits and then sees the dependency. Add a two-connection concurrency test. |
| R2 | **A timed-out or cancelled side-effecting tool is reported as retryable.** The effect may still complete, and a retry duplicates it. This contradicts the idempotency invariant ("reconcile ambiguous outcomes before retrying"). | A non-idempotent write with a 20 ms timeout returns `{status:"error", retryable:true}`; its effect then happens anyway (effects = 1). | Return a distinct `ambiguous` outcome for side-effecting tools unless `idempotency: "native"`; never mark it retryable. Log it. M2's ledger then reconciles or escalates. |
| R3 | **Event history records the wrong actor.** The history trigger is SECURITY DEFINER, so `current_user` inside it is the function owner, not the role that made the change. The audit trail cannot tell the orchestrator from a worker. | Task inserted as `wf_orchestrator`; its event's actor is `root`. | Capture `current_user` in the invoker-rights BEFORE triggers into a `last_actor` column, and have the history trigger write that. Test the actor for each role. |
| R4 | **Objectives, hard constraints and task instructions can be edited after creation.** The spec requires them to be carried verbatim; editing them allows silent goal drift. | `UPDATE` of an objective's `statement` and `hard_constraints`, and of a task's `description` and `instructions`, all succeeded. | Make objective `project_id`, `statement` and `hard_constraints` immutable, and task `description`, `instructions` and `input_refs` immutable once the task leaves PENDING. Only `status`, `deadline` and `cancel_requested_at` change on objectives. |
| R5 | **Provenance can be faked through `baseURL`.** An adapter pointed at a custom base URL counts as live, so a local fake server's output could be saved as `recorded`. This undermines ADR-0002. | `new AnthropicProvider({ baseURL: "http://127.0.0.1:9" }).live === true`, and `RecordingProvider` accepts it. | Live only when there is no injected fetch and no base-URL override. A proxy that is genuinely needed would require an explicit, logged opt-in. |

## Moderate

| # | Finding | Reproduction | Proposed fix |
|---|---|---|---|
| R6 | A PENDING task can be made to depend on a task that is already FAILED or CANCELLED. It can never run, and nothing flags it. | Dependency insert on a FAILED upstream succeeded. | Reject in the dependency trigger (new code `WF053`). |
| R7 | Tasks of a CANCELLED, FAILED or COMPLETED objective can still be promoted and claimed. | Objective set CANCELLED; its task still moved PENDING → READY. | Refuse transitions into READY, CLAIMED and IN_PROGRESS when the objective is in one of those states. PARTIAL still allows work. |
| R8 | A missing API key is classified `unknown` instead of `auth`. | `generate()` with no key → `kind: "unknown"`. | Map the SDK's `CredentialsError` to `auth`. |
| R9 | A cassette's stored fingerprint is not checked against its stored request, so a hand-edited or corrupted cassette replays silently. | Cassette whose request does not match its fingerprint loads and replays. | Recompute and compare fingerprints on load; refuse mismatches. |

## Test gaps
| # | Gap | Fix |
|---|---|---|
| T1 | The property test is sequential; no test exercises concurrent writers. That is how R1 slipped through. | Add concurrent invariant tests (two connections, interleaved commits) for dependency insert vs promotion and for two concurrent claims of one task. |
| T2 | The loader accepts 17 schema keyword forms. All were verified enforced by hand during this review, but only a few have a test. | Table-driven test covering every accepted keyword. |
| T3 | The gateway's `requiresApproval` flag on a non-irreversible tool is untested (only irreversible is). | Add a case. |

## Checked and fine
- Every accepted JSON Schema keyword is enforced: pattern, lengths, bounds, integer, item limits, items, enum, const, required, additionalProperties, anyOf (including strict object branches), nullable type arrays, nested strict objects.
- The exhaustive illegal-transition test, the lease tests, the poison-pill guards and the privilege tests do what they claim (re-read).
- No secrets are tracked; fixtures use a placeholder key and cassettes store no headers.

## Already documented as deferred (not new findings)
- Heartbeats and result writes are not yet checked against owner and fence token at the trigger level for same-status updates; the fenced SECURITY DEFINER functions arrive in M2 (ADR-0013, ADR-0014).
- `completion_kind = 'verified'` is accepted without a verdict record until artifact-bound verdicts land in M4.
- Approvals are not scoped by project, and an approval's objective is not checked against its task's objective. **New, minor:** I propose adding the task/objective consistency check with R6/R7.
