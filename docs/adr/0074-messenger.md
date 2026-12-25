# ADR-0074: Dash fetches a file from another department

Date: 2026-12-25. Status: built, tested with made-up files and a scripted model. Not yet with real AI. Migration 0062.

## Why
The owner: a person in Sales needs a marketing file and should be able to ask for it from Sales' own page, without seeing into Marketing.

## What
1. **Asking.** "Need a file from another department?" on a department's page and its Courier: the department, or "I do not know which", and up to 500 characters in the person's own words.
2. **The department's agent can ask too**, with one more tool, `request_file`, when the person asks for something of another department or the files it may read do not hold what is needed. It only notes the wish. Code records it in the asker's name when the answer is handed over, at most three per answer, and adds the line "I asked ... for a file". An admin's own request reads all files already, and regular work and practice have no such tool.
3. **Finding is code, not AI** (`src/workspace/messenger.ts`): the request's words against file names, what the File Sorter wrote about a file, kind and department, in English, Hindi and Gujarati. The answering person sees up to five files of their own department. A request that names no department goes to the two departments with the best files, or else to the company's admins.
4. **A person says yes** (the asked department, or an admin): Send this, choose another file, We do not have it, or No with a reason. Yes makes a Courier parcel ([ADR-0047](0047-departments-and-courier.md)) that is accepted at once. The sending department can take it back while the copy is unchanged.
5. **Without asking.** A company admin may mark single files. A request that clearly fits exactly one of them is sent at once, and both sides are told. Never for HR, Finance, Legal/Compliance or Invoices: the database refuses. The mark goes when the file moves, and after a restore.
6. **Dash** does the background part on its own login, every few seconds: departments for unnamed requests, sending without asking, closing what nobody answered for 14 days. While agents are stopped, only the sending without asking waits.

## What the asker learns
"Asked Marketing" or "Asked around", "Nobody has answered yet", "Arrived", "They said no: reason", "They do not have it". Never a file name, a number of files, or whether one fits. Which departments an unnamed request reached is not shown. Whether a file may go without asking is weighed among the marked files only, so other files change nothing.

## A request that text tried to cause
Text in a file can try to make an agent call `request_file`. What it **can** do: a request, in the asker's name and marked as made by the agent, appears for another department's people (or one marked file arrives in the asker's department). What it **cannot** do: read or list another department's files, learn whether a file exists, send anything an admin has not marked, or send anything outside the company. The people of HR may be asked for salaries: they see who asks and why, and decide.

## Limits
- 20 open requests for a department, 50 a day for a person.
- The finding is word matching. It misses files with unhelpful names, and pictures' contents are not read. "Choose another file" is for that.
- What the File Sorter knows is used only for files it filed or suggested.
- An admin's mark stays in force if that admin later leaves; the parcel then names them as the sender.
- Without Dash running (`pnpm workspace:carrier`), unnamed requests reach only the admins' list and nothing goes without asking.
- Dash now reads file names (never contents) to find departments.
- The words of a request are not encrypted in the database, like Courier notes.
- An admin's list of requests nobody is asked about, and each department's list, show 50.

## Tests
`test/db/messenger.test.ts`, `apps/test/db/messenger-http.test.ts`, `test/unit/messenger-scoring.test.ts`, `test/unit/advisor-requests.test.ts`, the function table in `test/db/workspace.test.ts`.
