# ADR-0097: Colour and movement on the public site

**Status:** Built, tested with software rendering only (2026-12-27). Not seen on a real graphics card or phone, and by no visitor. It changes decisions 1 and 3 of [ADR-0086](0086-public-site.md). (0096 is left free: it was named in another working copy.)

## Context
The owner: "can we add more colours in the site, its plain white all the way so", then "make it awwwards or dribble level of site with colours and everything that it has right now", "with cool motion designs too". The town was shown as a white model, although its geometry carries the product's own colours.

A first version painted each chapter in one flat colour. The owner: "we are using too many solid colours", with references: grainient.supply, a1.gallery, 60fps.design, motionsites.ai, transitions.dev, uiarc.dev, boardui.com, bencho.dev, beui.dev, kobra.systems, evilcharts.com, libraries.dev, lummi.ai. What they share: a ground near white or near black, colour as a soft light behind the subject, white cards, ink buttons, large type. Also read, with none of their code used: MengTo/Skills (scroll worlds, pointer orbit, scan reveal, layered shadows, "no AI design slop") and Leonxlnx/taste-skill.

## Decisions
1. **The town is in its own colours**, from the vertex colours it always had, with a sea round it. It holds nearly all the colour on the page. What works at a moment is lit while the rest goes a little quieter. Nothing turns white.
2. **Colour is light, not paint.** Each chapter's ground is quiet (near white; near black for the evening and the night). Behind the town stands a soft light in the chapter's colour, and a fainter second one in the far corner, with a little grain so that they do not band. A department that is picked lends the light its colour.
3. **One file of colours,** `apps/front/js/palette.js`. The film reads it, `front.css` repeats it, and `test/unit/front-colours.test.ts` holds both together, each ground quiet, and every word to 4.5 to 1 on the ground and in the strongest light. While one ground turns into the next, what stays on the screen keeps at least 3.6 to 1.
4. **The opening: the town is drawn onto the page** by a wave of light from its near corner, and each house jumps as it is reached. If the town is long in coming (2.6 seconds), a picture of it stands in, and there is no wave.
5. **The town lives:** cars, clouds and a balloon move by themselves, the town leans a little towards the pointer, and pointing at a department's card makes its house jump. About thirty pictures a second, only while the page is seen. It is off without a graphics card, and switches itself off on a computer that cannot keep up. Scrolling alone still drives the story.
6. **The other pages** have one panel at the top with the page's light and picture. Each department page shows **its own house**. Cards are white, and a department's colour comes up in its card.
7. **Movement on the other pages is the browser's alone** (scroll-driven styles, no script). With less movement asked, nothing moves anywhere.
8. **Pictures have nothing behind them,** so that the page gives them its light. Thirteen pictures were added, one for each department, about 20 KB each; a page loads only its own.

## Limits
- Cars and clouds throw no true shadow, only a soft spot under each car.
- On a window under about 640 px high only the top of the town is seen under the first screen's words.
- All pictures together are 1.16 MB (0.73 MB before); a first idea of at most a quarter more was given up for the thirteen houses.
- The pictures must still be retaken by hand when the scene changes.
