# ADR-0026: The improvement pass, and bounded self-improvement

**Status:** Accepted. Implemented with fakes and fixtures only: no real model calls, no credentials, no spend. Batches 1–6 and 8 (add-on A–E); batch 7 is this record and the docs. Migrations 0016–0021. Report: `docs/milestones/improvement-pass-report.md`.

## Context
The system was built to be safe with fake agents. Before real models run unattended, five things were still missing:
1. **Correction loops could not end:** nothing ended a loop that repeated, nothing told a finding the change caused from one that was already there, and escalations did not say what had been tried.
2. **Verification could not be shown to be real:** one verifier's opinion could fail a task; "done" could mean only that a length check ran; the verifier could share the writer's model.
3. **The harness had no measure of its own cost and value:** nobody could say which review steps change outcomes.
4. **Money and models needed hygiene:** caps, routing by step type, and no model switches mid-task.
5. **Unattended runs needed safety rules,** and the system needed a way to learn from its failures **without being able to change its own judge**.

## Principles applied throughout
- **What must never happen is enforced in code:** a database grant or guard, a gateway check, a startup gate, or a CI test. Never a sentence in a prompt. Each rule and its test is listed in `docs/security/never-break.md`.
- **Every new gate ships in observe mode,** with a promotion step that needs a person (`wf.set_gate_mode`, wf_human only, with a note). The steps are in `docs/gates-catalogue.md`.
- **The system cannot edit its own judge.** Verifier checks, thresholds, golden and held-out sets, approval and send rules, spend caps, permissions, isolation and tool definitions are read-only to agents and to the improvement loop, each with a test.
- **Every new rule has a mutation check:** the rule switched off, its test seen failing. 49 mutants for batches 1–6 and 22 for batch 8, all caught.

## Decisions, by batch

### 1. Completion checks and loop limits (migration 0016)
- **Each finding is tagged:**
  - *style* (dropped);
  - *pre-existing*, if it also fails on the state before the task (reported, never blamed on this change);
  - *new*.
  Only new findings fail a task. *Why:* a writer should not be sent round a loop for problems it did not cause.
- **Repeats are marked:** a finding that repeats is marked "still open (raised in round k)", with an instruction to fix that class everywhere.
- **Escalations carry history:** the round count and every enforced verdict tried. *Why:* the person who takes an escalation needs the history, not a fresh start.
- **Later rounds:** the verifier sees what changed since the previous version (the work only, never earlier verdicts).

### 2. Trusted verification (migration 0017)
- **Quorum (gate `quorum`, observe):** a finding stands only if 2 of 3 independent voters raise it. Fail closed: errors and unknown answers are not votes, and too few valid votes is a failure.
- **Real check (gate `real_check`, observe):** a task is not reported done unless a real check ran, not only length or non-empty checks.
- **Verifier independence (gate `verifier_independence`, observe):**
  - the verifier must not share the writer's provider and model;
  - enforce refuses to start unless a person's override is logged.
- **Check runs:** registered checks run with a timeout. An unknown result fails. A check marked flaky-prone runs twice, and if the two runs disagree it fails as flaky.
- **Console:** the task page shows how each task was verified.

### 3. Lean harness
- **The audit:** `pnpm harness:audit` measures, per gate, its runs, the outcomes it changed, false alarms and cost, plus correction rounds.
- **A/B on fixtures:** each review step is run off and on over the seeded corpus. It is written to `docs/quality/harness-log.md`, with an empty column for M1's real numbers.
- **Candidates to remove:** a step that never changes an outcome is marked a candidate. **Nothing is removed automatically;** a person decides. *Why:* fake numbers measure wiring, not value.

### 4. Money and model hygiene (migration 0018)
- **Routing:** models are chosen by step type (cheap tiers for classification and extraction, large for judgment and client text), and the reason is recorded.
- **Model locked per task:** the model is locked at the first turn. A resume on another model, or a reply from another model, fails. The tool list is frozen for the task. Client notes come after the stable prompt parts, so cache prefixes stay stable.
- **Spend caps (gate `spend_caps`, observe):**
  - per task and per client month, at 3–5× a normal run (default 4×);
  - an alert at 80%;
  - enforce stops the run.
- **Console:** the Alerts page shows cap alerts and cache hit rates. A warning fires above 15 tools on one agent.

### 5. Unattended-run safety (migration 0019)
- **Problem reports:** agents can report a problem (`report_problem`: tool broken, data missing, unreadable, instruction unclear, check wrong, source unreachable). Reports land on Needs-me.
- **Unreadable is not empty:** an unreadable source is reported as "unreadable", never as "nothing found".
- **Recheck before acting:** an approved outside write must recheck the item against the live source right before acting. Registration refuses a tool without a recheck.
- **Sign-offs scale with risk (gate `risk_review`, observe):** internal 0, client-facing 1, bulk or money 2. The system sets the number from the tool. An agent never does.
- **Mixed agents are refused:** an agent that reads untrusted text cannot also write or send. The quality log moved to its own agent.
- **"Maybe sent" is a person's decision:** "it was sent" records it done, "it was not sent" allows one retry, and nothing reruns otherwise.

