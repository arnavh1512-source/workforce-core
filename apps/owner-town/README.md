# Owner town

The owner's private dashboard: the company town's layout, controls and drawing, as a hill town. A ring road round a
central park, companies along it (then a second and third street), and the owner's four houses in front across a river.
Each company is a building; small agents carry its feedback (never its files) to the Feedback Agent, the Trainer goes
through it, and the final review reaches the owner's tower. A plain page: no build step.

**In the owner's console it is the real dashboard** (`/town`, [ADR-0084](../../docs/adr/0084-owner-town-is-the-owners-dashboard.md)):
behind the console's sign-in, a building for each real company, nothing made up, read only. What follows about made-up
news is the standalone page. It sends nothing anywhere and cannot move money. The standalone page has no login of its
own: whoever publishes it must put it behind one, so that only the owner can open it.

## Run it

It uses the company town's modules in `../town`, so serve the `apps` folder and open `/owner-town/`:

    npx http-server apps

Three.js comes from jsDelivr, the fonts from Google Fonts. `?demo=0` starts with an empty town, `?h=18` sets the hour.

## Feed it real news

`window.ownerTown` has one function per kind of news. The first call clears every made-up company, message and amount.
All text is shown as plain text.

| function | fields | what happens |
|---|---|---|
| `companyAdded` | `id?`, `name` (up to 28 characters), `agents?` (1 to 3), `color?`, `paid?` | a building springs up; returns its id |
| `companyRemoved` | `id` | the building goes; returns a function that undoes it |
| `feedbackArrived` | `id?`, `company`, `text`, `theme?` | a carrier is phoned and takes the letter over; returns the message id |
| `feedbackChecked` | `id`, `verdict` (`clear`, `duplicate`, `unclear`, `asks`), `note?`, `theme?` | it is stamped. Until this arrives the letter waits on the desk |
| `reviewReady` | `id` (the theme), `title`, `what?`, `why?`, `teach?`, `who?`, `ask?` | an improvement appears in the final review |
| `improvementDecided` | `id`, `decision` (`approve`, `later`, `ask`, `undo`) | records a decision made somewhere else |
| `paymentArrived` | `company`, `amount?`, `date?` | a van drives to the treasury and the company is marked paid |

Approving in the page only changes what the page shows. Whoever connects it must listen to the decision, check it on
the server, and act there.

## Files

- Shared with the company town: park, streets, games, walking, traffic, sky, particles, characters, building pieces.
  `park.js` takes `hill`, `places` and `kinds`, `sky.js` takes `hill`, `people.js` takes `style` (own hair and clothes),
  `buildings.js` exports its pieces. Left out, the company town is as before.
- `js/world.js`, `js/houses.js`, `js/layout.js`: the hill town, its houses and plots.
- `js/sim.js`: what everyone does, and the functions above. Walking, travel and calls are the company town's own
  `../town/js/move.js`; `js/move.js` adds only what this town needs around it. `js/folk.js`: the townspeople and cats.
- `js/dock.js`: the bottom row (never scrolls; the rest behind "More"). `js/land.js`, `js/places.js`: the countryside and
  the town's own places on empty plots.
- `js/heroes.js`, `js/herofx.js`, `js/slime.js` (stands alone, for reuse), `js/chars.js`: the characters.
- `js/ui.js`, `owner.css` (on top of `../town/town.css`), `js/main.js`. `js/boards.js`: name boards and bubbles.
- The console's town only: `js/boot.js`, `js/live.js`, `js/feed-events.js`, `live.css`. The console serves a fixed
  list of files (`../owner-town-files.ts`).
- `js/skins.js`: an optional folder beside this page can offer other looks in a Characters choice. It is ignored by git
  and is not part of the product; `test/unit/owner-town-skins.test.ts` keeps it that way.

## Limits

- At most 16 carriers are outside at once (10 on a phone). There are plots for 61 companies.
- On the opening view only the companies on the ring are sure to have a name board; "Whole town" shows them all.
- On the standalone page the Help Agent and Agent Maker are only buttons marked planned. In the console's town the Help
  desk is a place like the others, and there is no Agent Maker: its plot is a small garden.
- A removed company's open letters are set aside with it (undo brings them back).
