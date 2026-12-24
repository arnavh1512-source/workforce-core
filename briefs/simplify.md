# Clean-up after the basics check
The owner wants it simple. Full report of the check: the list below. No new features. Use ponytail's rules (refsec/ponytail/skills/ponytail-review) for your own code: least code that is right; never cut a check, a log, an undo or a test that guards one.
DO, each with a test and its own commit:
1. Home: "Drop files", then your departments, then what waits for you. Only agents that work, as one small line; no "Coming soon" cards. At 390 the first two fit on one screen.
2. Department page: files first, then what waits, then activity; permissions folded at the end.
3. Notices: a stop notice ends when agents start again, others after 14 days or when done; at most three shown, "and n more". Changes keeps everything.
4. People: one line per person; "Edit" opens departments and actions.
5. One way to add files: drop. "Add a file" in a department uses the same.
6. Guide: whole words only, one matcher shared with the Help Agent; keep the box and the page, drop the card.
7. While stopped, a dropped file says it waits because agents are stopped. If no Sorter program has checked in for 10 minutes, say "The File Sorter is not running; file it yourself" and tell the owner (existing alert). `pnpm workspace` starts the Sorter with it, or says plainly how.
8. Owner's console: "Needs me" also lists urgent help, agent requests and new feedback, with counts and links. Menu: at most 8 items in plain words, the rest under "More". One word everywhere: Company (not client), Person (not user, member, colleague), Owner (not operator, maker). Technical terms (gate, verifier, observe) get a plain name on pages; code and database names stay.
9. Courier requests: 50 per person a day, in the database. An agent proposal's departments are also checked in the database: change the inner logic of 0043's functions through a new migration, never touching the wrapped outer names (see 0046).
10. Staff who propose an agent see "Your admin will answer the questions", not the questions; change the existing test that asks for the opposite and say so.
11. The town must tell the truth: Guide, File Sorter, Courier, Help work; Finance, Sales, Reports, Front Desk agents are "written, not connected yet"; the rest planned (apps/town/js/data.js, chat.js, README.md). Do not change how the town looks; leave apps/owner-town alone.
12. Console address `//[` answers 400 (domains/shopify-bi/src/console/server.ts, you may edit it).
13. The merges and deletions listed as 5, 6, 7, 13 to 17 in the check: one topic matcher, no unbuilt topics offered, one owner-call helper, one UUID pattern, one date format, one form helper, the unreachable departmentPage.
NOT here: connecting the four departments' agents, payment buttons, new pages.
REPORT: before and after pictures at 1440 and 390, lines removed and added, and anything you left because it was not simple.
