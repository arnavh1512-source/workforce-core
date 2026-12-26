# ADR-0086: The public site is one film of the town as a white model

**Status:** Built, tested with made-up data only (2026-12-25). Frame rate seen only with software rendering; not tried on a real computer or phone, and by no visitor. Code: `src/workspace/front-{pages,routes}.ts`, `apps/front/`, `apps/front-files.ts`.

## Context
The owner: the public site should be at awards level (product plan, decision 54), and the product behind the sign-in is a 3D town.

## Decisions
*(Changed by [ADR-0097](0097-colour-on-the-public-site.md): the town is in its own colours, and moves by itself.)*

1. **One idea: the town as an architect's model, and colour means work.** The town's own geometry (`apps/town/js`, unchanged) under one matte material. Nothing is coloured until it works.
2. **Six pages, not ten:** home, safety, questions, contact, privacy, terms. Departments, tools, "how it works" and "Try it" are folded into home and questions; their old addresses redirect. `/ask-for-access` leads to contact until a form is built.
3. **The film is scroll alone.** One number (0 to 7, a whole number per chapter) drives camera, time of day and everything that happens, so it runs backwards too. The page scrolls natively; nothing is locked. A frame is drawn only when something changes.
   The camera is composed for the screen: the words' side is bare paper, and what is far from the subject goes into the paper in the scene itself (dithered), not under a veil laid over the page.
4. **The model is built beside the page** (`model-worker.js`, the town's modules unchanged), and made ready for the graphics card in small turns.
5. **Small screens** (under 760 px, movement wanted) get the same scenes as picture layers that move with the scroll, transform and opacity only. No 3D code there.
6. **The words are the page.** Everything said is HTML. Without WebGL or scripts, on screens under 520 px high, with less movement or data saving asked, the same page is still, with pictures taken from the same scene (`apps/front/tools/stills.mjs`). No film code is fetched there.
7. **Policy.** Public pages get the town's policy (`SCENE_CSP`): scripts, styles, pictures, fonts and requests of this site only, nothing inline. Every other page keeps the policy it had (tested).
8. **Files by name.** `apps/front-files.ts` lists each file served under `/front`; `src/` imports nothing from `apps/`. A server given no list shows the words alone.
9. **GSAP 3.15.1 and three.js 0.185.0**, pinned, served by the site. GSAP's standard licence allows use on any website.
10. **Typeface:** Inter and Inter Display (SIL OFL 1.1), a Latin subset made by `apps/front/tools/fonts.mjs`.
11. **No seasons, activities or mascots** on the public pages (changes ADR-0082 there). The sign-in page is as before.

## Limits
- On a machine drawing in software, the first shadow and first full frame still hold the page for some hundred milliseconds each. Not measured with a graphics card.
- The fonts are about 290 KB: the subset keeps every layout table.
- The pictures must be retaken by hand when the scene or the town changes.
- `look/front.css` still styles the sign-in page's doorway and carries rules of the old public pages that nothing uses now.
