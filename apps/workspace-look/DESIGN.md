# The company site: "Lobby"

The owner chose this direction on 2026-12-23. The stylesheet is `src/workspace/look/site.css`; the parts are
written by `src/workspace/ui.ts` and the frame by `signedIn` in `src/workspace/pages.ts`.

## The idea
The site is the lobby of the company's building in Agent Town.
A dark directory down the left lists the Desk, Outcome and only the departments this person may open, each with the town's sign and colour and a count of what waits.
The middle is the desk: drop files, then what waits for you.
The agents are the town's people with their own faces, and a result shows the road it took: worked, carried, your decision.
Everything else stays quiet: warm paper, ink, thin lines, plain words.

## Colour
| Name | Value | Job |
|---|---|---|
| paper | `#fffdf8` | page, cards, fields |
| ground | `#f6f2ea` | the bar over the desk |
| well | `#eee8dc` | hover, the decision box |
| ink | `#2c2a3b` | the directory, text, the one main button |
| soft | `#565267` | second text |
| link | `#1d5799` | links, focus ring (`#ffd66b` on the dark directory) |
| ok | `#17663f` on `#e0f1e5` | done |
| wait | `#7a5000` on `#fbeecb` | waiting, counts, "read this first" |
| danger | `#a4231b` on `#fbe5e1` | stop, security, remove |
| info | `#1d5799` on `#e5eefa` | news |

Departments use the town's colour (`--d`) for the key and the rule, a darker one (`--d-ink`) for words and a
tint (`--d-soft`). `test/unit/workspace-look.test.ts` checks every named pair at 4.5:1.

## Type
The town's two families, served by the site itself (`src/workspace/look/fonts`, SIL Open Font License, see
`NOTICE`): Fredoka for headings, Nunito for text, Latin and Latin Extended (the rupee sign). Hindi and other
scripts use the computer's own font.

## Shape of a page
| Width | What happens |
|---|---|
| above 47.5rem | directory 15rem on the left; it scrolls inside itself when the window is low |
| below 62rem | two columns become one |
| below 47.5rem | a top bar with the company and a "Menu" button that opens the whole list as a sheet (`details`, no script), and a bottom bar: Desk, Outcome, Drop files, Help |

Text at twice the size wraps and never scrolls sideways. A table of seven columns or more stacks on a small
laptop too. A list of more than four places to go (the Guide) is folded.

With one to three departments the desk shows each one: its building, its newest files. Empty places show a
building and say what to do.

## Words
Short, sentence case. A button says what it does. Company, Person, Owner (to a company: AK, `WF_OWNER_NAME`).
Times in India time with the full date on the element; data stays UTC. Notices kept in the database and the
files a company downloads still say UTC.

## Method (from the owner's starred projects, `briefs/stars.md`)
| From | Rule used here |
|---|---|
| pbakaus/impeccable (critique, audit) | every page looked at in a real browser at 1440 and 390 and judged; one main action per part |
| heydamir/unslop | no gradients, glows, glass, uppercase labels, emoji, or numbers shown big to fill space |
| jakubkrehel/skills (WCAG 2.2) | 4.5:1 text, 44px targets on a phone, visible focus, current page not told by colour alone |
| nextlevelbuilder/ui-ux-pro-max-skill | hover, focus, disabled and error states; stacked table rows on a phone |
| Jakubantalik/transitions.dev (ideas only) | only the arrow turns and buttons press; all off with "reduce motion" |

Used as checklists: nothing of theirs is installed or copied.

## Do and do not
Do: state by word, not colour alone; fold what is rare; security notices first and red, news calm.
Do not: inline styles or scripts (the policy refuses them), outside requests, an agent that does not work yet,
a sideways row of departments on a phone.

## Seasons, festivals and small fun (ADR-0082)

Serious first, delight at the edges. Keep these in every later page.

### Rules
- Nothing slows a person, moves words while they read, covers text or buttons, or hides work. No sound, no emoji, no gradients or glows.
- Our own drawings only. No god or holy figure, no flag as decoration, nothing that favours one faith, nobody else's characters. A festival is lamps, colours, kites, flowers, food, rain, light.
- Animate `transform` and `opacity` only. Every `animation` sits under `.fun`; "reduce motion" stops everything and the picture still looks finished. Decoration is `aria-hidden` with `pointer-events: none`.
- A page is plain unless `look-routes.ts` names it (`DRESSED`). Never security, money, errors, Stop agents or Help.
- The season's stylesheet (`/static/season-<theme>.css`) is sent only to a dressed page.

### Where it shows
The drawn street (about 120 px, 64 px on a phone) at the top of Home; the sign-in picture; empty places; the bell on a festival day; one greeting a day on Home; "Take a break" folded at the end of Home; faces that greet; a lit building while its agent works; a short "done" after accepting; Mochi on one ordinary page a day.
The street is the light version of the town: what people see on phones, slow computers, without scripts, with reduced motion and on the pages beside the town.

