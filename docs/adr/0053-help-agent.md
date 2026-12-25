# ADR-0053: The Help Agent: companies reach the owner directly

**Status:** Implemented with made-up data only (2026-12-23). No model, email or phone service is connected. Code: migration `help_agent`, `src/help/`, `src/workspace/help-{routes,pages}.ts`. On ADR-0042, ADR-0043, ADR-0049 and ADR-0052. Product decision 18.

## Context
The owner: "build another agent who will be connected to my dashboard and companies too, so when something goes wrong they can direct message me through that". The system's own alerts must arrive in the same place. The owner side must give no way into a company's files or people.

## Decisions
1. **Get help** is on every signed-in page. A message has plain words, how bad it is (I can't work, it's annoying, a question), optionally the page's facts (address without query and with ids replaced, time, app version, error reference) and optionally one file. Everything is shown before it is sent. Text is masked as feedback is, and secrets ("password: ...", keys, long mixed strings) are removed. The database refuses email addresses, long numbers and any fact that is not in its own shape.
2. **Who sees it:** the person, and their company's admins (who read; only the writer replies, closes or attaches). The owner sees what was passed on: company, words, severity, facts and file. No user id or name.
3. **Held conversations.** When the agent answers from the Guide and the message is not urgent and not a known problem, **the owner does not see it** until the person presses "This did not help, tell the owner". No owner function returns it.
4. **The agent is rules.** It is sure only when nothing sounds broken and one Guide topic clearly fits. It asks at most two fixed questions, and only when it passes the message on. The database holds codes, not agent sentences, so the agent cannot write a promise or a request for a secret. A model step (`src/help/model.ts`) may only name a Guide topic; it is off and only fakes have run it.
5. **Known problems** are grouped by area and symptom. The owner gives a title (the owner's alone) and a status text, shown to everyone affected, including later messages. Unmarking undoes it. "Companies with it" counts companies, not messages.
6. **The owner's words are kept as written.** Three drafts may be placed in the reply box; nothing is sent until Send. A reply not yet read can be taken back.
7. **One outage note** shown to every company until taken down.
8. **Attachments** are encrypted with AES-256-GCM under **a key file of their own** (`WF_HELP_KEY`), not the company master key, so the console never holds the key to company files. The company site makes the file on first start; the console reads it. They are opened only through `wf.ws_owner_help_file`, which writes into the company's Changes, and emptied 30 days after closing. Reopening restarts the 30 days.
9. **Alerts** (`ws_help_alerts`): one open alert per kind and company, counting distinct things. Site errors (3 in an hour), agent jobs failing (3 in an hour), an agent process stopped (a job waiting or lease lost for 10 minutes), a spending cap reached, and payments that carry a quote's reference but are too small, refunded or not recorded by the payment sync. They hold ids only. Closing one does not raise it again for the same things. The console checks every 5 minutes and when the box or the dashboard data is opened.
10. **Limits** per 24 hours: a person 10 conversations and 40 messages, a company 50 and 300. **Urgent always gets through:** over a limit it joins the urgent conversation already open, up to a far ceiling of 200 messages a person a day.
11. **Dashboard:** `help` in `dashboard.json`: counts (for the screen crawler), urgent notifications, conversations, alerts, known problems, outage and the events `helpMessage` and `helpAnswered`. Phone and email are an interface (`OwnerPager`) with a fake only.

## For the branches not here
- **Stop button.** The sweep reads `wf.stops`: a stop pressed by a company's admin becomes an alert (the owner's own does not). It is read, never pushed, so an alert can never delay or fail a stop. A waiting job is not called "agent process stopped" while its company is stopped, nor in the first 10 minutes after the start.
- **Owner's town** (`apps/owner-town`): add the Help Agent at a small desk with a red phone. Read `help.events` (and `help.conversations`) from `dashboard.json`: `helpMessage` makes the phone ring and the agent wave while `counts.conversations` is above 0; `helpAnswered` stops it. A click shows `help.conversations`, all as plain text.
- **Backups** (later): `wf.ws_owner_help_event(operator, 'backup_failed', NULL, id)`.

## Limits
- The company town has a plain **Get help** link to the workspace site's default address; a town hosted elsewhere must change it.
- Masking cannot find names, or a secret written as an ordinary word ("my password is sunshine"). The pages say so. A file is sent as it is.
- A message without the help key file cannot carry a file. If the key file is lost, sent files cannot be opened.
- Somebody holding the company site's database login can act as any signed-in user (accepted in ADR-0042), and could also raise false site-error alerts.
- The rules read English. Grouping is coarse; "other" is never grouped.
- A failed site sign-in or an error before sign-in raises no alert. A dead database raises none, because alerts live in it.
- Nothing pushes to a phone: the owner sees it in the console or the dashboard.
- Rolling back drops all conversations, files and alerts.

## Tests
`test/unit/help.test.ts`, `test/db/workspace-help.test.ts`, `apps/test/db/workspace-help-http.test.ts`, the function table in `test/db/workspace.test.ts` and the route table in `apps/test/db/workspace-http.test.ts`.
