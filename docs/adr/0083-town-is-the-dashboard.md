# ADR-0083: The town is the company's dashboard

**Status:** Built, tested with made-up data only (2026-12-25). Not tried on a real computer with a graphics card, nor by a company. Code: migration 0068, `src/workspace/town-*.ts`, `src/console/scene.ts`, `apps/town-files.ts`, `apps/town/js/{boot,live,feed-events,bubbles,season}.js`.

## Context
The owner: "the company's dashboard will be the town that we made" (product plan, decision 46).

## Decisions
1. **A person lands in the town** (`/town`) after signing in. The town's files are shared with the standalone demo, not copied. The simple page is one click away and is the full equivalent. It opens by itself on phones, with less movement asked, without WebGL and without scripts, and each person can choose it (a cookie of that browser, not a table).
2. **Only real things.** The town is live before its first frame and reads once before it draws. No made-up jobs, parcels, folders, questions or rounds that act something out. Characters play, walk and phone each other.
3. **The town only reads.** Every action is a link to the page that does it. The two forms on the town page are the site's own: sign out, and closing the first steps.
4. **One reading, one function** (`wf.ws_town`), asked every 12 seconds, every minute when the tab is hidden. It does not count as using the site, so a screen left open is signed out after half an hour, as on every page.
5. **It shows what the pages show and no more.** Departments come from `wf._ws_in_department`. No question, answer, money, email or note. File names and parcel titles only of departments the person is a member of, so an admin's look elsewhere is never made without its record. The AI key is one word: missing, set, working or not working.
6. **Scripts on one page.** Only `/town` has a policy that allows them, from this site alone, none inline. three.js 0.185.0 is a pinned dependency and is served by the site; the bare `"three"` is rewritten as the file is read. Fixed list of files.
7. **Seasons and festivals** have one way in, `world.setSeason({ season, festival, night })`; both pages pass the day's ids from `seasons.ts`, unless the person wants it quiet. Every id is drawn, in the company town and the owner's, by `apps/town/js/season.js`. Each day has one small thing to click; nothing is counted or sent. Only characters with nothing to do join in. No god, holy figure, symbol of a faith or flag. On a festival day the extra was measured at up to about 13 percent more triangles and 19 more draw calls than the plain company town (software rendering, the opening view).

## Limits
- Characters and buildings follow the departments the person may open, not all the company's, so that a member's town hints at nothing else.
- A finished request has no progress bar: nothing measures how far an agent is.
- The town shows the newest 24 results, 30 parcels, 40 open and 15 finished requests, and 5 files of a department. The counts are of everything.
- Goals and file requests have no events of their own: a goal's part is a request; a file request is a count with a link.
- `wf._tw_line` repeats the words of `wf._rs_line` with indexed lookups; a test compares them.
- The frame rate was measured only with software rendering (about 2 a second), which says nothing about a real computer.
