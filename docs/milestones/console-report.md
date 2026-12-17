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
| End to end from CSV | an import with a hostile cell and a returns export, then a test run: the verifier passes. All 7 quoted figures equal the hand-worked ones (`HAND_WORKED` in `console-helpers.ts`): 4 orders, gross ₹5,100.50, discounts ₹160.00, refunds ₹500.00, net ₹4,538.50, AOV ₹1,134.63, COD share 25.00%. The report states "uploaded export, not live, covering 2026-11-16 to 2026-11-20"; COD RTO is "data unavailable" because no courier data is in the export. |

## Left out
- **Charts.** Your spec said no charts library.
- **Real-model test runs.** They need M1.
- **Real sources and sends.** Fakes only.
- **Report hosting.** Not built.
- **Multi-operator accounts, roles, 2FA and persistent sessions.** One operator by design.
- **Editing client offers in the form.** Existing offers are kept as they are; the form edits everything else.
