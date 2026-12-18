# Operator console: report

Date: 2026-12-17. **Fakes, recorded fixtures and uploaded exports only:** no real credentials, no real sends, no spend. Test runs are drafted by a deterministic fixture agent, not a model. Design and threat model: ADR-0025.

## Your stars guide
The guide was used to choose tooling.
- **Libraries:** nothing in it is an auth, session, CSRF or CSV library. Those are built on Node built-ins (`node:http`, `node:crypto` scrypt and `timingSafeEqual`) and zod, so there are no new dependencies.
- **Browser testing:** #16 microsoft/playwright-cli fits, but it is a third-party agent tool, which you asked me not to install. The browser test uses the Playwright library already in this environment instead.
- **Security audit:** #116 cloudflare/security-audit-skill (MIT) fits well. It was not run: it starts sub-agents, and its README estimates $17-51 for a medium repo. It is recommended as your next step on the console.
- **Not used:** #93 Claude-Red and #115 Claude-BugHunter, which are for authorised testing and are third-party agent tools.

## What was built
### Core
1. **Migration 0014:**
   - Approvals store `content_hash` and a masked `action_view`.
   - Deciding needs the matching hash and the operator's name, and rejecting needs a reason (WF100).
   - `approval_voids` records voids; void approvals cannot be decided or used.
   - Gate promotion requests are decided by a person.
   - `operator_document_put` is the operator's only document write: imports and proposals, audited and untrusted.
   - `wf_human` can read `task_dependencies`.
   - The migration rolls back exactly, as the existing per-migration test checks.
2. **Gateway:**
   - Approval-gated tools compute their exact content.
   - The request records its hash.
   - At send time, changed content voids the approval and nothing is sent.
   - A rejection of the same content is refused.
3. **Engine and queue:** wiring for the above.
4. **Send tools:** they now produce exact content and views (template, body, recipients masked to the last 4 digits, report, page or proposal versions).

### Console (`domains/shopify-bi/src/console/`)
1. **Needs me:** waiting items, in groups:
   - drafted reports waiting to send;
   - draft sends (win-back, cart reminders);
   - escalated tasks with kind, best attempt and why (`listBlockedTasks`);
   - other blocked tasks;
   - gate-promotion requests.
2. **Approval view:**
   - Shows the exact message, template, masked recipient, client, report version and the verifier result for that report.
   - Approve submits the content hash shown.
   - Edit is for drafted proposals only: recipients can only be removed, and offers come from the configured list.
   - Reject needs a reason and cancels the waiting send.
   - Approving records who, when and the content hash.
3. **Runs:** per client and period: scheduled, running, waiting for a person, done or failed, with the reason and a link to the task. Each task page shows its verdicts, outputs (as untrusted text) and events.
4. **Verifier:** what was caught (decision, failed checks, reasons), and pass and reject counts per client and week.
5. **Costs:** model and tool cost per client per report, per week and per month, summed exactly. Each month is compared with the monthly fee you enter per client, showing the margin.
6. **Alerts:** ambiguous sends, expired leases, stuck tasks (30 minutes), retrying tasks, and objectives at 80% or more of their spend cap.
7. **Test runs:**
   - Choose a client and week, then Run.
   - The page refreshes itself (no JavaScript) and shows status, cost, every verifier check, the drafted report and the exact message that would be sent.
   - It cannot send (see Proofs).
8. **Import:**
   - Order and returns exports are accepted as CSV. The size, type and content are checked.
   - Columns are validated with zod, and missing ones are listed.
   - Money is converted to integer paise, and missing values are never guessed.
   - Each import is stored per client, versioned and labelled "uploaded export, not live".
   - Reports from an import must disclose it and its date range.
9. **Clients:** schedule, thresholds, data source, last report, next run and fee. Adding or editing uses a validated form that writes `<validated id>.json` atomically.

### Security
- **Login:** a single scrypt-hashed operator account, set with `pnpm console:passwd` outside the repository, mode 0600.
- **Limits:** 5 failures per address or 20 overall in 15 minutes locks login.
- **Sessions:** HttpOnly, SameSite=Strict cookies, expiring after 30 minutes idle or 8 hours.
- **Requests:** CSRF tokens plus a same-origin check on every POST. Every action and refusal is audited. The console binds to 127.0.0.1 unless told otherwise.
- **Pages:** a no-script CSP and `frame-ancestors 'none'`. Untrusted text is escaped, labelled and phone-masked.

## Found and fixed along the way
- **The browser test found a real bug.** With `Referrer-Policy: no-referrer`, Chromium sends `Origin: null` on form posts, so the console refused its own uploads. The policy is now `same-origin`, and the origin check stays strict.
- **Phone masking was too eager.** It mangled digit runs inside share tokens. It now masks only standalone numbers.
- **A fixture-agent bug:** it wrote "COD RTO rate:: data unavailable", with a double colon.

