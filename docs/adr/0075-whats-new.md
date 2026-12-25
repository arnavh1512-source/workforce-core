# ADR-0075: What's new on the dashboard, and ready questions by kind of business

**Status:** Implemented with made-up data only (2026-12-25). Code: migration 0063_whats_new, `src/workspace/news-{pages,routes}.ts`, `business-kinds.ts`, `kind-pages.ts`. On ADR-0042, ADR-0050, ADR-0055 and ADR-0061.

## Context
The owner asked that people hear of new files, tasks and finished work, and decided that **the dashboard carries the message: no email and no WhatsApp**. Nothing leaves the site. The owner also asked that a company's first day be useful.

## What's new
1. **A bell with a number** on every signed-in page. It opens **What's new** (`/news`): the person's own notices under Today, Yesterday and Earlier, each with one link to where it is dealt with. The link is chosen by code from the notice's kind and department; words from the database never become a link.
2. **Mark as read** and **Mark all as read**. Read ones stay 30 days, greyed. Warnings about the account keep their old rules: on top of every page (on What's new itself, first in the list) until that person dismisses each one; Mark all does not touch them. The other boxes above pages are gone.
3. **Home** shows the newest three under "New for you".
4. **Your work is ready.** Whoever asked is told when it arrived, could not be done, or there was nothing new: one waiting notice for each department (`work_ready`). Never a word of the question or the answer. The general "a result arrived" notice is not shown to that person as well.
5. **Choices** on My account: new files, parcels, finished work. Warnings, the admin's tasks, other departments' requests and everything else are always shown.
6. **Fresh by itself:** only `/news` reads itself again, every 60 seconds, 15 times at most, so a screen left alone is still signed out. It has no box to type in. Home has forms, so it does not.
7. `goal_task` and `file_wanted` (built separately) already have their link and sign. A new kind needs one line in `PLACES` in `news-pages.ts`.

## Kinds of business
An admin picks one of ten on **Our kind of business**; it is written in Changes and can be undone. The department pages, "Meet your departments" and Ask for work then show that kind's questions ("Try this" still chooses by number, so nothing typed by others gets in), and Home shows "Add these files first" until each of those departments has a file, or it is hidden. The words are in one file, held by a test to what each agent does and never does.

## Limits
- Someone who is not looking at the site is not reached.
- A new-file notice waits once per department until the department is opened, so later files raise the file count in its words, not the number on the bell.
- A tick on the first-files list means some file is in that department, not that it is the right one.
- A screen left on What's new is signed out up to 15 minutes later than one left elsewhere.
- A clinic's questions are about its business only. Words are English only.
- Every signed-in page reads the list of notices twice over (waiting and read).

## Tests
`test/db/workspace-news.test.ts`, `apps/test/db/workspace-news-http.test.ts`, `test/unit/workspace-news.test.ts`, `test/unit/workspace-business-kinds.test.ts`, the function and route tables of `workspace.test.ts` and `workspace-http.test.ts`.
