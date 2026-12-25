# ADR-0050: people are told when their department gets a new file

Status: Implemented (2026-12-23), made-up files only.

## Decision
- A trigger on the history of files (migration 0040) covers every way in: added, copied, accepted from the Courier, moved, or moved back by an undo. No page or agent can forget it.
- Told: active members of the department and active company admins, except the person who did it.
- One waiting notice per person and department. The number is counted when it is read, so it is never out of date.
- The notice names the department, not the file. File names can hold personal data, and people can leave a department.
- Opening the first page of the department ends the notice. A search or an older page does not.
- Only password notices look like warnings now. Other notices are shown as news.

## Limits
- Inside the site only. Email and phone messages need an outside service and come later.
- There is no setting to mute a department yet. An admin of a busy company gets up to 13 notices, one per department.
