# Agent Town

A small 3D town that shows the AI workforce: agents play in the park, phone each other, carry a file to their building and work. It is a page of plain files: no build step.

Everything that happens is **made up** until a live feed is connected, and the page says so. What is true of the characters: the Guide, File Sorter, Courier and Help (the **Get help** button) work on the company site. Dash and the Outcome hall work there too. The lead of each department stands for its agent on the site, which answers any request from the company's files; there it has run only with a stand-in, not with a real model. The manager, all-rounder and checker in the Town Hall and the other Reports agents are written, not on the site. The rest are planned. Approving is only ever done by a person pressing the button on the card. File names in the Files lists are examples; real files come with the login step.

## What is in the town

- 15 places: Town Hall, Finance, Sales, Support, Legal, IT, Procurement, Inventory, Operations, Reports, Front Desk, HR, Marketing, Invoices, Skyport. Each department has a Courier post (parcels on its shelf: brown new, green accepted, red returned). A house with someone at a desk lights its windows and shows "Busy".
- The Outcome hall (`js/outcome.js`): a glass hall at the front with a board, a shelf per department and a bell. Dash, the carrier, fetches each finished piece of work from its house with a golden folder on a hand cart, takes it to the hall and rings; people come to collect. Click the hall (or Dash's button) for the list; real results open on the company site, which checks who may see them.
- Five stars (`STARS` in `js/data.js`): the Guide, File Sorter, Advisor, Trainer and Carrier. Larger, one colour each, a place at the front of town (`HOMES` in `js/layout.js`), a ring, a name tag and a button. Their main actions play examples.
- Cards: approvals, the File Sorter's questions and at most one idea from the Advisor. Never more than three.
- The chat sends "where is ..." and "how do I ..." to the Guide, who walks there with a dotted trail.

**Get help** (bottom left) opens the company site's help page, where a person writes to AK, who runs this app (ADR-0053). Its address is in `index.html`.

## Run it

Serve the folder and open it (modules do not load from `file://`):

    npx http-server apps/town

Three.js comes from jsDelivr, the fonts from Google Fonts. Sound is off until the speaker button is pressed.

## Files

- `js/data.js`: the 52 characters (`def` is the id in `definitions/agents` or `domains/*/agents`; `CONNECTED` lists those the company site runs), the buildings, the job templates and what people say.
- `js/sim.js`: the simulation: calls, jobs, travel, approvals. `js/play.js`: the games and the coffee corner. `js/roles.js`: the newer characters' rounds (sorting, parcels, guiding, lessons, the evening brief, ideas, the little machine). `js/nav.js`: finding a way on foot. `js/traffic.js`: cars. `js/sound.js`: the three soft sounds, made with WebAudio.
- `js/ui.js`, `js/chat.js`, `js/main.js`: the panels, the town's own answers, the camera and the frame loop.
- `js/world.js` and the files it imports: the 3D town. `js/people.js`: the characters.

## On the company site
The site serves this same folder at `/town` (ADR-0083), with `data-town="company"` on the page. Then `main.js` loads `js/live.js` in place of `ui.js` and `chat.js`, the simulation is live before its first frame (`createSim(world, { company: true })`), and nothing is made up. `js/live.js` reads `/town/feed`; `js/feed-events.js` turns two readings into the events below; `js/bubbles.js` (the speech bubbles and name tags) is used by both screens; `live.css` adds to `town.css`. A new module must be named in `apps/town-files.ts`, or the site does not serve it. The page allows no inline script or style and no other host, so there is no import map there: the server rewrites `from 'three'`.

Seasons: `town.world.setSeason({ season: 'winter', night: true })`. A new one is one entry in `SEASONS` in `js/season.js`. Unknown ids do nothing; with reduced motion nothing falls.

To serve the same kind of page from another server (the owner's town): `loadScene('/owner-town-files', folders)` of `src/console/scene.ts`, with the folders handed in by the app, gives the addresses, content types, packed bytes and `SCENE_CSP`.

## Connect real activity

Call `window.town.sim.applyEvent(event)` for each thing that happens. The first event ends the made-up jobs; from then on the town only shows work you report. `agent` is an agent id from the repository (`company-advisor`) or a town id (`ana`). `job` is your own id for the run, and joins its events together. Unknown agents or types are ignored and return `false`. All text is shown as plain text.

| type | fields | what the town does |
|---|---|---|
| `call` | `from`, `agent`, `job`, `title`, `label`, `lines?` (2 to 5 short strings, caller first) | the caller phones the agent, who takes the file and goes to work |
| `start` | `agent`, `job`, `title`, `label?`, `why?` | the agent takes a file and goes to a desk (no call needed) |
| `progress` | `agent`, `job`, `progress` (0 to 1), `label?` | fills the bar and updates the words |
| `waiting` | `agent`, `job`, `title`, `summary?` | shows a card with "OK, go ahead" and "Not now"; the agent goes back to playing |
| `done` | `agent`, `job`, `result?` | the agent finishes this step |
| `idle` | `agent` | the agent stops and plays |

    town.sim.applyEvent({ type: 'call', from: 'planner', agent: 'ana', job: 'run-41', title: 'Money check-up', label: 'Read the sales file' });
    town.sim.applyEvent({ type: 'progress', agent: 'ana', job: 'run-41', progress: 0.4 });
    town.sim.applyEvent({ type: 'done', agent: 'ana', job: 'run-41' });

More kinds of news. Ids of buildings are `finance`, `sales`, `support`, `legal`, `it`, `procurement`, `inventory`, `operations`, `reports`, `frontdesk`, `hr`, `marketing`, `invoice` (`townhall` and `skyport` have no Courier post). Each returns `false` if something is missing or unknown.

| type | fields | what the town does |
|---|---|---|
| `parcel_sent` | `id`, `from`, `to`, `title?` | a parcel appears on the sender's shelf and the Courier carries it |
| `parcel_accepted` | `id` | it turns green on the receiver's shelf |
| `parcel_returned` | `id` | it turns red on the sender's shelf |
| `question` | `id`, `title`, `choices` (2 to 4 of `{id, name}`), `summary?`, `agent?` | a card with one button per choice and "Not now" |
| `answered` | `id`, `choice?` | removes that card (answered somewhere else) |
| `filed` | `name`, `building`, `agent?` | adds the name to that building's Files list |
| `resultReady` | `id` (the result's id on the company site), `from` (building), `title?` | Dash fetches it and takes it to the Outcome hall |
| `resultDelivered` | `id`, `from?`, `title?` | it appears on that department's shelf. Send this only once it has really been delivered |
| `resultAccepted` | `id` | its folder turns green |
| `agent_ready` | `name`, `building?` | a new agent is ready: sparkles at the Agent Maker's workshop and a line in her log. No new character walks out yet |
| `tourStop` | `building` | the Guide walks to that house and explains it (the company site's tour). The site does not send it yet: the two are not joined |
| `busy` | `building`, `busy` (false to stop), `count?` | lights that house up |

What the person does comes back through `createSim(world, { onEvent })`: `{ type: 'approve' | 'decline', liveId, job }` for a live card, where `liveId` is your `job` id, and `{ type: 'answer', liveId, choice }` for a question, where `liveId` is its `id`. The town does not send anything itself; whoever connects it must check the approval on the server. Work given in the panel or the chat is still only acted out: listen for `{ type: 'job', job }` with `job.custom` to pass it on.
