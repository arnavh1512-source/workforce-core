# Add-on report: multi-agent hardening, honeytokens, evals, inbound responder

**Built with fakes and fixtures only.** No network, no API keys, no spend, no real model, no real send. No existing security proof was weakened. Every migration is additive and has a tested down migration. No new engine gate was added, so nothing needed an observe-mode entry. The inbound checks are a domain's own checks: they always block the reply and hand off to a person.

ADRs: [0028](../adr/0028-one-owner-and-lean-concurrency.md) (ownership, concurrency, evals), [0029](../adr/0029-shared-limit-allocator.md) (allocation), [0030](../adr/0030-rule-hygiene.md) (rule hygiene), [0031](../adr/0031-honeytokens.md) (honeytokens), [0032](../adr/0032-inbound-responder.md) (inbound). Compliance: [compliance-assumptions.md](../compliance-assumptions.md).

## Tests added and passing
Before the add-on, the full suite had 672 tests. After each batch it was run 3 times in a row, with typecheck first. Every run had no failures, no unhandled errors, and no leftover databases or roles.

| Batch | Commit | Full suite after the batch (3 runs) | New tests |
|---|---|---|---|
| A: one owner, exactly once | `d4f7310` | 681 | `test/db/ownership.test.ts`, `test/unit/lane.test.ts` |
| B: shared limits | `0c7d3de` | 688 | `test/unit/allocator.test.ts`, runtime test |
| C: rule hygiene | `6637050` | 696 | `test/db/rule-hygiene.test.ts`, console test |
| D: lean concurrency | `eafb1af` | 706 | `test/db/lean-concurrency.test.ts`, `test/unit/fold.test.ts`, scheduler and loader tests |
| E: honeytokens | `6201be5` | 720 | `test/unit/honeytokens.test.ts`, `test/db/honeytokens.test.ts`, console test |
| F: eval upgrade | `c584bf3` | 731 | `test/unit/evals.test.ts`, `test/db/eval-retire.test.ts`, `domains/shopify-bi/test/unit/golden.test.ts`, runtime effort test |
| G: inbound responder | (this batch) | 758 | `domains/inbound/test/unit/{safety-checks,responder,prompts}.test.ts`, `test/unit/boundaries.test.ts` |
| H: docs | (this batch) | 758 | none (docs only) |

G's 3 runs (`check3.sh`):
```
TYPECHECK OK
run 1 exit 0  Tests 758 passed (758) 132.91s unhandled=0
run 2 exit 0  Tests 758 passed (758) 131.55s unhandled=0
run 3 exit 0  Tests 758 passed (758) 128.04s unhandled=0
leftover dbs: 0 roles: 0
```

## Proofs (each is a test)
- **Ten agents, one owner** (A): 10 fake agents, 40 leads, 2 clients, and one owner that stalls holding a lease.
  - Every lead is completed exactly once.
  - The stalled owner's lease is taken over after expiry, and the takeover is audited.
  - Its late write is refused (WF105).
  - Irreversible steps never ran two at a time per client.
- **Ten agents, shared limits** (B): 200 model requests from 10 agents against a fake provider that returns 429 above its limit.
  - 154 requests waited (77%).
  - 0 got a 429.
  - Urgent requests were served first, from a reserve.
  - Every agent was served, so none starved.
  - Log: `docs/quality/allocator-log.md`.
- **Rule hygiene** (C):
  - one piece of evidence is not enough;
  - the system cannot apply a rule;
  - the caps hold;
  - a rule stops after its sunset unless a person re-justifies it;
  - withdrawing a notice flags the rules that depend on it;
  - a board post must quote its source verbatim.
- **Concurrency** (D):
  - a client never runs more than its limit, even with two objectives racing;
  - 31 tools fail to load, 30 load;
  - every delegation records its reason;
  - the fold test runs on the replay provider.
- **Honeytokens** (E):
  - a probing agent that lists a fixture directory and reads a fake secrets store is stopped;
  - a truncated listing is caught;
  - a token inside JSON is caught;
  - the objective is cancelled, including the parent and its sub-agents, and an alert is raised;
  - the full token never appears in an alert, audit entry or log;
  - the fixtures and fake data produce no false positives.
- **Evals** (F):
  - each eval runs 3+ times and reports pass rate, cost, time and calls with their spread;
  - the verifier eval counts caught, missed and false alarms;
  - golden sets need 10+ examples and are frozen;
  - effort is compared per role on replay;
  - saturated cases are listed and a person can retire them.
- **Inbound** (G):
  - the clinic knowledge base answers prices, hours and location with citations;
  - a hostile message after another client's prices and the owner's phone: the tools cannot reach the other client, and a fake model that makes it up anyway is stopped by the checks and handed to a person;
  - an ambiguous enquiry gets one question and no facts;
  - an urgent symptom ("bleeding", "swollen") goes to a person with **0 model calls**, and the reply gives the emergency line;
  - invented prices, medical advice and uncited hours are never sent;
  - a booking hold is placed only after the reply passes the checks;
  - STOP is honoured until START;
  - WhatsApp refuses replies outside the 24-hour window;
  - one owner per conversation;
  - sends are serialised per client;
  - the weekly handoff summary is masked;
  - the golden set (12 examples) passes 3 of 3 runs;
  - prompt versions need staging, and a person to promote them, and can be rolled back;
  - no domain imports another, and the engine imports no domain.
  - Log: `docs/quality/inbound-eval-log.md`.

