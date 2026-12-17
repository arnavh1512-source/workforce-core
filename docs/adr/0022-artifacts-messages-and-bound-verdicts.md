# ADR-0022: Shared artifacts, structured messages, version-bound verdicts, gates and correction loops

**Status:** Accepted. Implemented in M4 (migration 0009). Built and tested with scripted fake agents only (ADR-0019).

## Context
M2/M3 had one deliverable per task (`task_outputs`) and verdicts on "the latest output". M4 needs shared work products, communication between agents without free-form chatter, verdicts that cannot outlive the thing they judged, bounded correction loops that notice when they are going nowhere, and a safe way to introduce new verification gates.

## Decisions

### Shared artifacts
- An artifact is named per objective (`wf.artifacts`) and has immutable versions (`wf.artifact_versions`: content, checksum, trust, source task, fence token, worker, stamped actor, time). The creating task is its owner.
- Access is explicit: the owner, plus grants by name (`wf.artifact_grants`, created from the plan's `artifacts` field or by the orchestrator). A task may also read exactly the artifact version bound into the delivered output of one of its direct dependencies.
- Every write names the version it read. If the head moved, the write is refused with `WF091` and the current version (`ArtifactConflictError`); nothing is overwritten silently. Creating an existing name is `WF090`. Writes are fenced like every other worker write.
- Plan validation treats two writers of one artifact as a shared resource: a plan in which they could run at the same time is rejected. The database detects conflicts anyway.
- Trust: a version written by a task that was given untrusted content (untrusted inputs or messages from tasks) is marked `untrusted`, and reading it taints the reader (ADR-0007). Tools can now report per-result trust (`resultTrust`), which can only lower trust.

### Structured messages
- `wf.messages`: sender, recipient (`task:<id>`, `orchestrator`, `human`), objective, task, type, payload, correlation id, reply-to, time. Append-only.
- Six types with exact payload shapes checked by the database (unknown keys refused): `question`, `answer`, `handoff`, `artifact_notice` (agents), `correction_request`, `escalation` (system only, posted by `review_task`).
- The sender is stamped by the database from the task that holds the lease (or `orchestrator`, `human:<login>`). A reply must answer a question and keeps its correlation id.
- Agents may send at most `objectives.max_messages` (default 200) per objective (`WF096`). System corrections and escalations are exempt, so a full objective can still be escalated.

### Verdicts bound to versions
- A deliverable is an output version plus the versions of the artifacts the task wrote, snapshotted at submission (`task_outputs.artifact_versions`), with a checksum over the output and the artifact contents (`deliverable_checksum`).
- Every verdict names the output version it judged and records the bound artifact versions. A verdict on anything but the current output is refused (`WF094`).
- If an artifact bound into the deliverable moved between submission and review, the verdict is recorded as `void` and the task goes back for correction (using a round). `wf.verdict_validity` shows whether a verdict still speaks for current versions; a passing verdict becomes non-current when a bound artifact later moves. Dependents always receive the delivered version and its bound artifact versions, so they see exactly what was verified.

### Gates
- Every verdict names a gate (`wf.gates`). The enforcing gate is the task's verification method.
- New gates are registered in `observe` mode; the database refuses a new gate in `enforce` mode. In observe mode a gate's conclusions are recorded as observations (`enforced = false`) and cannot complete or fail a task; the task is escalated to a person instead (`gate_in_observe_mode`).
- Only a person (`wf_human`, `set_gate_mode`, with a note such as the measured recall) switches a gate's mode; it is audited.
- The existing deterministic gates (`none`, `schema`, `acceptance_checks`, `human`) keep enforcing. **The model-based `verifier_agent` gate starts in observe mode** because it has never been measured against a real model.
- Observations never reach the producer: `task_context.lastVerdict` is the latest enforced verdict.

### Correction loops and escalation
- A failing review returns the task to READY with a `correction_request` message while rounds remain (default 3), as in M2.
- **Oscillation:** if the new deliverable has the same checksum as an earlier deliverable of the task that failed, the task escalates at once.
- **Repeated failure:** if the same non-empty set of criteria failed in the previous round too, the task escalates at once.
- Otherwise, at the round limit it escalates (`correction_limit`). An `infeasible` judgement escalates; it never cancels anything.
- Every escalation posts an `escalation` message to `human` with the kind, the reasons and the **best attempt**: the version whose failing verdict left the fewest criteria unmet (latest on a tie).
- A person may accept a named version with caveats (`resolve_blocked(task, 'accept_with_caveats', note, version)`). It still needs an approved approval (WF040), is recorded as a `human` verdict on that version, and is never counted as verified. Dependents receive the accepted version.

### Verifier boundary (ADR-0016)
- The orchestrator builds the verifier's input (`buildVerifierInput`) from the stored deliverable's work text, the bound artifact versions and the stored criteria. The producer's `status`, `unmetCriteria`, notes, reasoning and other claim fields are stripped. The verifier role can read artifacts but not earlier verdicts.
- A verifier answer is read conservatively: a pass needs every stored criterion assessed and met; an inconsistent answer is a fail; `infeasible` escalates; a run that ends without an answer escalates.

## Consequences
- New error codes: WF090 (artifact exists), WF091 (write conflict), WF092 (no access), WF093 (no such artifact or version), WF094 (verdict for a non-current version), WF095 (gate rule), WF096 (message cap), WF097 (message routing).
- The M2 `review_task(task, decision, method, reasons)` remains as a wrapper (current version, gate = method, no criterion ids), so repeated-failure detection needs callers that pass failed criterion ids; the orchestrator does.
- Repeated failure uses a fixed threshold of two consecutive rounds; it is not yet configurable per objective.
- Known gap (pre-existing, not changed here): untrusted inputs in a task's envelope do not taint its tool session; they only mark the artifacts it writes untrusted.
