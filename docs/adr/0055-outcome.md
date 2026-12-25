# ADR-0055: The Outcome department and its carrier, Dash

**Status:** Implemented with made-up data only (2026-12-23). No agent does asked or regular work yet; the town has no live feed. Code: migration 0047_outcome, `src/workspace/carrier.ts`, `outcome-*.ts`, `export/`, `apps/workspace-carrier.ts`, `apps/town/js/outcome.js`. On ADR-0042, ADR-0047, ADR-0048, ADR-0051 and ADR-0054.

## Context
The owner asked for one place where all finished work of all agents arrives, carried there by an agent of its own, and for the owner's console to stop showing a company's business.

## Decisions
1. **A 14th department, "Outcome"**, for every company. It holds no files, parcels, Inbox items or suggestions (WF258), and being in it gives no right. The site does not offer it as a department to choose.
2. **Errands.** A maker leaves an errand in the same transaction as its finished row (triggers on check-up reports, sales drafts and shop reports; `wf.frontdesk_hand` for the Front Desk; `wf.wa_ask_finish` for asked work). An errand names the row and holds no copy.
3. **Dash is rules only**, a process and database role of its own (`wf_carrier`, five functions, no table rights). It passes no content: the database reads the maker's row, checks it, and copies it with a receipt in one transaction. Unique (company, maker, ref), unique result per errand, unique receipt: **delivered exactly once, whatever crashes**. A claim is a lease with a fence number.
4. **Complete or not at all**: title, answer, sources, saving line, next step, the work itself and who made it. Otherwise it goes back to the maker's department with what is missing (WF251). Asked work goes back to its agent, twice at most.
5. **Who sees what, in the database.** A result keeps the department it came from. A person sees it only if they may open that department. A business check-up mixes departments, so it goes to Finance only when every finding is about money (finance, invoices, cash flow) and no file name speaks of people, pay or law; otherwise company admins only. Admins-only results are not saved into department files, not sent with the Courier and not asked about. Lists, counts, search and notices follow the same rule; notices never carry a title.
6. **Decisions on a result**: accept, change (kept beside the original), not right (with a reason), ask about it, undo of the latest. "Not right" and changes are recorded as lessons for the maker's department and the Trainer (nothing reads them yet).
7. **Taking it away**: PDF (Western letters only; Word for other scripts), Word, Excel for lists, text to copy, written by our own code without a new package. Long numbers masked, no cell is a formula, each says it is advice and who checked it. Saving to department files and "Send with the Courier" use the existing files and Courier.
8. **Deleting the source** (retention, erasure) wipes the copy, the person's words, questions about it and their answers. Files a person saved stay: they are the company's own files now.
9. **Asking and regular work.** Any member asks their department (20 open at most); an admin sets weekly or monthly work (10 at most), asked once per period, Indian time.
10. **The owner does not see a company's business.** Companies made on the site are closed to the operator console: it shows only that work ran, failed or waits, and takes no decision on their approvals or sales drafts. The owner's own **test company** is chosen only when it is created (WF257 later), is marked in the console, and its people are told. This is enforced by the console's pages, not by database rights: whoever runs the server and database can still read everything.
11. **Town**: a glass hall on the front lawn; Dash with a golden folder and a hand cart; events `resultReady`, `resultDelivered`, `resultAccepted`. Nothing connects it to the site yet, so what it shows is made up.
12. Error codes WF250 to WF259.

## Limits
- What a company's admin still cannot do anywhere: approve a shop report or alert for sending, or record a sales draft as sent. The owner may no longer approve them, so **for a company with a site these now wait**. They can be copied or downloaded and sent by hand.
- Since ADR-0057 a company starts its own check-up from files in its Finance department, and its admin can mark a Sales lead "do not contact" or remove it.
- Clients without a company site are shown in full, as before.
- Command-line tools on the server still print contents.
- A question's answer does not arrive until an agent exists for that department.

## Tests
`test/db/workspace-outcome.test.ts`, `workspace-outcome-http.test.ts`, `apps/test/db/outcome-console.test.ts`, `test/unit/outcome-export.test.ts`, the function and route tables in `workspace.test.ts` and `apps/test/db/workspace-http.test.ts`.
