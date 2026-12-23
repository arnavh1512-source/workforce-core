# ADR-0043: Company files, per department

**Status:** Implemented with made-up files only (2026-12-22). No real company file has been stored. Code: migration 0037, `src/workspace/file*.ts`, `key-admin.ts`, `demo-files.ts`, `src/cli/workspace-key.ts`. Step 1.1, on ADR-0042; File Sorter and Courier build on it.

## Context
Opening a department must show its files. People add, open, move and duplicate them, and every change is logged and can be undone. The owner decided that original files are kept, encrypted and separate per company, which for workspace files replaces the earlier rule that originals are never stored.

## Decisions
1. **Same rules as ADR-0042.** `wf_member` has no table access. Every function takes the session token's hash first. Another company's or department's file is "not found", like a missing one.
2. **Encryption in the app, AES-256-GCM** (`node:crypto` only). Each company has a random data key, stored in the database only wrapped by a master key. A fresh nonce every time. Content is bound to company, blob id and key version, so bytes moved between rows or companies do not open.
3. **The master key is a file** outside the repository and the database (`~/.workforce/workspace-master.key`, or `WF_WORKSPACE_MASTER_KEY`), mode 0600, holding one record per key version. The site does not start if it is missing, readable by others, of the wrong size or inside the repository, and never makes one. `pnpm workspace:key create` refuses while the database holds wrapped keys. `rotate` adds a version and wraps every data key again without re-encrypting files; `prune` removes versions nothing uses.
4. **Content and files are separate rows.** `ws_blobs` is never changed or deleted; `ws_files` points at it. A copy shares the content. A removed file goes to the bin and stays.
5. **History** is its own table, `ws_file_changes`, not `ws_changes`: that one is about people and only admins undo it, while any member of a department may see and undo its files' changes. Same rules: append-only, undo only while the file is as the change left it, once, itself a change. Undoing an add or a copy puts it in the bin.
6. **Move** needs membership of both departments (or admin), and so does undoing a move. Sending a file to a department you are not in comes with the Courier: until then it is refused.
7. **Admins see every department, and it is recorded.** Lists, the bin, a file's details and its history use `wf._ws_note_admin_view` (once an hour per department). Every opening of content (viewing, downloading, showing a picture) adds its own line.
8. **Limits in the database too:** 20 MB a file; a name of 1 to 200 characters without control characters, line breaks, `/`, `\` or reading-order overrides; a name that ends like its kind; 2 GB of stored content per company (`ws_file_quota` can set another), checked under the company's lock.
9. **Kinds** are decided from the name and the content's signature: pdf, docx, xlsx, csv, txt, md, png, jpg. Text must be UTF-8. Documents are not parsed.
10. **Nothing a file holds is run.** Text and CSV are shown escaped (first 200 KB), PNG and JPEG as pictures after their own signature is checked, everything else is a download (`application/octet-stream`, attachment, nosniff). HTML and SVG are not accepted.
11. **The operator** sees files and bytes per company, never names or content. The audit log gets ids only.
12. **For later steps:** `WorkspaceFiles` (`src/workspace/files.ts`) is the only place content is sealed and opened; in the database `wf._ws_file`, `_ws_file_apply` and `_ws_file_new` are the single read check and writers.

## Limits
- **The running site and whoever holds the master key can read every file.** Encryption protects the database and its backups, not a taken-over server.
- **The site's database login can store a company's first data key and reads wrapped keys** for the session it is given. It cannot unwrap them without the master key.
- **Without the master key file every stored file is lost.** It needs a backup kept apart from the database backup. After `prune`, older database backups need the older key file.
- Data keys themselves are not rotated, only the master key over them.
- **Names, departments, sizes and history are not encrypted** in the database. Names can hold personal data, and old names stay in the history.
- Docx and xlsx are only checked to be archives; nothing is scanned for viruses. A downloaded file is as safe as what was uploaded.
- Nothing is ever destroyed: there is no retention period, emptying of the bin or deletion of one person's data yet. This needs a decision before real use.
- A CSV opened from a download in a spreadsheet program can run formulas in it.
- An upload is held in memory; at most 8 at once. The space count includes the bin.
- Rolling back migration 0037 deletes every stored file.

## Tests
`test/unit/workspace-file-crypto.test.ts`, `workspace-file-kind.test.ts`; `test/db/workspace-files.test.ts`, `workspace-files-key.test.ts`, the function table in `test/db/workspace.test.ts`; `apps/test/db/workspace-files-http.test.ts`, `workspace-demo.test.ts`.
