# Operator console: review

Date: 2026-12-18. Scope: everything added for the console, at commit `c4cdb5e`:
- `domains/shopify-bi/src/console/*`;
- migration 0014;
- the content binding in the gateway, queue and engine;
- the send tools' `actionContent`;
- the console tests.

**Method.** I read every file. Each behavioural finding marked "reproduced" was confirmed with a throwaway test run against a live console and database. That test asserts the current, wrong behaviour; it is kept outside the repo for the fix phase. Nothing has been fixed yet.

## Summary
| # | Severity | Finding | How confirmed | Fix |
| --- | --- | --- | --- | --- |
| C1 | High | An edit that removes a recipient can still end with that recipient being messaged | Reproduced | Fixed (f68a4a2) |
| C2 | High | Re-uploading an orders export can store it, report "nothing was stored", and stop the console from starting | Reproduced | Fixed (20355d1) |
| C3 | Medium | No Host-header check: a DNS-rebinding page can reach the console as its own origin | Reproduced | Fixed (ed72693) |
| C4 | Medium | Session cookies on 127.0.0.1 are shared with every other local web app; a malformed cookie breaks every page | Reproduced (crash); design (sharing) | Fixed (ed72693) |
| C5 | Medium | The console connects with the database admin login and only switches roles per query | By reading | Fixed (ed72693) |
| C6 | Medium | A returns export is added on top of the orders export's own refunded amounts (double counting) | By reading | Fixed (20355d1) |
| C7 | Medium | Day and week boundaries are UTC, not the client's time zone (pre-existing in the BI tools; imports make it visible) | By reading | Fixed (a63612a) |
| C8 | Medium | Non-action approvals (accept with caveats) show an Approve button that always fails | Reproduced | Fixed (f9351bc) |
| C9 | Low | "Add a client" with an existing id silently replaces that client | Reproduced | Fixed (ed72693) |
| C10 | Low | Two test runs started at once start two engines; one is never stopped | Reproduced | Fixed (ed72693) |
| C11 | Low | Login timing reveals the username; failed logins store the typed username in the audit log | By reading | Fixed (ed72693) |
| C12 | Low | The approval view lists only the first 50 recipients, while the approval covers all of them | By reading | Fixed (f68a4a2) |
| C13 | Low | The Verifier and Costs pages mix test runs with real runs | By reading | Fixed (f9351bc) |
| C14 | Low | The "stuck" alert never fires for a task that keeps heartbeating | Confirmed in the trigger | Fixed (f9351bc) |
| C15 | Low | Smaller robustness and UX issues (list below) | By reading | Fixed (20355d1, ed72693) |

Test gaps: T1 to T4 below (all four now have tests: see the console report).

## Status (after "Fix all findings")
All fifteen findings are fixed. Each review reproduction (R1 to R7) is now a regression test that asserts the fixed behaviour:

| Reproduction | Regression test |
|---|---|
| R1 (removed recipient messaged) | `console.test.ts`: "editing a draft after approval voids the approval: the old version can never be sent, and a removed recipient is never messaged (T1, review C1)" |
| R2 (imports corrupt state, startup fails) | `console-imports.test.ts`: "orders that no longer match the stored returns are refused …" and "an inconsistent stored state never stops startup …" |
| R3 (accept with caveats cannot be approved) | `console.test.ts`: "an escalated task's accept-with-caveats approval is decided in the console with a note …" |
| R4 (malformed cookie breaks every page) | `console-hardening.test.ts`: "a malformed cookie … does not break any page" |
| R5 (add-client overwrites) | `console-hardening.test.ts`: "'Add a client' with an existing id is refused (422) …" |
| R6 (two engines) | `console-hardening.test.ts`: "two test runs started at once start one engine" |
| R7 (no Host check) | `console-hardening.test.ts`: "a request under a foreign Host name is refused with 421 …" |

Mutation checks for the fixes are listed in the console report.

## Findings

### C1 (High): an edit that removes a recipient can still end with that recipient being messaged
- **What happens:** `send_approved_draft` sends the proposal version named in its arguments, even when a newer version exists.
- **Reproduced:**
  1. Approve version 1, then edit it to version 2 without customer X.
  2. The pending send is correctly voided.
  3. The agent retries the same call (still version 1), which files a fresh approval request.
  4. The console offers Approve: its "stale" check compares against `latestProposalVersion` recorded in that new request, which is already 2.
  5. Once approved, the message goes to customer X, the recipient the operator removed.
- **Why the safeguards miss it:** the content hash is honest here, since it covers version 1's recipients. But the console presents the request as current, and the summary's "latest is v2" note is easy to miss.
- **Related:** after an edit, the console says "the task will request approval of the new version". That is not true: the task stays blocked on the old pending approval, `retry` is refused (WF079), and the operator's only option is Reject, which cancels the task.
- **Fix:**
  - `send_approved_draft` refuses a version that is not the latest (in `actionContent` too, so no approval is ever requested for a stale draft).
  - The console's stale check compares the request's `proposalVersion` with the latest version.
  - After an edit, the waiting send is resolved so it re-requests approval for the new version: the console voids the old pending approval through a human-callable void path, then retries the task.

