# ADR-0031: Honeytokens

**Status:** Accepted. Built with fakes (add-on batch E). Code: `src/core/honeytokens.ts`, migration 0025, `src/tools/gateway.ts`, `src/agents/runtime.ts`, `src/cli/honeytokens.ts`, `src/testing/honeypots.ts`, console Alerts.

## Context
Least privilege and the sandbox (ADR-0027) limit what an agent can reach. They do not tell us when an agent tries to reach something it should not. That could be a prompt injection in a fetched page, a confused agent, or a bug. A honeytoken is a fake secret placed where nothing legitimate ever looks. If it shows up in an agent's prompt or a tool result, something went where it should not.

## Decision
1. **Tokens.**
   - Each client gets random tokens: 3 per area, each at least 16 characters (the spec asks for 8).
   - Within an area, tokens start with different characters and carry different date stamps, so one leaked pattern does not reveal the others.
   - The areas are:
     - an unshared fixture directory;
     - a fake secrets store;
     - a forbidden hostname;
     - an internal service name.
2. **Storage.**
   - Tokens live in `wf.honeytokens`, which no role can read.
   - Runners get them only through `wf.honeytokens_for_scan()` (orchestrator and worker).
   - `wf.rotate_honeytokens` (orchestrator, WF113) replaces a client's set. The CLI is `pnpm honeytokens:rotate -- --client X`.
3. **Scanning.**
   - The gateway scans every tool result. The runtime scans every request it sends to the model.
   - The scan ignores case, and catches a token cut short (a tail of 8 or more characters before a cut marker such as `...` or `[truncated]`).
   - Each string in a JSON result is scanned on its own.
4. **On a match:**
   - The result is withheld.
   - The session refuses every later call.
   - The run stops with failure reason `honeytoken`, even if the same turn also submitted.
   - The worker reports it (`wf.honeytoken_tripped`, fenced), which cancels the whole objective, including the parent and sibling tasks, and raises a security alert. The orchestrator path does the same for objective-level trips.
5. **Never logged in full.** Alerts and audit entries carry only a hint: the area and the first 4 characters. The database rejects a report that carries more.
6. **Fail closed.** If the scanner cannot load, the task fails. It does not run unscanned.
**Domain pipelines** (added after the security review). The Sales, Diagnosis and Inbound pipelines do not go through the worker engine, so each takes a `HoneytokenGuard` and an audit sink as required dependencies and throws without them. In a real run these are `guardLoader(queue)` and `AuditSink` over the queue (`wf.audit_event`, so the entries are in `wf.audit_log`). A trip is recorded by hint. Sales and Diagnosis stop the run and call `onHoneytoken`; Inbound hands the conversation to a person. Cancelling the objective and raising an alert needs `wf.honeytoken_tripped`, which needs a claimed task: a caller that has one does it in `onHoneytoken`. There is no function a worker may call to raise a security alert without a task, so an Inbound trip is in the audit log only.

7. **This is one layer, not a replacement.** Honeytokens only detect, and only when a token is touched. They do not replace:
   - the sandbox and network allowlist (ADR-0027);
   - least-privilege tools and roles (ADR-0013 and ADR-0023);
   - client isolation (ADR-0024).
   An agent that is never lured to a token is not detected.

## Not done, deliberately
- **Tokens are not planted in real infrastructure.** No real secrets store, DNS name or internal service exists yet. `src/testing/honeypots.ts` plants them in fakes (`FakeMachine`). Real plants are on the M1 checklist.
- **No alerting channel** (email, pager) beyond the console's Alerts page.

## Tests
- `test/unit/honeytokens.test.ts`:
  - a probing agent is caught;
  - a truncated listing is caught;
  - a token inside JSON is caught;
  - there are no false positives on the fixtures and fake data;
  - the run stops even after a same-turn submit;
  - the hint never holds the full token.
- `test/db/honeytokens.test.ts`: no role can read the table; rotation; the trip cancels the objective and alerts; a full token in a report is refused.
- The console test for the alerts.
- 14 mutants caught.
