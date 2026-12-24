# ADR-0061: The Guide's tour, "Meet your departments" and practice tasks

**Status:** Implemented with made-up data only (2026-12-24). Code: migration 0052_tour, `src/workspace/guide-words.ts`, `tour.ts`, `tour-pages.ts`, `tour-routes.ts`, `practice.ts`, `runner.ts`. On ADR-0048, ADR-0055, ADR-0056 and ADR-0057.

## Context
The owner asked that the Guide show a new company everything, and say for each department what it can do and how to give it a task. Nothing it says may be more than what is built.

## Decisions
1. **One table** (`DEPARTMENTS`) says for each of the thirteen departments what it does, what works today, what it needs, what comes back, what it never does and what is planned. A test holds it to the runner's adapters (a department says "works" only if it has one, and every adapter is said), to README's table and to the town's houses. Every sentence of the tour, the department pages and the list is in that one file, so Hindi and Gujarati can follow.
2. **The tour** is a card at the top of real pages: Gigi's face, two sentences, Next and Skip. No script. Seven stops for a company admin; for others only what they can open (five, or three with no department). It starts for every new person, waits on Home if they wander off, can be skipped and can be taken again from the Guide. People who were here before are not shown it.
3. **Meet your departments** (`/meet`) lists only the departments a person may open. Looking there is not "opening a department", so an admin's look is not written in Changes. "Try this" puts one of our own examples into Ask for work, chosen by number, and sends nothing. A planned department shows examples without the button, because a request there would wait for ever.
4. **Practice** is an ordinary request marked practice. The runner takes it with no AI key and no chosen files, always as the stand-in, whatever the owner's real-AI switch says. The result is made from a small made-up file by rules in `practice.ts`: **the department's own pipeline is not run**, because the pipelines keep what they read in the company's records and a later real check would count the made-up rows. So practice costs nothing and records no usage.
5. A practice result is marked "Practice" and "Test result made without real AI". It tells nobody, teaches nobody, and is not saved, sent or asked about (WF294). One press removes it, by whoever started it or an admin: request and job are deleted, the result's words are wiped. One practice per department at a time.
6. **Getting started** on an admin's Home ticks what is really in the database (a second person, an AI key, a setup, a request, a decision) until all is done or it is hidden.
7. **Town:** an event `tourStop` walks Gigi to a house. The site sends nothing to the town yet.
8. Error codes WF290 to WF294. No function wrapped by 0046 is replaced. Replaced here: `wf.wr_claim`, `wf._rs_row`, `wf._rs_line`, `wf._rs_lesson`, `wf.wc_deliver`.

## Limits
- A practice result shows the flow, not what a real agent would write.
- The words are English only.
- Someone who was invited before this change and had not yet accepted is shown the tour.
- A removed practice still counts in the owner's numbers of work that ran (ids only).
- The tour's "Ask for work" stop opens a real department page, so for an admin who is not in that department it is written in Changes like any other visit.

## Tests
`test/db/workspace-tour.test.ts`, `apps/test/db/workspace-tour-http.test.ts`, `test/unit/workspace-guide-truth.test.ts`, the function and route tables of `workspace.test.ts` and `workspace-http.test.ts`.
