# ADR-0099: A company takes its data with it, and is erased

**Status:** Built, tested with made-up data only (2026-12-27). Never done with a real company. Code: migration 0078, `src/leaving/`, `src/cli/company-erase.ts`, `src/workspace/leave-{routes,copy}.ts`, `src/workspace/export/zip-stream.ts`.

## Context
The owner: "Build export and delete". Buyers ask for it before they sign, the draft agreement promises it, and the product plan ties it to the data law of May 2027. By the [five steps](../rules/five-step-ops.md): the requirement is real (law, buyers); the copy uses what the site already has; the erasing happens rarely and cannot be undone, so it is **kept by hand**, not automated.

## Taking a copy
1. **One zip file, any time, by an admin**, under Your company's data, after "Confirm it is you". The other admins are told and it is written in Changes. Whoever got hold of an admin's open session still needs their password or passkey.
2. **What is in it:** the files as they were added, the bin, what was not filed yet, every answer as a Word file, the approved ways of working, and up to nineteen lists as CSV with names in place of ids. A READ ME says what is where and what is not in it.
3. **Not in it:** passwords, passkeys, the keys of the AI account and tools, and what a person wrote to us alone (Get help, Feedback), which an admin does not see on the site either.
4. **It is written while it is made**, one file at a time, so it never stands in memory. If something goes wrong in the middle the download breaks off; half is never handed over as if it were all. A single damaged file is named in the copy and does not cost the others.
5. Reading for the copy does not count as "somebody opened this answer".

## Being erased
1. **An admin asks**, types the company's id and confirms it is them. For a company that asked in writing, the owner notes that with the command. All admins are told.
2. **Fourteen days pass.** Everything works as before, and any admin takes it back with one press.
3. **The owner erases by hand:** `pnpm company:erase <id>` on the server. It shows what goes, wants the id typed at a keyboard, erases in one transaction, and writes the confirmation to send. It refuses when nobody asked, before the day, while something is at work, or when the list beside the backups cannot be written.
4. **No login of the site, the console or the agents can erase.** The guards of rows that may never be deleted are switched off by the database's owner, inside that one transaction. So nothing had to be loosened for the running system.
5. **Every table is named** in `src/leaving/tables.ts`: erased, or kept with a reason. A test compares the list with the database, so a table added later cannot be forgotten. Another test fills every table for two companies, erases one, searches the whole database for what is left of it, and compares the other row for row. Foreign keys stay on: a row that was missed stops all of it.
6. **It stays erased.** `wf.removals` and the list beside the backups get one line for the company, and a restore of an older backup erases it again. The company's earlier lines in that list go, because they can hold a phone number. An erased id is not given out again, or a restore would erase the wrong company.

## What is kept
- That it happened: id, name, dates, how many rows of what. The copy of the confirmation says the same.
- The site's log lines, which hold ids only. The engine's older lines, which can hold words, are erased.
- Payments received, as the law on accounts orders.
- Backups made before, encrypted, until they reach their age (at the latest a year).

## Limits
- One zip holds up to 3.9 GB and 60,000 files. A company may store 2 GB, so this only matters if the limit is raised.
- An answer in the copy has its long numbers masked, as on the site.
- While the guards are off, others wait for a moment to write. If they cannot be switched off within 15 seconds, nothing is erased.
- What the company sent to its AI provider and tools is with them. The confirmation says so.
- How long log lines with ids only may or must be kept is a question for the lawyer.
- One person's data inside a company (a former employee who asks) is not this: there is no process for that yet.