## Mutation checks
Each rule was switched off in the code or the database (one change at a time), the named tests were run, and the change was reverted. A mutant is "caught" when at least one test fails.

| Batch | Mutants | Caught | Survived at first and fixed by a new test |
|---|---|---|---|
| A | 11 | 11 | none (a race in `own_claim` was found and fixed by the 10-agent test itself) |
| B | 9 | 9 | the urgent reserve was not tested |
| C | 14 | 14 | none |
| D | 11 | 11 | the race test was serialised by the objective lock; rewritten across objectives |
| E | 14 | 14 | a run continuing after a trip in the same turn; a worker reporting the full token |
| F | 15 | 15 | runtime dropping `effort`; a golden file with fewer than 10 examples |
| G | 25 | 24, plus 1 equivalent | a booking reply with no hold; the raw customer number kept; the handoff note stored unmasked (new tests for each) |

G mutants:
- Urgent symptoms: bleeding not urgent; urgent message sent to the model; the urgent check off. All caught.
- Checks: medical advice passes; invented numbers pass; citations not checked; another business named; promises not checked. All caught.
- Responder order:
  - failed checks still sent: caught;
  - a booking reply with no hold: **survived, then caught** by a new test;
  - an opted-out customer answered: caught;
  - two owners per conversation: caught;
  - sends bypassing the lane: caught;
  - duplicate handoff records: caught.
- Channels and isolation:
  - WhatsApp window widened: caught;
  - search reaching another client: caught;
  - raw customer number kept: **survived, then caught** by a new test;
  - handoff note stored unmasked: **survived, then caught** by a new test.
- Prompts: an edited prompt promoted; failed staging promoted; golden failures ignored; prompt path not checked. All caught.
- Boundaries: inbound importing another domain; the engine importing a domain. Both caught.
- **Equivalent mutant: the summary not masking its notes.** Notes are already masked when stored, so the summary's own masking is a second layer, and removing it changes nothing a test can observe. It is kept on purpose.
- While building G, the tests also found a real bug, now fixed. The responder's "make sure a handoff is recorded" step compared the injected clock with the real one, so it added a duplicate "other" handoff. It now compares the count before and after the turn.

## Skipped, and why
- **Owner-only files were not edited** (my own guardrails deny it): `.claude/settings.json` and `.github/CODEOWNERS`. The owner should add these lines by hand.

  In `.claude/settings.json`, in `permissions.deny`:
  ```json
  "Edit(./evals/golden/**)",
  "Edit(./domains/inbound/fixtures/**)",
  "Edit(./domains/inbound/src/checks.ts)",
  "Edit(./domains/inbound/src/safety.ts)",
  "Edit(./src/core/honeytokens.ts)"
  ```

  In `.github/CODEOWNERS`:
  ```
  # Add-on: golden sets, inbound checks and fixtures, honeytokens
  /evals/golden/                              @arnavh1512-source
  /domains/inbound/fixtures/                  @arnavh1512-source
  /domains/inbound/src/checks.ts              @arnavh1512-source
  /domains/inbound/src/safety.ts              @arnavh1512-source
  /domains/inbound/prompts/                   @arnavh1512-source
  /src/core/honeytokens.ts                    @arnavh1512-source
  ```
  (`/migrations/` is already owned, so migrations 0022 to 0026 are covered.)
- **The Anthropic adapter does not send `effort`.** It is fingerprinted in replay only. On the M1 checklist.
- **The fold test is not enforced in code.** Whether a sub-agent is "clearly better" needs a person's judgement (ADR-0028).
- **B6 auto-apply is superseded.** The improvement loop no longer applies rules itself. It marks them recommended, and a person applies them (ADR-0030). The B6 tests were updated to that flow; none were deleted.
- **Honeytokens are planted only in fakes.** There is no real secrets store, DNS name or internal service yet (M1).
- **The allocator is per process**, with placeholder limits (M1).
- **Inbound has no real channel, calendar or model.** The careful agent is scripted, so the golden pass rate shows the wiring and the checks, not a model's quality (M1).
- **Inbound retention and data requests** are flagged in the compliance doc, not built.
- **Spec deviation: honeytokens are at least 16 characters.** The spec asks for at least 8. They are longer so that a cut-off tail of 8 or more characters, which the scanner also matches, is still specific to one token and does not match ordinary text.

## Could not verify
- Anything about a real model's behaviour: whether it obeys the inbound prompt, how often the checks fire on real drafts, and real effort and cost.
- Real provider limits, and real 429 behaviour.
- That a real WhatsApp Business account enforces the 24-hour window the way the fake does.
- The legal assumptions (consent, opt-out, retention, health data). They are assumed and flagged, not legal advice.
