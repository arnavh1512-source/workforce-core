# Step 1.1: company files (approved by the owner, 2026-12-22)
Worktree: /tmp/claude-0/s/827574268745/scratchpad/w-files, branch work/ws-files, started from work/ws-foundation (step 1.0, which another worker is still finishing: do not edit its worktree; expect a small rebase later, so add new files and touch shared ones lightly). Read first: docs/product-plan.md on main (`git show main:docs/product-plan.md`), migrations/0035_*.sql, src/workspace/*, apps/workspace.ts, src/console/{body,html}.ts.

## What the owner asked for
Opening a department shows all its files. People can open, add, move to another department and duplicate files. Every change is logged and can be undone. Later steps reuse this: File Sorter (1.3) and Courier (1B: a file sent to another department stays the sender's until accepted). Do not build those, but the functions must be reusable for them.

## Database: migration 0036_workspace_files.{up,down}.sql
- Same pattern as 0035: wf_member has no table access; ws_* functions take the session token hash first and use wf._ws_me/_ws_lock/_ws_require_department. Other companies' and departments' files are "not found" (WF151). New error codes WF160-WF169 only as needed.
- ws_blobs: encrypted content (bytea), company, key version, nonce, size, SHA-256 of the ciphertext; immutable. ws_files: id, company, department, name, media kind (from a short allowed list, set by the app from the content), size, blob, added_by, added_at, state active|removed. Composite keys so a file can never point at another company's blob or department.
- Functions: list files of a department (paged, newest first, optional name filter; never searches outside my departments), get one file's details, get its content, add, rename, move, duplicate, remove (to a bin, not destroyed), list the bin, history of one file, undo.
- Move is allowed only when I am in both departments (or admin). Otherwise a clear refusal: sending it to that department comes with the Courier.
- History: use ws_changes if it fits without changing its meaning for people; otherwise a ws_file_changes table with the same append-only and undo rules (undo only if the file is still as that change left it; once; is itself a change; undo of undo works). A member may see and undo changes of files in their own departments; an admin any in the company. Undo of a move requires access to both departments. Undo of add or duplicate puts the copy in the bin.
- The owner's decision: an admin may see every department, and those views are logged. Record an event when an admin opens a department page or a file's content in a department they are not a member of (at most one per admin, department and hour for listings; every content opening). Admins see these in Changes.
- Limits in the database as well as the app: 20 MB a file, name 1 to 200 characters with no control characters or path separators, and a per-company total (default 2 GB) that is race-safe.
- The operator (wf_human) can see only per-company totals (files, bytes), never names or content.

## Encryption (src/workspace/file-crypto.ts, node:crypto only)
- AES-256-GCM. Each company has its own random data key, stored in the database only wrapped (encrypted) by a master key that lives in a file outside the repository and database (default ~/.workforce/workspace-master.key, created by a command with mode 0600; the site refuses to start if it is missing, readable by others or the wrong size, and never creates a new one silently when wrapped keys exist).
- Bind each ciphertext to its company and blob id as additional data, so content moved between rows or companies fails to open. A fresh nonce every time. Key versions, so the master key can be rotated by a command that rewraps the data keys (test it).
- wf_member can fetch only its own session's company's wrapped key through a function. Never log keys, content or file names (names can hold personal data: histories may show them to people with access; the audit log gets ids only).

## Pages
- /d/<slug>: file list (name, kind, size, who added it, when), add form (multipart, one file at a time, existing reader), and per file: open, download, rename, move, duplicate, remove, history with undo. Bin page. Same look as the site. No scripts (the security policy forbids them).
- Open: text and CSV shown as escaped text (first 200 KB, saying so), PNG/JPEG shown as an image after checking the file's own signature; everything else offers a download. Downloads: Content-Disposition attachment with a safely encoded name, application/octet-stream, nosniff. HTML and SVG are never rendered.
- Kinds accepted: pdf, docx, xlsx, csv, txt, md, png, jpg; decided from content plus extension, mismatch refused with a clear message. Do not parse documents here (another branch is fixing the parsers' safety); archives (docx, xlsx) are only checked by signature.
- Show a plain note that original files are kept encrypted.
- Extend the demo command, if it exists on your base by then, with a few made-up files per department; otherwise provide a function it can call.

## Rules and tests
Same rules as /tmp/claude-0/s/827574268745/scratchpad/briefs/ws-foundation.md section "Rules" (protected paths, no installs, network, push, merge, reset, other agents; tests first; never weaken a test; never `git add node_modules`; same commit attribution), but use `WF_TEST_TEMPLATE=wf_test_files`.
Test against real Postgres and the real HTTP server: every new function with another company, another department, a removed member, an expired session; the function coverage test must include the new ones; tampered ciphertext, swapped blobs, wrong key, rotation; two uploads racing for the last space; undo rules; hostile names (quotes, HTML, newlines, right-to-left marks, very long); mismatched content; CSRF on multipart; admin views logged; content and names absent from audit log, errors and console output; down and re-up. Then break at least 15 rules on purpose, one at a time, and confirm a test catches each.
Docs: ADR-0043 + index row, never-break rows, a section in docs/workspace.md.
REPORT: what was added, files changed, how the owner tests it, test counts, mutation results, deviations, not done and why, open questions.