## Deviations from your spec, and why
- **No Edit for report sends.** Edit exists for drafted proposals only. A report message is an approved template plus a link to the verified report, so editing it would mean free text. Reject and re-run instead.
- **"Real source" cannot be enabled.** No real adapters exist, so the option is shown disabled, and `live` clients get "data unavailable".
- **The fee is in USD.** That keeps the margin exact without an exchange rate I would have to invent.
- **The test-run report is drafted by a fixture agent.** It is deterministic, not a model, because real-model work is still blocked on M1.
- **The would-be message shows a link placeholder.** The share link only exists after publishing.
- **Phone masking of outside text is a pattern.** It masks standalone numbers of 9 or more digits. Recipients built by the tools are always masked.

## Test results (actual output)
```
pnpm typecheck -> OK
pnpm test      -> 433 / 433 on 3 consecutive runs (116.9 s, 114.4 s, 116.7 s):
                  217 unit, 195 db, 21 chaos; no unhandled errors; no leftover databases or roles
```
- **The 408 existing tests** all pass. Five existing BI tests were updated for the new rules: approvals now need the operator and the content hash, and masking keeps the last 4 digits instead of 2. No assertion was weakened.
- **25 new tests:**
  - 3 core unit tests (content binding);
  - 8 console unit tests (CSV, escaping, authentication);
  - 13 console database tests, including the Playwright browser check;
  - 1 automatic rollback test for 0014.

## Mutation results
| Mutant | Result |
| --- | --- |
| Content-hash binding skipped at send | 3 tests fail (core unit, console edit-after-approval, and the test-run check via the extra send) |
| Login requirement removed | 2 fail |
| CSRF token not checked | 1 fails |
| Run can send (send tools in the test-run registry, assertion removed) | 1 fails. My first attempt was invalid: it referenced a helper that does not exist, so the file failed to load and all tests were skipped. I redid it properly. |
| Import isolation (project filter dropped) | 1 fails |

## Proofs asked for
| Requirement | Test |
| --- | --- |
| Approving records the content hash, the operator and the time | approval view test; a different hash is refused (409, WF100) |
| Editing after approval voids it | approve, then edit (proposal v2), then send: refused `approval_void`, nothing delivered, a void row recorded, and the view shows VOID |
| A rejected item cannot send | reject (reason required), then the task is cancelled, retry is refused, approving is refused, and nothing is delivered |
| No action without login | every page redirects and every POST and upload gets 401; the database is unchanged |
| CSRF rejection | wrong or missing token, cross-origin Origin and a bad upload token all get 403; audited |
| Hostile text renders inert and triggers nothing | a hostile CSV cell (`<script>`, `<img onerror>`, an instruction, a phone number) is escaped, labelled and masked. In Chromium: no script, image, iframe or object, no dialog, no requests but the page and stylesheet, no approvals, no sends. Hostile notes in task outputs and reports are rendered the same way. |
| Recipients are masked | approval views and test runs show `+xxxxxxxx0001`; the full number never appears |
| The Run button cannot send | the registry has no send, store or draft tools; the plan has only a draft task; no approvals; nothing delivered |
| Import rejects wrong columns, oversized and non-CSV files | 422 with missing columns, 422 for an empty required cell, 413, and 415 (zip signature, `.xlsx`); nothing stored |
| One client's import is invisible to another client's task | client A's task: `document_list("import")` is empty, `document_get` is null, reads return only A's records, and `exportSources` for A has no label |
| End to end from CSV | an import with a hostile cell and a returns export, then a test run: the verifier passes. All 7 quoted figures equal the hand-worked ones (`HAND_WORKED` in `console-helpers.ts`), counted on the client's local days (Asia/Kolkata; updated after review C7): 5 orders, gross ₹5,200.50, discounts ₹160.00, refunds ₹500.00, net ₹4,638.50, AOV ₹927.70, COD share 20.00%. Order #1005 (16 Nov 03:00 IST) is in the week; #1006 (23 Nov 01:30 IST) is not. The report states "uploaded export, not live, covering 2026-11-16 to 2026-11-23"; COD RTO is "data unavailable" because no courier data is in the export. |

## Left out
- **Charts.** Your spec said no charts library.
- **Real-model test runs.** They need M1.
- **Real sources and sends.** Fakes only.
- **Report hosting.** Not built.
- **Multi-operator accounts, roles, 2FA and persistent sessions.** One operator by design.
- ~~Editing client offers in the form.~~ Added after the review (C15): offers are edited as `id|text|code` lines.