### C2 (High): a re-uploaded orders export can be stored, reported as not stored, and stop the console from starting
- **Reproduced:**
  1. Upload orders, then returns.
  2. Re-upload orders without an order the returns refer to.
  3. The new orders version **is stored**, but the page says "Nothing was stored" (422). Storing succeeds; it is refreshing the client's host afterwards that throws `ImportError` from `applyReturns`, and the handler treats that as a parse error.
  4. The client's in-memory data stays at the old version.
  5. `buildHost` now throws at startup, so the whole console fails to start because of one client's data.
- **Fix:**
  - Validate the combined state (new orders with the latest returns, or new returns with the latest orders) **before** storing.
  - Never let one client's inconsistent import break startup: that client gets "data unavailable: the export and returns do not match" and the console shows why.

### C3 (Medium): no Host-header check (DNS rebinding)
- **What happens:** the server answers any `Host`, and `sameOrigin` compares `Origin` with the request's own `Host`.
- **The attack:** a page on `attacker.example` that rebinds its DNS to 127.0.0.1 can load `/login`. Its posts pass the origin check, because Origin and Host are both `attacker.example`.
- **Why the damage is limited today:** the session cookie belongs to `127.0.0.1`, so a rebinding page never has a session. Login is rate-limited and needs the password.
- **Why it still matters:** it is the standard hole in localhost servers, and a guessed or reused password would make it a full compromise.
- **Reproduced:** `GET /login` with `Host: attacker.example:<port>` returns 200.
- **Fix:** accept only the bound address and port (`127.0.0.1:<port>`, `localhost:<port>`, and any names configured explicitly); answer 421 or 400 otherwise.

### C4 (Medium): cookies on 127.0.0.1 are shared across ports; a malformed cookie crashes every page
- **Sharing:** browsers do not separate cookies by port, so every web app the operator runs on 127.0.0.1 receives `wfc_session` in its requests (for example a dev server, or anything opened by a local tool). HttpOnly stops scripts reading it, but not those servers. This is a real session-theft path on a developer machine. ADR-0025 does not mention it.
- **Crash, reproduced:** a cookie that `decodeURIComponent` cannot decode, which any local app can set, makes every request return 500, including `/login`. The operator cannot even log in until they clear cookies.
- **Fix:**
  - Parse cookies defensively and ignore bad ones.
  - Bind by default to a dedicated loopback address (for example `127.77.0.1`) that other apps do not use. Cookies are keyed by host, so this isolates the session.
  - Optionally serve HTTPS with a `__Host-` cookie.
  - Record the residual risk in ADR-0025.

### C5 (Medium): the console connects with the admin login
- **What happens:** `pnpm console` uses `createPool()`, which connects as whatever `PG*` says, in practice the database admin or schema owner. Every query does `SET LOCAL ROLE wf_human` or `wf_orchestrator`, and the test-run engine runs as `wf_worker`. A mistake in any query path, or a missed `SET ROLE`, would therefore run as the owner.
- **The spec:** "uses the existing permission paths in the database". This is met per query, but not at the connection.
- **Fix:** connect as a dedicated login that is a member of `wf_human`, `wf_orchestrator` and `wf_worker` only (`provisionLogin` already exists), and refuse to start as a superuser or the schema owner.

### C6 (Medium): returns are added to refunds the orders export already shows
- **What happens:** `applyReturns` does `refundedAmount += refund`. A real Shopify order export already reports refunds in "Refunded Amount", so uploading the returns export as well would count those refunds twice. Net sales and refunds would then be wrong without any error.
- **Why the tests miss it:** the end-to-end CSV used a Refunded Amount of 0, so it could not show this.
- **Fix:** never guess. Refuse a return for an order whose exported Refunded Amount is not zero, unless it exactly equals the returned amount, in which case it was already counted. Say which in the error.

### C7 (Medium, pre-existing): UTC day boundaries
- **What happens:** all compute tools bucket by `createdAt.slice(0, 10)`, which is the UTC date.
- **Effect for Indian clients:** an order placed between 00:00 and 05:30 IST falls into the previous day, and on a Monday morning into the previous week. Weekly totals, the export's date range, anomaly windows and cohort months all shift.
- **Why it surfaces now:** the scheduler is already client-local (`localDay`), so the triggers and the numbers disagree. The import path makes this easy to hit.
- **Fix:** compute days in the client's time zone (pass it through `ClientRuntime`). This changes every hand-worked figure that crosses midnight IST, so it needs care.

