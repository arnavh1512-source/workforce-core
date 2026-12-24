# Step 1B: department dashboards and the Courier
Worktree and branch are given in your prompt. Read first: docs/product-plan.md, docs/adr/0042, 0043, 0044, docs/workspace.md, migrations 0036 and 0037 (and the notices functions, if they are on your base), src/workspace/*, test/db/workspace*.test.ts, apps/test/db/workspace*.test.ts, docs/security/checklist.md.

## What the owner asked for (their words, shortened)
Each department has its own dashboard; a user sees only their department's. Departments can send files AND requests to each other without seeing the other's dashboard. Each department has a Courier building holding ONLY what others sent it, showing sender, date, note and status: new, accepted, returned. The receiver can open it, accept it into their own files, or return it with a reason. Sending shares only that file, and the sender can withdraw it until it is accepted. The File Sorter never moves files across departments by itself: it asks the user, then sends through the Courier. Every change needs a log entry and an undo.

## Database (one new migration; number in your prompt; same patterns: wf_member, token hash first, _ws_me/_ws_lock, FOR NO KEY UPDATE, `SET search_path = pg_catalog, wf, pg_temp`, WF codes; new ones WF170 to WF179)
- ws_parcels: company, from_department, to_department, kind file|request, title, note, a fixed snapshot reference for files (blob, name, kind, size: what was sent stays what was sent even if the sender renames or removes the original), sender, sent_at, status new|accepted|returned|withdrawn, decided_by, decided_at, reason. Composite keys as in 0036/0037. A parcel's history is append-only.
- Rules: send needs access to the from-department (member or admin) and, for files, an active file in it; to-department is any OTHER department of the company (the sender sees only its name, never its contents or people). The receiver (member of the to-department or admin) may list, open, accept or return. Opening a file parcel gives that content only, never the original file's history or neighbours. The sender's side sees their sent parcels and status, who decided and the reason, nothing else about the other department.
- Accept a file: a new file appears in the receiving department (sharing the content), the original stays with the sender. Accept a request: marked accepted with an optional answer. Return needs a reason of 1 to 500 characters. Withdraw only while new. Race-safe: withdraw against accept, two people accepting at once: exactly one wins, the other gets a clear refusal.
- Undo: accepting can be undone while the new copy is unchanged (copy to the bin, parcel back to new); returning can be undone by the receiver while the sender has not acted on it; withdrawing can be undone by sending again (say so on the page). Sending is undone by withdrawing. Anything else refuses clearly.
- Limits: note and answer 2,000 characters; at most 500 waiting parcels per receiving department; parcels do not use extra space.
- An admin acting from outside a department is recorded as in 0037. Audit rows hold ids only.
- Notices, through the shared notices functions: a new parcel (to members of the receiving department), accepted or returned (to the sender). Never the note's text in a notice.
- A reusable internal function so that later agents (File Sorter) can propose a send that a person then confirms; do not build the Sorter.

## Pages (no scripts; same look)
- Department dashboard at /d/<slug>: a short summary on top (files, waiting parcels, sent and waiting, newest activity of this department), then the files as they are now. Nothing from other departments. Keep existing links working.
- Courier at /d/<slug>/courier: Inbox (new first), Sent, and Send (choose a file of this department or write a request, pick the department, add a note). A parcel page with open, accept, return with reason, withdraw, history and undo as allowed.
- The file page gets "Send to another department"; the move form's refusal links to it.
- Home: number of new parcels on each department card.
- The demo gets a few made-up parcels in each status.

## Rules and tests
Rules section of /tmp/claude-0/s/827574268745/scratchpad/briefs/ws-foundation.md applies (protected paths, no installs, network, push, merge, reset, further agents; tests first; never weaken a test; never `git add node_modules`). Only migrations of your own number. Tests via vt.sh with your own WF_TEST_TEMPLATE.
Real Postgres and HTTP: every new function by another company, a third department, a removed member, an expired session, the sender trying to act as receiver and the reverse; what each side can and cannot see, checked field by field; parcel content after the original is renamed, moved, removed; the races above with real parallel sessions; undo rules; limits; hostile titles, notes, reasons and names; CSRF. The function coverage test must include the new ones. Break at least 15 rules on purpose and confirm each is caught.
Docs: ADR (number in your prompt) and index row, never-break rows, docs/workspace.md, status in docs/security/checklist.md.
Commit after each part with the attribution your instructions give you.
REPORT: what was added, files, how the owner tests it, test counts, results of the deliberate breaks, deviations, not done and why, open questions.
