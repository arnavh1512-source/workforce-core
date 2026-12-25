# ADR-0080: The owner runs the companies

Date: 2026-12-25. Status: built, tested with made-up companies only. Code: migration 0067, `src/workspace/owner-companies.ts`, `operator.ts`.

## Why
The owner: "It should be easy for me to manage everything. I can manage all the companies and the departments and see what they have been working on." Companies need only a browser.

## What
1. **Companies** (`/companies`) is one card for each company, those that need the owner first: **Fine**, **Quiet** (not used for 14 days), **Needs you** (no admin yet, help message waiting, AI limit reached, AI key missing or not working, three or more failures that are a third of what ended), or **Closed**. A search box appears past ten.
2. **Add a company** is one form: name, id (made from the name if left empty), kind of business, departments, first admin. It makes all of it or nothing, and shows the invite link once with a message to copy. The older separate steps still work.
3. **A department can be switched off** and on, with a reason, by the owner only, after "Confirm it is you" to switch off. Outcome is always on; at least one other stays on. The company's admins get a notice and a line in Changes.
4. **Off means hidden, not deleted.** `ws_departments.off_at` is set. `wf._ws_in_department`, which "may I open this" goes through, says no; functions that read the table themselves check it too. Waiting requests (work, written requests, requests for files) are cancelled. Regular work, connected tools and approved changes pause. Work under way finishes and its result waits. Ambrose and the programs read none of its files. People keep their membership.
5. **Ambrose keeps his answers with Reports**, so he is off while Reports is off. The page says so.
6. **What the owner sees of work is counts**, for 30 days, by department and by week. Never a question, an answer, a file name, a person or an amount spent: companies were told so ([ADR-0055](0055-outcome-department.md), [ADR-0059](0059-ai-money.md)). The owner's test company is shown in full elsewhere, as before. New feedback messages are counted, with a link to the feedback review ([ADR-0049](0049-final-review.md)).

## Limits
- A file that another department already received stays there, and its Courier history still names the sender.
- An answer made earlier with the switched-off department's files, by Ambrose or in another department, stays.
- Work that had begun may have read the files before the switch.
- The company's AI money total still includes what that department spent; its own line and its hours in "What it was worth" are hidden while it is off.
- Tools run from the server's command line do not know about the switch.
- A written Courier request that the switch cancels shows as withdrawn, with no line in its own history; Changes has the reason.
- Cancelled requests do not come back. A goal's task shows as stuck when the department is on again, with "Send again".
- Regular work of a period that passed while off is not made up for.
- "Last used" is the last time a person signed in or changed something.
- Rolling back 0067 switches every department on.

## Tests
`test/db/owner-companies.test.ts`, `apps/test/db/owner-companies-http.test.ts`, `test/unit/owner-companies.test.ts`, the function table in `test/db/workspace.test.ts`.
