# Gates catalogue

Every gate is a row in `wf.gates` (append-only: only its mode can change, by `wf.set_gate_mode(gate, mode, note)`, which only `wf_human` may call and which needs a note). A new gate always starts in **observe** mode: it records what it would have done and a person decides. Promoting it to **enforce** is a person's decision, made with the measured numbers as the note.

A gate row that cannot be read counts as the safe reading: review gates read a missing row as observe (a person decides, nothing passes on its own); startup gates (`sandbox_required`, `locked_rules`) read it as enforce (refuse to start).

| Gate | Method | Mode now | What it does | Added | Promotion step (a person) |
|---|---|---|---|---|---|
| `none` | none | enforce | Policy pass for tasks with no executable criteria (never counted as verified, ADR-0005) | 0009 | n/a |
| `schema` | schema | enforce | Output must match the definition's schema | 0009 | n/a |
| `acceptance_checks` | acceptance_checks | enforce | Deterministic checks on the deliverable and bound artifacts | 0009 | n/a |
| `human` | human | enforce | A person reviews | 0009 | n/a |
| `verifier_agent` | verifier_agent | observe | The model verifier's verdict | 0009 | After M1 measures recall and false positives on the seeded corpus (m1-checklist) |
| `quorum` | verifier_agent | observe | A finding stands only if 2 of 3 independent voters raise it | 0017 | After M1 shows the quorum changes outcomes at an acceptable cost (`pnpm harness:audit`) |
| `real_check` | acceptance_checks | observe | A task is not "done" unless a real check ran (not only length or non-empty) | 0017 | When the audit shows it catches real cases; currently a candidate to remove |
| `verifier_independence` | verifier_agent | observe | The verifier must not use the same provider and model as a writer; enforce refuses to start unless a person's override is logged | 0017 | When a second priced model is chosen for the verifier (M1) |
| `spend_caps` | none | observe | Per-task and per-client caps at 3-5x a normal run; observe alerts, enforce stops the run | 0018 | When M1 gives real normal-run costs and the owner sets the caps |
| `risk_review` | human | observe | Sign-offs scale with risk (internal 0, client-facing 1, bulk or money 2); enforce refuses an approval with too few | 0019 | Before the first real send |
| `sandbox_required` | none | observe | A runner with real-data clients (export or live) needs `WF_SANDBOX` attested; enforce refuses to start (ADR-0027) | 0021 | **Before any real client data** (M1 blocker) |
| `locked_rules` | verifier_agent | observe | The verifier's rules (definition and check code) must match the copy a person locked with `wf.lock_rules`; enforce refuses to start | 0021 | After a person locks the reviewed copy, before M1 runs |

## Checks that are not gates
These are enforced always, in code or in the database, not switchable:
- the improvement loop's limits and forbidden classes (`src/improve/policy.ts`, migration 0020 guard WF102);
- fail closed review (`judgeClosed` in `src/orchestrator/orchestrator.ts`);
- the tool gateway's checks (names, permissions, strict inputs, quarantine, taint, approvals);
- review separation grants (agent roles cannot record verdicts or edit criteria, golden sets, gates or rule locks);
- one owner per lead and task, and the single-owner lane for irreversible steps (migration 0022, `src/tools/lane.ts`, ADR-0028);
- per-client concurrency at most 10 (migration 0024) and at most 30 tools per agent (registry);
- the shared-limit allocator (`src/core/allocator.ts`, ADR-0029);
- rule hygiene: evidence minimum, a person to apply, caps, sunset (migration 0023, ADR-0030);
- honeytoken scanning of every prompt and tool result, failing closed (`src/core/honeytokens.ts`, migration 0025, ADR-0031);
- the inbound responder's order of steps and its checks `inbound.answers_from_kb`, `inbound.no_medical_advice`, `inbound.urgent_handed_off`, `inbound.no_other_client`, `inbound.booking_has_hold` (`domains/inbound/src/responder.ts`, ADR-0032). These always block the reply and hand off to a person; they are a domain's own checks, not engine gates, so they have no observe mode. No new engine gate was added by the add-on.

See [security/never-break.md](security/never-break.md) for each rule and its test.