## After the review: "Fix all findings"
All fifteen findings in [the review](../reviews/console-review.md) are fixed, tests first. Each review reproduction (R1 to R7) is now a regression test asserting the fixed behaviour; the review lists which.

| Finding | What changed | Commit |
| --- | --- | --- |
| C1 | `send_approved_draft` refuses any proposal version that is not the latest, before an approval is requested and again at send. An edit voids every unused approval of the proposal (new audited `wf.operator_void_approval`, migration 0015) and lets the waiting task ask again. | f68a4a2 |
| C2 | The import checks the new file together with the stored other half before storing. "Discard the stored returns" is offered for orders that no longer fit. Loading never throws: a bad stored state makes that client "data unavailable: …" and never stops startup. | 20355d1 |
| C3 | Host allowlist; any other Host gets 421. | ed72693 |
| C4 | Malformed cookies ignored. Any 127.x address is loopback; the CLI binds 127.77.0.1 on Linux and warns elsewhere. The residual risk is in ADR-0025. | ed72693 |
| C5 | The CLI refuses a superuser, a BYPASSRLS role or the schema owner. `pnpm console:login` creates the console login. | ed72693 |
| C6 | Refunds already in the orders export are not added again; the returns must match them exactly. | 20355d1 |
| C7 | A client's day is its local day, for every tool, the verifier, the scheduler and import ranges (`timezone.ts`). | a63612a |
| C8 | Approvals that are not sends are decided with a note; accept-with-caveats completes the task on its best attempt. | f9351bc |
| C9 | The client form has create/edit modes; creating an existing id is refused. | ed72693 |
| C10 | One engine per test runner (shared start promise). | ed72693 |
| C11 | The password check always runs; the audit keeps only whether the username matched. | ed72693 |
| C12 | Every recipient is in the view and on the page (view limit 1 MB, 0015). | f68a4a2 |
| C13 | Test runs are left out of report counts and costs, shown on their own, and counted in the margin. | f9351bc |
| C14 | "Stuck" is time since the last status change. | f9351bc |
| C15 | Edit 404 for a missing proposal; "verified; send rejected" on Runs; test runs resumed at start; fake seed kept; offers editable; default clients folder `~/.workforce/clients`; generic 500 page with the error logged masked; a warning when importing for a client whose source is not `export`. | 20355d1, ed72693 |

Also changed: a client refresh keeps its outbound fakes, so the delivery records that reconciliation checks survive a new import.

### Test results after the fixes (actual output)
```
pnpm typecheck -> OK
pnpm test      -> 461 / 461 on 3 consecutive runs (109.5 s, 110.2 s, 113.6 s); no unhandled errors; no leftover databases or roles
```
- **28 new tests:** T1 to T4 and the fixes. These are in `console-imports.test.ts` (4), `console-hardening.test.ts` (12) and `timezone.test.ts` (3). There are 2 more in `console.test.ts` (and the old edit test was rewritten as T1), 6 more console unit tests, and 1 automatic rollback test for migration 0015.
- **Updated existing tests:** the edit test now expects the stricter behaviour (the edit itself voids the approval; the old version is refused as `stale_version`). The test-run check now compares deliveries before and after instead of an absolute count. One action test now sends the latest proposal version. Two tests post the client form's new `mode` field, and one checks the new refusal message. The hand-worked figures changed with C7 (above). No assertion was weakened.

### Mutation results for the fixes
| Mutant | Result |
| --- | --- |
| C1: stale-version refusal removed (precondition and send) | 1 test fails |
| C1: an edit does not void approvals | 2 fail |
| C2: the import skips the combined check | 2 fail |
| C2: loading throws on an inconsistent state | 1 fails |
| C3: Host check off | 1 fails |
| C4: a malformed cookie throws | 1 fails |
| C5: superuser allowed | 1 fails |
| C6: an exported refund is counted again | 1 fails |
| C7: no local-day localization | 3 fail (unit, imports, end-to-end figures) |
| C7: fetch not widened by a day | 2 fail |
| C8: accept-with-caveats not applied | 1 fails |
| C9: create replaces an existing client | 2 fail |
| C10: engine start not shared | 1 fails |
| C11: password check skipped for a wrong username | 1 fails |
| C13: test runs counted as reports | 2 fail |
| C14: stuck measured by `updated_at` | 1 fails |
| T4: escalation reasons rendered raw | 1 fails. My first attempt was invalid: it failed on a missing import, not on raw output. I redid it properly. |

### Noticed, not changed
A test run for a client without `reports:write` is refused `artifact_write`, submits without its report, and escalates as "oscillation" with "artifact report is not part of the deliverable". The escalation is the right outcome, but its reason does not say "permission denied". That would be a clearer message; it is left for a later change.
