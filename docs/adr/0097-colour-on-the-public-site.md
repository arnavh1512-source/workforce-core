# ADR-0097: Colour and movement on the public site

**Status:** Built, tested with software rendering only (2026-12-27). Not seen on a real graphics card or phone, and by no visitor. It changes decisions 1 and 3 of [ADR-0086](0086-public-site.md). (0096 is left free: it was named in another working copy.)

## Context
The owner: "can we add more colours in the site, its plain white all the way so", then "make it awwwards or dribble level of site with colours and everything that it has right now", "with cool motion designs too". The town was shown as a white model, although its geometry carries the product's own colours.

What was looked at first: bruno-simon.com, gumroad.com, duolingo.com, stripe.com, figma.com, framer.com, zapier.com, notion.com, monday.com, mailchimp.com, and the design guide Leonxlnx/taste-skill from the owner's starred repositories (read, none of its code used). Awwwards and Codrops do not let automated visitors in. Taken from them: most products like ours are white or black, so whole coloured chapters stand apart; what is remembered is one living object that answers the visitor; one strong button.

## Decisions
1. **The town is in its own colours**, from the vertex colours it always had, with a sea round it. What works at a moment is lit (brighter, a warm rim) while the rest goes a little quieter. Nothing turns white.
2. **Each chapter has its own ground:** morning sky over peach, blue, yellow, mint, coral, light blue, violet, night. A ground holds while its words are read and turns while none are. A department that is picked lends the ground its colour.
3. **One file of colours,** `apps/front/js/palette.js`. The film reads it, `front.css` repeats it, and `test/unit/front-colours.test.ts` holds both together and every word to 4.5 to 1. While one colour turns into the next, what stays on the screen (header, progress line) keeps at least 3.6 to 1.
4. **The other pages** have a band in their colour, each department page in its department's. The pages at the door stand wholly in one colour. The footer is the night.
5. **"Ask for access" is one red with a white line**, everywhere.
6. **The town lives:** cars drive round, clouds and a balloon drift, the houses hop once when it wakes, the town leans a little towards the pointer, and a department's tile makes its house jump. About thirty pictures a second, only while the page is seen. It is off where there is no graphics card, and switches itself off on a computer that cannot keep up. Scrolling still alone drives the story.
7. **The other pages move by the browser alone** (scroll-driven styles, no script). A browser without them shows the page still. With less movement asked, nothing moves.
8. **Pictures have nothing behind them,** so a page gives them its colour. Names and sizes are as before.

## Limits
- Cars and clouds throw no true shadow, only a soft spot under each car.
- On a window under about 640 px high only the top of the town is seen under the first screen's words.
- The department pages have no picture of their own house yet.
- The pictures must still be retaken by hand when the scene changes.
