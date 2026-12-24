# Company site: a design that belongs to the town

Use the owner's starred projects for this work as listed in briefs/stars.md (read it first).
Worktree and branch in your prompt. Read: src/workspace/pages.ts, file-pages.ts, the Courier's and later pages, src/console/html.ts, apps/town (colours, faces, icons, fonts), docs/product-plan.md, and today's screenshots in /tmp/claude-0/s/827574268745/scratchpad/site-look/ (home, sales, people, changes, phone). Today it works but looks plain and unfinished: default buttons, bare tables, a log-out button hanging out of the bar, huge permission grids, long red boxes for ordinary notices, wide empty space. Companies will pay for this; it must feel warm, clear and trustworthy, and clearly part of Agent Town.

Direction: the town's world, calmer. Warm off-white ground, the town's ink colour for text, each department with its own colour and building icon exactly as in the town, rounded friendly headings (same font family as the town, served by the site itself if the licence allows and files are already available offline; otherwise a close system font stack), plain readable body text. No gradients for show, no glass, no stock look. Colour carries meaning: department, state, warning.

Must have
- Own stylesheet for the workspace site only; the operator console keeps its look. Security policy unchanged: no scripts, no outside requests, no inline styles unless the policy already allows them (use classes); images only from the site itself.
- Top bar: company name, search or Guide entry, the four key agents (Guide, File Sorter, Advisor, Trainer) with faces and counts, a link to the town, account menu with sign out. Works on phone as a bottom or wrapping bar with 44 px targets.
- Home: greeting, the four agents as large cards, what needs you (parcels, suggestions, questions, notices) as one short list, then departments as building cards with colour, icon and counts. With one department it must not look empty.
- Department page: header in its colour with its building; files as a clean list with type icons, readable dates in the person's words ("today, 07:28"; full date on hover and for screen readers), actions in a small menu that works without scripts (details/summary); add file as a clear drop area; empty states that say what to do.
- People: one compact line per person with departments as coloured tags; editing opens per person (details/summary), not thirteen checkboxes for everybody at once.
- Changes, history, courier, bin: readable timelines. Notices: calm for information, strong only for security.
- Sign-in and set-password pages: a small still picture of the town made as an SVG by us.
- States for hover, focus (clearly visible), disabled, error, success. Forms with labels, help and errors next to the field.
- Dark mode is not needed. Contrast at least 4.5:1, text zoom to 200%, keyboard only, screen reader names, reduced motion.
- All words simple and short; sentence case; times shown in India time by default with a company setting later (keep UTC in data).

Do not change what pages do, their addresses, form fields, database functions or security headers. Existing HTTP tests may be updated only where they check wording or markup, never what is allowed or refused.
Check with real screenshots at 1440, 1280, 760 and 400 wide for every page, with empty, normal and full data (long names, many files, all 13 departments, one department), and fix what looks wrong before reporting. Rules section of ws-foundation.md applies. REPORT with screenshot paths, before and after.

The owner's name on the company site is "AK" (owner, 2026-12-23), not "the maker of the app". In a conversation: "AK", with a small picture. Look chosen: see the owner's answer.
