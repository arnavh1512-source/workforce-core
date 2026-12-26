# ADR-0094: An easy start

**Status:** Implemented with made-up data only (2026-12-27). Code: migration 0076_easy_start, `src/workspace/file-questions.ts`, `start-pages.ts`, and the Home, Ask for work, file and result pages. On ADR-0061, ADR-0068, ADR-0075 and ADR-0093.

## Context
The owner's fear: companies will not know how to use this at its best. Going through the site as a new admin showed why. Home held seven things at once, 13 departments stood in the list from the first minute, and Ask for work was an empty box unless a kind of business had been chosen. More help pages would not mend it: a busy owner does not read them. The software has to make the first move.

## Decision
1. **A first day, one step at a time.** Until a company has asked its first question, an admin's Home shows one step: the kind of business (one press), one file (named for that kind), the AI key (only where real AI is on), one question. Then where the answer is, until the first decision. What waits for the person stays in sight; the tour, Ambrose, goals and the lists are folded under "Everything else on your desk". One press ends the first day for that admin.
2. **Questions the files can answer.** Code picks them from the names and types of a table's columns, and names the last two whole months it holds: "How did sales in November 2026 compare with October 2026?" No AI, no cost. They stand on the first day, on Ask for work, and on the file's page.
3. **One press asks.** Each is asked in the person's own name; the cost stands beside the list. "Try this" on our general examples still only fills the box.
4. **The words are ours alone.** A file's or a column's name never gets into a question, because someone else may have written it (the rule of ADR-0061).
5. **What to ask next** stands under every result: two or three questions chosen by its department and shape.
6. **Every Monday.** When an admin has accepted a result in a department without regular work, one press sets a short weekly report there.
7. **Fewer departments in the list.** For an admin: those of the kind of business, and those with files, work, people or tools. The others are one press away. Nothing is switched off, and what a person may open does not change.
8. **What is kept:** the check of a file (ADR-0093) also keeps its column names, masked, and their types. `wf.ws_file_questions` gives them for the departments a person may open, without a file's name or id, so an admin who looks at Home has opened nothing.

9. **No AI word on the pages of every day** (2026-12-27, product plan 71). A test reads them as an admin and as staff and fails on words such as model, token, prompt or API. Only AI key and AI money may name the maker and its models. On a department's page and on the desk what is used less is folded away.

10. **The desk begins with one box for everybody** (2026-12-27, product plan 72): what would you like to know, or get done; three questions to press; one's own answers. Staff had no box there before. The tour, goals and news stand lower. On a result the details come before the offers, and its history is folded.

## Limits
- The questions are fixed sentences. A table with columns the code does not know gets none, and the general examples are shown.
- Column names are understood in English and a few words such as "party" and "udhaar". Hindi and Gujarati headings are not.
- Files added before this, and from connected tools, offer questions once their page has been opened.
- "Skip this and show me everything" also hides the "Getting started" list, as "Hide this list" does.
- Staff who are not admins keep the tour as their start; they too get the questions on Ask for work.
- Whether real owners find it easy is not known until some are watched using it.

## Tests
`test/unit/easy-start.test.ts`, `apps/test/db/easy-start-http.test.ts`, `test/db/file-check.test.ts`, the function table of `workspace.test.ts`.
