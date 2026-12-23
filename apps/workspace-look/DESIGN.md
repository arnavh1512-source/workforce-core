# The company site: "Main Street"

## The idea
The site is a tidy office on the main street of Agent Town.
Every department is a small building in the town's own colour with the town's own sign, so people find Finance by its green roof before they read the word.
The agents are the town's people, with the same faces, and every finished piece of work shows the road it took: asked, worked, carried, your decision.
Everything around the buildings and faces stays quiet: warm paper, ink, thin lines, plain words.
It must be calm enough to work in all day and clear enough for someone who opens it once a month.

## Files
| File | What it is |
|---|---|
| `look.css` | The whole stylesheet. No scripts, no `url()`, no font files, no inline styles needed. |
| `pages/` | Sample pages with made-up data. `components.html` shows every state. `town.svg` is the sign-in picture. |
| `build.mjs` | Writes `pages/`; reads faces and building icons from `apps/town/js`. |
| `pages/b/`, `direction-b.css` | The second direction, kept for comparison only. |

## Two directions
| | A, Main Street (recommended) | B, the lobby directory |
|---|---|---|
| Departments | Buildings in a street on Home | A dark directory board down the left |
| Home | Drop files, buildings, what waits | Drop files, what waits, this week's files |
| Result | A sheet with the road on top, the decision under the answer | A wide page with a big figure and two columns |
| Good | One department looks as good as thirteen; works on a phone; keeps today's page structure | Fast for people who jump between departments all day |
| Cost | Thirteen departments push "Waiting for you" below the first screen on a laptop | On a phone the board becomes a sideways strip; staff with one department get a nearly empty board |

Use A. B's road line was the better idea and is now part of A. B's big figure is left out: it needs a number the database does not hand over separately.

## Colour
| Name | Value | Job |
|---|---|---|
| ground | `#f6f2ea` | page |
| paper | `#fffdf8` | cards, bar, fields |
| well | `#eee8dc` | hover, the decision box |
| ink | `#2c2a3b` (the town's ink) | text, the one main button |
| soft | `#565267` | second text |
| link | `#1d5799` | links, focus ring |
| ok | `#17663f` on `#e0f1e5` | done |
| wait | `#7a5000` on `#fbeecb` | waiting, counts |
| danger | `#a4231b` on `#fbe5e1` | stop, security, remove, errors |
| info | `#1d5799` on `#e5eefa` | news |

Lowest measured contrast of the pairs above:

| Pair | Contrast |
|---|---|
| ink on ground | 12.5 |
| soft on ground / on well | 6.7 / 6.2 |
| link on well | 6.0 |
| ok / wait / danger / info on their tint | 5.9 / 6.1 / 6.1 / 6.2 |
| white on danger | 7.4 |

Departments use the town's colour (`--d`) for roofs and rules only, a darker one (`--d-ink`, 5:1 or more on its tint, paper and ground) for words, and a tint (`--d-soft`). The test `test/unit/workspace-look.test.ts` checks every named pair.

The main button is ink, not the town's coral: coral sits too close to the red that means danger.

## Type
- Headings: `Fredoka, "Baloo 2", ui-rounded`, then the system font. Body: `Nunito`, then the system font, with Devanagari fallbacks. No font files are served, so most computers show their system font.
- Sizes (rem): h1 1.75 (1.5 on phones), h2 1.19, answer 1.19, body .94, fields 1, small .81.
- Figures that line up use tabular numbers. Rupees use Indian grouping: ₹1,24,80,350.

## Space and shape
4px grid: 4, 8, 12, 16, 24, 32. Controls 44px high with 10px corners, cards 16px corners, a 1px line and no shadow. Only menus have a shadow. Page width 74rem; two columns (main and 21rem) above 62rem; phone layout under 47.5rem.

## Parts and their states
| Part | Class | States |
|---|---|---|
| Buttons | `button`, `.btn`, `.go`, `.bad`, `.stop`, `.quiet` | hover, focus (3px blue ring), pressed (slightly smaller), disabled |
| Fields | `.field`, `.help`, `.error` | hover, focus, disabled, `aria-invalid` with the reason under the field |
| Notices | `.notice`, `.ok`, `.wait`, `.bad` | `.bad` is for security and stop only; three at most, one on a phone, then a link |
| Top bar | `.top`, `.nav`, `.pop` | current page filled ink; on phones a bottom bar; menus are `details` |
| Agents | `.agents`, `.face`, `.count` | only agents that work |
| Drop area | `.drop`, `.drop-empty` | hover, focus inside, the browser's own file button |
| Building card | `.street`, `.house`, `.home-house` | hover lifts 2px and takes the department colour |
| Lists | `.list`, `.doc`, `.key` | row actions in a `details` menu |
| Folds | `.fold` | closed, open |
| Road of a result | `.route` | past steps, the step that is yours |
| Table | `.table` | becomes stacked rows on phones (`data-label`) |
| People row | `.person` | closed, open for editing |

Motion: menus open from their button in 180ms, the fold arrow turns, buttons press. Nothing moves on page load. "Reduce motion" turns all of it off.

## What the server must write
- A class per department (`d-finance`), never a `style` attribute.
- Icons and buildings as inline SVG (the policy allows that); `town.svg` as a file from the site.
- `<time datetime title>` with the short words shown and the full date in `.sr`.
- Security notices first: a phone shows only the first one (`.keep` shows another).
- Times in India time; data stays UTC.

## Words
Short, sentence case, the person's words. A button says what it does ("Give it to the File Sorter"). An error says what is wrong and what to do. No exclamation marks, no "please", no em dashes, no words from the code (gate, verifier, tenant). Company, Person, Owner, as everywhere else.

## Do and do not
Do: one main button per screen part; state by word and icon, not colour alone; fold what is rare.
Do not: side stripes, gradients, glows, glass, uppercase labels, emoji, cards inside cards, a number shown big just to fill space, an agent that does not work yet.