### C8 (Medium): accept-with-caveats approvals cannot be approved in the console
- **What happens:** "Needs me" lists every pending approval, including non-action ones. Their page shows "Approve this exact message" with an empty content hash, and posting it fails with 400 ("Missing content hash").
- **Reproduced.**
- **Fix:** for non-action approvals, show what they are (escalated task, best attempt, approval summary) and approve without a content hash. That is a different action, `accept_with_caveats`, which goes through `resolve_blocked`.

### C9 (Low): "Add a client" overwrites an existing client
- **What happens:** the save route treats a new-client form with an existing id as an edit, and keeps the old offers.
- **Reproduced.**
- **Fix:** a form `mode` (create or edit); creating an existing id is refused.

### C10 (Low): concurrent test runs start two engines
- **What happens:** `TestRunner.start` checks `this.engine` before an `await`, so two simultaneous runs both start an engine. The first is overwritten and never stopped, leaving a background claimer.
- **Reproduced:** two engine starts.
- **Fix:** cache the start promise.

### C11 (Low): login timing and logged usernames
- **Timing:** `user === operator.username && verifyPassword(...)` only runs scrypt for the right username, so the response time reveals it. Always run the verification.
- **Logged usernames:** `login_failed` stores the typed username. A password typed into the username field by mistake ends up in the audit log. Store only whether the username matched.

### C12 (Low): the approval view shows only 50 recipients
- **What happens:** the content hash covers every recipient and body, but the page lists the first 50. Approving a larger send means approving recipients the operator was not shown, which contradicts "show the exact message and recipient".
- **Fix:** show all of them (paged, masked), or show the count prominently and require an explicit "I have reviewed all N" check. The view should then carry every recipient (masked) up to the proposal limit (1000).

### C13 (Low): test runs mixed into real numbers
- **What happens:** the Verifier page's weekly pass and reject counts, and the Costs page, include test-run objectives, which also have a `plan:draft` task. That skews "how often reports fail verification" and per-client costs.
- **Fix:** label test runs and exclude them from the counts (or show them separately).

### C14 (Low): the "stuck" alert cannot fire for a heartbeating task
- **What happens:** a heartbeat updates `lease_expires_at`, and the task trigger sets `updated_at` on every update. "Stuck" is defined as `updated_at` older than 30 minutes, so a task that loops forever while heartbeating is never shown.
- **Fix:** base "stuck" on progress: time since the last status change (`task_events`) or the last checkpoint, not `updated_at`.

### C15 (Low): smaller issues
- **Edit crash:** the edit POST uses `doc!.content`, so a missing proposal gives a 500 instead of a clear message.
- **Rejected sends look failed:** rejecting a report send cancels the publish task, which makes the whole objective FAILED. The Runs page then shows "failed" for a report that was verified and stored and only had its send rejected. Show "send rejected" instead.
- **Interrupted test runs:** a test run in flight when the console restarts is never resumed (the engine starts lazily), and its page shows "running" forever.
- **Client form:**
  - re-saving a fake client drops its `seed`, which changes its data;
  - offers cannot be edited;
  - the registry file is written into the repository's `clients/` folder by default. Prefer a folder outside the repo for real clients.
- **Error pages:** they show the raw error message (escaped and masked). That is acceptable for one operator, but a database error can reveal schema details.
- **Imports into non-export clients:** an import stored for a client whose data source is not `export` is never used, and the page does not say so.

## Test gaps
- **T1:** no test that a recipient removed by an edit can never be messaged, whatever the agent retries (C1).
- **T2:** no test of the orders and returns interplay across re-uploads, or of startup with an inconsistent import (C2).
- **T3:** no test of a foreign `Host` header, or of a malformed or foreign cookie (C3, C4).
- **T4:** the hostile-rendering tests cover imports and test-run reports. They do not cover the Needs-me page (escalation reasons, gate evidence) or the task page with hostile verdict reasons and outputs. The code escapes those, but nothing proves it.

## What held up
- **Content binding:** the gateway voids an approval when the content changes after approval, and the database refuses a decision on any hash but the request's. Both have tests, and both were shown to fail under mutation.
- **No action without login, CSRF and Origin checks, no-script CSP:** tested, including in a real browser, which also found the `Origin: null` bug before release.
- **Test runs cannot send:** this is structural (registry, plan and engine filter) and mutation-checked.
- **Import isolation:** per client in the database, and mutation-checked.
- **The end-to-end figures from the CSV** were worked out by hand and match exactly.

## Recommended order
1. C1 and C2: they can message the wrong person or lose the operator's data state.
2. C3, C4 and C5: they harden the localhost threat model, and ADR-0025 should record what remains.
3. C6, C8, C9 and C10.
4. C7: a cross-cutting change in the BI tools with recomputed hand-worked figures.
5. The rest, with tests T1 to T4.
