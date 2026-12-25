# ADR-0082: Seasons, festivals and small fun

**Status:** Implemented with made-up data only (2026-12-25). Code: `src/workspace/look/{seasons,scenes,activities,mochi,season-css}.ts`, `season.css`, `src/workspace/look-routes.ts`, migration 0067_calm. On ADR-0042 and ADR-0075.

## Context
The owner asked for a site that looks professionally serious and is fun to go through: snowfall in winter, something of its own for each festival, small activities here and there. It is a place of work, so: serious first, delight at the edges.

## Decisions
1. **The server decides, from the date in India.** `seasons.ts` answers with plain data (season, festival, day or night, activity) and holds no drawing, so the town can use the same answer. No web address changes the date; tests and the demo (`WF_DEMO_DATE`) give the server a clock.
2. **Moving festival dates are a table**, 2026 to 2029, each from two calendar pages; the source is in the comment. A year without a date shows no moving festival. A test warns in words when under six months are left and fails from July 2029.
3. **No scripts, as before.** Drawings are our own inline SVG; movement is CSS on transform and opacity; activities are checkboxes and `:has()`. Nothing is stored, sent or counted.
4. **An allow list of pages** may be dressed. Security, money, errors, Stop agents, Help and any new page stay plain, and so does every page while agents are stopped or a warning about the account shows.
5. **A choice for each person**: on, only quiet pictures, off; the company's admin sets the starting one; default on. The table has room for a later "start in the town or on the simple desk", not built.
6. **"Once"** is kept in two short cookies: the greeting of the day, and the "done" after accepting. No table.
7. **The company's starting choice is not written in Changes** and has no undo: it changes pictures only.

## Limits
- The snow and the rest move for as long as the page is open. The browser's "reduce motion" or "only quiet pictures" stops them; there is no pause button on the picture.
- The activities need a browser with `:has()` (Chrome 105, Safari 15.4, Firefox 121).
- The dates were read from calendar pages, not from an official list beyond 2026. The Eids can move by a day with the moon.
- A signed-in page that may be dressed reads one thing more from the database.

## Tests
`test/unit/seasons.test.ts`, `test/unit/seasons-look.test.ts`, `test/db/workspace-look.test.ts`, `apps/test/db/workspace-look-http.test.ts`, `apps/test/db/workspace-look-browser.test.ts`, the function and route tables.