### The choice
| Setting | Who | Values | State |
|---|---|---|---|
| Seasons and small fun | each person; the admin sets the start for the company | On, Only quiet pictures, Off | built (`ws_look_set`) |
| Start in the town or on the simple desk | the same | Start in the town, On the simple desk | column `start_in` kept for it, not built |

### The ids (`momentAt(now)` in `seasons.ts`)
| Field | Values |
|---|---|
| `season` | `winter` (Dec to Feb), `spring` (Mar), `summer` (Apr, May), `monsoon` (Jun to Sep), `autumn` (Oct, Nov) |
| `festival` | `null`, `newyear`, `uttarayan` (with Pongal), `republic`, `holi`, `ugadi` (and Gudi Padwa), `eidfitr`, `eidadha`, `independence`, `rakhi`, `onam`, `janmashtami`, `ganesh`, `navratri`, `dussehra`, `diwali`, `gurunanak`, `christmas` |
| `theme` | the festival, else the season |
| `activity` | the same ids as `theme`; one activity each, in `activities.ts` |
| `night` | true from 19:00 to 6:00 India time |

### In the town
Ideas only; nothing in `apps/town` is changed yet. The town should ask `momentAt` and draw by these ids.

| Theme | In the town | Files it would touch |
|---|---|---|
| winter | snow lying on roofs and paths, small slow snowfall, a snowman in the park | `build.js` (white caps), `effects.js` (flakes), `park.js` |
| spring | blossom on the trees, petals on the wind | `park.js`, `effects.js` |
| summer | a warmer sun, a mango stall by the square | `sky.js`, `park.js` |
| monsoon | grey sky, rain, puddles with rings, people under umbrellas | `sky.js`, `effects.js`, `people.js` |
| autumn | orange trees, falling leaves, small heaps | `park.js`, `effects.js` |
| night | lamps in every window | `build.js`, `sky.js` (`uNight`) |
| diwali, gurunanak | rows of diyas at the doors, strings on the roofs, rangoli in the square, a few fireworks | `build.js`, `effects.js` |
| uttarayan, republic, independence | kites over the roofs with strings down to people | `effects.js`, `sky.js`, `people.js` |
| holi | soft puffs of colour, coloured patches on the paving | `effects.js`, `park.js` |
| navratri | a garba circle with dandiya in the square, at night | `people.js`, `park.js`, `move.js` |
| christmas, newyear | a tree with lights; fireworks and bunting | `park.js`, `effects.js`, `build.js` |
| onam, ugadi, rakhi | a flower carpet in the square; mango-leaf torans over doors | `park.js`, `build.js` |
| ganesh, dussehra, janmashtami | marigold garlands on doors; sweets and a hanging pot (no figures) | `build.js`, `park.js` |
| eidfitr, eidadha | lanterns between buildings and a long table of sweets | `build.js`, `park.js` |

## Public site
The pages before the sign-in (decisions 50, 52 and 54; [ADR-0086](../../docs/adr/0086-public-site.md)). Code: `src/workspace/front-pages.ts`, `front-routes.ts`, `apps/front/`. Words for people: "public site" is the front, "dashboard" is what is behind the sign-in.

**The idea.** The town as an architect's model, and colour means work. A building takes its department's colour only when it is doing something.

**Colour.** Porcelain paper `#ebe7e1`, ink `#161a2b`, one dusk blue `#2f49a8` (light ink and blue after evening falls). Departments' colours appear only as work. No decorative gradients, glass or glows; the one gradient is paper behind the words over the model.

**Type.** Inter Display (medium) for large words, balanced, tight; Inter for text; tabular figures in tables. No uppercase labels, no emoji.

**Composition.** One idea per screen. Words on the left, model on the right; the first screen has its words above the model.

**Motion.** Scroll drives the film, with a little weight (0.6 s). Press and hover answer within 100 ms. Pages wipe into each other where the browser can. Nothing loops.

**Words.** Few and concrete. No invented customer, number, price, award or quote; every example is marked made up. No agent of one's own is offered. That the product is new is said once on the home page. Privacy and terms stay drafts until a lawyer has read them.

**Always.** Headings in order, a skip link, focus seen, 4.5:1 over the model too, every department reachable by keyboard, only these pages indexed. Settings: `WF_PRODUCT_NAME`, `WF_CONTACT_EMAIL` (stand-in until set), `WF_OWNER_URL`. A link followed from another site takes one step of our own (`/?hop=1`).

**After changing the scene or the town:** `node --experimental-strip-types apps/front/tools/stills.mjs`.

Not built yet: the "Ask for access" form, "keep me signed in", the owner's side.
