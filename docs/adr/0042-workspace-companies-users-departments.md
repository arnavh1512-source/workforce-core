# ADR-0042: Companies, users and departments (the workspace site)

**Status:** Implemented with test data only (2026-12-22). No real company or person has used it. Code: migration 0036, `src/workspace/`, `apps/workspace.ts`, `apps/workspace-demo.ts`. Step 1.0; files, Courier, File Sorter, town, search and agents build on it.

## Context
Until now one person, the operator, used the system. Companies' own staff now need to sign in, and each must see only their company and their departments. The operator console and its single login stay as they were.

## Decisions
1. **A company is today's client.** Its id is the existing `project_id`, so stored data keeps working.
2. **A separate site.** Own process, port (4810), loopback address and cookie name. It has no route to the operator console.
3. **A role with no tables.** The site's login is a member of `wf_member` only, which may call the `wf.ws_*` member functions and nothing else. It refuses to start with anything stronger.
4. **The session token is the only proof of who is asking.** Every member function for a signed-in person takes the token's hash first and derives user, company, admin flag and departments in the database. No company or user id is trusted. Another company's or department's thing gets the same "not found" as a missing one.
5. **Five functions run before there is a session:** login lookup, login failed, session create, invite peek and invite accept. Session create needs the stored password hash; the invite ones need the token's hash.
6. **Reusable checks for later steps:**
   - `wf._ws_me(token_hash)`: who is asking;
   - `wf._ws_in_department(me, slug)` and `wf._ws_require_department(me, slug)`: member of it, or admin of the company;
   - `wf._ws_note_admin_view(me, slug)`: call after the check wherever a department's content is shown;
   - `wf._ws_lock(token_hash)`: for anything that writes.
7. **Admins see every department, and it is recorded** (owner's decision). Opening a department the admin is not a member of adds a line to the company's history, at most once per admin, department and hour. It has no undo.
8. **History and undo** (`wf.ws_changes`). Admin changes keep the state before and after. Undo puts back the earlier state only if the person is still as the change left them; it is itself a change that can be undone; each change can be undone once. Inviting is undone by cancelling (disabled, link dead). Sign-ins, passwords, links and department views are events without undo, and the page says so.
9. **A company always keeps an active admin.** Writers take the company's row lock (`FOR NO KEY UPDATE`) before asking who is calling. Every function sets `search_path = pg_catalog, wf, pg_temp`, temporary schema last, so a caller cannot shadow anything.
10. **The operator** can create a company, invite its first admin, cancel that invite, disable and enable a company. They see counts and the admins they invited (and, on the reset-link page only, the active admins: decision 13). They can invite only while the company has no active admin, and only one such invite is live at a time.
11. **Passwords and links.** scrypt, passed in from `apps/` (the engine imports no domain). The database gets only the scrypt hash and SHA-256 of tokens. Invites last 7 days, resets 1 day, one use, one live link per person. No email is sent. Disabling a person, or removing their admin rights, also ends the links they made.
12. **Sign-in limits.** 5 tries per account and 20 per address in 15 minutes, counted before the password is checked; at most two checks run at once. The answer is the same for an unknown company, unknown email, wrong password and a disabled person.
13. **A locked-out admin** (owner's decision, product plan 11). The operator can make a reset link (1 day, one use) for an **active admin** of an open company, chosen from a list, with a reason (1 to 500 characters). That page is the only place the operator sees the admins' names and emails. It is also a way in for the operator, so the company always sees it: a line in Changes ("The app's owner made a password reset link for ...", with the reason) and a notice to every active admin. The audit log gets ids only, never the reason. The link dies if that person stops being admin or is disabled. Inviting an admin is unchanged: only while there is no active admin.
14. **Notices** (`wf.ws_notices`). One person, plain text, written only by database functions (`wf._ws_notify`, which later steps reuse), shown escaped on every signed-in page until dismissed. `wf.ws_my_notices` and `wf.ws_dismiss_notice` take the session token first; nobody, admins included, can dismiss or delete another person's notice.
15. **The reset notice.** Every reset link, by an admin or the operator, gives its person a notice: who made it, when, and what has become of the link (not used, used, expired, cancelled). Dismissing it, or the operator-reset notice, is recorded in Changes.
16. **A dismissal lasts until the password is next set by a reset link.** Then every dismissed security notice of that person is shown again. Why: whoever uses a link first can sign in as the person and dismiss the notice. The person does not know that password, so the only way back in is another reset link, which brings the notice back. The person's own password change does not bring it back.

## Limits
- **The site itself is trusted to check passwords.** Whoever takes over its database login can read password hashes and open a session for anyone. It still cannot read or change tables.
- **An admin can reset anyone's password** in their company and so sign in as them. The link and the reset appear in the history, and the person gets a notice.
- **The operator can take over an active admin's account** with a reset link. The company is told (decision 13), but is not asked first and is told only inside the site. An operator who holds a company's only admin account is seen by nobody else until that admin gets back in.
- **The reset notice can still be hidden** if whoever used the link then gives the person a password that works (by using a second link, dismissing, and handing the password over). The person then knows someone set a password for them, and Changes holds every link and dismissal. A person who never signs in again sees nothing.
- A person who later has their password reset sees earlier dismissed reset notices once more. Notices are not pruned; at most 100 are shown at a time.
- The operator's reason is stored as typed in the company's history and notices; it has no retention period.
- The operator sees the first invite link, so could use it instead of the company. The history would show it.
- Sign-in limits are held in memory, per process; a restart clears them. Someone can lock an account out for 15 minutes by guessing at it. Behind a proxy all visitors share one address.
- No TLS of its own: outside one machine it needs TLS in front, with `WF_WORKSPACE_SECURE_COOKIES=1`.
- No second factor. Old sessions, links and history are not pruned. The history holds names and email references with no retention period yet.
- Rolling back migration 0036 deletes all companies, users and history.

## Tests
`test/db/workspace.test.ts` (database; a table that fails if a `ws_` function is not covered), `test/db/workspace-notices.test.ts` (notices and reset links), `apps/test/db/workspace-http.test.ts`, `workspace-operator.test.ts`, `workspace-demo.test.ts`, `test/unit/workspace-limits.test.ts`.