### 6. Bounded self-improvement (migration 0020)
- **Capture:** each outcome is recorded as a failure record per client, with its versions, categorised, untrusted and phone-masked. Outcomes are verifier rejections, escalations, approval rejections, operator edits and client replies.
- **Evaluation sets:**
  - golden;
  - must-pass;
  - a held-out set (about 30%, re-sampled weekly) that only the judge role (`wf_verifier`) can read. The loop gets aggregates only.
- **What may change:** only versioned prompt wording, report-template wording and client notes. Wording comes from a fixed library, never pasted from failure text.
- **Auto-apply only if all of these hold:**
  - training and held-out both improve beyond the noise of 3 runs;
  - zero regressions on golden or must-pass;
  - the held-out catch rate and false positives are not worse;
  - cost rises by at most 10%;
  - the change does not make reports shorter or vaguer;
  - it is scoped to one client;
  - it is the only automatic change in 24 hours (code and database).
  Anything else is queued for a person. A rule for all clients needs at least 2 clients with the same issue, plus a person.
- **Live monitoring:** live results that get worse beyond the thresholds roll the change back automatically, with the reason. Unused global rules are flagged after 30 days.
- **Console:** `/improvements` shows what changed, why, its evaluation and live effect, with one-click Undo. It also holds proposals, weekly trends and the weekly digest.
- **Anti-gaming check:** `bi.report_complete` (c4).

### 8. Add-on A–E (migration 0021)
- **A. Fail closed:**
  - every judgement runs under `judgeClosed`: an error, a timeout (default 120 s) or an unknown verdict escalates and never passes;
  - a review that errors part way escalates the task;
  - nothing checked is not a pass;
  - a finding is met only when `met` is exactly true;
  - unknown tools, unknown input fields and unknown verdicts are rejected.
- **B. Wording cannot trick the gateway:**
  - a free-form input audit: only four fields take free text, and no tool that acts outside has any;
  - each of 34 tools is attacked with equivalent spellings of its name and with authority fields; claims in free text are tested against a gated tool;
  - the never-break rules are listed with links to their tests.
- **C. Sandbox:** ADR-0027; gate `sandbox_required` (observe); an M1 blocker for real client data.
- **D. Review separation:**
  - the verifier's rules (definition and check code) are fingerprinted. The orchestrator keeps private copies and escalates every review if they change after start. Preflight compares them with a copy a person locked (`wf.lock_rules`, wf_human only, append-only; gate `locked_rules`, observe);
  - the verifier can never be given a task;
  - agent roles cannot record verdicts, change verification methods, criteria, golden sets or gates;
  - a wrong-check fixture: workarounds are refused, and reporting the check plus "infeasible" escalates.
- **E. Dev setup:**
  - `.claude/settings.json` deny rules (reading `.env`, hard resets, force pushes, merges, edits to fixtures, checks, the verifier and the settings and hook files);
  - a Stop hook (`scripts/stop-check.sh`: typecheck plus unit tests, exit 2, at most 3 tries, then the human is told);
  - `.github/CODEOWNERS`.

## Where the specs conflicted
The later spec won:
- 1 automatic change per 24 hours, not 3;
- no few-shot examples among the changes allowed;
- both training and held-out must improve beyond noise;
- a global rule needs 2 or more clients plus a person;
- transcripts are never pasted into prompts;
- the weekly digest is on the console.

## What was deliberately NOT done
- **No real-model measurement of anything.** Recall, false positives, quorum value, catch rates, prompt quality, real costs and cache rates all need M1 (ADR-0019). Every number in the quality log is fake mode.
- **No gate was promoted to enforce.** Promotion is a person's decision, made with measured numbers.
- **No step was removed,** although the A/B marks `real_check` and the shadow verifier as candidates. Fake runs cannot show a step is useless.
- **No few-shot examples or free-form prompt rewriting by the loop.** It may only pick wording from a fixed library. Model-written wording would be another model judging itself.
- **The loop does not touch checks, thresholds, sets, permissions, caps, tools or its own rules,** even with good evidence. Those changes go to a person.
- **No sandbox implementation** (ADR-0027). Only the startup check and the blocker.
- **No cryptographic attestation** of the sandbox or of rule locks: they protect against forgetting, not against a malicious operator.
- **The gateway does not try to detect "bad wording".** It never reads wording for decisions at all, which is the stronger property. Keyword filters were rejected: they can be evaded and give false confidence.
- **A writer that writes exactly what a wrong check demands still passes.** The system cannot know a check is wrong. The defence is upstream (locked checks, changed only by a person), and real-model behaviour is measured in M1. A test pins this limit so nobody mistakes it for a guarantee.
- **CODEOWNERS is not enforced** until branch protection requires code-owner review on GitHub. That is a repository setting for the owner.

## Consequences
- **More escalations to a person** while gates are in observe mode. This is intended, until M1 numbers justify promotion.
- **Locking the verifier's rules:** each change to the verifier's definition or a check's code needs the copy re-locked by a person before `locked_rules` is enforced.
- **Real client data is blocked** until a sandbox is deployed and `sandbox_required` is promoted.
