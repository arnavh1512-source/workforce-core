# ADR-0089: Behind the film, everything a reader who decides needs

**Status:** Built, tested with made-up data only (2026-12-26). Read by no customer. Code: `src/workspace/front-{pages,more,departments,parts}.ts`, `door-page.ts`. Changes [ADR-0086](0086-public-site.md), decision 2 (six pages).

## Context
The owner: "when a company goes through my site they should know everything what Workforce is and how it can help them, tip to toe." Who it is for: established, profitable companies ready to use AI (decision 57).

## Decisions
1. **The film stays the way in.** Behind it: What it does, Departments and one page for each, Starting, Safety, Questions. Old addresses redirect.
2. **One source for a department.** Its name and what its agent never does come from the app's own table (`guide-words.ts`); its questions, files, example and access advice from `front-departments.ts`. A test holds that no sentence is used on two departments and that every total is worked out, not typed.
3. **Examples are HTML, never screenshots,** and say they are made up.
4. **What was not tried is said where somebody decides** (Starting, Questions). Single sign-on, an outside security test and certificates are said to be missing.
5. **The pages at the door** (sign-in, a private link, asking for access) wear the same look; their forms, words and policy are unchanged.

6. **One look** (2026-12-27, product plan 70). The first screen carries a card with six departments and what each agent helps with (`GLANCE`), each leading to its page. A test holds it to departments that exist.
7. **One example from start to end:** `/find-my-money` ([ADR-0095](0095-find-my-money.md)). Its figures are worked out by the product's own code from made-up lists, not typed. It holds a test a visitor can do without us, and for whom it does not fit.

## Not claimed, on purpose
Urgent matters shown on every answer (not proven on the site with real AI), where the site is hosted, payment by autopay, other languages, Slack, competitors' adverts.

## Limits
- The repeated-work feature is described from [ADR-0087](0087-agents-take-over-repeated-work.md); this branch was built before its pages were joined, so no test here ties the words to that code.
- The four-week trial and the advice on who should have access are suggestions, not features.
