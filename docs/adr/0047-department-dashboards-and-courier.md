# ADR-0047: Department dashboards and the Courier

**Status:** Implemented with made-up files only (2026-12-23). Code: migration 0039, `src/workspace/courier-pages.ts`, `courier-routes.ts`. Step 1B, on ADR-0042 and ADR-0043.

## Context
Each department has its own page and a person sees only their departments'. Departments must still be able to send each other files and requests, without seeing into each other.

## Decisions
1. **The department page** (`/d/<slug>`) starts with that department's counts and newest ten steps, then its files. A file's steps count only from its latest arrival in the department, and a file now in the bin is not named. A search or an older page of files shows files only.
2. **A parcel** is a file or a written request from one department to another of the same company. A file parcel is a snapshot fixed when sent: the stored content, name, kind and size. Renaming, moving or removing the original changes nothing in it. It shares the stored content, so it uses no space.
3. **Who sends:** a member of the sending department, or an admin. Any other department of the company can receive; the sender learns its name only.
4. **The receiving side** sees the parcel: title, note, sender, date, status. It opens the content while the parcel is waiting or accepted, not after returning it, and never the original file, its history or its neighbours.
5. **The sending side** sees what it sent, the status, who decided, and the reason or answer. It does not open the content through the parcel.
6. **Statuses:** new, accepted, returned, withdrawn. Accepting a file makes a new file in the receiving department ("received"). A request may get an answer. Returning needs a reason of 1 to 500 characters. Withdrawing works only while new; a withdrawn parcel is gone for the receiving side.
7. **Races:** every write takes the company's lock first. Of two answers at once, one wins and the other is told why.
8. **Undo.** An acceptance, while the copy has its name and department and is not in the bin: the copy goes to the bin and the parcel is new. That copy can then never be put back, so a department keeps nothing from a parcel it has not accepted. A return, until the sender sends the same file (or a request with the same title) to that department again. Sending is undone by withdrawing; withdrawing, by sending again. Nothing else has an undo.
9. **Log.** `ws_parcel_changes` is append-only; a parcel's snapshot cannot be changed or deleted. The audit log gets ids only. An admin acting from outside a department is recorded as for files, and each opening of a parcel's content too.
10. **Notices:** members of the receiving department hear of a new parcel; the sender, while still in the sending department, of an answer or its undo. They name departments only. A second notice with the same words is not added while one waits, so parcels cannot push a password notice out of sight.
11. **Limits:** note and answer 2,000 characters; 500 waiting parcels per receiving department.
12. **For the File Sorter:** `wf._ws_parcel_send` is the one place a send is checked. The Sorter may propose a send; a person's own call makes it. No agent has a function here.

## Limits
- A copy that was duplicated, or sent onwards, before its acceptance was undone stays where it went.
- Withdrawing does not make anyone forget what they already read or downloaded.
- A sender can fill another department's Courier up to 500 parcels. There is no block or per-sender limit.
- Titles and notes are not encrypted in the database, and nothing is ever destroyed (as ADR-0043).
- The Sent list shows 50 at a time and, like the inbox, has no search.
- Rolling back 0039 drops all parcels and their history; accepted files stay.

## Tests
`test/db/workspace-courier.test.ts`, the function table in `test/db/workspace.test.ts`; `apps/test/db/workspace-courier-http.test.ts`, `workspace-demo.test.ts`.
